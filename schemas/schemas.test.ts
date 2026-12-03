import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { ReportSchema, WorkspaceExportSchema, CheckResponseSchema, type Report } from './index';

const load = () => JSON.parse(readFileSync(new URL('./fixtures/workspace.sample.json', import.meta.url), 'utf8'));
const report = (): Report => structuredClone(load().threads[0].reports[0]);

describe('fixtures', () => {
  it('workspace.sample.json validates', () => {
    expect(() => WorkspaceExportSchema.parse(load())).not.toThrow();
  });
  it('a CheckResponse wrapping a report validates', () => {
    expect(CheckResponseSchema.safeParse({ ok: true, report: report() }).success).toBe(true);
    expect(CheckResponseSchema.safeParse({ ok: false, error: { code: 'input_empty', message: 'No text.' } }).success).toBe(true);
  });
});

describe('hard gates enforced by the schema', () => {
  it('rejects a quote that is not verbatim in its passage', () => {
    const r = report();
    r.claims[0]!.citations[0]!.quote!.text = 'maximum depth of 999 metres';
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it('rejects an unverified quote', () => {
    const r = report() as any;
    r.claims[0].citations[0].quote.verified = false;
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it('rejects a claim text that is not a verbatim span of the input', () => {
    const r = report();
    r.claims[0]!.text = r.claims[0]!.text.replace('412', '413');
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it('rejects a verdict that disagrees with the roll-up', () => {
    const r = report();
    r.claims[0]!.verdict = 'contradicted';
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it('rejects a handwritten headline', () => {
    const r = report();
    r.headline.text = 'Looks mostly fine!';
    expect(ReportSchema.safeParse(r).success).toBe(false);
  });
  it('rejects ok status without passages and failed status with the wrong outcome', () => {
    const r = report();
    r.claims[0]!.citations[0]!.passages = [];
    expect(ReportSchema.safeParse(r).success).toBe(false);
    const b = structuredClone(load().threads[0].reports[1]) as Report;
    b.claims[2]!.citations[0]!.outcome = 'not_accessible'; // fetch.status is not_found
    expect(ReportSchema.safeParse(b).success).toBe(false);
  });
  it('rejects a quote on an outcome that must not carry one', () => {
    const b = structuredClone(load().threads[0].reports[1]) as Report;
    b.claims[1]!.citations[0]!.quote = { text: 'bird species', passageId: 'p1', verified: true };
    expect(ReportSchema.safeParse(b).success).toBe(false);
  });
});
