import fs from "node:fs/promises";
import path from "node:path";
import {
  NOT_UTF8,
  parseSkillDocument,
  readTextToCheck,
  type SkillDocument,
} from "./skill-document.js";
import { isKebabCase } from "./skill-name.js";

/** Fields in the Agent Skills format, https://agentskills.io/specification. */
const STANDARD_FIELDS = new Set([
  "name",
  "description",
  "license",
  "compatibility",
  "metadata",
  "allowed-tools",
]);

/** Accept the usual ways to say when a skill applies, not only "Use when". */
const TRIGGER_PHRASE =
  /\b(?:used?|triggers?|triggered|activates?)\b[^.]{0,40}\b(?:when(?:ever)?|any ?time|before|after|if)\b|\buse (?:this |the |it )?(?:skill )?(?:for|to|on)\b|\btriggers? (?:with|on)\b/i;

/** Descriptions in other languages say this in words we cannot check. */
const NOT_ENGLISH = /(?![a-z])\p{L}/iu;

/** Chinese, Japanese and Korean need about half as many characters. */
const DENSE_SCRIPT =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

const RESERVED_NAMES = new Set([
  "get_skill",
  "search_skills",
  "get_skill_file",
  "list_skill_files",
  "validate_skill",
  "evaluate_skill",
]);

/**
 * Problems in optional fields. This server loads the skill anyway, but strict
 * clients refuse it.
 */
export function optionalFieldProblems({
  compatibility,
  metadata,
}: SkillDocument["frontmatter"]): string[] {
  const problems = [];
  if (
    compatibility !== undefined &&
    (typeof compatibility !== "string" ||
      !compatibility.trim() ||
      Array.from(compatibility).length > 500)
  )
    problems.push("compatibility should be a string of 1 to 500 characters");
  if (
    metadata !== undefined &&
    (!metadata ||
      typeof metadata !== "object" ||
      Array.isArray(metadata) ||
      !Object.values(metadata).every((value) => typeof value === "string"))
  )
    problems.push(
      "metadata should map names to text, with quotes around numbers"
    );
  return problems;
}

export interface SkillValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

/** Pass the directory name to also compare it with the frontmatter name. */
export function validateSkillContent(
  content: string,
  directory?: string
): SkillValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  let parsed: SkillDocument;
  try {
    parsed = parseSkillDocument(content);
  } catch (error) {
    return {
      valid: false,
      errors: [(error as Error).message],
      warnings,
    };
  }

  for (const field of parsed.unquoted)
    errors.push(
      `Put quotes around the whole value of "${field}". Other clients cannot read the header otherwise.`
    );
  if (/^\uFEFF?---[ \t]/.test(content))
    warnings.push(
      "Remove the spaces after the first ---. Some clients do not find the header otherwise."
    );
  const { name, description, license } = parsed.frontmatter;
  if (typeof name !== "string" || name.trim().length === 0) {
    errors.push('SKILL.md frontmatter must include non-empty "name" field');
  } else {
    if (name.length > 64) {
      errors.push("Skill name must be 64 characters or fewer");
    }
    if (!isKebabCase(name)) {
      errors.push(
        "Skill name must be kebab-case (lowercase letters, numbers, hyphens)"
      );
    }
    if (RESERVED_NAMES.has(name)) {
      errors.push(`Skill name "${name}" is reserved`);
    }
    if (directory !== undefined && name !== directory) {
      warnings.push(
        `Name "${name}" differs from its directory "${directory}". Tools use the directory name.`
      );
    }
  }

  if (typeof description !== "string" || description.trim().length === 0) {
    errors.push(
      'SKILL.md frontmatter must include non-empty "description" field'
    );
  } else {
    if (Array.from(description).length > 1024) {
      errors.push("Skill description must be 1024 characters or fewer");
    }
    if (/[<>]/.test(description)) {
      warnings.push(
        "Description contains angle brackets (< or >), which some clients reject."
      );
    }

    const dense = description.match(DENSE_SCRIPT)?.length ?? 0;
    if (description.length + dense < 50) {
      warnings.push(
        "Description is short (< 50 chars). Add more detail to improve skill routing."
      );
    }

    if (!TRIGGER_PHRASE.test(description) && !NOT_ENGLISH.test(description)) {
      warnings.push(
        'Description should include a "Use when ..." trigger phrase.'
      );
    }
  }

  // Optional fields never stop this server from loading a skill. Point out
  // values and keys that other clients can ignore or refuse.
  if (license !== undefined && typeof license !== "string")
    warnings.push("license should be a string");
  const tools = parsed.frontmatter["allowed-tools"];
  if (tools !== undefined && typeof tools !== "string")
    warnings.push(
      "allowed-tools should be a string with spaces between the tools"
    );
  warnings.push(...optionalFieldProblems(parsed.frontmatter));
  const manual = parsed.frontmatter["disable-model-invocation"];
  if (manual !== undefined && typeof manual !== "boolean")
    warnings.push("disable-model-invocation should be true or false");
  const extra = Object.keys(parsed.frontmatter).filter(
    (key) => !STANDARD_FIELDS.has(key)
  );
  if (extra.length)
    warnings.push(
      `Not part of the Agent Skills format, so some clients ignore or reject it: ${extra.join(", ")}`
    );

  if (parsed.body.length === 0) {
    warnings.push("No content found after frontmatter.");
  }

  return {
    valid: errors.length === 0,
    errors,
    warnings,
  };
}

export async function validateSkillFile(
  skillFilePath: string
): Promise<SkillValidationResult> {
  try {
    const content = await readTextToCheck(skillFilePath);
    if (content === undefined)
      return { valid: false, errors: [NOT_UTF8], warnings: [] };
    const dir = path.dirname(path.resolve(skillFilePath));
    const result = validateSkillContent(content, path.basename(dir));
    // A disk that ignores case also opens "skill.md" under this name.
    const files = await fs.readdir(dir).catch(() => ["SKILL.md"]);
    const file = path.basename(skillFilePath);
    if (/^skill\.md$/i.test(file) && !files.includes("SKILL.md"))
      result.warnings.push(
        "The file should be named exactly SKILL.md. Linux does not find it otherwise."
      );
    return result;
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code === "ENOENT") {
      return {
        valid: false,
        errors: [`SKILL.md not found: ${skillFilePath}`],
        warnings: [],
      };
    }

    return {
      valid: false,
      errors: [
        `Failed to read SKILL.md (${skillFilePath}): ${(error as Error).message}`,
      ],
      warnings: [],
    };
  }
}
