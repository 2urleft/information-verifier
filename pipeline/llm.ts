// Thin Anthropic adapter for the LlmText contract. Not exercised by unit tests (needs a key and network).
// Anthropic's Messages API removes sampling parameters for API versions from 2026-10-21 onward.
// Keep extraction conservative through the prompt and Zod validation; do not send an unsupported temperature.
// Verify the configured model string against current docs.
import Anthropic from '@anthropic-ai/sdk';
import type { LlmText } from './extract';

export function anthropicLlm(opts: { model?: string; maxTokens?: number } = {}): LlmText {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  const model = opts.model ?? process.env.VERIFIER_MODEL ?? 'claude-sonnet-5';
  return async ({ system, user }) => {
    const msg = await client.messages.create({
      model,
      max_tokens: opts.maxTokens ?? 2000,
      system,
      messages: [{ role: 'user', content: user }],
    });
    return msg.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
  };
}
