// T-05: split extracted document text into passages the stance step (T-06) can quote from.
// Passage text is always an exact slice of the document text, so quote checks stay simple.
import type { Passage } from '../../schemas';

const MIN_CHARS = 120;
const MAX_CHARS = 900;
export const MAX_PASSAGES = 300;

interface Range {
  start: number;
  end: number;
}

function splitLong(text: string, r: Range): Range[] {
  const out: Range[] = [];
  let pos = r.start;
  while (r.end - pos > MAX_CHARS) {
    const window = text.slice(pos, pos + MAX_CHARS);
    let cut = MAX_CHARS;
    for (const m of window.matchAll(/[.!?]\s/g)) if (m.index! + 1 > MAX_CHARS * 0.4) cut = m.index! + 1;
    out.push({ start: pos, end: pos + cut });
    pos += cut;
    while (pos < r.end && /\s/.test(text[pos]!)) pos++;
  }
  if (pos < r.end) out.push({ start: pos, end: r.end });
  return out;
}

export function splitPassages(text: string, origin: Passage['origin']): Passage[] {
  const paras: Range[] = [];
  let cursor = 0;
  for (const part of text.split(/\n{2,}/)) {
    const idx = text.indexOf(part, cursor);
    cursor = idx + part.length;
    const lead = part.length - part.trimStart().length;
    const trimmed = part.trim();
    if (trimmed) paras.push({ start: idx + lead, end: idx + lead + trimmed.length });
  }

  const ranges: Range[] = [];
  let cur: Range | null = null;
  for (const p of paras) {
    if (p.end - p.start > MAX_CHARS) {
      if (cur) ranges.push(cur);
      cur = null;
      ranges.push(...splitLong(text, p));
    } else if (!cur) {
      cur = { ...p };
    } else if (cur.end - cur.start < MIN_CHARS) {
      cur = { start: cur.start, end: p.end }; // merge a short fragment into the next paragraph
    } else {
      ranges.push(cur);
      cur = { ...p };
    }
  }
  if (cur) ranges.push(cur);

  return ranges.slice(0, MAX_PASSAGES).map((r, i) => ({ id: `p${i + 1}`, text: text.slice(r.start, r.end), start: r.start, origin }));
}
