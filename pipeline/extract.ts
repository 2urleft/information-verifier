// T-04: claim extraction. The LLM returns verbatim spans; code locates them, drops anything that is not
// verbatim, and links citations by position (never by the model).
import { z } from 'zod';
import { PipelineError } from './errors';
import { linkCitations, parseCitations, type CitationCandidate } from './citations/parse';
import { EXTRACT_CLAIMS_SYSTEM, extractClaimsUser } from './prompts/extract-claims';

/** Minimal LLM contract: send system + user text, get raw text back. Wiring lives in llm.ts. */
export type LlmText = (req: { system: string; user: string }) => Promise<string>;

const LlmClaimsSchema = z.object({
  claims: z.array(z.object({ text: z.string().min(1), checkable: z.boolean() })),
});

export interface ExtractedClaim {
  id: string; // 'claim-1'...
  text: string; // verbatim substring of the original text
  span: { start: number; end: number };
  checkable: boolean;
  candidateIds: string[]; // citations linked by position
}

export interface ExtractionResult {
  claims: ExtractedClaim[];
  candidates: CitationCandidate[];
  /** spans the model returned that were not found verbatim (dropped) */
  dropped: string[];
  attempts: number;
}

function parseJsonLoose(raw: string): unknown {
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('no JSON object in model output');
  return JSON.parse(raw.slice(start, end + 1));
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Find `span` in `text` at or after `from`; tolerate whitespace differences. Returns the real substring bounds. */
function locate(text: string, span: string, from: number): { start: number; end: number } | null {
  const s = span.trim();
  if (!s) return null;
  const direct = text.indexOf(s, from);
  if (direct >= 0) return { start: direct, end: direct + s.length };
  const re = new RegExp(escapeRe(s).replace(/\s+/g, '\\s+'));
  const m = re.exec(text.slice(from));
  return m ? { start: from + m.index, end: from + m.index + m[0].length } : null;
}

export async function extractClaims(
  text: string,
  llm: LlmText,
  opts: { maxAttempts?: number } = {},
): Promise<ExtractionResult> {
  if (!text.trim()) throw new PipelineError('input_empty', 'No text to check.');
  const maxAttempts = opts.maxAttempts ?? 3;
  const { candidates, bodyText } = parseCitations(text);

  let feedback: string | undefined;
  let lastError = 'unknown';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let raw: string;
    try {
      raw = await llm({ system: EXTRACT_CLAIMS_SYSTEM, user: extractClaimsUser(bodyText, feedback) });
    } catch (e) {
      throw new PipelineError('extraction_failed', `LLM call failed: ${(e as Error).message}`);
    }

    let parsed: z.infer<typeof LlmClaimsSchema>;
    try {
      parsed = LlmClaimsSchema.parse(parseJsonLoose(raw));
    } catch (e) {
      lastError = (e as Error).message;
      feedback = 'Your last reply was not valid JSON in the required shape. Reply with JSON only.';
      continue;
    }

    const accepted: Array<{ start: number; end: number; checkable: boolean }> = [];
    const dropped: string[] = [];
    let cursor = 0;
    for (const c of parsed.claims) {
      let hit = locate(text, c.text, cursor) ?? locate(text, c.text, 0);
      if (hit && accepted.some((a) => hit!.start < a.end && hit!.end > a.start)) hit = null; // overlap or duplicate
      if (!hit) {
        dropped.push(c.text);
        continue;
      }
      accepted.push({ ...hit, checkable: c.checkable });
      cursor = Math.max(cursor, hit.end);
    }

    if (parsed.claims.length > 0 && accepted.length === 0 && attempt < maxAttempts) {
      lastError = 'no claim was a verbatim span of the input';
      feedback = `None of your claim texts were found verbatim in the input. Copy spans exactly, for example: ${JSON.stringify(
        text.slice(0, 60),
      )}`;
      continue;
    }

    accepted.sort((a, b) => a.start - b.start);
    const links = linkCitations(text, accepted, candidates);
    const claims: ExtractedClaim[] = accepted.map((a, i) => ({
      id: `claim-${i + 1}`,
      text: text.slice(a.start, a.end),
      span: { start: a.start, end: a.end },
      checkable: a.checkable,
      candidateIds: links[i] ?? [],
    }));
    return { claims, candidates, dropped, attempts: attempt };
  }
  throw new PipelineError('llm_invalid_output', `Claim extraction failed after ${maxAttempts} attempts: ${lastError}`);
}
