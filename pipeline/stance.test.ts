import { describe, expect, it } from 'vitest';
import { PipelineError } from './errors';
import type { LlmText } from './extract';
import { evaluateStance, measureStanceMetrics, selectStancePassages } from './stance';
import type { Passage } from '../schemas';

const passages: Passage[] = [
  { id: 'p1', text: 'The recorded mean waiting time fell to nine minutes during the clinic pilot.', start: 0, origin: 'page' },
  { id: 'p2', text: 'The pilot included three neighbourhood clinics.', start: 80, origin: 'page' },
];

const model = (result: unknown): LlmText => async () => JSON.stringify(result);

describe('evaluateStance', () => {
  it('stores a verbatim quote for a supported claim', async () => {
    const result = await evaluateStance(
      'The clinic pilot reduced average waiting times to nine minutes.',
      passages,
      model({ outcome: 'supports', quote: { passageId: 'p1', text: 'fell to nine minutes during the clinic pilot' } }),
    );
    expect(result).toMatchObject({
      outcome: 'supports',
      quote: { passageId: 'p1', text: 'fell to nine minutes during the clinic pilot', verified: true },
      quoteDropped: false,
      attempts: 1,
    });
  });

  it('drops a quote that is not an exact substring and removes the supportive stance', async () => {
    const result = await evaluateStance(
      'The clinic pilot reduced average waiting times to nine minutes.',
      passages,
      model({ outcome: 'supports', quote: { passageId: 'p1', text: 'waiting time fell to 9 minutes' } }),
    );
    expect(result).toMatchObject({
      outcome: 'does_not_address', quote: null, quoteDropped: true, dropReason: 'quote_not_verbatim',
    });
  });

  it('drops a quote that refers to a passage the model was not given', async () => {
    const result = await evaluateStance(
      'The clinic pilot included three clinics.',
      passages,
      model({ outcome: 'contradicts', quote: { passageId: 'p99', text: 'The pilot included three clinics.' } }),
    );
    expect(result).toMatchObject({ outcome: 'does_not_address', quote: null, quoteDropped: true, dropReason: 'passage_not_supplied' });
  });

  it('does not store a quote for does_not_address', async () => {
    const result = await evaluateStance('A claim unrelated to the passages.', passages, model({ outcome: 'does_not_address', quote: null }));
    expect(result).toMatchObject({ outcome: 'does_not_address', quote: null, quoteDropped: false });
  });

  it('retries malformed JSON and accepts a valid response within three attempts', async () => {
    let calls = 0;
    const llm: LlmText = async () => {
      calls++;
      return calls < 3 ? 'not json' : JSON.stringify({ outcome: 'does_not_address', quote: null });
    };
    const result = await evaluateStance('A claim.', passages, llm);
    expect(calls).toBe(3);
    expect(result.attempts).toBe(3);
  });

  it('fails closed after at most two retries', async () => {
    let calls = 0;
    const llm: LlmText = async () => {
      calls++;
      return '{"outcome":"supports"}';
    };
    await expect(evaluateStance('A claim.', passages, llm)).rejects.toBeInstanceOf(PipelineError);
    expect(calls).toBe(3);
  });

  it('rejects model-provided extra fields after the retry budget', async () => {
    const llm = model({ outcome: 'does_not_address', quote: null, explanation: 'trust me' });
    await expect(evaluateStance('A claim.', passages, llm)).rejects.toBeInstanceOf(PipelineError);
  });

  it('bounds prompt passages and prioritizes lexical overlap', () => {
    const many: Passage[] = Array.from({ length: 40 }, (_, i) => ({
      id: `p${i + 1}`,
      text: i === 39 ? 'The clinic pilot reduced the waiting time to nine minutes.' : `Unrelated background paragraph ${i}.`,
      start: i * 100,
      origin: 'page',
    }));
    const selected = selectStancePassages('The clinic pilot reduced waiting times to nine minutes.', many);
    expect(selected).toHaveLength(24);
    expect(selected[0]!.id).toBe('p40');
  });
});

describe('measureStanceMetrics', () => {
  it('measures false support over gold contradicted and does-not-address cases', () => {
    const metrics = measureStanceMetrics([
      { expected: 'supports', actual: 'supports' },
      { expected: 'contradicts', actual: 'supports' },
      { expected: 'does_not_address', actual: 'does_not_address' },
      { expected: 'partially_supports', actual: 'partially_supports' },
    ]);
    expect(metrics).toEqual({ total: 4, accuracy: 0.75, falseSupportCount: 1, unsupportedCaseCount: 2, falseSupportRate: 0.5 });
  });

  it('returns null rates when a metric has no denominator', () => {
    expect(measureStanceMetrics([])).toMatchObject({ total: 0, accuracy: null, falseSupportRate: null });
    expect(measureStanceMetrics([{ expected: 'supports', actual: 'supports' }])).toMatchObject({ unsupportedCaseCount: 0, falseSupportRate: null });
  });
});
