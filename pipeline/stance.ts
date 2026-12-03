// T-06: model-proposed stance, code-verified quote, and evaluation metrics.
import { z } from 'zod';
import type { Citation, CitationOutcome, Passage } from '../schemas';
import { PipelineError } from './errors';
import type { LlmText } from './extract';
import { EVALUATE_STANCE_SYSTEM, evaluateStanceUser } from './prompts/evaluate-stance';

const MAX_PROMPT_PASSAGES = 24;
const STOP_WORDS = new Set([
  'about', 'after', 'again', 'also', 'among', 'because', 'been', 'being', 'between', 'could', 'does',
  'each', 'from', 'have', 'into', 'more', 'most', 'other', 'over', 'same', 'some', 'such', 'than',
  'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'under',
  'using', 'very', 'were', 'what', 'when', 'where', 'which', 'while', 'with', 'would', 'your',
  'and', 'are', 'for', 'the', 'was', 'who', 'will', 'you', 'has', 'had', 'its', 'his', 'her',
  'is', 'in', 'on', 'of', 'by', 'as', 'it', 'at', 'be', 'an', 'or', 'if', 'but', 'can', 'may',
]);

export type StanceOutcome = Extract<CitationOutcome, 'supports' | 'partially_supports' | 'contradicts' | 'does_not_address'>;

const ModelStanceSchema = z.object({
  outcome: z.enum(['supports', 'partially_supports', 'contradicts', 'does_not_address']),
  quote: z.object({ passageId: z.string().min(1), text: z.string().min(1) }).nullable(),
}).strict().superRefine((value, ctx) => {
  if (value.outcome === 'does_not_address' && value.quote !== null) {
    ctx.addIssue({ code: 'custom', message: 'does_not_address must have a null quote', path: ['quote'] });
  }
  if (value.outcome !== 'does_not_address' && value.quote === null) {
    ctx.addIssue({ code: 'custom', message: 'A stance with evidential support or contradiction requires a quote', path: ['quote'] });
  }
});

export interface VerifiedStance {
  outcome: StanceOutcome;
  quote: NonNullable<Citation['quote']> | null;
  quoteDropped: boolean;
  dropReason: 'passage_not_supplied' | 'quote_not_verbatim' | null;
  attempts: number;
}

export interface StanceEvaluationOptions {
  maxAttempts?: number;
}

function terms(value: string): Set<string> {
  return new Set((value.toLowerCase().match(/[a-z0-9][a-z0-9'-]{1,}/g) ?? [])
    .filter((word) => !STOP_WORDS.has(word)));
}

/** Rank passages deterministically to keep prompts bounded; ties retain source order. */
export function selectStancePassages(claim: string, passages: Passage[]): Passage[] {
  if (passages.length <= MAX_PROMPT_PASSAGES) return passages;
  const queryTerms = terms(claim);
  const ranked = passages.map((passage, index) => {
    let score = 0;
    for (const word of terms(passage.text)) if (queryTerms.has(word)) score++;
    return { passage, index, score };
  });
  ranked.sort((a, b) => b.score - a.score || a.index - b.index);
  return ranked.slice(0, MAX_PROMPT_PASSAGES).map((item) => item.passage);
}

function parseJson(raw: string): unknown {
  return JSON.parse(raw);
}

export async function evaluateStance(
  claim: string,
  passages: Passage[],
  llm: LlmText,
  opts: StanceEvaluationOptions = {},
): Promise<VerifiedStance> {
  if (passages.length === 0) throw new PipelineError('internal_error', 'Stance evaluation requires at least one retrieved passage.');
  const maxAttempts = Math.min(opts.maxAttempts ?? 3, 3);
  if (maxAttempts < 1) throw new Error('maxAttempts must be at least 1.');
  const supplied = selectStancePassages(claim, passages);
  let feedback: string | undefined;
  let lastError = 'unknown model output';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let raw: string;
    try {
      raw = await llm({ system: EVALUATE_STANCE_SYSTEM, user: evaluateStanceUser(claim, supplied, feedback) });
    } catch (error) {
      throw new PipelineError('internal_error', `Stance model call failed: ${(error as Error).message}`);
    }

    const parsed = (() => {
      try {
        return ModelStanceSchema.safeParse(parseJson(raw));
      } catch (error) {
        lastError = (error as Error).message;
        return null;
      }
    })();
    if (parsed?.success) {
      const modelResult = parsed.data;
      if (modelResult.outcome === 'does_not_address') {
        return { outcome: 'does_not_address', quote: null, quoteDropped: false, dropReason: null, attempts: attempt };
      }
      const quote = modelResult.quote!;
      const passage = supplied.find((candidate) => candidate.id === quote.passageId);
      if (!passage) {
        return { outcome: 'does_not_address', quote: null, quoteDropped: true, dropReason: 'passage_not_supplied', attempts: attempt };
      }
      if (!passage.text.includes(quote.text)) {
        return { outcome: 'does_not_address', quote: null, quoteDropped: true, dropReason: 'quote_not_verbatim', attempts: attempt };
      }
      return {
        outcome: modelResult.outcome,
        quote: { text: quote.text, passageId: quote.passageId, verified: true },
        quoteDropped: false,
        dropReason: null,
        attempts: attempt,
      };
    }

    if (parsed && !parsed.success) lastError = parsed.error.issues.map((issue) => issue.message).join('; ');
    feedback = `Your previous JSON was invalid: ${lastError}. Return only the exact required JSON shape. A quote must be null for does_not_address and must be an exact excerpt with a supplied passageId for every other outcome.`;
  }

  throw new PipelineError('llm_invalid_output', `Stance evaluation failed after ${maxAttempts} attempts: ${lastError}`);
}

export interface StanceEvalRow {
  expected: StanceOutcome;
  actual: StanceOutcome;
}

export interface StanceMetrics {
  total: number;
  accuracy: number | null;
  falseSupportCount: number;
  unsupportedCaseCount: number;
  falseSupportRate: number | null;
}

/** Conservative false-support rate: supportive predictions on gold contradicted/does_not_address cases. */
export function measureStanceMetrics(rows: StanceEvalRow[]): StanceMetrics {
  const unsupported = rows.filter((row) => row.expected === 'contradicts' || row.expected === 'does_not_address');
  const falseSupportCount = unsupported.filter((row) => row.actual === 'supports' || row.actual === 'partially_supports').length;
  const correct = rows.filter((row) => row.expected === row.actual).length;
  return {
    total: rows.length,
    accuracy: rows.length ? correct / rows.length : null,
    falseSupportCount,
    unsupportedCaseCount: unsupported.length,
    falseSupportRate: unsupported.length ? falseSupportCount / unsupported.length : null,
  };
}
