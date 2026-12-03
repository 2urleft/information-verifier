// Gemini adapter for the LlmText contract (alternative to llm.ts). Not exercised by unit tests.
// Set GEMINI_API_KEY and VERIFIER_MODEL (a current Gemini model id from the docs; ids change often).
import { GoogleGenAI } from '@google/genai';
import type { LlmText } from './extract';

export function geminiLlm(opts: { model?: string } = {}): LlmText {
  const model = opts.model ?? process.env.VERIFIER_MODEL;
  if (!model) throw new Error('Set VERIFIER_MODEL to a Gemini model id');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  return async ({ system, user }) => {
    const res = await ai.models.generateContent({ model, contents: user, config: { systemInstruction: system } });
    return res.text ?? '';
  };
}
