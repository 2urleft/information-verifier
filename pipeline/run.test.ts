import { describe, expect, it } from 'vitest';
import { SAMPLE_A, SAMPLE_B } from '../schemas/fixtures/inputs';
import { ReportSchema } from '../schemas';
import { runPipeline } from './run';
import type { LlmText } from './extract';
import type { Retriever, RetrievedDocument } from './retrieve/citationRetriever';

const llmFor = (texts: Array<{ text: string; checkable?: boolean }>): LlmText => async () =>
  JSON.stringify({ claims: texts.map((t) => ({ checkable: true, ...t })) });

const page = (url: string): RetrievedDocument => ({
  fetch: { status: 'ok', httpStatus: 200, finalUrl: url, detail: null },
  passages: [{ id: 'p1', text: 'Some readable passage about the topic.', start: 0, origin: 'page' }],
  domain: new URL(url).hostname,
  page: { title: 't', authors: [], publishedAt: null },
  crossref: null,
});
const failure = (status: RetrievedDocument['fetch']['status'], url: string): RetrievedDocument => ({
  fetch: { status, httpStatus: null, finalUrl: url, detail: null },
  passages: [],
  domain: new URL(url).hostname,
  page: null,
  crossref: null,
});

const fakeRetriever = (table: Record<string, RetrievedDocument>): Retriever & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    async retrieve(c) {
      calls.push(c.url ?? '');
      return table[c.url ?? ''] ?? failure('no_locator', 'https://none.example.org');
    },
  };
};

const fixedDeps = { now: () => new Date('2026-12-03T10:00:00Z'), newId: () => 'test' };

describe('runPipeline (stance/credibility/topic stubbed)', () => {
  it('sample A: schema-valid report; unchecked claims are not retrieved', async () => {
    const retriever = fakeRetriever({
      'https://stats.example.gov/lakes/veridian': page('https://stats.example.gov/lakes/veridian'),
      'https://journal.example.org/articles/veridian-levels': failure('paywalled', 'https://journal.example.org/articles/veridian-levels'),
      'https://blog.example.com/veridian-jobs': failure('not_found', 'https://blog.example.com/veridian-jobs'),
    });
    const report = await runPipeline(SAMPLE_A, {
      ...fixedDeps,
      retriever,
      llm: llmFor([
        { text: 'Lake Veridian is the deepest lake in the Aldermark region, reaching 412 metres' },
        { text: 'Its water level has risen by about 8 centimetres per decade since 1960' },
        { text: 'Local tourism supports roughly 30,000 jobs' },
        { text: 'Many visitors consider it the most beautiful lake in the region', checkable: false },
        { text: 'Fishing quotas were abolished in 2015' },
      ]),
    });
    expect(ReportSchema.safeParse(report).success).toBe(true);
    expect(report.id).toBe('report-test');
    expect(report.meta.stubbedStages).toEqual(['stance', 'credibility', 'topic']);
    expect(report.claims.map((c) => [c.verdict, c.reasonCodes])).toEqual([
      ['insufficient_evidence', ['SOURCE_DOES_NOT_ADDRESS']], // stance stub
      ['insufficient_evidence', ['SOURCE_NOT_ACCESSIBLE']],
      ['insufficient_evidence', ['CITATION_NOT_FOUND']],
      ['not_checkable', []],
      ['insufficient_evidence', ['NO_CITATION']],
    ]);
    expect(report.claims[3]!.citations).toEqual([]);
    expect(report.headline.text).toBe('5 claims checked: 4 insufficient evidence, 1 not checkable.');
  });

  it('sample B: a claim with two citations gets two Citation objects with unique ids', async () => {
    const urls = ['news.example.com/orlin-river', 'archive.example.org/orlin-delta', 'old.example.org/missing-survey', 'paywalled.example.com/rainfall-report', 'stats.example.gov/floods', 'research.example.edu/flood-costs'].map((u) => `https://${u}`);
    const retriever = fakeRetriever(Object.fromEntries(urls.map((u) => [u, page(u)])));
    const report = await runPipeline(SAMPLE_B, {
      ...fixedDeps,
      retriever,
      llm: llmFor([{ text: 'Annual flooding costs about 12 million in damages' }]),
    });
    const [claim] = report.claims;
    expect(claim!.citations.map((c) => c.id)).toEqual(['claim-1-c5', 'claim-1-c6']);
    expect(claim!.citations.map((c) => c.raw)).toEqual(['[5]', '[6]']);
    expect(retriever.calls).toEqual(['https://stats.example.gov/floods', 'https://research.example.edu/flood-costs']);
  });

  it('a reference with no locator becomes not_accessible (no_locator) and is never fetched for the network', async () => {
    const text = 'The bridge opened in 1932 [1].\n\nReferences\n1. Smith, J. (2020). A history of bridges. Oxford.';
    const retriever = fakeRetriever({});
    const report = await runPipeline(text, { ...fixedDeps, retriever, llm: llmFor([{ text: 'The bridge opened in 1932' }]) });
    expect(report.claims[0]!.citations[0]).toMatchObject({ raw: '[1]', url: null, outcome: 'not_accessible', fetch: { status: 'no_locator' } });
    expect(report.claims[0]!.reasonCodes).toEqual(['SOURCE_NOT_ACCESSIBLE']);
  });

  it('rejects input over the limit', async () => {
    await expect(runPipeline('x'.repeat(20_001), { ...fixedDeps, retriever: fakeRetriever({}), llm: llmFor([]) })).rejects.toMatchObject({ code: 'input_too_long' });
  });
});
