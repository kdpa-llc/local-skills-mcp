import fs from "node:fs/promises";
import path from "node:path";
import { mapConcurrent, scanSkills } from "./skill-discovery.js";
import { compareNames } from "./skill-name.js";
import {
  validateSkillFile,
  type SkillValidationResult,
} from "./skill-validator.js";
import type { SkillLoaderOptions, SkillLocation } from "./types.js";

export interface SkillCheck extends SkillLocation, SkillValidationResult {
  name: string;
  shadowed: string[];
}

export interface CatalogCheck {
  valid: boolean;
  directories: string[];
  errors: string[];
  /** Likely mistakes in the choice of directories. */
  warnings: string[];
  skills: SkillCheck[];
}

/** Enough for "team/skill" and "company/team/skill", also in a large folder. */
const HINT_DEPTH = 2;

/** Explain a directory that gives no skills because of a wrong path or option. */
async function hint(
  root: string,
  options: SkillLoaderOptions
): Promise<string | undefined> {
  const names: string[] = await fs.readdir(root).catch(() => []);
  if (names.some((name) => /^skill\.md$/i.test(name)))
    return `${root} is a skill itself. Use the folder that contains it.`;
  if (options.recursive || !names.length) return;
  const nested = { recursive: true, maxDepth: HINT_DEPTH };
  if ((await scanSkills([root], nested, new Map())).size)
    return `${root} has skills in subfolders only. Add --recursive to use them.`;
}

/** Load the MCP packages only for this part of the check. */
async function refusedNatively(dirs: string[], options: SkillLoaderOptions) {
  const { refusedSkills } = await import("./native-skills.js");
  const { SkillLoader } = await import("./skill-loader.js");
  return refusedSkills(new SkillLoader(dirs, options));
}

/**
 * Validate the same winning files the server would serve, without running
 * evals. With `nativeSkills`, also warn about a skill that is left out there.
 */
export async function checkSkills(
  directories: string[],
  options: SkillLoaderOptions & { nativeSkills?: boolean } = {},
  optionalRoots: string[] = []
): Promise<CatalogCheck> {
  const errors: string[] = [];
  const shadowed = new Map<string, string[]>();
  const used = new Set<string>();
  const unreadable = new Set<string>();
  const registry = await scanSkills(directories, options, new Map(), {
    observer: {
      error(file, error) {
        if (error.code === "ENOENT" && optionalRoots.includes(file)) return;
        unreadable.add(file);
        errors.push(`${file} — ${error.code ?? error.message}`);
      },
      shadowed(name, previous) {
        const paths = shadowed.get(name) ?? [];
        paths.push(previous.path);
        shadowed.set(name, paths);
        used.add(previous.source);
      },
    },
  });

  if (!registry.size)
    errors.push(
      "No skills discovered. Check your directories and discovery options."
    );
  for (const { source } of registry.values()) used.add(source);
  const hints = await Promise.all(
    directories.filter((dir) => !used.has(dir)).map((dir) => hint(dir, options))
  );
  const refused = options.nativeSkills
    ? await refusedNatively(
        directories.filter((dir) => !unreadable.has(dir)),
        options
      )
    : undefined;
  const entries = Array.from(registry).sort(([a], [b]) => compareNames(a, b));
  const skills = await mapConcurrent(entries, async ([name, location]) => {
    const result = await validateSkillFile(
      path.join(location.path, "SKILL.md")
    );
    const reason = refused?.get(location.path);
    if (reason && result.valid)
      result.warnings.push(`Not offered as a native skill: ${reason}`);
    return {
      name,
      path: location.path,
      source: location.source,
      shadowed: shadowed.get(name) ?? [],
      ...result,
    };
  });

  return {
    valid: !errors.length && skills.every((skill) => skill.valid),
    directories,
    errors: errors.sort(),
    warnings: hints.filter((text) => text !== undefined),
    skills,
  };
}

/** Indent every line, so that text from a skill never looks like a new row. */
const message = (label: string, text: string) =>
  `${label}: ${text.trimEnd().replace(/\n(?!\n)/g, "\n    ")}`;

/** Keep prompt bodies out of both the terminal output and the JSON report. */
export function formatCheck(report: CatalogCheck): string {
  const output = ["Skill directories (lowest to highest priority)"];
  for (const dir of report.directories) output.push(`  ${dir}`);
  for (const error of report.errors) output.push(message("Error", error));
  for (const warning of report.warnings)
    output.push(message("Warning", warning));
  let invalid = 0;
  let warnings = report.warnings.length;
  for (const skill of report.skills) {
    if (!skill.valid) invalid++;
    warnings += skill.warnings.length;
    output.push(
      `${skill.valid ? "OK" : "INVALID"}  ${skill.name}  ${skill.path}`
    );
    for (const other of skill.shadowed) output.push(`  Overrides ${other}`);
    for (const error of skill.errors) output.push(message("  Error", error));
    for (const warning of skill.warnings)
      output.push(message("  Warning", warning));
  }
  output.push(
    `Checked ${report.skills.length} skills. Invalid skills: ${invalid}. Warnings: ${warnings}. Discovery errors: ${report.errors.length}.`
  );
  return output.join("\n");
}
