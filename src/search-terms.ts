import { oneEdit } from "./skill-name.js";

/** Function words say little about which skill to pick, and almost every
 * description contains some. A query made only of these keeps all of them. */
const STOP_WORDS = new Set(
  (
    "a an and are as at be by can could do does for from help how i in into is " +
    "it its me my need of on or our please should so that the their these this " +
    "to use using want was we what when where which who why will with would you your"
  ).split(" ")
);

/**
 * A query often has the short form and a skill the long one, or the reverse. A
 * verb also covers its noun, as "authenticate" covers "authentication". A phrase
 * counts as one word, because most requests in a skill are not pull requests.
 */
const SHORT_FORMS = new Map(
  Object.entries({
    a11y: ["accessible"],
    app: ["application"],
    auth: ["authenticate", "authorize"],
    ci: ["continuous integration"],
    config: ["configure"],
    db: ["database"],
    dep: ["dependency"],
    dev: ["develop"],
    docs: ["documentation"],
    e2e: ["end to end"],
    env: ["environment"],
    eval: ["evaluate"],
    i18n: ["internationalize", "internationalise"],
    js: ["javascript"],
    k8s: ["kubernetes"],
    l10n: ["localize", "localise"],
    lib: ["library"],
    llm: ["language model"],
    ml: ["machine learning"],
    o11y: ["observability"],
    perf: ["performance"],
    postgres: ["postgresql"],
    pr: ["pull request"],
    prod: ["production"],
    repo: ["repository"],
    spec: ["specification"],
    tdd: ["test driven"],
    ts: ["typescript"],
    ui: ["user interface"],
    ux: ["user experience"],
    viz: ["visualize", "visualise"],
  })
);
const LONG_FORMS = [...SHORT_FORMS.values()].flat();

interface Script {
  /** Matches a text that starts with a letter or digit of the script. */
  one: RegExp;
  /** Matches the rest of a word from a given position. */
  word: RegExp;
}

function script(char: string, otherWords = ""): Script {
  return {
    one: new RegExp(`^${char}`, "v"),
    word: new RegExp(`${otherWords}${char}+`, "vy"),
  };
}

/** Text in these scripts often runs straight into another one, as in
 * "GitHubのPR" or "DB를", so a change of script also ends a word. */
const JOINED = [
  "Han",
  "Hiragana",
  "Katakana",
  "Hangul",
  "Thai",
  "Lao",
  "Khmer",
  "Myanmar",
].map((name) => `\\p{scx=${name}}`);
const LETTER = "[\\p{L}\\p{M}]";
const WORD_CHAR = "[\\p{L}\\p{M}\\p{N}]";
const JOINED_SCRIPTS = JOINED.map((name) => script(`[${WORD_CHAR}&&${name}]`));
/** Every other script. */
const SPACED_LETTER = `[${LETTER}--[${JOINED.join("")}]]`;
const SPACED_CHAR = `[${WORD_CHAR}--[${JOINED.join("")}]]`;
/** "C++", "C#" and "F#" are words too, so that "C" does not find them. */
const SIGN_WORD = "c\\+\\+(?!\\+)|[cf]#(?!#)";
const SPACED_SCRIPT = script(SPACED_CHAR, `${SIGN_WORD}|`);
/** Phrases can have hyphens or a plural too, as in "pull-requests". */
const PHRASES = LONG_FORMS.filter((long) => long.includes(" ")).map(
  (long) => `${long.replaceAll(" ", "[ \\-]")}s?(?!${SPACED_CHAR})`
);
const QUERY_WORD = new RegExp(
  [
    ...PHRASES,
    ...[SPACED_SCRIPT, ...JOINED_SCRIPTS].map(({ word }) => word.source),
  ].join("|"),
  "gv"
);
/** Between or after other words, this is a Japanese particle or verb ending. */
const PARTICLE = /^\p{sc=Hiragana}{1,2}$/u;

const isAscii = (text: string) => !/[^ -~]/.test(text);

/** The script that a text starts with. */
function scriptOf(text: string): Script {
  const joined =
    text.charCodeAt(0) > 0x7f &&
    JOINED_SCRIPTS.find(({ one }) => one.test(text));
  return joined || SPACED_SCRIPT;
}

export interface SearchTerm {
  text: string;
  /** Forms this word could be an ending of, including the word itself. */
  bases: string[];
  /** Every word that shares a form with this one starts with one of these. */
  roots: string[];
  /** Whether a hit inside or at the start of a longer word counts. */
  partial: boolean;
  /** The longer words that count start with one of these. */
  prefixes: string[];
  script: Script;
  /** The weight of each word seen so far, since skills share many words. */
  weights: Map<string, number>;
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
  return text !== "c++" && (text.length > 2 || !isAscii(text));
}

