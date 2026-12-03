import { describe, expect, it } from 'vitest';
import { lookupCrossref, checkHandle } from './doi';
import { CitationRetriever } from './citationRetriever';
import type { PageResult } from './fetchPage';
import type { CrossrefResult } from './doi';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const okPage = (text: string): PageResult => ({
  fetch: { status: 'ok', httpStatus: 200, finalUrl: 'https://publisher.example.org/paper', detail: null },
  text,
  meta: { title: 'T', authors: ['A'], publishedAt: '2021' },
});
const failPage = (status: PageResult['fetch']['status'], httpStatus: number | null = null): PageResult => ({
  fetch: { status, httpStatus, finalUrl: 'https://publisher.example.org/paper', detail: null },
  text: null,
  meta: { title: null, authors: [], publishedAt: null },
});

const work = (abstract: string | null) => ({
  title: 'A paper',
  journal: 'J. Example',
  authors: ['A. Researcher'],
  publishedAt: '2021-05',
  abstract,
  url: 'https://publisher.example.org/paper',
  type: 'journal-article',
  updatedBy: [],
});

describe('lookupCrossref / checkHandle', () => {
  it('parses a Crossref record, strips JATS from the abstract, and sends a polite user agent', async () => {
    let ua = '';
    const fetchImpl = (async (u: string, init: RequestInit) => {
      expect(u).toBe('https://api.crossref.org/works/10.1%2Fx');
      ua = (init.headers as Record<string, string>)['user-agent']!;
      return json({
        message: {
          title: ['A paper'],
          'container-title': ['J. Example'],
          author: [{ given: 'A.', family: 'Researcher' }],
          issued: { 'date-parts': [[2021, 5, 4]] },
          abstract: '<jats:p>Abstract Water levels rose.</jats:p>',
          URL: 'https://doi.org/10.1/x',
          type: 'journal-article',
          'updated-by': [{ type: 'retraction', DOI: '10.1/ret' }],
        },
      });
    }) as unknown as typeof fetch;
    const r = await lookupCrossref('10.1/x', { fetchImpl, contactEmail: 'me@example.org' });
    expect(ua).toContain('mailto:me@example.org');
    expect(r).toMatchObject({
      kind: 'found',
      work: { title: 'A paper', journal: 'J. Example', authors: ['A. Researcher'], publishedAt: '2021-05-04', abstract: 'Water levels rose.', updatedBy: [{ type: 'retraction', doi: '10.1/ret' }] },
    });
  });
  it('404 is not_found; 500 is an error, not "not found"', async () => {
    expect(await lookupCrossref('10.1/x', { fetchImpl: (async () => json({}, 404)) as unknown as typeof fetch })).toEqual({ kind: 'not_found' });
    expect(await lookupCrossref('10.1/x', { fetchImpl: (async () => json({}, 500)) as unknown as typeof fetch })).toMatchObject({ kind: 'error' });
  });
  it('rejects malformed Crossref JSON instead of consuming unvalidated fields', async () => {
    const malformed = await lookupCrossref('10.1/x', { fetchImpl: (async () => json({ message: { title: 'not-an-array' } })) as unknown as typeof fetch });
    expect(malformed).toEqual({ kind: 'error', detail: 'crossref_invalid_response' });
  });

  it('reports Crossref timeout as an error and Handle timeout as unknown', async () => {
    const slow = ((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    })) as unknown as typeof fetch;

    expect(await lookupCrossref('10.1/x', { fetchImpl: slow, timeoutMs: 10 })).toEqual({ kind: 'error', detail: 'crossref_timeout' });
    expect(await checkHandle('10.1/x', { fetchImpl: slow, timeoutMs: 10 })).toBe('unknown');
  });

  it('handle API codes', async () => {
    const mk = (body: unknown, status = 200) => ({ fetchImpl: (async () => json(body, status)) as unknown as typeof fetch });
    expect(await checkHandle('10.1/x', mk({ responseCode: 1 }))).toBe('exists');
    expect(await checkHandle('10.1/x', mk({ responseCode: 200 }))).toBe('exists');
    expect(await checkHandle('10.1/x', mk({ responseCode: 100 }, 404))).toBe('not_found');
    expect(await checkHandle('10.1/x', mk({ responseCode: 2 }, 500))).toBe('unknown');
    expect(await checkHandle('10.1/x', mk({ responseCode: 100 }, 200))).toBe('unknown');
    expect(await checkHandle('10.1/x', mk({ message: 'not a Handle response' }, 404))).toBe('unknown');
  });
});

