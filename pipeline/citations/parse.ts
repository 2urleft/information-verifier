// T-04 (deterministic half): find citations in pasted text. No LLM involved.
//
// Handles: [1] / [1, 2] / [1-3] markers resolved through a reference list, inline URLs,
// markdown links, bare DOIs, doi.org URLs. References with no URL or DOI become candidates with
// null locators (they cannot be checked in citation mode).

export interface CitationCandidate {
  id: string; // 'c1', 'c2'... ordered by first appearance in the body
  markers: string[]; // numeric markers pointing here, e.g. ['1']
  url: string | null;
  doi: string | null;
  refText: string | null; // raw reference-list entry, if any
  positions: number[]; // offsets in the ORIGINAL text where it is cited in the body
}

export interface ParsedCitations {
  candidates: CitationCandidate[];
  /** the text to show the claim extractor: reference section/lines removed */
  bodyText: string;
}

const REF_HEADING_RE = /^[ \t]*(?:#{1,6}[ \t]*)?\**(?:references?|sources?|citations?|bibliography|works cited|footnotes|further reading)\**[ \t]*:?[ \t]*$/im;
const BRACKET_REF_RE = /^[ \t]*\[(\d{1,3})\][ \t:.-]*(\S.*)$/gm;
const NUMBERED_REF_RE = /^[ \t]*(\d{1,3})[.)][ \t]+(\S.*)$/gm;
const MARKER_RE = /\[(\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*)\]/g;
const MD_LINK_RE = /\[[^\]\n]*\]\((https?:\/\/[^\s)]+)\)/g;
const URL_RE = /https?:\/\/[^\s<>"'`[\]]+/g;
const DOI_RE = /\b10\.\d{4,9}\/[^\s<>"'`[\]]+/g;

export function trimTrailing(s: string): string {
  let out = s.replace(/[.,;:!?'"\u2019\u201d]+$/, '');
  while (out.endsWith(')') && (out.match(/\)/g)?.length ?? 0) > (out.match(/\(/g)?.length ?? 0)) {
    out = out.slice(0, -1).replace(/[.,;:!?'"]+$/, '');
  }
  return out;
}

/** '10.5555/ABC' from 'doi:10.5555/abc.', 'https://doi.org/10.5555/abc', etc. Lowercased. null if not a DOI. */
export function normalizeDoi(raw: string): string | null {
  const s = raw.trim().replace(/^doi:\s*/i, '').replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  let decoded = s;
  try {
    decoded = decodeURIComponent(s);
  } catch {
    /* keep raw */
  }
  const m = /^(10\.\d{4,9}\/\S+)$/.exec(trimTrailing(decoded));
  return m ? m[1]!.toLowerCase() : null;
}

function normalizeUrl(u: string): string {
  try {
    const x = new URL(u);
    x.hash = '';
    return x.href.replace(/\/$/, '');
  } catch {
    return u;
  }
}

function isDoiUrl(u: string): boolean {
  try {
    const h = new URL(u).hostname.toLowerCase();
    return h === 'doi.org' || h === 'dx.doi.org';
  } catch {
    return false;
  }
}

interface Locator {
  url: string | null;
  doi: string | null;
}

/** First URL and first DOI found in a piece of text. */
export function extractLocator(text: string): Locator {
  let url: string | null = null;
  let doi: string | null = null;
  for (const m of text.matchAll(URL_RE)) {
    const u = trimTrailing(m[0]);
    if (isDoiUrl(u)) {
      doi ??= normalizeDoi(u);
    } else {
      url ??= u;
    }
  }
  if (!doi) {
    for (const m of text.matchAll(DOI_RE)) {
      doi = normalizeDoi(m[0]);
      if (doi) break;
    }
  }
  if (!url && doi) url = `https://doi.org/${doi}`;
  return { url, doi };
}

const blank = (s: string, from: number, to: number) => s.slice(0, from) + ' '.repeat(to - from) + s.slice(to);

export function parseCitations(text: string): ParsedCitations {
  // 1) Locate the reference section / entries.
  const refEntries = new Map<number, string>(); // marker number -> entry text
  const removed: Array<[number, number]> = [];
  const heading = REF_HEADING_RE.exec(text);
  const scanFrom = heading ? heading.index : 0;
  const scanTo = text.length;
  const section = text.slice(scanFrom, scanTo);

  if (heading) removed.push([heading.index, text.length]);
  const patterns = heading ? [BRACKET_REF_RE, NUMBERED_REF_RE] : [BRACKET_REF_RE];
  for (const re of patterns) {
    re.lastIndex = 0;
    for (const m of section.matchAll(re)) {
      const n = Number(m[1]);
      if (!refEntries.has(n)) refEntries.set(n, m[2]!.trim());
      if (!heading) removed.push([scanFrom + m.index!, scanFrom + m.index! + m[0].length]);
    }
  }

  // 2) Mask removed regions (offset-preserving) and build the body shown to the LLM.
  let masked = text;
  let bodyText = text;
  for (const [a, b] of removed) masked = blank(masked, a, b);
  const sorted = [...removed].sort((x, y) => y[0] - x[0]);
  for (const [a, b] of sorted) bodyText = bodyText.slice(0, a) + bodyText.slice(b);
  bodyText = bodyText.trimEnd();

  // 3) Collect citation occurrences in the masked body.
  type Occ = { pos: number; marker: string | null; url: string | null; doi: string | null };
  const occs: Occ[] = [];

  for (const m of masked.matchAll(MD_LINK_RE)) {
    const u = trimTrailing(m[1]!);
    const doi = isDoiUrl(u) ? normalizeDoi(u) : null;
    occs.push({ pos: m.index!, marker: null, url: doi ? `https://doi.org/${doi}` : u, doi });
    masked = blank(masked, m.index!, m.index! + m[0].length);
  }
  for (const m of masked.matchAll(URL_RE)) {
    const u = trimTrailing(m[0]);
    const doi = isDoiUrl(u) ? normalizeDoi(u) : null;
    occs.push({ pos: m.index!, marker: null, url: doi ? `https://doi.org/${doi}` : u, doi });
    masked = blank(masked, m.index!, m.index! + m[0].length);
  }
  for (const m of masked.matchAll(DOI_RE)) {
    const doi = normalizeDoi(m[0]);
    if (doi) {
      occs.push({ pos: m.index!, marker: null, url: `https://doi.org/${doi}`, doi });
      masked = blank(masked, m.index!, m.index! + m[0].length);
    }
  }
  for (const m of masked.matchAll(MARKER_RE)) {
    for (const n of expandMarker(m[1]!)) {
      const entry = refEntries.get(n);
      const loc = entry ? extractLocator(entry) : { url: null, doi: null };
      occs.push({ pos: m.index!, marker: String(n), url: loc.url, doi: loc.doi });
    }
  }

  // 4) Merge occurrences into candidates (dedupe by DOI, then URL, then marker).
  const byKey = new Map<string, CitationCandidate>();
  for (const o of occs.sort((a, b) => a.pos - b.pos)) {
    const key = o.doi ? `doi:${o.doi}` : o.url ? `url:${normalizeUrl(o.url)}` : `marker:${o.marker}`;
    let c = byKey.get(key);
    if (!c) {
      c = {
        id: '',
        markers: [],
        url: o.url,
        doi: o.doi,
        refText: o.marker && refEntries.has(Number(o.marker)) ? refEntries.get(Number(o.marker))! : null,
        positions: [],
      };
      byKey.set(key, c);
    }
    if (o.marker && !c.markers.includes(o.marker)) c.markers.push(o.marker);
    c.positions.push(o.pos);
  }
  const candidates = [...byKey.values()].sort((a, b) => a.positions[0]! - b.positions[0]!);
  candidates.forEach((c, i) => (c.id = `c${i + 1}`));
  return { candidates, bodyText };
}

function expandMarker(s: string): number[] {
  const out: number[] = [];
  for (const part of s.split(',')) {
    const range = /^\s*(\d+)\s*[\u2013\u2014-]\s*(\d+)\s*$/.exec(part);
    if (range) {
      const a = Number(range[1]);
      const b = Number(range[2]);
      if (b >= a && b - a <= 20) for (let i = a; i <= b; i++) out.push(i);
      else out.push(a, b);
    } else if (/^\s*\d+\s*$/.test(part)) out.push(Number(part));
  }
  return out;
}

/**
 * Which candidates belong to which claim span? A citation belongs to a claim when it sits between the
 * claim start and the end of the claim's sentence (markers directly after the full stop count).
 * Known limitation: abbreviations such as "e.g. " end the sentence window early.
 */
export function sentenceWindowEnd(text: string, from: number): number {
  const re = /[.!?](?=\s|$|\[)/g;
  re.lastIndex = from;
  const m = re.exec(text);
  let end = m ? m.index + 1 : text.length;
  const trail = /^(?:\s*\[\d{1,3}(?:\s*[,\u2013\u2014-]\s*\d{1,3})*\])+/.exec(text.slice(end));
  if (trail) end += trail[0].length;
  return end;
}

export function linkCitations(
  text: string,
  spans: Array<{ start: number; end: number }>,
  candidates: CitationCandidate[],
): string[][] {
  return spans.map((s) => {
    const windowEnd = sentenceWindowEnd(text, s.end);
    return candidates.filter((c) => c.positions.some((p) => p >= s.start && p < windowEnd)).map((c) => c.id);
  });
}
