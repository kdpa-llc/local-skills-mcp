import { compareNames, foldSearchText } from "./skill-name.js";
import { makePage } from "./pagination.js";
import {
  contentWords,
  findPhrase,
  findTerm,
  limitOf,
  searchTerm,
  searchTerms,
  similarWords,
  wordParts,
  type SearchTerm,
  type TermHit,
} from "./search-terms.js";
import type { SkillSearchResult, SkillSearchPage } from "./types.js";

const MAX_DESCRIPTION_CHARS = 240;
/** In a large catalog most matches are weak: they have less than this part of
 * the best score. The start of the description is enough for them. */
const WEAK_SCORE = 0.2;
const WEAK_DESCRIPTION_CHARS = 100;
/** A guess counts less than the same hit for a word as typed. */
const GUESS_WEIGHT = 0.25;
/** A longer query finds enough skills without guesses. */
const MAX_GUESS_WORDS = 20;
/** A long Chinese query has hundreds of parts. */
const MAX_PARTS = 40;

export interface SkillSummary extends SkillSearchResult {
  title: string;
}

/** Skills that a person has to start stay out of every list an agent sees. */
export function offeredToAgents(skill: {
  disableModelInvocation?: boolean;
}): boolean {
  return !skill.disableModelInvocation;
}

/** The exact line a non-compact get_skill tool advertises. */
export function descriptionLine(
  { name, description }: SkillSummary,
  limit = 1024
): string {
  return description
    ? `- ${name}: ${excerpt(description, limit)}`
    : `- ${name}`;
}

export type SkillMatchMode = "any" | "all" | "phrase";

export function matchMode(value: unknown): SkillMatchMode {
  if (value === undefined) return "any";
  if (value === "any" || value === "all" || value === "phrase") return value;
  throw new Error("match must be any, all or phrase");
}

interface FoldedFields {
  /** The title is empty if it is the same as the name. */
  texts: [name: string, title: string, description: string];
  /** The name and the title, with spaces between their words. */
  spaced: [name: string, title: string];
  /** A text counts double if the query has all of its words. */
  words: string[][];
}

/** What a hit counts in each of the texts. */
const POINTS = [10, 9, 8];

// Summaries are private to one file revision. Replacing one allows its
// normalized strings to be collected, without retaining past queries.
const searchFields = new WeakMap<SkillSummary, FoldedFields>();

/** "Code review" is also the name of "code-review". */
const spaced = (text: string) => text.replace(/[-_\s]+/g, " ").trim();

/** Only "on" sets "on-call" apart from every other call, and a query has no
 * small words. So one word is not enough for a name of several. */
function nameWords(name: string): string[] {
  const words = [...new Set(contentWords(name))];
  return words.length > 1 || !/[-_ ]/.test(name) ? words : [];
}

function fieldsFor(skill: SkillSummary): FoldedFields {
  let fields = searchFields.get(skill);
  if (!fields) {
    const name = foldSearchText(skill.name).replace(/\s+/g, " ");
    let title = foldSearchText(skill.title).trim().replace(/\s+/g, " ");
    if (title === name) title = "";
    fields = {
      texts: [name, title, foldSearchText(skill.description)],
      spaced: [spaced(name), spaced(title)],
      words: [nameWords(name), nameWords(title), []],
    };
    searchFields.set(skill, fields);
  }
  return fields;
}

/** Never keep one half of an emoji. */
const cut = (text: string, start: number, end?: number) =>
  text.slice(start, end).replace(/^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/g, "");

/** The start of a description says what the skill does. If the match comes much
 * later, leave out the part between them. */
function excerpt(text: string, limit: number, match = 0, length = 0): string {
  if (text.length <= limit) return text;
  const head = Math.floor(limit / 3);
  const tail = limit - head - 3;
  const start = Math.min(match - 40, text.length - tail);
  if (match + length <= limit - 3 || start <= head)
    return cut(text, 0, limit - 3) + "...";
  return cut(text, 0, head) + "..." + excerpt(cut(text, start), tail);
}

