import { foldSkillText } from "./skill-name.js";
import { makePage } from "./pagination.js";
import type { SkillSearchResult, SkillSearchPage } from "./types.js";

const MAX_DESCRIPTION_CHARS = 240;

export interface SkillSummary extends SkillSearchResult {
  title: string;
}

/** The exact line a non-compact get_skill tool advertises. */
export function descriptionLine({ name, description }: SkillSummary): string {
  return description ? `- ${name}: ${excerpt(description, 1024)}` : `- ${name}`;
}

function tokens(text: string): Set<string> {
  return new Set(text.match(/[\p{L}\p{M}\p{N}]+/gu));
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

// Reward a whole word even if the first occurrence was only a substring.
// Adjacent code points may span two UTF-16 code units.
function wholeWord(text: string, term: string, first: number): boolean {
  const suffix = /[\p{L}\p{M}\p{N}]+/uy;
  let at = first;
  while (at >= 0) {
    const end = at + term.length;
    suffix.lastIndex = end;
    if (suffix.test(text)) {
      // All further occurrences inside this word are partial too.
      at = text.indexOf(term, suffix.lastIndex);
    } else {
      if (!/[\p{L}\p{M}\p{N}]$/u.test(text.slice(Math.max(0, at - 2), at)))
        return true;
      at = text.indexOf(term, end);
    }
  }
  return false;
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
  };
}

/** Score the entire metadata, never the prompt body or a truncated snippet. */
export function rankedPage(
  skills: SkillSummary[],
  query: string,
  offset: number,
  size: number,
  mode: SkillMatchMode = "any"
): SkillSearchPage {
  const phrase = foldSkillText(query).replace(/\s+/g, " ");
  const terms = tokens(phrase);
  const matches = [];

  for (const skill of skills) {
    const { name, title, description } = fieldsFor(skill);
    const exact = name === phrase;

    let score = 0;
    if (exact) score += 100;
    else if (name.startsWith(phrase)) score += 50;
    else if (name.includes(phrase)) score += 30;
    else if (title === phrase) score += 25;
    else if (title.includes(phrase)) score += 18;

    const phraseIndex = description.indexOf(phrase);
    let match = phraseIndex;
    let length = phraseIndex < 0 ? 0 : phrase.length;
    if (phraseIndex >= 0) score += 15;

    if (mode === "phrase" && !score) continue;
    for (const term of terms) {
      const nameAt = name.indexOf(term);
      const titleAt = nameAt < 0 ? title.indexOf(term) : -1;
      const index = description.indexOf(term);
      if (mode === "all" && nameAt < 0 && titleAt < 0 && index < 0) {
        score = 0;
        break;
      }
      if (nameAt >= 0) score += wholeWord(name, term, nameAt) ? 20 : 10;
      else if (titleAt >= 0) score += wholeWord(title, term, titleAt) ? 9 : 5;
      if (index >= 0) {
        score += wholeWord(description, term, index) ? 6 : 3;
        if (phraseIndex < 0 && (match < 0 || index < match)) {
          match = index;
          length = term.length;
        }
      }
    }

    if (score) {
      matches.push({
        // A copied directory key wins even if several keys normalize alike.
        exact: skill.name === query ? 2 : exact ? 1 : 0,
        score,
        skill,
        match,
        length,
        foldedLength: description.length,
      });
    }
  }

  matches.sort(
    (a, b) =>
      b.exact - a.exact ||
      b.score - a.score ||
      a.skill.name.localeCompare(b.skill.name)
  );
  const page = matches.slice(offset, offset + size);
  return makePage(
    page.map(({ skill, match, length, foldedLength }) =>
      searchResult(skill, match, length, foldedLength)
    ),
    matches.length,
    offset
  );
}