describe('CitationRetriever', () => {
  const text = 'A sentence about the lake that is long enough to be a passage. '.repeat(10);

  it('plain URL, readable page', async () => {
    const r = new CitationRetriever({ fetchPage: async () => okPage(text) });
    const d = await r.retrieve({ url: 'https://publisher.example.org/paper', doi: null });
    expect(d.fetch.status).toBe('ok');
    expect(d.passages.length).toBeGreaterThan(0);
    expect(d.domain).toBe('publisher.example.org');
    expect(d.page?.authors).toEqual(['A']);
  });

  it('no URL and no DOI: no_locator', async () => {
    const d = await new CitationRetriever().retrieve({ url: null, doi: null });
    expect(d.fetch.status).toBe('no_locator');
    expect(d.passages).toEqual([]);
  });

  it('DOI absent from Crossref and from the DOI system: not_found (likely fabricated)', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'not_found' }) as CrossrefResult,
      checkHandle: async () => 'not_found',
      fetchPage: async () => {
        throw new Error('page must not be fetched');
      },
    });
    const d = await r.retrieve({ url: 'https://doi.org/10.1/fake', doi: '10.1/fake' });
    expect(d.fetch).toMatchObject({ status: 'not_found', detail: 'doi_not_registered' });
  });

  it('DOI absent from Crossref but present in the DOI system (e.g. DataCite): carries on and fetches', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'not_found' }) as CrossrefResult,
      checkHandle: async () => 'exists',
      fetchPage: async () => okPage(text),
    });
    const d = await r.retrieve({ url: 'https://doi.org/10.5281/zenodo.1', doi: '10.5281/zenodo.1' });
    expect(d.fetch.status).toBe('ok');
  });

  it('paywalled page with a Crossref abstract: falls back to the abstract', async () => {
    const abstract = 'Water levels rose by about 5 cm per decade between 1960 and 1990, and no significant trend was detected afterwards.';
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'found', work: work(abstract) }),
      fetchPage: async () => failPage('paywalled', 200),
    });
    const d = await r.retrieve({ url: null, doi: '10.1/x' });
    expect(d.fetch).toMatchObject({ status: 'ok', detail: 'crossref_abstract_only' });
    expect(d.passages[0]).toMatchObject({ origin: 'crossref_abstract' });
    expect(d.passages[0]!.text).toContain('5 cm per decade');
  });

  it('paywalled page, no abstract: stays paywalled', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'found', work: work(null) }),
      fetchPage: async () => failPage('paywalled', 200),
    });
    const d = await r.retrieve({ url: null, doi: '10.1/x' });
    expect(d.fetch.status).toBe('paywalled');
    expect(d.passages).toEqual([]);
  });

  it('registered DOI whose landing page 404s is not reported as fabricated', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'found', work: work(null) }),
      fetchPage: async () => failPage('not_found', 404),
    });
    const d = await r.retrieve({ url: null, doi: '10.1/x' });
    expect(d.fetch).toMatchObject({ status: 'network_error', detail: 'doi_registered_landing_page_missing' });
  });

  it('DOI Handle responseCode 200 means the DOI exists even without record values', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'not_found' }) as CrossrefResult,
      checkHandle: async () => 'exists',
      fetchPage: async () => okPage(text),
    });
    const d = await r.retrieve({ url: null, doi: '10.1/registered-without-values' });
    expect(d.fetch.status).toBe('ok');
  });

  it('Crossref being down does not make a DOI look fake', async () => {
    const r = new CitationRetriever({
      lookupCrossref: async () => ({ kind: 'error', detail: 'crossref_timeout' }),
      fetchPage: async () => okPage(text),
    });
    const d = await r.retrieve({ url: null, doi: '10.1/x' });
    expect(d.fetch.status).toBe('ok');
  });

  it('plain 404 URL with no DOI is not_found', async () => {
    const r = new CitationRetriever({ fetchPage: async () => failPage('not_found', 404) });
    const d = await r.retrieve({ url: 'https://old.example.org/missing', doi: null });
    expect(d.fetch.status).toBe('not_found');
  });
});
