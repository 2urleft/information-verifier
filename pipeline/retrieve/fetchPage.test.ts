import { describe, expect, it } from 'vitest';
import { extractHtml, fetchPage, isBlockedHost, type FetchPageOptions } from './fetchPage';

const longBody = Array.from({ length: 12 }, (_, i) => `<p>Paragraph ${i} describes the lake in useful detail, with plenty of words so that the extractor keeps it.</p>`).join('');
const html = (extra = '', body = longBody) =>
  `<!doctype html><html><head><title>Veridian report</title>${extra}</head><body><nav>menu</nav><article><h1>Veridian</h1>${body}</article></body></html>`;

const respond = (body: string | null, init: ResponseInit = {}): Response =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' }, ...init });

const opts = (fn: (url: string, init?: RequestInit) => Promise<Response>, extra: FetchPageOptions = {}): FetchPageOptions => ({
  fetchImpl: fn as unknown as typeof fetch,
  cache: new Map(),
  ...extra,
});

describe('isBlockedHost', () => {
  it('blocks local names and IP literals, allows normal hosts', () => {
    for (const h of ['localhost', 'foo.localhost', 'printer.local', 'svc.internal', '127.0.0.1', '169.254.169.254', '10.0.0.5', '[::1]', 'intranet'])
      expect(isBlockedHost(h)).toBe(true);
    for (const h of ['example.org', 'www.cdc.gov', 'a.b.example.co.uk']) expect(isBlockedHost(h)).toBe(false);
  });
});

