/** Function words say little about which skill to pick, and almost every
 * description contains some. A query made only of these keeps all of them. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be by can could do does for from help how i in into is " +
    "it its me my need of on or our please should so that the their these this " +
    "to use using want was we what when where which who why will with would you your"
  ).split(" ")
);

/** Text in these scripts often runs straight into a Latin word, as in
 * "GitHubのPR" or "DB를", so a change of script also ends that word. */
const JOINED =
  "[\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Hangul}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}]";
const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}]";
const ANY_WORD = patterns(WORD_CHAR);
const ASCII_WORD = patterns(`(?!${JOINED})${WORD_CHAR}`);

function patterns(char: string) {
  return {
    one: new RegExp(char, "u"),
    run: new RegExp(`(?:${char})+`, "uy"),
  };
}
const wordOf = (text: string) => (isAscii(text) ? ASCII_WORD : ANY_WORD);
const isAscii = (text: string) => !/[^ -~]/.test(text);

export interface SearchTerm {
  text: string;
  /** Forms this word could be an ending of, including the word itself. */
  bases: string[];
  /** The start that every related word shares. */
  root: string;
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
 * characters can start a longer word or, in scripts without spaces, a complete word. */
export function allowsPartial(text: string): boolean {
  return text.length > 2 || !isAscii(text);
}

function withoutPlural(word: string): string[] {
  if (!/[^s]s$/.test(word) || word === "news") return [];
  const base = word.slice(0, -1);
  // "PRs" and "VMs" are plurals. "DoS" and "iOS" are not.
  if (base.length < 3 && /[aeiouy]/.test(base)) return [];
  const bases = [base];
  if (/(?:[osxz]|[cs]h)es$/.test(word)) bases.push(word.slice(0, -2));
  if (/..ies$/.test(word)) bases.push(word.slice(0, -3) + "y");
  return bases;
}

function withoutVerbEnding(word: string): string[] {
  if (/..ied$/.test(word)) return [word.slice(0, -3) + "y"];
  const match = /^(.+)(ing|ed|er)$/.exec(word);
  if (!match || !/[aeiouy]/.test(match[1])) return [];
  const [, root, ending] = match;
  // "Letter" is not one who lets, so ask for a longer base before "er".
  const shortest = ending === "er" ? 4 : 3;
  const bases = [root + "e"];
  // A short word doubles its last letter first, as in "logging". So "rating"
  // comes from "rate" and never from "rat".
  if (!/^[^aeiou][aeiou][^aeiouwxy]$/.test(root)) bases.push(root);
  if (/([bdfgklmnprt])\1$/.test(root)) bases.push(root.slice(0, -1));
  return bases.filter((base) => base.length >= shortest);
}

/**
 * List the words that this one could be a common English ending of. Two words
 * are related if they share one, as "tests" and "testing" share "test". Some
 * entries are not real words, which is harmless because nothing matches them.
 */
export function wordBases(word: string): string[] {
  // Real words are short, and only English has these endings.
  if (!/^[a-z]{3,40}$/.test(word)) return [word];
  const singular = [word, ...withoutPlural(word)];
  return [...new Set([...singular, ...singular.flatMap(withoutVerbEnding)])];
}

export function searchTerms(foldedQuery: string): SearchTerm[] {
  const words = [...new Set(foldedQuery.match(/[\p{L}\p{M}\p{N}]+/gu))];
  const content = words.filter((word) => !STOP_WORDS.has(word));
  return (content.length ? content : words).map((text) => {
    const bases = wordBases(text);
    // "Writing" and "queries" replace the last letter of their base.
    const starts = bases.map((base) =>
      isAscii(base) && base.length > 2 ? base.replace(/[ey]$/, "") : base
    );
    return {
      text,
      bases,
      root: starts.reduce((a, b) => (b.length < a.length ? b : a)),
      partial: allowsPartial(text),
    };
  });
}

/** Look at one whole code point. Node 26 misses astral letters in a pattern
 * that ends in $, so test the character by itself. */
function startsWord(text: string, at: number, word = ANY_WORD): boolean {
  const before = Array.from(text.slice(Math.max(0, at - 2), at)).pop();
  return !before || !word.one.test(before);
}

function wordEnd(text: string, at: number, word = ANY_WORD): number {
  word.run.lastIndex = at;
  return word.run.test(text) ? word.run.lastIndex : at;
}

/** Find the best hit and keep its first position. Skip the rest of each word
 * after looking at it, so a long run of partial hits stays linear. */
export function findTerm(text: string, term: SearchTerm): TermHit | undefined {
  const kind = wordOf(term.text);
  let best: TermHit | undefined;
  let at = text.indexOf(term.root);
  while (at >= 0) {
    const end = wordEnd(text, at, kind);
    const word = text.slice(at, end);
    let weight = 0;
    if (startsWord(text, at, kind)) {
      if (word === term.text) return { at, length: word.length, weight: 1 };
      if (wordBases(word).some((base) => term.bases.includes(base)))
        weight = 0.8;
      else if (
        term.partial &&
        (word.startsWith(term.text) ||
          term.bases.some((base) => base.length > 5 && word.startsWith(base)))
      )
        weight = 0.5;
    }
    if (!weight && term.partial && word.includes(term.text)) weight = 0.3;
    if (weight > (best?.weight ?? 0))
      best = { at, length: word.length, weight };
    at = text.indexOf(term.root, Math.max(end, at + 1));
  }
  return best;
}

/** Long inputs can repeat a phrase thousands of times. After this many partial
 * hits, another one says nothing new. */
const MAX_PHRASE_HITS = 100;

/** Locate the query as typed. A hit in the middle of a word is weak evidence,
 * and a very short query needs to be a complete word to count at all. */
export function findPhrase(
  text: string,
  phrase: string,
  literal: boolean
): { at: number; weight: number } {
  const first = phrase ? text.indexOf(phrase) : -1;
  const partial = allowsPartial(phrase);
  const kind = wordOf(phrase);
  // Punctuation at either end of the phrase is already an edge.
  const opens = !startsWord(
    phrase,
    1 + Number((phrase.codePointAt(0) ?? 0) > 0xffff)
  );
  const closes = !startsWord(phrase, phrase.length);
  let at = first;
  for (let tries = 0; at >= 0 && tries < MAX_PHRASE_HITS; tries++) {
    const end = at + phrase.length;
    if (
      (!opens || startsWord(text, at, kind)) &&
      (partial || !closes || wordEnd(text, end, kind) === end)
    )
      return { at, weight: 1 };
    at = text.indexOf(phrase, Math.max(at + 1, wordEnd(text, at, kind)));
  }
  return first >= 0 && (literal || partial)
    ? { at: first, weight: 0.1 }
    : { at: -1, weight: 0 };
}
