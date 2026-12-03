// T-05: fetch one URL safely and extract readable text.
// Safety: http/https only, no IP literals or local names (SSRF guard, re-checked on every redirect hop),
// time limit, size cap. Known gaps: PDFs are not read; a public hostname that resolves to a private
// address is not detected (run on a host with no internal network access).
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import type { FetchInfo } from '../../schemas';

export interface PageMeta {
  title: string | null;
  authors: string[];
  publishedAt: string | null;
}

export interface PageResult {
  fetch: FetchInfo;
  text: string | null;
  meta: PageMeta;
}

export interface FetchPageOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  cache?: Map<string, { at: number; value: PageResult }>;
  cacheTtlMs?: number;
  now?: () => number;
}

const MIN_TEXT_CHARS = 400;
const PERIPHERAL_SELECTORS = [
  'nav',
  'footer',
  'aside',
  'form',
  '[role="navigation"]',
  '[role="contentinfo"]',
  '.mw-references-wrap',
  '.reflist',
  '.references',
  '.reference-list',
  '.citation-list',
  '.navbox',
  '.vertical-navbox',
  '.sistersitebox',
  '.portal',
  '.catlinks',
  '.mw-editsection',
  '.mw-cite-backlink',
  '.printfooter',
  '.metadata',
  '.toc',
  'sup.reference',
  'sup.citation',
  'ol.references',
  'ul.references',
].join(',');
const NON_ARTICLE_SECTION_RE = /^(?:references|notes|further reading|bibliography|works cited|sources|external links|see also)$/i;
const PAYWALL_RE = /(subscribe to (?:continue|read|unlock)|sign in to (?:read|continue)|log in to (?:read|continue)|create (?:a free )?account to (?:read|continue)|already a subscriber|"isAccessibleForFree"\s*:\s*"?false)/i;
const EMPTY_META: PageMeta = { title: null, authors: [], publishedAt: null };
const defaultCache = new Map<string, { at: number; value: PageResult }>();

export function isBlockedHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h) return true;
  if (h === 'localhost' || /\.(localhost|local|internal|lan|home|corp)$/.test(h)) return true;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true; // IPv4 literal
  if (h.includes(':') || h.startsWith('[')) return true; // IPv6 literal
  return !h.includes('.'); // single-label names (intranet hosts)
}

export function domainOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return null;
  }
}

const fail = (status: FetchInfo['status'], detail: string | null, httpStatus: number | null = null, finalUrl: string | null = null): PageResult => ({
  fetch: { status, httpStatus, finalUrl, detail },
  text: null,
  meta: EMPTY_META,
});

const normalize = (s: string) => s.replace(/\s+/g, ' ').trim();

function firstMeta(doc: Document, selectors: string[]): string | null {
  for (const sel of selectors) {
    const v = doc.querySelector(sel)?.getAttribute('content');
    if (v && v.trim()) return normalize(v);
  }
  return null;
}

function walkJsonLd(node: unknown, out: { authors: string[]; date: string | null }, depth = 0): void {
  if (depth > 6 || node == null) return;
  if (Array.isArray(node)) return node.forEach((n) => walkJsonLd(n, out, depth + 1));
  if (typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (typeof o.datePublished === 'string') out.date ??= o.datePublished;
  const a = o.author;
  for (const x of Array.isArray(a) ? a : a ? [a] : []) {
    const name = typeof x === 'string' ? x : typeof (x as { name?: unknown })?.name === 'string' ? (x as { name: string }).name : null;
    if (name && !out.authors.includes(name)) out.authors.push(normalize(name));
  }
  if (o['@graph']) walkJsonLd(o['@graph'], out, depth + 1);
}

function readMeta(doc: Document): PageMeta {
  const title = firstMeta(doc, ['meta[name="citation_title"]', 'meta[property="og:title"]']) ?? (normalize(doc.title ?? '') || null);
  let authors = [...doc.querySelectorAll('meta[name="citation_author"]')].map((m) => normalize(m.getAttribute('content') ?? '')).filter(Boolean);
  const ld = { authors: [] as string[], date: null as string | null };
  for (const s of doc.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      walkJsonLd(JSON.parse(s.textContent ?? ''), ld);
    } catch {
      /* ignore malformed JSON-LD */
    }
  }
  if (authors.length === 0) {
    const single = firstMeta(doc, ['meta[name="author"]']);
    authors = single ? [single] : ld.authors;
  }
  const publishedAt =
    firstMeta(doc, ['meta[name="citation_publication_date"]', 'meta[name="citation_date"]', 'meta[property="article:published_time"]', 'meta[name="date"]']) ?? ld.date;
  return { title, authors, publishedAt };
}

function removePeripheralContent(root: HTMLElement): void {
  root.querySelectorAll(PERIPHERAL_SELECTORS).forEach((el) => el.remove());

  // Readability can retain end-matter headings with their lists. Remove those sections
  // without relying on publisher-specific class names.
  const headings = [...root.querySelectorAll('h2,h3,h4,h5,h6')];
  for (const heading of headings) {
    if (!NON_ARTICLE_SECTION_RE.test(normalize(heading.textContent ?? ''))) continue;
    const section = heading.closest('section');
    if (section && section !== root && section.parentElement) {
      section.remove();
      continue;
    }

    const level = Number(heading.tagName.slice(1));
    let sibling = heading.nextElementSibling;
    heading.remove();
    while (sibling) {
      const next = sibling.nextElementSibling;
      const boundary = sibling.matches('h2,h3,h4,h5,h6') ? sibling : sibling.querySelector('h2,h3,h4,h5,h6');
      const siblingLevel = boundary ? Number(boundary.tagName.slice(1)) : null;
      if (siblingLevel !== null && siblingLevel <= level) break;
      sibling.remove();
      sibling = next;
    }
  }
}

