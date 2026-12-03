// Active MVP provider for the LlmText contract. Not exercised by unit tests.
// Set GEMINI_API_KEY; VERIFIER_MODEL optionally overrides the stable default.
import { GoogleGenAI } from '@google/genai';
import type { LlmText } from './extract';

export function geminiLlm(opts: { model?: string } = {}): LlmText {
  const model = opts.model ?? process.env.VERIFIER_MODEL ?? 'gemini-3.8-flash';
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('Set GEMINI_API_KEY to use the Gemini provider');
  const ai = new GoogleGenAI({ apiKey });
  return async ({ system, user }) => {
    const res = await ai.models.generateContent({ model, contents: user, config: { systemInstruction: system, temperature: 0.1 } });
    return res.text ?? '';
  };
}
