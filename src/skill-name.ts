/** Every displayed key must survive a round trip through the MCP name argument. */
export function isSkillName(name: string): boolean {
  return (
    !!name &&
    name === name.trim() &&
    name !== "." &&
    name !== ".." &&
    !/[\\/\p{Cc}]/u.test(name)
  );
}

const { compare } = new Intl.Collator("en");

/** The order also decides which copy of a skill wins, so it must not depend on
 * the language of the computer. Two names are never equal, because "é" can be
 * stored in two ways. */
export const compareNames = (a: string, b: string): number =>
  compare(a, b) || Number(a > b) - Number(a < b);

/** The Agent Skills format allows no other names, up to 64 characters long. */
export function isKebabCase(name: string): boolean {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name);
}

/**
 * Validate and normalize a `skill_name` tool argument.
 *
 * Tool arguments arrive untyped over the wire, so the name is checked here
 * before it is ever used to build a filesystem path. Path separators are
 * rejected outright: a skill name always identifies a single directory inside
 * a configured skills directory, never a path into one.
 *
 * @param value - The raw `skill_name` argument from the tool call
 * @returns The trimmed skill name
 * @throws {Error} If the value is missing, not a string, or not a plain name
 *
 * @example
 * ```typescript
 * requireSkillName("code-reviewer"); // 'code-reviewer'
 * requireSkillName("../../etc");     // throws
 * ```
 */
export function requireSkillName(value: unknown): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error("skill_name is required and must be a non-empty string");
  }

  const skillName = value.trim();

  if (!isSkillName(skillName)) {
    throw new Error(
      `Invalid skill_name "${skillName}". A skill name is a single directory name, not a path.`
    );
  }

  return skillName;
}

/** Lowercasing a Greek word and a partial prefix can produce different forms
 * of sigma. Treat them as the same letter when matching names and text. */
export function foldSkillText(text: string, form: "NFC" | "NFD" = "NFC") {
  return text.normalize(form).toLowerCase().replaceAll("ς", "σ");
}

/** A search ignores accents on Latin letters. In other scripts, such as Japanese
 * or Hindi, a mark makes a different letter. */
export function foldSearchText(text: string): string {
  return foldSkillText(
    text.normalize("NFD").replace(/(?<=\p{sc=Latin})\p{Mn}+/gu, "")
  );
}

/** Compare a single insertion, deletion, replacement or transposition in
 * linear time. Work with code points so an emoji counts as one character. */
export function oneEdit(a: string[], b: string[]) {
  if (a.length > b.length) [a, b] = [b, a];
  if (b.length - a.length > 1) return false;
  let at = 0;
  while (at < a.length && a[at] === b[at]) at++;
  if (a.length !== b.length)
    return a.slice(at).join("") === b.slice(at + 1).join("");
  if (a[at] === b[at + 1] && a[at + 1] === b[at]) at++;
  return a.slice(at + 1).join("") === b.slice(at + 1).join("");
}

/** Suggest actual keys without reading prompts or changing name resolution. */
export function similarSkillNames(input: string, names: string[]) {
  if (!isSkillName(input)) return [];
  const fold = (name: string) => foldSkillText(name).replace(/[-_\s]+/g, "-");
  const key = fold(input);
  let target: string[] | undefined;
  const equivalent: string[] = [];
  const near: string[] = [];
  const limit = 3;
  for (const name of names) {
    const candidate = fold(name);
    if (candidate === key) {
      equivalent.push(name);
      if (equivalent.length === limit) break;
    } else if (
      near.length < limit &&
      Math.abs(candidate.length - key.length) <= 2
    ) {
      target ??= Array.from(key);
      if (target.length >= 4 && oneEdit(target, Array.from(candidate)))
        near.push(name);
    }
  }
  return [...equivalent, ...near].slice(0, limit);
}
