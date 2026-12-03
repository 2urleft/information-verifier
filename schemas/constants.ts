// T-01 — frozen vocabularies. Shared by Track P and Track U. Change only via PR approved by both.

export const SCHEMA_VERSION = 1 as const;

export const TOPICS = [
  'health_medicine',
  'life_sciences',
  'physical_sciences',
  'earth_environment',
  'engineering_technology',
  'computing_software',
  'mathematics_statistics',
  'economics_business',
  'law_policy',
  'history_society',
  'arts_humanities',
  'current_events',
  'unclear',
] as const;
export type Topic = (typeof TOPICS)[number];

export const TOPIC_LABELS: Record<Topic, string> = {
  health_medicine: 'Health and medicine',
  life_sciences: 'Life sciences',
  physical_sciences: 'Physical sciences',
  earth_environment: 'Earth and environment',
  engineering_technology: 'Engineering and technology',
  computing_software: 'Computing and software',
  mathematics_statistics: 'Mathematics and statistics',
  economics_business: 'Economics and business',
  law_policy: 'Law and policy',
  history_society: 'History and society',
  arts_humanities: 'Arts and humanities',
  current_events: 'Current events',
  unclear: 'Unclear',
};

/** Per-citation outcome. */
export const CITATION_OUTCOMES = [
  'supports',
  'partially_supports',
  'contradicts',
  'does_not_address',
  'not_accessible',
  'citation_not_found',
] as const;
export type CitationOutcome = (typeof CITATION_OUTCOMES)[number];

/** Per-claim verdict, computed by code (see rollup.ts). */
export const CLAIM_VERDICTS = [
  'supported',
  'contradicted',
  'mixed',
  'insufficient_evidence',
  'not_checkable',
] as const;
export type ClaimVerdict = (typeof CLAIM_VERDICTS)[number];

/** Reasons attached to an insufficient_evidence verdict. Order here is the display order. */
export const REASON_CODES = [
  'NO_CITATION',
  'CITATION_NOT_FOUND',
  'SOURCE_NOT_ACCESSIBLE',
  'SOURCE_DOES_NOT_ADDRESS',
  'ONLY_LOW_TIER_SOURCES',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** What happened when we tried to retrieve a cited source. 'ok' <=> we have passages to read. */
export const FETCH_STATUSES = [
  'ok',
  'not_found', // 404/410, DNS failure, DOI not registered
  'blocked', // 401/403/451, bot wall, SSRF guard
  'paywalled',
  'timeout',
  'unsupported_content', // PDF, non-text, or too little text extracted
  'network_error', // 5xx, 429, connection errors
  'no_locator', // reference had no URL or DOI, so it cannot be checked in citation mode
] as const;
export type FetchStatus = (typeof FETCH_STATUSES)[number];

/** Non-ok fetch statuses map to an outcome. 'not_found' is the only one that means the citation may be fabricated. */
export function fetchStatusToOutcome(status: Exclude<FetchStatus, 'ok'>): CitationOutcome {
  return status === 'not_found' ? 'citation_not_found' : 'not_accessible';
}

/** Credibility signals (T-07 owns the templates; ids are frozen here). */
export const SIGNAL_IDS = [
  'domain_gov',
  'domain_edu',
  'domain_int',
  'doi_registered',
  'doi_not_found',
  'retraction_notice',
  'correction_notice',
  'author_byline',
  'author_none',
  'date_known',
  'date_unknown',
  'https',
  'publisher_tier',
  'publisher_unrated',
] as const;
export type SignalId = (typeof SIGNAL_IDS)[number];

export type Tier = 1 | 2 | 3 | 4 | 'unrated';

export const LIMITS = {
  maxInputChars: 20_000,
  maxClaims: 5,
  maxCitationsPerClaim: 4,
} as const;

export const PIPELINE_ERROR_CODES = [
  'input_empty',
  'input_too_long',
  'extraction_failed',
  'llm_invalid_output',
  'internal_error',
] as const;
export type PipelineErrorCode = (typeof PIPELINE_ERROR_CODES)[number];
