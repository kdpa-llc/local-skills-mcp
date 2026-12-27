/** Function words say little about which skill to pick, and almost every
 * description contains some. A query made only of these keeps all of them. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be by can could do does for from help how i in into is " +
    "it its me my need of on or our please should so that the their these this " +
    "to use using want was we what when where which who why will with would you your"
  ).split(" ")
);

export interface SearchTerm {
  text: string;
  stem: string;
  /** Whether a hit inside or at the start of a longer word counts. */
  partial: boolean;
}

export interface TermHit {
  at: number;
  length: number;
  /** 1 for the same word, less for a related or partial one. */
  weight: number;
}

/** "PR" is a word of its own, not part of "project". Outside ASCII, one or two
 * characters can be a stem or, in scripts without spaces, a complete word. */
export function allowsPartial(text: string): boolean {
  return text.length > 2 || /[^ -~]/.test(text);
}

/**
 * Group common English endings, so "tests", "testing" and "test" agree. The
 * result is always a prefix of the word. It only has to match other results
 * of this function, not be a word itself. Other languages match as written.
 */
export function stem(word: string): string {
  // The patterns below backtrack, so never run them on an endless "word".
  if (!/^[a-z]{3,40}$/.test(word)) return word;
  let base = word;
  if (/[^aeiou]ies$/.test(base)) base = base.slice(0, -3);
  else if (/(?:[sxz]|[cs]h)es$/.test(base)) base = base.slice(0, -2);
  else if (/[^sui]s$/.test(base)) base = base.slice(0, -1);

  const ending = /^(.*[aeiouy].*)(?:ing|(?<!e)ed)$|^(.{4,})er$/.exec(base);
  const root = ending?.[1] ?? ending?.[2];
  if (root && root.length > 2) base = root.replace(/([bdfgmnprt])\1$/, "$1");
  return base.length > 3 ? base.replace(/[eiy]$/, "") : base;
}

export function searchTerms(foldedQuery: string): SearchTerm[] {
  const words = [...new Set(foldedQuery.match(/[\p{L}\p{M}\p{N}]+/gu))];
  const content = words.filter((word) => !STOP_WORDS.has(word));
  return (content.length ? content : words).map((text) => ({
    text,
    stem: stem(text),
    partial: allowsPartial(text),
  }));
}

/** Look at one whole code point. Node 26 misses astral letters in a pattern
 * that ends in $, so test the character by itself. */
export function startsWord(text: string, at: number): boolean {
  const before = Array.from(text.slice(Math.max(0, at - 2), at)).pop();
  return !before || !/[\p{L}\p{M}\p{N}]/u.test(before);
}

export function wordEnd(text: string, at: number): number {
  const word = /[\p{L}\p{M}\p{N}]*/uy;
  word.lastIndex = at;
  word.test(text);
  return word.lastIndex;
}

/** Find the best hit and keep its first position. Skip the rest of each word
 * after looking at it, so a long run of partial hits stays linear. */
export function findTerm(text: string, term: SearchTerm): TermHit | undefined {
  let best: TermHit | undefined;
  let at = text.indexOf(term.stem);
  while (at >= 0) {
    const end = wordEnd(text, at);
    const word = text.slice(at, end);
    let weight = 0;
    if (startsWord(text, at)) {
      if (word === term.text) return { at, length: word.length, weight: 1 };
      if (stem(word) === term.stem) weight = 0.8;
      else if (
        term.partial &&
        (word.startsWith(term.text) || term.stem.length > 4)
      )
        weight = 0.5;
    }
    if (!weight && term.partial && word.includes(term.text)) weight = 0.3;
    if (weight > (best?.weight ?? 0))
      best = { at, length: word.length, weight };
    at = text.indexOf(term.stem, Math.max(end, at + 1));
  }
  return best;
}