function blocksToText(contentHtml: string): string {
  const d = new JSDOM(`<body>${contentHtml}</body>`, { virtualConsole: new VirtualConsole() }).window.document;
  removePeripheralContent(d.body);
  const sel = 'p,li,h1,h2,h3,h4,h5,h6,blockquote,pre,td,th,figcaption';
  const out: string[] = [];
  d.querySelectorAll(sel).forEach((el) => {
    if (el.querySelector(sel)) return; // only leaf blocks, avoids duplicates
    const t = normalize(el.textContent ?? '');
    if (t) out.push(t);
  });
  return out.length ? out.join('\n\n') : normalize(d.body.textContent ?? '');
}

export function extractHtml(html: string, url: string): { text: string; meta: PageMeta; paywallHint: boolean } {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  const doc = dom.window.document;
  const meta = readMeta(doc);
  const paywallHint = PAYWALL_RE.test(html);
  const article = new Readability(doc.cloneNode(true) as Document).parse();
  const text = blocksToText(article?.content ?? doc.body?.innerHTML ?? '');
  return { text, meta, paywallHint };
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return (await res.text()).slice(0, maxBytes);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
    if (total >= maxBytes) {
      await reader.cancel();
      break;
    }
  }
  const buf = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    buf.set(c, off);
    off += c.byteLength;
  }
  return new TextDecoder('utf-8').decode(buf.subarray(0, maxBytes));
}

export async function fetchPage(url: string, opts: FetchPageOptions = {}): Promise<PageResult> {
  const now = opts.now ?? Date.now;
  const cache = opts.cache ?? defaultCache;
  const ttl = opts.cacheTtlMs ?? 30 * 60 * 1000;
  const hit = cache.get(url);
  if (hit && now() - hit.at < ttl) return hit.value;
  const value = await fetchUncached(url, opts);
  cache.set(url, { at: now(), value });
  return value;
}

async function fetchUncached(url: string, opts: FetchPageOptions): Promise<PageResult> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const maxBytes = opts.maxBytes ?? 2_000_000;
  const maxRedirects = opts.maxRedirects ?? 5;
  const ua = opts.userAgent ?? process.env.VERIFIER_USER_AGENT ?? 'InformationVerifier/0.1 (citation checker)';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 10_000);
  let current: URL;
  try {
    current = new URL(url);
  } catch {
    return fail('not_found', 'invalid_url');
  }
  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      if (!/^https?:$/.test(current.protocol)) return fail('blocked', 'unsupported_scheme', null, current.href);
      if (isBlockedHost(current.hostname)) return fail('blocked', 'ssrf_guard', null, current.href);

      const res = await fetchImpl(current.href, {
        redirect: 'manual',
        signal: controller.signal,
        headers: { 'user-agent': ua, accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5' },
      });
      const loc = res.headers.get('location');
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        current = new URL(loc, current);
        continue;
      }

      const finalUrl = current.href;
      const s = res.status;
      if (s === 404 || s === 410) return fail('not_found', `http_${s}`, s, finalUrl);
      if (s === 402) return fail('paywalled', 'http_402', s, finalUrl);
      if (s === 401 || s === 403 || s === 451) return fail('blocked', `http_${s}`, s, finalUrl);
      if (s === 429) return fail('network_error', 'rate_limited', s, finalUrl);
      if (s < 200 || s >= 300) return fail('network_error', `http_${s}`, s, finalUrl);

      const type = (res.headers.get('content-type') ?? 'text/html').toLowerCase();
      if (type.includes('pdf')) return fail('unsupported_content', 'pdf', s, finalUrl);
      const isHtml = type.includes('html');
      const isText = type.startsWith('text/plain');
      if (!isHtml && !isText) return fail('unsupported_content', type.split(';')[0] ?? 'unknown', s, finalUrl);

      const body = await readCapped(res, maxBytes);
      let text: string;
      let meta = EMPTY_META;
      let paywallHint = false;
      if (isHtml) {
        ({ text, meta, paywallHint } = extractHtml(body, finalUrl));
      } else {
        text = body.replace(/\r\n/g, '\n').trim();
      }
      if (text.length < MIN_TEXT_CHARS) {
        return { ...fail(paywallHint ? 'paywalled' : 'unsupported_content', paywallHint ? 'paywall_markers' : 'little_text_extracted', s, finalUrl), meta };
      }
      return { fetch: { status: 'ok', httpStatus: s, finalUrl, detail: null }, text, meta };
    }
    return fail('network_error', 'too_many_redirects', null, current.href);
  } catch (e) {
    const err = e as { name?: string; message?: string; cause?: { code?: string } };
    if (err.name === 'AbortError' || controller.signal.aborted) return fail('timeout', 'timeout', null, current.href);
    const code = err.cause?.code;
    if (code === 'ENOTFOUND') return fail('not_found', 'dns_not_found', null, current.href);
    return fail('network_error', code ?? err.name ?? 'fetch_failed', null, current.href);
  } finally {
    clearTimeout(timer);
  }
}
