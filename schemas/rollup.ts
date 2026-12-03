// Verdict roll-up and headline. Pure code; the LLM never writes either.
import {
  CLAIM_VERDICTS,
  REASON_CODES,
  type CitationOutcome,
  type ClaimVerdict,
  type ReasonCode,
  type Tier,
} from './constants';

export interface RollupCitation {
  outcome: CitationOutcome;
  /** tier of the cited source; null when there is no source record */
  tier: Tier | null;
}

export interface Rollup {
  verdict: ClaimVerdict;
  reasonCodes: ReasonCode[];
}

/**
 * Rules (from the team brief, plus one refinement):
 * - Support from a Tier 4 source does not count (it is reported as ONLY_LOW_TIER_SOURCES).
 *   'unrated' sources are NOT penalised: unrated means "not in our list", not "low".
 */
export function rollupVerdict(checkable: boolean, citations: RollupCitation[]): Rollup {
  if (!checkable) return { verdict: 'not_checkable', reasonCodes: [] };
  if (citations.length === 0) return { verdict: 'insufficient_evidence', reasonCodes: ['NO_CITATION'] };

  const supportive = citations.filter((c) => c.outcome === 'supports' || c.outcome === 'partially_supports');
  const effective = supportive.filter((c) => c.tier !== 4);
  const hasContradiction = citations.some((c) => c.outcome === 'contradicts');
  const effSupports = effective.some((c) => c.outcome === 'supports');
  const effPartial = effective.some((c) => c.outcome === 'partially_supports');

  if (hasContradiction && (effSupports || effPartial)) return { verdict: 'mixed', reasonCodes: [] };
  if (hasContradiction) return { verdict: 'contradicted', reasonCodes: [] };
  if (effSupports) return { verdict: 'supported', reasonCodes: [] };
  if (effPartial) return { verdict: 'mixed', reasonCodes: [] };

  const codes = new Set<ReasonCode>();
  if (supportive.length > 0) codes.add('ONLY_LOW_TIER_SOURCES');
  if (citations.some((c) => c.outcome === 'citation_not_found')) codes.add('CITATION_NOT_FOUND');
  if (citations.some((c) => c.outcome === 'not_accessible')) codes.add('SOURCE_NOT_ACCESSIBLE');
  if (citations.some((c) => c.outcome === 'does_not_address')) codes.add('SOURCE_DOES_NOT_ADDRESS');
  return { verdict: 'insufficient_evidence', reasonCodes: REASON_CODES.filter((c) => codes.has(c)) };
}

export type VerdictCounts = Record<ClaimVerdict, number>;

export function countVerdicts(verdicts: ClaimVerdict[]): VerdictCounts {
  const counts = Object.fromEntries(CLAIM_VERDICTS.map((v) => [v, 0])) as VerdictCounts;
  for (const v of verdicts) counts[v] += 1;
  return counts;
}

const VERDICT_WORDS: Record<ClaimVerdict, string> = {
  supported: 'supported',
  contradicted: 'contradicted',
  mixed: 'mixed',
  insufficient_evidence: 'insufficient evidence',
  not_checkable: 'not checkable',
};

/** "5 claims checked: 2 supported, 1 contradicted, 1 mixed, 1 insufficient evidence." */
export function buildHeadline(counts: VerdictCounts): string {
  const total = CLAIM_VERDICTS.reduce((n, v) => n + counts[v], 0);
  if (total === 0) return 'No claims found.';
  const parts = CLAIM_VERDICTS.filter((v) => counts[v] > 0).map((v) => `${counts[v]} ${VERDICT_WORDS[v]}`);
  return `${total} ${total === 1 ? 'claim' : 'claims'} checked: ${parts.join(', ')}.`;
}
