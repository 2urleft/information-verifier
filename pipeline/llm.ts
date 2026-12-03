// Thin Anthropic adapter for the LlmText contract. Not exercised by unit tests (needs a key and network).
// The installed SDK's types do not accept `temperature`, so none is set; consistency comes from the strict
// prompt plus code validation. Verify the model string against current docs.
import Anthropic from '@anthropic-ai/sdk';
import type { LlmText } from './extract';

export function anthropicLlm(opts: { model?: string; maxTokens?: number } = {}): LlmText {
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY
  const model = opts.model ?? process.env.VERIFIER_MODEL ?? 'claude-sonnet-5-5';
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