export function searchResult(
  skill: SkillSummary,
  match = 0,
  length = 0,
  limit = MAX_DESCRIPTION_CHARS
): SkillSearchResult {
  // Accent stripping and case folding can change text length (e.g. combining
  // marks or Turkish dotted I). Map folded offsets back by base+mark cluster.
  if (
    match >= 0 &&
    skill.description.length > MAX_DESCRIPTION_CHARS &&
    /[^ -~]/.test(skill.description)
  ) {
    let original = 0;
    let folded = 0;
    let start = 0;
    for (const [cluster] of skill.description.matchAll(
      /\P{Mn}\p{Mn}*|\p{Mn}+/gu
    )) {
      if (folded <= match) start = original;
      original += cluster.length;
      folded += foldSearchText(cluster).length;
      if (folded >= match + length) break;
    }
    match = start;
    length = original - start;
  }
  return {
    name: skill.name,
    description: excerpt(skill.description, limit, match, length),
    source: skill.source,
    ...(skill.disableModelInvocation && { disableModelInvocation: true }),
  };
}

/** A word of the query, or the words that it could be a mistake for. */
interface QueryWord {
  terms: SearchTerm[];
  weight: number;
}

function findWord(text: string, { terms }: QueryWord): TermHit | undefined {
  let best: TermHit | undefined;
  for (const term of terms) {
    const hit = findTerm(text, term);
    if (hit && hit.weight > (best?.weight ?? 0)) best = hit;
  }
  return best;
}

/** The words of a name if these hits have them all. Skip parts of longer words. */
function wholeName(
  words: string[],
  text: string,
  hits: (TermHit | undefined)[]
): string[] {
  if (!words.length) return words;
  const found = new Set<string>();
  for (const hit of hits) {
    if (!hit || hit.weight <= 0.5) continue;
    // "PR" is both words of "pull-request".
    const part = text.slice(hit.at, hit.at + hit.length);
    for (const word of contentWords(part)) found.add(word);
  }
  return words.every((word) => found.has(word)) ? words : [];
}

/**
 * Score the entire metadata, never the prompt body or a truncated snippet.
 * A word found in few skills says more than one found in most of them, so
 * weigh each word by how rare it is in this catalog.
 */
function rank(
  skills: SkillSummary[],
  query: string,
  phrase: string,
  words: QueryWord[],
  mode: SkillMatchMode
) {
  const found = new Array<number>(words.length).fill(0);
  const candidates = [];
  const literal = mode === "phrase";
  const wanted = literal ? phrase : spaced(phrase);

  for (const skill of skills) {
    const fields = fieldsFor(skill);
    const { texts } = fields;
    const [name, title] = literal ? texts : fields.spaced;
    const exact = name === wanted;
    const phrases = [
      findPhrase(name, wanted, literal),
      findPhrase(title, wanted, literal),
      findPhrase(texts[2], phrase, literal),
    ];
    const [inName, inTitle, inDescription] = phrases;
    const none = phrases.every(({ at }) => at < 0);
    if (literal && none) continue;

    // Keep only the words that matched. A query can be long, and most of its
    // words are missing from any one skill.
    const hits: { word: number; inTexts: (TermHit | undefined)[] }[] = [];
    let first: Pick<TermHit, "at" | "length"> = {
      at: inDescription.at,
      length: inDescription.at < 0 ? 0 : phrase.length,
    };
    for (const [i, word] of words.entries()) {
      const inTexts = texts.map((text) => findWord(text, word));
      if (!inTexts.some(Boolean)) {
        if (mode === "all") break;
        continue;
      }
      hits.push({ word: i, inTexts });
      const text = inTexts[2];
      if (text && inDescription.at < 0 && (first.at < 0 || text.at < first.at))
        first = text;
    }
    if (mode === "all" && hits.length < words.length) continue;
    if (none && !hits.length) continue;
    for (const { word } of hits) found[word]++;

    // One word is no phrase, and "java" also starts "javascript". For "mongo",
    // the start of a name is still better than the middle.
    if (words.length === 1)
      for (const [i, part] of phrases.entries())
        if (part.weight < 1 && (hits[0]?.inTexts[i]?.weight ?? 0) <= 0.5)
          part.weight /= 10;
    const score =
      5 * inDescription.weight +
      Math.max((inName.at ? 20 : 30) * inName.weight, 15 * inTitle.weight);

    candidates.push({
      // A copied directory key wins even if several keys normalize alike.
      exact: skill.name === query ? 2 : exact ? 1 : 0,
      score,
      hits,
      names: texts.map((text, i) =>
        wholeName(
          fields.words[i],
          text,
          hits.map(({ inTexts }) => inTexts[i])
        )
      ),
      skill,
      first,
    });
  }

  // Scale from 0 to 1, where 1 is a word that only one skill mentions. Leave
  // out words that no skill mentions, since they can't tell skills apart.
  const rarity = (count: number) =>
    Math.log(1 + (skills.length - count + 0.5) / (count + 0.5));
  const limits = words.map(({ terms }) => terms[0].limit);
  // Without a topic, as in "check deploy", every word counts in full.
  const topic = limits.some((limit, i) => found[i] && limit === 1);
  const weights = found.map(
    (count, i) =>
      count && Math.min(rarity(count) / rarity(1), topic ? limits[i] : 1)
  );
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const matches = candidates.map(({ hits, names, score, ...match }) => {
    // "Run database migrations" asks for "database-migration", even if another
    // skill mentions all of these words. "Review dockerfiles" does not ask for
    // "review".
    const points = names.map(
      (name, i) =>
        (name.some((word) => !topic || limitOf(word) === 1) ? 2 : 1) * POINTS[i]
    );
    let sum = 0;
    let covered = 0;
    for (const { word, inTexts } of hits) {
      // Only the best text counts. Otherwise a common word such as "review" in
      // a name beats the only skill that mentions the other word of the query.
      const best = Math.max(
        ...inTexts.map((hit, i) => points[i] * (hit?.weight ?? 0))
      );
      sum += weights[word] * words[word].weight * best;
      covered += weights[word];
    }
    // Prefer a skill that matches most of the query to a strong partial match.
    return { ...match, score: score + (sum && (sum * covered) / total) };
  });
  return { matches, found };
}

