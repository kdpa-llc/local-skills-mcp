import { foldSkillText } from "./skill-name.js";
import { makePage } from "./pagination.js";
import {
  findPhrase,
  findTerm,
  searchTerms,
  type TermHit,
} from "./search-terms.js";
import type { SkillSearchResult, SkillSearchPage } from "./types.js";

const MAX_DESCRIPTION_CHARS = 240;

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

// Summaries are private to one file revision. Replacing one allows its
// normalized strings to be collected, without retaining past queries.
const searchFields = new WeakMap<
  SkillSummary,
  {
    name: string;
    title: string;
    description: string;
  }
>();

function fieldsFor(skill: SkillSummary) {
  let fields = searchFields.get(skill);
  if (!fields) {
    fields = {
      name: foldSkillText(skill.name).replace(/\s+/g, " "),
      title: foldSkillText(skill.title).trim().replace(/\s+/g, " "),
      description: foldSkillText(skill.description),
    };
    searchFields.set(skill, fields);
  }
  return fields;
}

/** Keep a late match visible even when most of the description is omitted. */
export function excerpt(
  text: string,
  limit: number,
  match = 0,
  length = 0
): string {
  if (text.length <= limit) return text;
  let start =
    match + length <= limit - 3
      ? 0
      : Math.max(0, Math.min(match - 60, text.length - limit + 3));
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start])) start++;
  const prefix = start > 0 ? "..." : "";
  if (start + limit - prefix.length >= text.length)
    return prefix + text.slice(start);
  let end = start + limit - prefix.length - 3;
  if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  return prefix + text.slice(start, end) + "...";
}

export function searchResult(
  skill: SkillSummary,
  match = 0,
  length = 0,
  foldedLength = skill.description.length
): SkillSearchResult {
  // Lowercasing can expand a character (e.g. İ). Translate the hit back
  // to the original text before slicing it, preserving the displayed case.
  if (match >= 0 && foldedLength !== skill.description.length) {
    let original = 0;
    let folded = 0;
    let start = 0;
    for (const char of skill.description) {
      if (folded <= match) start = original;
      original += char.length;
      folded += char.toLowerCase().length;
      if (folded >= match + length) break;
    }
    match = start;
    length = original - start;
  }
  return {
    name: skill.name,
    description: excerpt(
      skill.description,
      MAX_DESCRIPTION_CHARS,
      match,
      length
    ),
    source: skill.source,
    ...(skill.disableModelInvocation && { disableModelInvocation: true }),
  };
}

/**
 * Score the entire metadata, never the prompt body or a truncated snippet.
 * A term found in few skills says more than one found in most of them, so
 * weigh each term by how rare it is in this catalog.
 */
export function rankedPage(
  skills: SkillSummary[],
  query: string,
  offset: number,
  size: number,
  mode: SkillMatchMode = "any"
): SkillSearchPage {
  const phrase = foldSkillText(query).replace(/\s+/g, " ");
  const terms = searchTerms(phrase);
  const found = new Array<number>(terms.length).fill(0);
  const candidates = [];

  for (const skill of skills) {
    const { name, title, description } = fieldsFor(skill);
    const exact = name === phrase;
    const literal = mode === "phrase";
    const inName = findPhrase(name, phrase, literal);
    const inTitle = findPhrase(title, phrase, literal);
    const inDescription = findPhrase(description, phrase, literal);

    let score = 15 * inDescription.weight;
    if (exact) score += 100;
    else if (inName.weight) score += (inName.at ? 30 : 50) * inName.weight;
    else if (title === phrase) score += 25;
    else score += 18 * inTitle.weight;
    if (literal && !score) continue;

    // Keep only the terms that matched. A query can be long, and most of its
    // words are missing from any one skill.
    const hits: { term: number; points: number }[] = [];
    let first: Pick<TermHit, "at" | "length"> = {
      at: inDescription.at,
      length: inDescription.at < 0 ? 0 : phrase.length,
    };
    for (const [i, term] of terms.entries()) {
      const named = findTerm(name, term);
      const titled = named ? undefined : findTerm(title, term);
      const text = findTerm(description, term);
      if (!named && !titled && !text) {
        if (mode === "all") break;
        continue;
      }
      hits.push({
        term: i,
        points:
          20 * (named?.weight ?? 0) +
          9 * (titled?.weight ?? 0) +
          6 * (text?.weight ?? 0),
      });
      if (text && inDescription.at < 0 && (first.at < 0 || text.at < first.at))
        first = text;
    }
    if (mode === "all" && hits.length < terms.length) continue;
    if (!score && !hits.length) continue;
    for (const { term } of hits) found[term]++;

    candidates.push({
      // A copied directory key wins even if several keys normalize alike.
      exact: skill.name === query ? 2 : exact ? 1 : 0,
      score,
      hits,
      skill,
      first,
      foldedLength: description.length,
    });
  }

  // Scale from 0 to 1, where 1 is a term that only one skill mentions. Leave
  // out terms that no skill mentions, since they can't tell skills apart.
  const rarity = (count: number) =>
    Math.log(1 + (skills.length - count + 0.5) / (count + 0.5));
  const weights = found.map((count) => count && rarity(count) / rarity(1));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const matches = candidates.map(({ hits, score, ...match }) => {
    let points = 0;
    let covered = 0;
    for (const hit of hits) {
      points += weights[hit.term] * hit.points;
      covered += weights[hit.term];
    }
    // Prefer a skill that matches most of the query to a strong partial match.
    return { ...match, score: score + (points && (points * covered) / total) };
  });

  matches.sort(
    (a, b) =>
      b.exact - a.exact ||
      b.score - a.score ||
      a.skill.name.localeCompare(b.skill.name)
  );
  const page = matches.slice(offset, offset + size);
  return makePage(
    page.map(({ skill, first, foldedLength }) =>
      searchResult(skill, first.at, first.length, foldedLength)
    ),
    matches.length,
    offset
  );
}
