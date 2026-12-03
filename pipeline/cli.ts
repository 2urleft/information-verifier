// Provider: Anthropic by default; VERIFIER_PROVIDER=gemini uses GEMINI_API_KEY + VERIFIER_MODEL.
// Usage: ANTHROPIC_API_KEY=... npx tsx pipeline/cli.ts path/to/answer.txt > report.json
// Needs network access and an API key; not exercised by the unit tests.
import { readFileSync } from 'node:fs';
import { PipelineError } from './errors';
import { anthropicLlm } from './llm';
import { geminiLlm } from './llm.gemini';
import { CitationRetriever } from './retrieve/citationRetriever';
import { runPipeline } from './run';

const file = process.argv[2];
if (!file) {
  console.error('usage: tsx pipeline/cli.ts <text-file>');
  process.exit(2);
}
try {
  const report = await runPipeline(readFileSync(file, 'utf8'), { llm: process.env.VERIFIER_PROVIDER === 'gemini' ? geminiLlm() : anthropicLlm(), retriever: new CitationRetriever() });
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  if (e instanceof PipelineError) {
    console.error(JSON.stringify({ ok: false, error: { code: e.code, message: e.message } }));
    process.exit(1);
  }
  throw e;
}
