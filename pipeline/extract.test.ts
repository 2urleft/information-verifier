import { describe, expect, it } from 'vitest';
import { SAMPLE_A, SAMPLE_B } from '../schemas/fixtures/inputs';
import { extractClaims, type LlmText } from './extract';
import { PipelineError } from './errors';

const reply = (claims: Array<{ text: string; checkable?: boolean }>): string =>
  JSON.stringify({ claims: claims.map((c) => ({ checkable: true, ...c })) });

const fixed = (...replies: string[]): LlmText & { calls: number } => {
  const state = { calls: 0 };
  const fn: LlmText = async () => replies[Math.min(state.calls++, replies.length - 1)]!;
  return Object.defineProperty(fn, 'calls', { get: () => state.calls }) as LlmText & { calls: number };
};

const A_CLAIMS = [
  { text: 'Lake Veridian is the deepest lake in the Aldermark region, reaching 412 metres' },
  { text: 'Its water level has risen by about 8 centimetres per decade since 1960' },
  { text: 'Local tourism supports roughly 30,000 jobs' },
  { text: 'Many visitors consider it the most beautiful lake in the region', checkable: false },
  { text: 'Fishing quotas were abolished in 2015' },
];

describe('extractClaims', () => {
  it('sample A: verbatim spans, citation links by position, ordered ids', async () => {
    const r = await extractClaims(SAMPLE_A, fixed(reply(A_CLAIMS)));
    expect(r.attempts).toBe(1);
    expect(r.dropped).toEqual([]);
    expect(r.claims.map((c) => c.id)).toEqual(['claim-1', 'claim-2', 'claim-3', 'claim-4', 'claim-5']);
    expect(r.claims.map((c) => c.candidateIds)).toEqual([['c1'], ['c2'], ['c3'], [], []]);
    expect(r.claims.map((c) => c.checkable)).toEqual([true, true, true, false, true]);
    for (const c of r.claims) expect(SAMPLE_A.slice(c.span.start, c.span.end)).toBe(c.text);
  });

  it('sample B: [5][6] attach to the last claim', async () => {
    const claims = [
      { text: 'The Orlin River flows for 640 kilometres before reaching the sea' },
      { text: "The river's delta was fully drained in 1985" },
      { text: 'A 2019 survey found the trout population has doubled' },
      { text: 'The basin receives more rain than any other in the country' },
      { text: 'Annual flooding costs about 12 million in damages' },
    ];
    const r = await extractClaims(SAMPLE_B, fixed(reply(claims)));
    expect(r.claims.map((c) => c.candidateIds)).toEqual([['c1'], ['c2'], ['c3'], ['c4'], ['c5', 'c6']]);
  });

  it('drops spans that are not verbatim and records them', async () => {
    const r = await extractClaims(
      SAMPLE_A,
      fixed(reply([{ text: 'Lake Veridian is the deepest lake in Aldermark, 412 m deep' }, { text: 'Fishing quotas were abolished in 2015' }])),
    );
    expect(r.claims.map((c) => c.text)).toEqual(['Fishing quotas were abolished in 2015']);
    expect(r.dropped).toEqual(['Lake Veridian is the deepest lake in Aldermark, 412 m deep']);
  });

  it('tolerates whitespace differences but stores the real substring', async () => {
    const text = 'The tower is tall\nand narrow.';
    const r = await extractClaims(text, fixed(reply([{ text: 'The tower is tall and narrow' }])));
    expect(r.claims[0]!.text).toBe('The tower is tall\nand narrow');
  });

  it('retries on invalid JSON, then succeeds', async () => {
    const llm = fixed('Sure! Here are the claims:', reply([{ text: 'Fishing quotas were abolished in 2015' }]));
    const r = await extractClaims(SAMPLE_A, llm);
    expect(llm.calls).toBe(2);
    expect(r.attempts).toBe(2);
    expect(r.claims).toHaveLength(1);
  });

  it('retries when nothing is verbatim', async () => {
    const llm = fixed(reply([{ text: 'invented claim' }]), reply([{ text: 'Fishing quotas were abolished in 2015' }]));
    const r = await extractClaims(SAMPLE_A, llm);
    expect(r.attempts).toBe(2);
    expect(r.claims).toHaveLength(1);
  });

  it('fails with llm_invalid_output after max attempts', async () => {
    const llm = fixed('nope');
    await expect(extractClaims(SAMPLE_A, llm, { maxAttempts: 2 })).rejects.toMatchObject({ code: 'llm_invalid_output' });
    expect(llm.calls).toBe(2);
  });

  it('accepts an empty claim list', async () => {
    const r = await extractClaims('Hello there!', fixed(reply([])));
    expect(r.claims).toEqual([]);
  });

  it('rejects empty input and wraps LLM errors', async () => {
    await expect(extractClaims('   ', fixed(reply([])))).rejects.toBeInstanceOf(PipelineError);
    const boom: LlmText = async () => {
      throw new Error('503');
    };
    await expect(extractClaims('text', boom)).rejects.toMatchObject({ code: 'extraction_failed' });
  });

  it('the reference list is not sent to the model', async () => {
    let seen = '';
    const spy: LlmText = async ({ user }) => {
      seen = user;
      return reply([]);
    };
    await extractClaims(SAMPLE_A, spy);
    expect(seen).toContain('Lake Veridian');
    expect(seen).not.toContain('stats.example.gov');
  });

  it('fenced JSON is accepted', async () => {
    const r = await extractClaims(SAMPLE_A, fixed('```json\n' + reply([{ text: 'Fishing quotas were abolished in 2015' }]) + '\n```'));
    expect(r.claims).toHaveLength(1);
  });
});