function withoutPlural(word: string): string[] {
  if (!/[^s]s$/.test(word) || word === "news") return [];
  const base = word.slice(0, -1);
  // "PRs", "UIs" and "IDs" are plurals. "DoS" and "iOS" are not.
  if (base.length < 3 && /[aeiouy]/.test(base) && !/^(?:id|ip|ui)$/.test(base))
    return [];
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

/** Endings of nouns, with what the verb or adjective ends in instead. */
const NOUN_ENDINGS: Record<string, string[]> = {
  ification: ["ify"],
  ation: ["", "e", "ate"],
  ion: ["", "e"],
  or: ["", "e"],
  ment: [""],
  bility: ["ble"],
  lysis: ["lyze", "lyse"],
};
const NOUN = new RegExp(
  `^([a-z]{1,30}?)(${Object.keys(NOUN_ENDINGS).join("|")})$`
);
/** These mean something else than the noun, as in "product" and "production". */
const NOT_THE_NOUN = new Set(
  (
    "access active attribute authentic available commit complete composite " +
    "contain content contract converse definite deliverable depart design " +
    "direct disable discrete document except expedite express found inform " +
    "invalid liquid object observable organise organize populate present " +
    "product project public relate remote require subscript success suspense " +
    "transit"
  ).split(" ")
);

function withoutNounEnding(word: string): string[] {
  const match = NOUN.exec(word);
  if (!match) return [];
  const [, stem, ending] = match;
  // "Presenting" could come from "present" or "presente", and "organizing" from
  // "organiz" or "organize". If one of them is listed, leave out both.
  const verbs = [stem, stem + "e"];
  const listed = verbs.some((verb) => NOT_THE_NOUN.has(verb));
  // A shorter word is often unrelated, as in "station" and "state".
  return NOUN_ENDINGS[ending]
    .map((other) => stem + other)
    .filter(
      (base) =>
        base.length > 5 &&
        !NOT_THE_NOUN.has(base) &&
        !(listed && verbs.includes(base))
    );
}

/** The word itself and what it could be a plural or verb form of. */
function wordStems(word: string): string[] {
  // Real words are short, and only English has these endings.
  if (!/^[a-z][a-z ]{2,39}$/.test(word)) return [word];
  const singular = [word, ...withoutPlural(word)];
  return [...singular, ...singular.flatMap(withoutVerbEnding)];
}

/**
 * List the words that this one could be another form of. Two words are related
 * if they share one, as "tests" and "testing" share "test". Some entries are
 * not real words, and two unrelated words can share one of those too.
 */
export function wordBases(word: string): string[] {
  const stems = wordStems(word.replaceAll("-", " "));
  return [
    ...new Set([
      ...stems,
      ...stems.flatMap(withoutNounEnding),
      ...stems.flatMap((stem) => SHORT_FORMS.get(stem) ?? []),
      // "Next.js" is also written "nextjs".
      word.replace(/^([a-z\d]{2,30})js$/, "$1.js"),
    ]),
  ];
}

export function searchTerm(text: string): SearchTerm {
  const bases = wordBases(text);
  const partial = allowsPartial(text);
  // "Writing", "queries" and "accessibility" replace the end of their base.
  const starts = bases.map((base) =>
    isAscii(base) && base.length > 2
      ? base.replace(/(?:(?<=.{3})ble|(?<=ly)[sz]e|[ey])$/, "")
      : base
  );
  for (const [short, long] of SHORT_FORMS)
    if (long.some((word) => bases.includes(word))) starts.push(short);
  starts.push(...starts.map((start) => start.replaceAll(" ", "-")));
  return {
    text,
    bases,
    roots: [...new Set(starts)].filter(
      (start, _, all) =>
        !all.some((other) => other !== start && start.startsWith(other))
    ),
    partial,
    prefixes: partial
      ? wordStems(text).filter((stem) => stem === text || stem.length > 5)
      : [],
    script: scriptOf(text),
    weights: new Map(),
  };
}

export function searchTerms(foldedQuery: string): SearchTerm[] {
  const words = foldedQuery.match(QUERY_WORD) ?? [];
  const content = words.filter(
    (word, i) => !STOP_WORDS.has(word) && !(i && PARTICLE.test(word))
  );
  return [...new Set(content.length ? content : words)].map(searchTerm);
}

/** Look at one whole code point. Node 26 misses astral letters in a pattern
 * that ends in $, so test the character by itself. */
function startsWord(text: string, at: number, { one }: Script): boolean {
  const pair = at > 1 && /[\uDC00-\uDFFF]/.test(text[at - 1]);
  return !at || !one.test(text.slice(at - (pair ? 2 : 1), at));
}

function wordEnd(text: string, at: number, { word }: Script): number {
  word.lastIndex = at;
  return word.test(text) ? word.lastIndex : at;
}

/** How much a whole word of a skill counts for a term. */
function wordWeight(word: string, term: SearchTerm): number {
  if (word === term.text) return 1;
  if (wordBases(word).some((base) => term.bases.includes(base))) return 0.8;
  return term.prefixes.some((prefix) => word.startsWith(prefix)) ? 0.5 : 0;
}

/** Find the best hit and keep its first position. Skip the rest of each word
 * after looking at it, so a long run of partial hits stays linear. */
export function findTerm(text: string, term: SearchTerm): TermHit | undefined {
  let best: TermHit | undefined;
  for (const root of term.roots) {
    let at = text.indexOf(root);
    // In "pull requests" or "Next.js", the last part can have an ending.
    const last = at < 0 ? 0 : root.search(/[^ .-]*$/);
    while (at >= 0) {
      const end = wordEnd(text, at + last, term.script);
      const word = text.slice(at, end);
      let weight = 0;
      if (startsWord(text, at, term.script)) {
        weight = term.weights.get(word) ?? wordWeight(word, term);
        term.weights.set(word, weight);
        if (weight === 1) return { at, length: word.length, weight };
      }
      if (!weight && term.partial && word.includes(term.text)) weight = 0.3;
      if (weight > (best?.weight ?? 0))
        best = { at, length: word.length, weight };
      at = text.indexOf(root, Math.max(end, at + 1));
    }
  }
  return best;
}

/** Long inputs can repeat a phrase thousands of times. After this many partial
 * hits, another one says nothing new. */
const MAX_PHRASE_HITS = 100;
const LAST_WORD = new RegExp(`(?:${SIGN_WORD}|[a-z\\d]{1,40})$`);

/** Locate the query as typed. It counts less if it ends in a longer word, and
 * little if it starts in one. A very short query has to be a complete word. */
export function findPhrase(
  text: string,
  phrase: string,
  literal: boolean
): { at: number; weight: number } {
  const first = phrase ? text.indexOf(phrase) : -1;
  if (first < 0) return { at: -1, weight: 0 };
  const script = scriptOf(phrase);
  // Punctuation at either end of the phrase is already an edge.
  const opens = script.one.test(phrase);
  const lastWord = phrase.search(LAST_WORD);
  let start = -1;
  let at = first;
  for (let tries = 0; at >= 0 && tries < MAX_PHRASE_HITS; tries++) {
    if (!opens || startsWord(text, at, script)) {
      const end = at + phrase.length;
      if (lastWord < 0 || wordEnd(text, at + lastWord, script) === end)
        return { at, weight: 1 };
      if (start < 0) start = at;
    }
    at = text.indexOf(phrase, Math.max(at + 1, wordEnd(text, at, script)));
  }
  if (!literal && !allowsPartial(phrase)) return { at: -1, weight: 0 };
  return start < 0 ? { at: first, weight: 0.1 } : { at: start, weight: 0.5 };
}

const LONG_WORD = new RegExp(`^${SPACED_LETTER}{5,40}$`, "v");

/** One letter is missing, extra or swapped with the next one. In a long word,
 * it can also be a different letter. "React" is not a typing mistake for "reach". */
function isTypo(typed: string, word: string): boolean {
  const letters = Array.from(typed);
  const others = Array.from(word);
  return (
    oneEdit(letters, others) &&
    (typed.length > 6 ||
      typed.length !== word.length ||
      letters.sort().join("") === others.sort().join(""))
  );
}

/** List the words of these texts that each of the given words could be a typing
 * mistake for. The first letter is nearly always right. */
export function similarWords(
  typed: string[],
  texts: string[]
): Map<string, string[]> {
  const similar = new Map<string, string[]>();
  const long = typed.filter((word) => LONG_WORD.test(word));
  if (!long.length) return similar;
  const shapes = long.map((word) => {
    const { length } = word;
    return `${word[0]}${SPACED_LETTER}{${Math.max(4, length - 2)},${length}}`;
  });
  const candidate = new RegExp(
    `(?<!${SPACED_CHAR})(?:${shapes.join("|")})(?!${SPACED_CHAR})`,
    "gv"
  );
  // A skill that only says "CI" mentions "continuous integration" too.
  const mentioned = LONG_FORMS.filter((long) => {
    if (long.search(candidate) < 0) return false;
    const term = searchTerm(long);
    return texts.some((text) => findTerm(text, term));
  });
  const found = new Set<string>();
  for (const text of [...texts, ...mentioned])
    for (const word of text.match(candidate) ?? []) found.add(word);
  for (const word of long) {
    const words = [...found].filter(
      (other) => word !== other && word[0] === other[0] && isTypo(word, other)
    );
    if (words.length) similar.set(word, words.sort());
  }
  return similar;
}

/** What to look for if no skill mentions a phrase or a longer run of Han. Most
 * Chinese words have two characters, and there are no spaces between them. */
export function wordParts(word: string): string[] {
  if (/[ -]/.test(word))
    return word.split(/[ -]/).filter((part) => !STOP_WORDS.has(part));
  if (!/^\p{sc=Han}{3,40}$/u.test(word)) return [];
  const chars = Array.from(word);
  return chars.slice(1).map((char, i) => chars[i] + char);
}
