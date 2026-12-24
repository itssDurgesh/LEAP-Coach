/** What authors type for the gap of a fill-in-the-blank question: ____, --, ...., [ ]. */
const BLANK = /_(?:\s?_)*|-{2,}|[–—]{2,}|\.{4,}|…{2,}|\[\s*\]/g;
/** A lone dash standing where a word would be ("Recovery is - , not left over"). */
const LONE_DASH = /(?<=^|\s)[-–—](?:\s+(?=[.,;:?!])|(?=[\s.,;:?!]|$))/g;

/** Whether the prompt marks its gap clearly (the topic editor warns when it does not). */
export const hasBlank = (prompt: string) => prompt.search(BLANK) >= 0;

/**
 * The prompt cut at its gaps, so the learner always sees a line to fill. Without a
 * clear marker a single lone dash counts as the gap; without that either, the result
 * has one part and the caller shows the gap on its own.
 */
export function splitBlanks(prompt: string): string[] {
  if (hasBlank(prompt)) return prompt.split(BLANK);
  return prompt.match(LONE_DASH)?.length === 1 ? prompt.split(LONE_DASH) : [prompt];
}
