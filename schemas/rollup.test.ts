import { describe, expect, it } from 'vitest';
import { buildHeadline, countVerdicts, rollupVerdict, type RollupCitation } from './rollup';

const c = (outcome: RollupCitation['outcome'], tier: RollupCitation['tier'] = 1): RollupCitation => ({ outcome, tier });

describe('rollupVerdict', () => {
  it('not checkable wins over everything', () => {
    expect(rollupVerdict(false, [c('supports')])).toEqual({ verdict: 'not_checkable', reasonCodes: [] });
  });
  it('no citations', () => {
    expect(rollupVerdict(true, [])).toEqual({ verdict: 'insufficient_evidence', reasonCodes: ['NO_CITATION'] });
  });
  it('supports', () => expect(rollupVerdict(true, [c('supports')]).verdict).toBe('supported'));
  it('supports + does_not_address stays supported', () => {
    expect(rollupVerdict(true, [c('supports'), c('does_not_address')]).verdict).toBe('supported');
  });
  it('contradicts only', () => expect(rollupVerdict(true, [c('contradicts')]).verdict).toBe('contradicted'));
  it('contradicts + supports is mixed', () => {
    expect(rollupVerdict(true, [c('contradicts'), c('supports')]).verdict).toBe('mixed');
  });
  it('contradicts + partial is mixed', () => {
    expect(rollupVerdict(true, [c('contradicts'), c('partially_supports')]).verdict).toBe('mixed');
  });
  it('partial only is mixed', () => expect(rollupVerdict(true, [c('partially_supports')]).verdict).toBe('mixed'));
  it('tier 4 support does not count', () => {
    expect(rollupVerdict(true, [c('supports', 4)])).toEqual({ verdict: 'insufficient_evidence', reasonCodes: ['ONLY_LOW_TIER_SOURCES'] });
  });
  it('tier 4 support + contradiction is contradicted', () => {
    expect(rollupVerdict(true, [c('supports', 4), c('contradicts')]).verdict).toBe('contradicted');
  });
  it('unrated support counts (unrated is not low)', () => {
    expect(rollupVerdict(true, [c('supports', 'unrated')]).verdict).toBe('supported');
  });
  it('collects every applicable insufficient reason in display order', () => {
    expect(rollupVerdict(true, [c('does_not_address'), c('not_accessible'), c('citation_not_found')]).reasonCodes).toEqual([
      'CITATION_NOT_FOUND',
      'SOURCE_NOT_ACCESSIBLE',
      'SOURCE_DOES_NOT_ADDRESS',
    ]);
  });
});

describe('buildHeadline', () => {
  it('matches the brief example', () => {
    const counts = countVerdicts(['supported', 'supported', 'contradicted', 'mixed', 'insufficient_evidence']);
    expect(buildHeadline(counts)).toBe('5 claims checked: 2 supported, 1 contradicted, 1 mixed, 1 insufficient evidence.');
  });
  it('singular and empty', () => {
    expect(buildHeadline(countVerdicts(['mixed']))).toBe('1 claim checked: 1 mixed.');
    expect(buildHeadline(countVerdicts([]))).toBe('No claims found.');
  });
});
