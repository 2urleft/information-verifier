// Generates schemas/fixtures/workspace.sample.json (fictional data) and validates it.
// Offsets are computed, never hand-typed. Run: npm run fixtures
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  SCHEMA_VERSION,
  WorkspaceExportSchema,
  buildHeadline,
  countVerdicts,
  fetchStatusToOutcome,
  rollupVerdict,
  type Citation,
  type CitationOutcome,
  type Claim,
  type FetchStatus,
  type Report,
  type Signal,
  type Tier,
  type Topic,
} from '../index';
import { SAMPLE_A, SAMPLE_B } from './inputs';

interface CiteSpec {
  raw: string;
  url: string;
  outcome: CitationOutcome;
  tier: Tier;
  category?: string;
  signals?: Signal[];
  passages?: string[]; // texts of passages (when the page was readable)
  quote?: string; // substring of one passage
  failStatus?: Exclude<FetchStatus, 'ok'>;
  httpStatus?: number | null;
  detail?: string | null;
}
interface ClaimSpec {
  text: string;
  checkable?: boolean;
  topic?: Topic;
  topicOverride?: Topic | null;
  cites?: CiteSpec[];
}

const sig = (id: Signal['id'], text: string, params: Signal['params'] = {}): Signal => ({ id, params, text });
const domainOf = (u: string) => new URL(u).hostname;

function buildReport(rid: string, inputText: string, specs: ClaimSpec[], stubbed: string[]): Report {
  let cursor = 0;
  let n = 0;
  const claims: Claim[] = specs.map((s, i) => {
    const start = inputText.indexOf(s.text, cursor);
    if (start < 0) throw new Error(`claim text not found in input: ${s.text}`);
    cursor = start + s.text.length;
    const citations: Citation[] = (s.cites ?? []).map((c) => {
      n += 1;
      const id = `${rid}-c${n}`;
      const failed = c.failStatus !== undefined;
      let off = 0;
      const passages = (c.passages ?? []).map((t, k) => {
        const p = { id: `p${k + 1}`, text: t, start: off, origin: 'page' as const };
        off += t.length + 2;
        return p;
      });
      const quote = c.quote
        ? { text: c.quote, passageId: passages.find((p) => p.text.includes(c.quote!))!.id, verified: true as const }
        : null;
      return {
        id,
        raw: c.raw,
        url: c.url,
        doi: null,
        fetch: failed
          ? { status: c.failStatus!, httpStatus: c.httpStatus ?? null, finalUrl: c.url, detail: c.detail ?? null }
          : { status: 'ok' as const, httpStatus: 200, finalUrl: c.url, detail: null },
        source: {
          domain: domainOf(c.url),
          tier: c.tier,
          tierStatus: c.tier === 'unrated' ? ('none' as const) : ('approved' as const),
          ratedBy: c.tier === 'unrated' ? null : 'sample',
          category: c.category ?? null,
          topics: [],
          signals: c.signals ?? [],
        },
        passages: failed ? [] : passages,
        outcome: failed ? fetchStatusToOutcome(c.failStatus!) : c.outcome,
        quote,
      };
    });
    const roll = rollupVerdict(
      s.checkable ?? true,
      citations.map((x) => ({ outcome: x.outcome, tier: x.source?.tier ?? null })),
    );
    return {
      id: `${rid}-claim-${i + 1}`,
      text: s.text,
      span: { start, end: start + s.text.length },
      checkable: s.checkable ?? true,
      topic: s.topic ?? 'unclear',
      topicOverride: s.topicOverride ?? null,
      citations,
      verdict: roll.verdict,
      reasonCodes: roll.reasonCodes,
    };
  });
  const counts = countVerdicts(claims.map((c) => c.verdict));
  return {
    id: rid,
    inputText,
    createdAt: '2026-12-03T09:00:00.000Z',
    mode: 'citation',
    claims,
    headline: { counts, text: buildHeadline(counts) },
    meta: { schemaVersion: SCHEMA_VERSION, pipelineVersion: 'fixture', stubbedStages: stubbed },
  };
}

const govSignals = [
  sig('domain_gov', 'Published on a government domain (stats.example.gov).', { domain: 'stats.example.gov' }),
  sig('https', 'The page is served over HTTPS.'),
  sig('author_none', 'No author is listed on the page.'),
  sig('publisher_tier', 'Publisher stats.example.gov is in tier 1 of this app’s source list (government statistics).', { name: 'stats.example.gov', tier: 1, category: 'government statistics' }),
];
const blogSignals = [
  sig('https', 'The page is served over HTTPS.'),
  sig('author_none', 'No author is listed on the page.'),
  sig('publisher_tier', 'Publisher blog.example.com is in tier 4 of this app’s source list (personal blog).', { name: 'blog.example.com', tier: 4, category: 'personal blog' }),
];
const journalSignals = [
  sig('doi_registered', 'Has a DOI registered with Crossref; journal: Journal of Example Limnology.', { journal: 'Journal of Example Limnology' }),
  sig('author_byline', 'Author listed: A. Researcher.', { author: 'A. Researcher' }),
  sig('publisher_tier', 'Publisher journal.example.org is in tier 1 of this app’s source list (journal publisher).', { name: 'journal.example.org', tier: 1, category: 'journal publisher' }),
];
const unratedSignals = [sig('https', 'The page is served over HTTPS.'), sig('publisher_unrated', 'This publisher is not in this app’s source list.')];

