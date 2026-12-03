// T-01 — the contract. Every boundary (pipeline <-> API <-> UI <-> storage) validates against these.
// The schemas enforce the hard gates that can be checked structurally:
//   - a stored quote appears verbatim in the passage it points to
//   - a claim's text is a verbatim span of the input text
//   - a claim's verdict equals the code roll-up of its citation outcomes
//   - the headline is built from counts
import { z } from 'zod';
import {
  CITATION_OUTCOMES,
  CLAIM_VERDICTS,
  FETCH_STATUSES,
  LIMITS,
  PIPELINE_ERROR_CODES,
  REASON_CODES,
  SCHEMA_VERSION,
  SIGNAL_IDS,
  TOPICS,
  fetchStatusToOutcome,
} from './constants';
import { buildHeadline, countVerdicts, rollupVerdict } from './rollup';

export * from './constants';
export * from './rollup';

const issue = (ctx: z.RefinementCtx, message: string, path: (string | number)[] = []) =>
  ctx.addIssue({ code: 'custom', message, path });

const IsoDate = z.string().datetime();

export const TierSchema = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal('unrated')]);
export const TopicSchema = z.enum(TOPICS);

export const SignalSchema = z.object({
  id: z.enum(SIGNAL_IDS),
  params: z.record(z.union([z.string(), z.number(), z.boolean()])),
  /** rendered from a code template (T-07). Never written by the LLM. */
  text: z.string().min(1),
});

export const SourceSchema = z.object({
  domain: z.string().min(1),
  tier: TierSchema,
  tierStatus: z.enum(['approved', 'proposed', 'none']), // 'none' for unrated
  ratedBy: z.string().nullable(),
  category: z.string().nullable(),
  topics: z.array(TopicSchema),
  signals: z.array(SignalSchema),
});

export const PassageSchema = z.object({
  id: z.string().min(1), // unique within one citation, e.g. 'p3'
  text: z.string().min(1),
  start: z.number().int().nonnegative(), // char offset in the extracted document text
  origin: z.enum(['page', 'crossref_abstract']),
});

export const FetchInfoSchema = z.object({
  status: z.enum(FETCH_STATUSES),
  httpStatus: z.number().int().nullable(),
  finalUrl: z.string().nullable(),
  detail: z.string().nullable(), // short machine-readable note, e.g. 'dns_not_found'
});

/** Only verified quotes are ever stored; unverified ones are dropped by code before this point. */
export const QuoteSchema = z.object({
  text: z.string().min(1),
  passageId: z.string().min(1),
  verified: z.literal(true),
});

const QUOTE_OUTCOMES = new Set<string>(['supports', 'partially_supports', 'contradicts']);

export const CitationSchema = z
  .object({
    id: z.string().min(1), // unique within a report
    raw: z.string(), // as it appeared in the text: '[1]', a URL, a DOI
    url: z.string().nullable(),
    doi: z.string().nullable(),
    fetch: FetchInfoSchema,
    source: SourceSchema.nullable(),
    passages: z.array(PassageSchema),
    outcome: z.enum(CITATION_OUTCOMES),
    quote: QuoteSchema.nullable(),
  })
  .superRefine((c, ctx) => {
    const ok = c.fetch.status === 'ok';
    if (ok !== c.passages.length > 0) issue(ctx, "fetch.status 'ok' must coincide with having passages", ['fetch', 'status']);
    if (!ok) {
      if (c.outcome !== fetchStatusToOutcome(c.fetch.status as Exclude<typeof c.fetch.status, 'ok'>)) {
        issue(ctx, 'outcome does not match the failed fetch status', ['outcome']);
      }
    } else if (c.outcome === 'not_accessible' || c.outcome === 'citation_not_found') {
      issue(ctx, 'outcome says the source was not retrieved but fetch.status is ok', ['outcome']);
    }
    const needsQuote = QUOTE_OUTCOMES.has(c.outcome);
    if (needsQuote && !c.quote) issue(ctx, 'this outcome requires a verified quote', ['quote']);
    if (!needsQuote && c.quote) issue(ctx, 'this outcome must not carry a quote', ['quote']);
    if (c.quote) {
      const q = c.quote;
      const p = c.passages.find((x) => x.id === q.passageId);
      if (!p || !p.text.includes(q.text)) issue(ctx, 'quote must appear verbatim in the passage it cites', ['quote']);
    }
    const ids = c.passages.map((p) => p.id);
    if (new Set(ids).size !== ids.length) issue(ctx, 'passage ids must be unique within a citation', ['passages']);
  });

