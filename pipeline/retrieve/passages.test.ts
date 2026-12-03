import { describe, expect, it } from 'vitest';
import { splitPassages } from './passages';

describe('splitPassages', () => {
  it('every passage is an exact slice of the text at its start offset', () => {
    const text = [
      'Short intro.',
      'This paragraph is long enough to stand on its own because it keeps going for a while, adding words so that it clears the minimum size for a passage by a comfortable margin.',
      'Another full paragraph that also clears the minimum size by being reasonably verbose about nothing in particular, which is fine for a test fixture.',
    ].join('\n\n');
    const ps = splitPassages(text, 'page');
    expect(ps.length).toBeGreaterThan(1);
    for (const p of ps) expect(text.slice(p.start, p.start + p.text.length)).toBe(p.text);
    expect(ps.map((p) => p.id)).toEqual(ps.map((_, i) => `p${i + 1}`));
  });

  it('merges a short fragment into the next paragraph', () => {
    const text = 'Heading\n\n' + 'Body sentence. '.repeat(20).trim();
    const ps = splitPassages(text, 'page');
    expect(ps).toHaveLength(1);
    expect(ps[0]!.text.startsWith('Heading')).toBe(true);
  });

  it('splits an over-long paragraph near sentence boundaries without losing text', () => {
    const sentence = 'The quick brown fox jumps over the lazy dog near the river bank. ';
    const text = sentence.repeat(40).trim();
    const ps = splitPassages(text, 'crossref_abstract');
    expect(ps.length).toBeGreaterThan(2);
    for (const p of ps) {
      expect(p.text.length).toBeLessThanOrEqual(900);
      expect(p.origin).toBe('crossref_abstract');
      expect(text.slice(p.start, p.start + p.text.length)).toBe(p.text);
    }
    expect(ps.map((p) => p.text).join(' ').replace(/\s+/g, ' ')).toBe(text.replace(/\s+/g, ' '));
  });

  it('empty text gives no passages', () => {
    expect(splitPassages('  \n\n  ', 'page')).toEqual([]);
  });
});
