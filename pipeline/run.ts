// Orchestration for Sync 1: extract -> retrieve -> assemble a schema-valid Report.
// STUBBED STAGES (listed in report.meta.stubbedStages so the UI can show a dev banner):
//   stance      (T-06): readable sources get outcome 'does_not_address' as a placeholder
//   credibility (T-07): source = domain only, tier 'unrated', no signals
//   topic       (T-15): every claim is 'unclear'
import { randomUUID } from 'node:crypto';
import { LIMITS, ReportSchema, SCHEMA_VERSION, buildHeadline, countVerdicts, fetchStatusToOutcome, rollupVerdict } from '../schemas';
import type { Citation, Claim, Report } from '../schemas';
import { PipelineError } from './errors';
import { extractClaims, type LlmText } from './extract';
import type { CitationCandidate } from './citations/parse';
import type { Retriever, RetrievedDocument } from './retrieve/citationRetriever';

export const PIPELINE_VERSION = '0.1.0-t04-t05';

export interface RunDeps {
  llm: LlmText;
  retriever: Retriever;
  now?: () => Date;
  newId?: () => string;
}

function buildCitation(id: string, cand: CitationCandidate, doc: RetrievedDocument): Citation {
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
    outcome: failed ? fetchStatusToOutcome(doc.fetch.status as Exclude<typeof doc.fetch.status, 'ok'>) : 'does_not_address', // stance stub
    quote: null,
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

  const claims: Claim[] = extraction.claims.slice(0, LIMITS.maxClaims).map((ec) => {
    const citations = ec.checkable
      ? ec.candidateIds.slice(0, LIMITS.maxCitationsPerClaim).map((cid) => {
          const cand = extraction.candidates.find((x) => x.id === cid)!;
          return buildCitation(`${ec.id}-${cid}`, cand, docs.get(cid)!);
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
    meta: { schemaVersion: SCHEMA_VERSION, pipelineVersion: PIPELINE_VERSION, stubbedStages: ['stance', 'credibility', 'topic'] },
  });
}
