// Orchestration for Sync 1: extract -> retrieve -> assemble a schema-valid Report.
// STUBBED STAGES (listed in report.meta.stubbedStages so the UI can show a dev banner):
//   credibility (T-07): source = domain only, tier 'unrated', no signals
//   topic       (T-15): every claim is 'unclear'
import { randomUUID } from 'node:crypto';
import { LIMITS, ReportSchema, SCHEMA_VERSION, buildHeadline, countVerdicts, fetchStatusToOutcome, rollupVerdict } from '../schemas';
import type { Citation, Claim, Report } from '../schemas';
import { PipelineError } from './errors';
import { extractClaims, type LlmText } from './extract';
import type { CitationCandidate } from './citations/parse';
import type { Retriever, RetrievedDocument } from './retrieve/citationRetriever';
import { evaluateStance, type VerifiedStance } from './stance';

export const PIPELINE_VERSION = '0.1.0-t04-t05-t06';

export interface RunDeps {
  llm: LlmText;
  retriever: Retriever;
  now?: () => Date;
  newId?: () => string;
}

function buildCitation(id: string, cand: CitationCandidate, doc: RetrievedDocument, stance: VerifiedStance | null): Citation {
  const failed = doc.fetch.status !== 'ok';
  return {
    id,
    raw: cand.markers.length ? cand.markers.map((m) => `[${m}]`).join('') : (cand.url ?? cand.doi ?? ''),
    url: cand.url,
    doi: cand.doi,
    fetch: doc.fetch,
    source: doc.domain
      ? { domain: doc.domain, tier: 'unrated', tierStatus: 'none', ratedBy: null, category: null, topics: [], signals: [] }
      : null,
    passages: failed ? [] : doc.passages,
    outcome: failed ? fetchStatusToOutcome(doc.fetch.status as Exclude<typeof doc.fetch.status, 'ok'>) : (stance?.outcome ?? 'does_not_address'),
    quote: failed ? null : (stance?.quote ?? null),
  };
}

export async function runPipeline(text: string, deps: RunDeps): Promise<Report> {
  if (text.length > LIMITS.maxInputChars) throw new PipelineError('input_too_long', `Input is longer than ${LIMITS.maxInputChars} characters.`);
  const newId = deps.newId ?? randomUUID;
  const extraction = await extractClaims(text, deps.llm);

  // Retrieve each distinct candidate once (only for checkable claims).
  const needed = new Set(extraction.claims.filter((c) => c.checkable).flatMap((c) => c.candidateIds.slice(0, LIMITS.maxCitationsPerClaim)));
  const docs = new Map<string, RetrievedDocument>();
  await Promise.all(
    extraction.candidates
      .filter((c) => needed.has(c.id))
      .map(async (c) => {
        docs.set(c.id, await deps.retriever.retrieve({ url: c.url, doi: c.doi }));
      }),
  );

  // Classify each claim/citation pair independently. A small concurrency cap avoids
  // flooding the provider when one answer contains the maximum number of citations.
  const stanceTargets = extraction.claims.slice(0, LIMITS.maxClaims).flatMap((claim) =>
    claim.checkable
      ? claim.candidateIds.slice(0, LIMITS.maxCitationsPerClaim).map((candidateId) => ({ claim, candidateId }))
      : [],
  ).filter(({ candidateId }) => docs.get(candidateId)?.fetch.status === 'ok');
  const stances = new Map<string, VerifiedStance>();
  await mapWithConcurrency(stanceTargets, 4, async ({ claim, candidateId }) => {
    const doc = docs.get(candidateId)!;
    const stance = await evaluateStance(claim.text, doc.passages, deps.llm);
    stances.set(`${claim.id}:${candidateId}`, stance);
  });

  const claims: Claim[] = extraction.claims.slice(0, LIMITS.maxClaims).map((ec) => {
    const citations = ec.checkable
      ? ec.candidateIds.slice(0, LIMITS.maxCitationsPerClaim).map((cid) => {
          const cand = extraction.candidates.find((x) => x.id === cid)!;
          return buildCitation(`${ec.id}-${cid}`, cand, docs.get(cid)!, stances.get(`${ec.id}:${cid}`) ?? null);
        })
      : [];
    const roll = rollupVerdict(ec.checkable, citations.map((c) => ({ outcome: c.outcome, tier: c.source?.tier ?? null })));
    return {
      id: ec.id,
      text: ec.text,
      span: ec.span,
      checkable: ec.checkable,
      topic: 'unclear',
      topicOverride: null,
      citations,
      verdict: roll.verdict,
      reasonCodes: roll.reasonCodes,
    };
  });

  const counts = countVerdicts(claims.map((c) => c.verdict));
  return ReportSchema.parse({
    id: `report-${newId()}`,
    inputText: text,
    createdAt: (deps.now?.() ?? new Date()).toISOString(),
    mode: 'citation',
    claims,
    headline: { counts, text: buildHeadline(counts) },
    meta: { schemaVersion: SCHEMA_VERSION, pipelineVersion: PIPELINE_VERSION, stubbedStages: ['credibility', 'topic'] },
  });
}


async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]!);
    }
  }));
  return results;
}