describe('fetchPage', () => {
  it('ok: extracts main text and metadata', async () => {
    const page = html(
      '<meta name="citation_author" content="A. Researcher"><meta name="citation_publication_date" content="2021-05-04">',
    );
    const r = await fetchPage('https://example.org/a', opts(async () => respond(page)));
    expect(r.fetch).toMatchObject({ status: 'ok', httpStatus: 200, finalUrl: 'https://example.org/a' });
    expect(r.text).toContain('Paragraph 3 describes the lake');
    expect(r.text).not.toContain('menu');
    expect(r.meta).toMatchObject({ title: 'Veridian report', authors: ['A. Researcher'], publishedAt: '2021-05-04' });
  });

  it('removes navigation, citation markers, bibliography and end-matter from article text', () => {
    const body = [
      '<p>' + 'Lake Baikal is a deep freshwater lake. '.repeat(18) + '</p>',
      '<sup class="reference"><a href="#cite_note-1">[1]</a></sup>',
      '<nav><p>Navigation noise that must not be included. '.repeat(8) + '</p></nav>',
      '<h2>References</h2><ol class="references"><li>' + 'Bibliography noise that is not article evidence. '.repeat(10) + '</li></ol>',
      '<h2>Further reading</h2><ul><li>' + 'Recommended book list noise. '.repeat(8) + '</li></ul>',
      '<footer><p>Footer noise that must not be included. '.repeat(8) + '</p></footer>',
    ].join('');
    const result = extractHtml(html('', body), 'https://en.wikipedia.org/wiki/Lake_Baikal');

    expect(result.text).toContain('Lake Baikal is a deep freshwater lake.');
    expect(result.text).not.toContain('Navigation noise');
    expect(result.text).not.toContain('Bibliography noise');
    expect(result.text).not.toContain('Recommended book list');
    expect(result.text).not.toContain('Footer noise');
    expect(result.text).not.toContain('[1]');
  });

  it('reads author and date from JSON-LD', async () => {
    const ld = '<script type="application/ld+json">{"@graph":[{"@type":"Article","author":{"name":"Jo Writer"},"datePublished":"2020-01-02"}]}</script>';
    const r = await fetchPage('https://example.org/ld', opts(async () => respond(html(ld))));
    expect(r.meta.authors).toEqual(['Jo Writer']);
    expect(r.meta.publishedAt).toBe('2020-01-02');
  });

  it.each([
    [404, 'not_found'],
    [410, 'not_found'],
    [402, 'paywalled'],
    [401, 'blocked'],
    [403, 'blocked'],
    [451, 'blocked'],
    [429, 'network_error'],
    [500, 'network_error'],
    [503, 'network_error'],
  ])('http %i maps to %s', async (code, status) => {
    const r = await fetchPage(`https://example.org/s${code}`, opts(async () => respond('x', { status: code })));
    expect(r.fetch.status).toBe(status);
    expect(r.fetch.httpStatus).toBe(code);
    expect(r.text).toBeNull();
  });

  it('pdf and other content types are unsupported_content', async () => {
    const pdf = await fetchPage('https://example.org/a.pdf', opts(async () => respond('%PDF', { headers: { 'content-type': 'application/pdf' } })));
    expect(pdf.fetch).toMatchObject({ status: 'unsupported_content', detail: 'pdf' });
    const img = await fetchPage('https://example.org/a.png', opts(async () => respond('x', { headers: { 'content-type': 'image/png' } })));
    expect(img.fetch.status).toBe('unsupported_content');
  });

  it('little text with paywall markers is paywalled; without markers it is unsupported_content', async () => {
    const wall = '<html><body><p>Subscribe to continue reading this article.</p></body></html>';
    const a = await fetchPage('https://example.org/wall', opts(async () => respond(wall)));
    expect(a.fetch).toMatchObject({ status: 'paywalled', detail: 'paywall_markers' });
    const b = await fetchPage('https://example.org/empty', opts(async () => respond('<html><body><div id="app"></div></body></html>')));
    expect(b.fetch).toMatchObject({ status: 'unsupported_content', detail: 'little_text_extracted' });
  });

  it('follows redirects and reports the final URL', async () => {
    const fn = async (u: string) =>
      u === 'https://example.org/old' ? respond(null, { status: 301, headers: { location: '/new' } }) : respond(html());
    const r = await fetchPage('https://example.org/old', opts(fn));
    expect(r.fetch).toMatchObject({ status: 'ok', finalUrl: 'https://example.org/new' });
  });

  it('SSRF guard: blocks a direct private URL and a redirect into one', async () => {
    let calls = 0;
    const never = async () => {
      calls++;
      return respond(html());
    };
    const direct = await fetchPage('http://169.254.169.254/latest/meta-data', opts(never));
    expect(direct.fetch).toMatchObject({ status: 'blocked', detail: 'ssrf_guard' });
    expect(calls).toBe(0);

    const redirecting = async (u: string) =>
      u.startsWith('https://example.org') ? respond(null, { status: 302, headers: { location: 'http://localhost:8080/admin' } }) : respond(html());
    const viaRedirect = await fetchPage('https://example.org/r', opts(redirecting));
    expect(viaRedirect.fetch).toMatchObject({ status: 'blocked', detail: 'ssrf_guard' });
  });

  it('non-http schemes are blocked', async () => {
    const r = await fetchPage('ftp://example.org/a', opts(async () => respond(html())));
    expect(r.fetch.status).toBe('blocked');
  });

  it('too many redirects', async () => {
    const loop = async () => respond(null, { status: 302, headers: { location: '/again' } });
    const r = await fetchPage('https://example.org/loop', opts(loop, { maxRedirects: 3 }));
    expect(r.fetch).toMatchObject({ status: 'network_error', detail: 'too_many_redirects' });
  });

  it('timeout', async () => {
    const hang = (_u: string, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => init!.signal!.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' }))));
    const r = await fetchPage('https://example.org/slow', opts(hang, { timeoutMs: 30 }));
    expect(r.fetch.status).toBe('timeout');
  });

  it('DNS failure is not_found; other network errors are network_error', async () => {
    const dns = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    };
    expect((await fetchPage('https://no-such-host.example.org/', opts(dns))).fetch).toMatchObject({ status: 'not_found', detail: 'dns_not_found' });
    const reset = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } });
    };
    expect((await fetchPage('https://example.org/reset', opts(reset))).fetch).toMatchObject({ status: 'network_error', detail: 'ECONNRESET' });
    const tmp = async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'EAI_AGAIN' } });
    };
    expect((await fetchPage('https://example.org/tmp', opts(tmp))).fetch.status).toBe('network_error');
  });

  it('caches results per URL', async () => {
    let calls = 0;
    const fn = async () => {
      calls++;
      return respond(html());
    };
    const o = opts(fn);
    await fetchPage('https://example.org/c', o);
    await fetchPage('https://example.org/c', o);
    expect(calls).toBe(1);
  });

  it('caps the body size', async () => {
    const huge = html('', '<p>' + 'word '.repeat(5000) + '</p>');
    const r = await fetchPage('https://example.org/huge', opts(async () => respond(huge), { maxBytes: 3000 }));
    expect(r.fetch.status).toBe('ok');
    expect(r.text!.length).toBeLessThan(3500);
  });
});