const reportA = buildReport(
  'report-a',
  SAMPLE_A,
  [
    {
      text: 'Lake Veridian is the deepest lake in the Aldermark region, reaching 412 metres',
      topic: 'earth_environment',
      cites: [{ raw: '[1]', url: 'https://stats.example.gov/lakes/veridian', outcome: 'supports', tier: 1, category: 'government statistics', signals: govSignals,
        passages: ['Lake Veridian has a maximum depth of 412 metres, the greatest of any lake in Aldermark.', 'Surface area is 38 square kilometres.'],
        quote: 'maximum depth of 412 metres, the greatest of any lake in Aldermark' }],
    },
    {
      text: 'Its water level has risen by about 8 centimetres per decade since 1960',
      topic: 'earth_environment',
      topicOverride: 'physical_sciences',
      cites: [{ raw: '[2]', url: 'https://journal.example.org/articles/veridian-levels', outcome: 'partially_supports', tier: 1, category: 'journal publisher', signals: journalSignals,
        passages: ['Water levels rose by about 5 cm per decade between 1960 and 1990; no significant trend was detected afterwards.'],
        quote: 'rose by about 5 cm per decade between 1960 and 1990' }],
    },
    {
      text: 'Local tourism supports roughly 30,000 jobs',
      topic: 'economics_business',
      cites: [{ raw: '[3]', url: 'https://blog.example.com/veridian-jobs', outcome: 'supports', tier: 4, category: 'personal blog', signals: blogSignals,
        passages: ['I heard tourism around the lake supports roughly 30,000 jobs.'],
        quote: 'tourism around the lake supports roughly 30,000 jobs' }],
    },
    { text: 'Many visitors consider it the most beautiful lake in the region', checkable: false },
    { text: 'Fishing quotas were abolished in 2015' },
  ],
  ['topic'],
);

const reportB = buildReport(
  'report-b',
  SAMPLE_B,
  [
    {
      text: 'The Orlin River flows for 640 kilometres before reaching the sea',
      cites: [{ raw: '[1]', url: 'https://news.example.com/orlin-river', outcome: 'contradicts', tier: 2, category: 'news organisation', signals: unratedSignals,
        passages: ['The Orlin River, 590 kilometres long, empties into the Southern Sea near Port Hale.'],
        quote: '590 kilometres long' }],
    },
    {
      text: "The river's delta was fully drained in 1985",
      cites: [{ raw: '[2]', url: 'https://archive.example.org/orlin-delta', outcome: 'does_not_address', tier: 'unrated', signals: unratedSignals,
        passages: ['The delta hosts over 200 bird species and is a protected wetland.'] }],
    },
    {
      text: 'A 2019 survey found the trout population has doubled',
      cites: [{ raw: '[3]', url: 'https://old.example.org/missing-survey', outcome: 'citation_not_found', tier: 'unrated', signals: [], failStatus: 'not_found', httpStatus: 404 }],
    },
    {
      text: 'The basin receives more rain than any other in the country',
      cites: [{ raw: '[4]', url: 'https://paywalled.example.com/rainfall-report', outcome: 'not_accessible', tier: 'unrated', signals: [], failStatus: 'paywalled', httpStatus: 200, detail: 'paywall_markers' }],
    },
    {
      text: 'Annual flooding costs about 12 million in damages',
      cites: [
        { raw: '[5]', url: 'https://stats.example.gov/floods', outcome: 'supports', tier: 1, category: 'government statistics', signals: govSignals,
          passages: ['Average annual flood damage in the Orlin basin is estimated at 12 million.'],
          quote: 'annual flood damage in the Orlin basin is estimated at 12 million' },
        { raw: '[6]', url: 'https://research.example.edu/flood-costs', outcome: 'contradicts', tier: 1, category: 'university', signals: unratedSignals,
          passages: ['Our revised estimate puts annual flood damage at 31 million once indirect losses are included.'],
          quote: 'annual flood damage at 31 million' },
      ],
    },
  ],
  ['topic'],
);

const workspace = {
  app: 'information-verifier' as const,
  schemaVersion: SCHEMA_VERSION,
  exportedAt: '2026-12-03T09:30:00.000Z',
  threads: [
    {
      id: 'thread-1',
      title: 'Lake and river claims (sample)',
      createdAt: '2026-12-03T09:00:00.000Z',
      updatedAt: '2026-12-03T09:20:00.000Z',
      reports: [reportA, reportB],
      chat: [
        { id: 'msg-1', role: 'user' as const, content: 'Which claim in the first report has the weakest evidence?', createdAt: '2026-12-03T09:10:00.000Z', refs: [] },
        {
          id: 'msg-2',
          role: 'assistant' as const,
          content: 'In the stored report, claim 3 rests only on a Tier 4 source (blog.example.com), so it is rated insufficient evidence. Claim 5 has no citation at all.',
          createdAt: '2026-12-03T09:10:05.000Z',
          refs: [
            { reportId: 'report-a', claimId: 'report-a-claim-3', citationId: 'report-a-c3' },
            { reportId: 'report-a', claimId: 'report-a-claim-5' },
          ],
        },
      ],
    },
    { id: 'thread-2', title: 'Untitled research', createdAt: '2026-12-03T09:25:00.000Z', updatedAt: '2026-12-03T09:25:00.000Z', reports: [], chat: [] },
  ],
};

const parsed = WorkspaceExportSchema.parse(workspace); // throws with details if anything is inconsistent
const out = join(dirname(fileURLToPath(import.meta.url)), 'workspace.sample.json');
writeFileSync(out, JSON.stringify(parsed, null, 2) + '\n');
console.log(`wrote ${out}`);
