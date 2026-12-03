import { describe, expect, it } from 'vitest';
import { SAMPLE_A, SAMPLE_B } from '../../schemas/fixtures/inputs';
import { extractLocator, linkCitations, normalizeDoi, parseCitations } from './parse';

describe('normalizeDoi', () => {
  it('handles prefixes, case and trailing punctuation', () => {
    expect(normalizeDoi('doi:10.5555/ABC.123.')).toBe('10.5555/abc.123');
    expect(normalizeDoi('https://doi.org/10.5555/abc')).toBe('10.5555/abc');
    expect(normalizeDoi('https://dx.doi.org/10.1000/182,')).toBe('10.1000/182');
  });
  it('rejects non-DOIs', () => {
    expect(normalizeDoi('hello')).toBeNull();
    expect(normalizeDoi('10.12/short')).toBeNull();
  });
});

describe('extractLocator', () => {
  it('finds url and doi in a reference entry', () => {
    expect(extractLocator('Smith (2020). Title. Nature. doi:10.1038/xyz123 https://www.nature.com/a')).toEqual({
      url: 'https://www.nature.com/a',
      doi: '10.1038/xyz123',
    });
  });
  it('turns a doi.org URL into a DOI', () => {
    expect(extractLocator('see https://doi.org/10.1000/182')).toEqual({ url: 'https://doi.org/10.1000/182', doi: '10.1000/182' });
  });
  it('keeps balanced parentheses in URLs and strips the closing one', () => {
    expect(extractLocator('(https://en.example.org/wiki/Foo_(bar))').url).toBe('https://en.example.org/wiki/Foo_(bar)');
  });
  it('returns nulls when there is nothing', () => {
    expect(extractLocator('Smith et al. 2020, Nature')).toEqual({ url: null, doi: null });
  });
});

describe('parseCitations', () => {
  it('sample A: resolves markers through the reference list and removes it from the body', () => {
    const { candidates, bodyText } = parseCitations(SAMPLE_A);
    expect(candidates.map((c) => c.url)).toEqual([
      'https://stats.example.gov/lakes/veridian',
      'https://journal.example.org/articles/veridian-levels',
      'https://blog.example.com/veridian-jobs',
    ]);
    expect(candidates.map((c) => c.markers)).toEqual([['1'], ['2'], ['3']]);
    expect(candidates.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect(bodyText).not.toContain('References');
    expect(bodyText).not.toContain('stats.example.gov');
    expect(bodyText.endsWith('Fishing quotas were abolished in 2015.')).toBe(true);
  });

  it('sample B: [5][6] gives two candidates at adjacent positions', () => {
    const { candidates } = parseCitations(SAMPLE_B);
    expect(candidates).toHaveLength(6);
    expect(candidates[4]!.markers).toEqual(['5']);
    expect(candidates[5]!.markers).toEqual(['6']);
  });

  it('expands [1, 2] and [1-3]', () => {
    const t = 'A [1, 2]. B [1-3].\n\n[1] https://a.example.org\n[2] https://b.example.org\n[3] https://c.example.org';
    const { candidates } = parseCitations(t);
    expect(candidates.map((c) => c.markers)).toEqual([['1'], ['2'], ['3']]);
    expect(candidates[0]!.positions).toHaveLength(2);
  });

  it('inline URLs, markdown links and bare DOIs; dedupes by DOI', () => {
    const t = 'One fact (https://x.example.org/page). Two facts [source](https://y.example.org/p). Three facts doi:10.5555/AbC and again https://doi.org/10.5555/abc.';
    const { candidates } = parseCitations(t);
    expect(candidates.map((c) => c.url)).toEqual(['https://x.example.org/page', 'https://y.example.org/p', 'https://doi.org/10.5555/abc']);
    expect(candidates[2]!.doi).toBe('10.5555/abc');
    expect(candidates[2]!.positions).toHaveLength(2);
  });

  it('a reference with no URL or DOI becomes a candidate with null locators', () => {
    const t = 'Claim one [1].\n\nReferences\n1. Smith, J. (2020). A study. Nature.';
    const { candidates } = parseCitations(t);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ url: null, doi: null, markers: ['1'], refText: 'Smith, J. (2020). A study. Nature.' });
  });

  it('a marker with no reference entry still yields a candidate', () => {
    const { candidates } = parseCitations('Something is true [7].');
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ url: null, doi: null, refText: null, markers: ['7'] });
  });

  it('bracket-style reference lines are removed even without a heading', () => {
    const t = 'Claim [1].\n\n[1] https://a.example.org/x';
    const { bodyText, candidates } = parseCitations(t);
    expect(bodyText).toBe('Claim [1].');
    expect(candidates[0]!.url).toBe('https://a.example.org/x');
  });
});

describe('linkCitations', () => {
  const span = (t: string, s: string) => ({ start: t.indexOf(s), end: t.indexOf(s) + s.length });

  it('sample A: each claim links to the marker at the end of its sentence', () => {
    const { candidates } = parseCitations(SAMPLE_A);
    const spans = [
      span(SAMPLE_A, 'Lake Veridian is the deepest lake in the Aldermark region, reaching 412 metres'),
      span(SAMPLE_A, 'Its water level has risen by about 8 centimetres per decade since 1960'),
      span(SAMPLE_A, 'Local tourism supports roughly 30,000 jobs'),
      span(SAMPLE_A, 'Many visitors consider it the most beautiful lake in the region'),
      span(SAMPLE_A, 'Fishing quotas were abolished in 2015'),
    ];
    expect(linkCitations(SAMPLE_A, spans, candidates)).toEqual([['c1'], ['c2'], ['c3'], [], []]);
  });

  it('sample B: [5][6] both attach to the last claim', () => {
    const { candidates } = parseCitations(SAMPLE_B);
    const s = span(SAMPLE_B, 'Annual flooding costs about 12 million in damages');
    expect(linkCitations(SAMPLE_B, [s], candidates)).toEqual([['c5', 'c6']]);
  });
});
