import {
  descriptionLine,
  offeredToAgents,
  type SkillSummary,
} from "./skill-search.js";

/** About 4,000 tokens. Claude Code cuts the description of a tool found through
 * tool search at 16,384 characters, which used to hide the end of a long list
 * without telling the model. It cuts at 4,096 when tool search is off. */
export const DEFAULT_MENU_CHARS = 16_000;
const MIN_MENU_CHARS = 1000;
/** Below this length a description no longer tells similar skills apart. */
const MIN_DESCRIPTION_CHARS = 40;
const MAX_DESCRIPTION_CHARS = 1024;
/** Some clients cut long descriptions, so this comes before the list. */
const ADVICE =
  "Load the full instructions for a skill using its exact directory name. " +
  "Call search_skills to find a skill by keyword.\n\n";

export function menuSize(chars = DEFAULT_MENU_CHARS): number {
  if (!Number.isSafeInteger(chars) || chars < MIN_MENU_CHARS)
    throw new Error(
      `--menu-chars must be an integer of at least ${MIN_MENU_CHARS}`
    );
  return chars;
}

/** The get_skill description, including its list, in at most `maxChars`. */
export function menuDescription(
  catalog: SkillSummary[],
  maxChars: number
): string {
  return ADVICE + skillMenu(catalog, maxChars - ADVICE.length);
}

/**
 * List the catalog for a tool description. When it is too long, give every
 * skill the same shorter limit, then fall back to names, and only then leave
 * skills out. Say what is missing so the model knows to search. Skills that
 * only a person may start are never listed.
 */
export function skillMenu(catalog: SkillSummary[], maxChars: number): string {
  if (!catalog.length) return "No skills currently available.";
  const skills = catalog.filter(offeredToAgents);
  if (!skills.length)
    return "Only the user may start the installed skills. Wait until they ask for one by name.";
  const render = (heading: string, limit: number) =>
    [heading, ...skills.map((skill) => descriptionLine(skill, limit))].join(
      "\n"
    );
  const full = render("Available skills:", MAX_DESCRIPTION_CHARS);
  if (full.length <= maxChars) return full;

  let low = MIN_DESCRIPTION_CHARS;
  let high = MAX_DESCRIPTION_CHARS;
  let shortened: string | undefined;
  while (low <= high) {
    const limit = Math.floor((low + high) / 2);
    const menu = render(
      "Available skills, with shortened descriptions:",
      limit
    );
    if (menu.length <= maxChars) {
      shortened = menu;
      low = limit + 1;
    } else high = limit - 1;
  }
  if (shortened) return shortened;

  const names = skills.map(({ name }) => `- ${name}`);
  const menu = ["Available skills, by name only:", ...names].join("\n");
  if (menu.length <= maxChars) return menu;

  const heading = (shown: number) =>
    `First ${shown} of ${skills.length} skills, by name only. Use search_skills to find the others.`;
  // The largest count has the longest heading.
  let used = heading(skills.length).length;
  let shown = 0;
  while ((used += names[shown].length + 1) <= maxChars) shown++;
  return [heading(shown), ...names.slice(0, shown)].join("\n");
}