/** List the matching skills, best first. For a word that no skill mentions, use
 * similar words instead and report them. */
export function rankedPage(
  skills: SkillSummary[],
  query: string,
  offset: number,
  size: number,
  mode: SkillMatchMode = "any"
): SkillSearchPage {
  let phrase = foldSearchText(query).replace(/\s+/g, " ");
  const terms = searchTerms(phrase);
  const typed = terms.map((term) => ({ terms: [term], weight: 1 }));
  const search = (words: QueryWord[], by = mode) =>
    rank(skills, query, phrase, words, by);
  let { matches, found } = search(typed);
  let similar = new Map<string, string[]>();

  const guess = mode !== "phrase" && terms.length <= MAX_GUESS_WORDS;
  // "all" skips the rest of a skill after a missing word, so count again.
  if (guess && mode === "all" && !matches.length)
    ({ found } = search(typed, "any"));
  const unknown = terms.filter((_, i) => !found[i]).map(({ text }) => text);
  if (guess && unknown.length) {
    similar = similarWords(
      unknown,
      skills.flatMap((skill) => fieldsFor(skill).texts)
    );
    for (const [typo, words] of similar)
      for (const word of words) {
        // A corrected word can complete a phrase, as in "pull requets".
        const joined = phrase.replaceAll(typo, word);
        if (searchTerms(joined).length >= terms.length) continue;
        const page = rankedPage(skills, joined, offset, size, mode);
        const corrected = { [typo]: [word], ...page.corrected };
        return { ...page, ...(page.total && { corrected }) };
      }
    for (const [typo, [word]] of similar)
      phrase = phrase.replaceAll(typo, word);
    const guesses = [...similar.values()];
    if (mode === "any") {
      const parts = [...new Set(unknown.flatMap(wordParts))];
      guesses.push(...parts.slice(0, MAX_PARTS).map((part) => [part]));
    }
    if (guesses.length && (mode === "any" || guesses.length === unknown.length))
      ({ matches } = search([
        ...typed.filter((_, i) => found[i]),
        ...guesses.map((words) => ({
          terms: words.map(searchTerm),
          weight: GUESS_WEIGHT,
        })),
      ]));
  }

  matches.sort(
    (a, b) =>
      b.exact - a.exact ||
      b.score - a.score ||
      compareNames(a.skill.name, b.skill.name)
  );
  const page = matches.slice(offset, offset + size);
  const weak = WEAK_SCORE * (matches[0]?.score ?? 0);
  return {
    ...makePage(
      page.map(({ skill, first, score }) =>
        score < weak
          ? searchResult(skill, 0, 0, WEAK_DESCRIPTION_CHARS)
          : searchResult(skill, first.at, first.length)
      ),
      matches.length,
      offset
    ),
    ...(matches.length &&
      similar.size && { corrected: Object.fromEntries(similar) }),
  };
}