export const ClaimSchema = z
  .object({
    id: z.string().min(1),
    text: z.string().min(1), // verbatim span of Report.inputText
    span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().positive() }),
    checkable: z.boolean(),
    topic: TopicSchema,
    topicOverride: TopicSchema.nullable(),
    citations: z.array(CitationSchema),
    verdict: z.enum(CLAIM_VERDICTS),
    reasonCodes: z.array(z.enum(REASON_CODES)),
  })
  .superRefine((c, ctx) => {
    const r = rollupVerdict(
      c.checkable,
      c.citations.map((x) => ({ outcome: x.outcome, tier: x.source?.tier ?? null })),
    );
    if (c.verdict !== r.verdict) issue(ctx, `verdict must equal the code roll-up (${r.verdict})`, ['verdict']);
    if (JSON.stringify(c.reasonCodes) !== JSON.stringify(r.reasonCodes)) {
      issue(ctx, `reasonCodes must equal the code roll-up (${r.reasonCodes.join(', ') || 'none'})`, ['reasonCodes']);
    }
  });

export const HeadlineSchema = z.object({
  counts: z.object({
    supported: z.number().int().nonnegative(),
    contradicted: z.number().int().nonnegative(),
    mixed: z.number().int().nonnegative(),
    insufficient_evidence: z.number().int().nonnegative(),
    not_checkable: z.number().int().nonnegative(),
  }),
  text: z.string(),
});

export const ReportSchema = z
  .object({
    id: z.string().min(1),
    inputText: z.string(),
    createdAt: IsoDate,
    mode: z.enum(['citation']), // 'search' is added after the 2-day MVP
    claims: z.array(ClaimSchema),
    headline: HeadlineSchema,
    meta: z.object({
      schemaVersion: z.literal(SCHEMA_VERSION),
      pipelineVersion: z.string(),
      /** pipeline stages that are stubbed in this build, e.g. ['stance']. UI shows a dev banner when non-empty. */
      stubbedStages: z.array(z.string()),
    }),
  })
  .superRefine((r, ctx) => {
    const claimIds = new Set<string>();
    const citationIds = new Set<string>();
    r.claims.forEach((c, i) => {
      if (claimIds.has(c.id)) issue(ctx, `duplicate claim id ${c.id}`, ['claims', i, 'id']);
      claimIds.add(c.id);
      if (r.inputText.slice(c.span.start, c.span.end) !== c.text) {
        issue(ctx, 'claim text must be a verbatim span of inputText', ['claims', i, 'text']);
      }
      c.citations.forEach((cit, j) => {
        if (citationIds.has(cit.id)) issue(ctx, `duplicate citation id ${cit.id}`, ['claims', i, 'citations', j, 'id']);
        citationIds.add(cit.id);
      });
    });
    const counts = countVerdicts(r.claims.map((c) => c.verdict));
    if (JSON.stringify(counts) !== JSON.stringify(r.headline.counts)) issue(ctx, 'headline.counts must match the claims', ['headline', 'counts']);
    if (r.headline.text !== buildHeadline(counts)) issue(ctx, 'headline.text must be built by buildHeadline()', ['headline', 'text']);
  });

export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  createdAt: IsoDate,
  /** stored-report items the answer is based on; assistant messages should always have at least one */
  refs: z.array(z.object({ reportId: z.string(), claimId: z.string().optional(), citationId: z.string().optional() })),
});

export const ThreadSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  createdAt: IsoDate,
  updatedAt: IsoDate,
  reports: z.array(ReportSchema),
  chat: z.array(ChatMessageSchema),
});

/** The JSON export/import file (T-08). */
export const WorkspaceExportSchema = z.object({
  app: z.literal('information-verifier'),
  schemaVersion: z.literal(SCHEMA_VERSION),
  exportedAt: IsoDate,
  threads: z.array(ThreadSchema),
});

/** One row of /data/tiers. */
export const TierEntrySchema = z.object({
  domain: z.string().min(1),
  tier: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  category: z.string(),
  topics: z.array(TopicSchema),
  rubricScore: z.number().int().min(0).max(14),
  status: z.enum(['approved', 'proposed']),
  ratedBy: z.string(),
  notes: z.string(),
  version: z.number().int().positive(),
});

/** UI <-> API contract (T-12 adds streaming events on top). */
export const CheckRequestSchema = z.object({ text: z.string().min(1).max(LIMITS.maxInputChars) });
export const PipelineErrorSchema = z.object({ code: z.enum(PIPELINE_ERROR_CODES), message: z.string() });
export const CheckResponseSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), report: ReportSchema }),
  z.object({ ok: z.literal(false), error: PipelineErrorSchema }),
]);

export type Signal = z.infer<typeof SignalSchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Passage = z.infer<typeof PassageSchema>;
export type FetchInfo = z.infer<typeof FetchInfoSchema>;
export type Citation = z.infer<typeof CitationSchema>;
export type Claim = z.infer<typeof ClaimSchema>;
export type Report = z.infer<typeof ReportSchema>;
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type Thread = z.infer<typeof ThreadSchema>;
export type WorkspaceExport = z.infer<typeof WorkspaceExportSchema>;
export type TierEntry = z.infer<typeof TierEntrySchema>;
export type CheckRequest = z.infer<typeof CheckRequestSchema>;
export type CheckResponse = z.infer<typeof CheckResponseSchema>;
