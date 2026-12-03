// Small T-06 smoke evaluation. T-09's cross-labelled 40-item set is the formal benchmark.
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { geminiLlm } from '../pipeline/llm.gemini';
import { evaluateStance, measureStanceMetrics, type StanceEvalRow } from '../pipeline/stance';

const CaseSchema = z.object({
  id: z.string().min(1),
  claim: z.string().min(1),
  expected: z.enum(['supports', 'partially_supports', 'contradicts', 'does_not_address']),
  passages: z.array(z.object({ id: z.string().min(1), text: z.string().min(1) })).min(1),
}).strict();
const CasesSchema = z.array(CaseSchema).min(1);

const cases = CasesSchema.parse(JSON.parse(readFileSync(new URL('./stance-smoke.json', import.meta.url), 'utf8')));
const llm = geminiLlm();
const rows: Array<StanceEvalRow & { id: string; quoteVerified: boolean }> = [];
for (const item of cases) {
  const result = await evaluateStance(item.claim, item.passages.map((passage, i) => ({ ...passage, start: i, origin: 'page' as const })), llm);
  rows.push({ id: item.id, expected: item.expected, actual: result.outcome, quoteVerified: result.quote?.verified ?? false });
}
const metrics = measureStanceMetrics(rows);
console.log(JSON.stringify({ benchmark: 'T-06 smoke set (synthetic; not the T-09 formal set)', metrics, results: rows }, null, 2));
if (metrics.falseSupportRate !== null && metrics.falseSupportRate > 0.05) process.exitCode = 1;
