import path from "node:path";
import { mapConcurrent, scanSkills } from "./skill-discovery.js";
import { ManifestReader } from "./skill-manifest.js";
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
  skills: SkillCheck[];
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
  const registry = await scanSkills(directories, options, new Map(), {
    observer: {
      error(file, error) {
        if (error.code === "ENOENT" && optionalRoots.includes(file)) return;
        errors.push(`${file} — ${error.code ?? error.message}`);
      },
      shadowed(name, previous) {
        const paths = shadowed.get(name) ?? [];
        paths.push(previous.path);
        shadowed.set(name, paths);
      },
    },
  });

  if (!registry.size)
    errors.push(
      "No skills discovered. Check your directories and discovery options."
    );
  const manifests = options.nativeSkills ? new ManifestReader() : undefined;
  const entries = Array.from(registry).sort(([a], [b]) => a.localeCompare(b));
  const skills = await mapConcurrent(entries, async ([name, location]) => {
    const result = await validateSkillFile(
      path.join(location.path, "SKILL.md")
    );
    if (manifests && result.valid)
      await manifests.read(name, location.path).catch((error: Error) => {
        result.warnings.push(`Not offered as a native skill: ${error.message}`);
      });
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
    skills,
  };
}

/** Keep prompt bodies out of both the terminal output and the JSON report. */
export function formatCheck(report: CatalogCheck): string {
  const output = ["Skill directories (lowest to highest priority)"];
  for (const dir of report.directories) output.push(`  ${dir}`);
  for (const error of report.errors) output.push(`Error: ${error}`);
  let invalid = 0;
  let warnings = 0;
  for (const skill of report.skills) {
    if (!skill.valid) invalid++;
    warnings += skill.warnings.length;
    output.push(
      `${skill.valid ? "OK" : "INVALID"}  ${skill.name}  ${skill.path}`
    );
    for (const other of skill.shadowed) output.push(`  Overrides ${other}`);
    for (const error of skill.errors) output.push(`  Error: ${error}`);
    for (const warning of skill.warnings) output.push(`  Warning: ${warning}`);
  }
  output.push(
    `Checked ${report.skills.length} skills. Invalid skills: ${invalid}. Warnings: ${warnings}. Discovery errors: ${report.errors.length}.`
  );
  return output.join("\n");
}
