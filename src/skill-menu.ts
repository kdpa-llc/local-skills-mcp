import { descriptionLine, type SkillSummary } from "./skill-search.js";

/** About 4,000 tokens. Claude Code cuts a tool description at 16,384 characters,
 * which used to hide the end of a long list without telling the model. */
export const DEFAULT_MENU_CHARS = 16_000;
const MIN_MENU_CHARS = 1000;
/** Below this length a description no longer tells similar skills apart. */
const MIN_DESCRIPTION_CHARS = 40;
const MAX_DESCRIPTION_CHARS = 1024;

export function menuSize(chars = DEFAULT_MENU_CHARS): number {
  if (!Number.isSafeInteger(chars) || chars < MIN_MENU_CHARS)
    throw new Error(
      `--menu-chars must be an integer of at least ${MIN_MENU_CHARS}`
    );
  return chars;
}

/**
 * List the catalog for a tool description. When it is too long, give every
 * skill the same shorter limit, then fall back to names, and only then leave
 * skills out. Say what is missing so the model knows to search.
 */
export function skillMenu(skills: SkillSummary[], maxChars: number): string {
  const render = (limit: number) =>
    skills.map((skill) => descriptionLine(skill, limit));
  const size = (lines: string[]) =>
    lines.reduce((sum, line) => sum + line.length + 1, 0);

  let lines = render(MAX_DESCRIPTION_CHARS);
  if (size(lines) <= maxChars) return `Available skills:\n${lines.join("\n")}`;

  let low = MIN_DESCRIPTION_CHARS;
  let high = MAX_DESCRIPTION_CHARS;
  let shortened: string[] | undefined;
  while (low <= high) {
    const limit = Math.floor((low + high) / 2);
    lines = render(limit);
    if (size(lines) <= maxChars) {
      shortened = lines;
      low = limit + 1;
    } else high = limit - 1;
  }
  if (shortened)
    return `Available skills, with shortened descriptions:\n${shortened.join("\n")}`;

  const names = skills.map(({ name }) => `- ${name}`);
  let used = 0;
  const shown = names.findIndex((line) => (used += line.length + 1) > maxChars);
  if (shown < 0) return `Available skills, by name only:\n${names.join("\n")}`;
  return `First ${shown} of ${skills.length} skills, by name only. Use search_skills to find the others.\n${names.slice(0, shown).join("\n")}`;
}
