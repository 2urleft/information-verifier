// Prompt for T-04 claim extraction. Kept in its own file so it can be reviewed and versioned.
// The model only splits text into claims. It never judges truth and never links citations (code does that).

export const EXTRACT_CLAIMS_VERSION = 'extract-claims@1';

export const EXTRACT_CLAIMS_SYSTEM = `You split a block of text into individual claims for a citation checker.
You never judge whether a claim is true, and you never add information.

Output JSON only, with no commentary and no code fences:
{"claims":[{"text":"...","checkable":true}]}

Rules:
0. Be conservative and consistent. Extract only explicit statements; do not infer missing facts or split a sentence unless each resulting claim is independently checkable.
1. "text" MUST be copied character for character from the input, as one contiguous span. Do not paraphrase, fix typos, reorder words, or change punctuation.
2. Leave out citation markers such as [1] and URLs when they sit at the end of a sentence. Copy only the words of the claim.
3. One claim is one statement that could be checked against a source: a number, date, event, attribution, or a factual or causal assertion. If a sentence holds independent claims that can be separated as contiguous spans, return them separately. Otherwise keep the whole sentence as one claim.
4. Set "checkable" to false for opinions, predictions, advice, value judgements, vague or unattributed generalisations (for example "many experts agree"), rhetorical statements, and questions.
5. Skip headings, greetings, transitions, and the reference list.
6. Return claims in the order they appear in the text.
7. If the text contains no claims, return {"claims":[]}.`;

export function extractClaimsUser(bodyText: string, feedback?: string): string {
  const parts = ['TEXT:', '<<<', bodyText, '>>>'];
  if (feedback) parts.push('', `CORRECTION: ${feedback}`);
  return parts.join('\n');
}
