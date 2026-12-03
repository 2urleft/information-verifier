// Gemini is the active provider for the MVP. The Anthropic adapter is retained but not wired in.
// Usage: GEMINI_API_KEY=... npx tsx pipeline/cli.ts path/to/answer.txt > report.json
// Needs network access and a Gemini API key; not exercised by the unit tests.
import { readFileSync } from 'node:fs';
import { PipelineError } from './errors';
import { geminiLlm } from './llm.gemini';
import { CitationRetriever } from './retrieve/citationRetriever';
import { runPipeline } from './run';

const file = process.argv[2];
if (!file) {
  console.error('usage: tsx pipeline/cli.ts <text-file>');
  process.exit(2);
}
try {
  const report = await runPipeline(readFileSync(file, 'utf8'), { llm: geminiLlm(), retriever: new CitationRetriever() });
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  if (e instanceof PipelineError) {
    console.error(JSON.stringify({ ok: false, error: { code: e.code, message: e.message } }));
    process.exit(1);
  }
  throw e;
}
