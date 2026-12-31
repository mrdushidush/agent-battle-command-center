/**
 * What the model writes, made readable. It writes about ten times faster than
 * anybody reads, so whole sentences are shown at reading speed, and when it
 * runs too far ahead some of them are left out.
 */

/** Only the end is looked at: a long thought is tens of thousands of letters */
const LOOK = 4000;
const LONGEST = 240;

/** More signs than a sentence has: code, a table, a formula */
const isCode = (line: string) => /[{};]$|^[|<>}\])/]|=>|&&/.test(line) || line.replace(/[\p{L}\p{N}\s.,'’"()_-]/gu, '').length > line.length * 0.12;

/** Without the marks that a page would turn into headings, lists and bold words */
export const plainText = (text: string) =>
  text
    .replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .trim();

/** The finished sentences in a text that is still being written, without the code in it */
export function sentences(text: string): string[] {
  const end = text.slice(-LOOK);
  const lines = end.replace(/```[^]*?(?:```|$)/g, '\n').split('\n');
  // where the text was cut, and where it is being written, a sentence is not whole
  if (end.length < text.length) lines.shift();
  const open = /[.!?]\s*$/.test(end) ? '' : (lines.pop() ?? '');
  // a point inside `src/lib.rs` ends nothing
  const whole = /^[^]*[.!?](?=\s)/.exec(open)?.[0] ?? '';
  const parts = [...lines, whole].flatMap((line) => plainText(line).split(/(?<=[.!?])\s+(?=[\p{Lu}"'(])/u));
  return parts
    .map((s) => s.trim())
    .filter((s) => s.split(/\s+/).length >= 4 && !s.endsWith(':') && !isCode(s))
    .map((s) => (s.length > LONGEST ? `${s.slice(0, LONGEST).trimEnd()}…` : s));
}

/** How long somebody needs for it, in milliseconds */
export const readingTime = (sentence: string) => Math.min(7000, Math.max(1800, 700 + sentence.length * 42));

/** The sentence to show after `last`: the next one, or the newest when the model is far ahead */
export function nextToRead(all: readonly string[], last: string | undefined): string | undefined {
  const unread = all.slice(last === undefined ? 0 : all.lastIndexOf(last) + 1);
  return unread.length > 3 ? unread.at(-1) : unread[0];
}
