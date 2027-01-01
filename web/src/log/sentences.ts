/**
 * What the model writes, made readable. It writes about ten times faster than
 * anybody reads, so whole sentences are shown at reading speed, and when it
 * runs too far ahead some of them are left out.
 */

const LONGEST = 240;

/** More signs than a sentence has: code, a table, a formula */
const isCode = (line: string) => /[{};]$|^[|<>}\])/]|=>|&&/.test(line) || line.replace(/[\p{L}\p{N}\s.,'’"()_-]/gu, '').length > line.length * 0.12;

/** Without the marks that a page would turn into headings, lists and bold words */
export const plainText = (text: string) =>
  text
    .replace(/^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/gm, '')
    .replace(/\*\*|__|`/g, '')
    .trim();

export interface Sentence {
  text: string;
  /** Where it ends in the text it comes from */
  end: number;
}

/** A plan is written as JSON. Its words are for people, its keys and quotes are not. Every place stays where it was. */
function withoutForm(text: string): string {
  const from = text.search(/^\s*\{\s*"\w+"\s*:/m);
  if (from < 0) return text;
  const blank = (form: string) => `\n${' '.repeat(form.length - 1)}`;
  const words = text
    .slice(from)
    .replace(/\\n/g, ' \n')
    .replace(/\\"/g, "''")
    .replace(/"\w+"\s*:\s*(?:"|[[{\d]*)/g, blank)
    .replace(/"\s*[,\]}]+/g, blank)
    .replace(/^[\s{}[\],"]*[{}[\],"]/gm, blank);
  return text.slice(0, from) + words;
}

/** The finished sentences in a text that is still being written, without the code in it */
function finished(text: string): Sentence[] {
  // blanked and not cut out, so that every place stays where it was
  const seen = withoutForm(text).replace(/```[^]*?(?:```|$)/g, (code) => code.replace(/[^\n]/g, ' '));
  const found: Sentence[] = [];
  let at = 0;
  for (const line of seen.split('\n')) {
    const last = at + line.length === seen.length;
    const first = /^\s*(?:#{1,6}|[-*•]|\d+[.)])\s+/.exec(line)?.[0].length ?? 0;
    let from = first;
    const add = (to: number) => {
      const said = plainText(line.slice(from, to));
      if (said.split(/\s+/).length >= 4 && !said.endsWith(':') && !isCode(said)) {
        found.push({ text: said.length > LONGEST ? `${said.slice(0, LONGEST).trimEnd()}…` : said, end: at + to });
      }
      from = to;
    };
    // a point inside `src/lib.rs` ends nothing
    for (const stop of line.slice(first).matchAll(/[.!?][*_`]*(?=\s+[*_`]*[\p{Lu}"'(])/gu)) add(first + stop.index + stop[0].length);
    // where it is being written, a sentence is not whole
    if (!last || /[.!?][*_`]*\s*$/.test(line)) add(line.length);
    at += line.length + 1;
  }
  return found;
}

export const sentences = (text: string) => finished(text).map((s) => s.text);

/** How long somebody needs for it, in milliseconds */
export const readingTime = (sentence: string) => Math.min(7000, Math.max(1800, 700 + sentence.length * 42));

/** The sentence to show when everything up to `read` was shown: the next one, or the newest when the model is far ahead */
export function nextToRead(text: string, read: number): Sentence | undefined {
  const unread = finished(text).filter((s) => s.end > read);
  return unread.length > 3 ? unread.at(-1) : unread[0];
}
