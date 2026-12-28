import type { BigIntStats, Dirent } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import type { SkillLoaderOptions, SkillLocation } from "./types.js";
import { compareNames, isSkillName } from "./skill-name.js";
import type { SkillSummary } from "./skill-search.js";

const DEFAULT_MAX_DEPTH = 8;
const CONCURRENCY = 8;

/** Bound pending filesystem work while preserving the input order. */
export async function mapConcurrent<T, U>(
  values: readonly T[],
  visit: (value: T) => Promise<U>
): Promise<U[]> {
  const results = new Array<U>(values.length);
  let next = 0;
  async function worker() {
    while (next < values.length) {
      const index = next++;
      results[index] = await visit(values[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CONCURRENCY, values.length) }, worker)
  );
  return results;
}

interface ScanObserver {
  error(path: string, error: NodeJS.ErrnoException): void;
  shadowed(name: string, previous: SkillLocation): void;
}

/** Include both file identity and timestamps for replacements and in-place edits. */
export function fileRevision(stat: BigIntStats): string {
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
}

/** Only a disk that ignores case finds a skill in "skill.md". */
const MAIN_FILE = /^skill\.md$/i;

/** Explain why a folder that should hold a skill has no SKILL.md. */
async function reportMissing(dir: string, observer: ScanObserver) {
  let entry = dir;
  try {
    const files = await fs.readdir(dir);
    const name = files.includes("SKILL.md")
      ? "SKILL.md"
      : files.find((file) => MAIN_FILE.test(file));
    if (!name) return;
    entry = path.join(dir, name);
    await fs.stat(entry);
    if (name !== "SKILL.md")
      observer.error(entry, new Error("Rename this file to SKILL.md"));
  } catch (error) {
    // The folder around this entry does list it.
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      observer.error(
        entry,
        new Error("The target of this link does not exist")
      );
  }
}

async function skillRevision(
  dir: string,
  observer?: ScanObserver
): Promise<string | undefined> {
  try {
    const stat = await fs.stat(path.join(dir, "SKILL.md"), { bigint: true });
    if (!stat.isFile()) {
      observer?.error(
        path.join(dir, "SKILL.md"),
        new Error("Expected a regular file")
      );
      return;
    }
    return fileRevision(stat);
  } catch (error) {
    const err = error as NodeJS.ErrnoException;
    if (err.code !== "ENOENT" && err.code !== "ENOTDIR")
      observer?.error(path.join(dir, "SKILL.md"), err);
    else if (observer) await reportMissing(dir, observer);
    return;
  }
}

/** A root's directory entries can be reused until its membership changes.
 * Always probe the selected manifests again, including higher-priority roots. */
export type DirectoryIndex = Map<
  string,
  {
    revision: string;
    entries: Map<string, Dirent>;
  }
>;

type Selection = { index: DirectoryIndex } & (
  { names: Set<string> } | { matches: (name: string) => boolean }
);

async function selectedEntries(
  root: string,
  selection: Selection,
  found: SkillRegistry
) {
  const { index } = selection;
  const revision = fileRevision(await fs.stat(root, { bigint: true }));
  let current = index.get(root);
  if (current?.revision !== revision) {
    const entries = await fs.readdir(root, { withFileTypes: true });
    current = {
      revision,
      entries: new Map(entries.map((entry) => [entry.name, entry])),
    };
    index.set(root, current);
  }
  const matches = [];
  if ("names" in selection) {
    for (const name of selection.names) {
      const entry = current.entries.get(name);
      if (entry && !found.has(name)) matches.push(entry);
    }
  } else {
    for (const [name, entry] of current.entries) {
      if (!found.has(name) && selection.matches(name)) matches.push(entry);
    }
  }
  return matches;
}

export interface DiscoveredSkill extends SkillLocation {
  /** The directory name, which is also the key in the registry. */
  name: string;
  revision: string;
  summary?: Promise<SkillSummary>;
}

export type SkillRegistry = Map<string, DiscoveredSkill>;

/**
 * Probe siblings in parallel, then apply their results in traversal order.
 * A slow disk or link must never change which directory wins a collision.
 */
export async function scanSkills(
  roots: string[],
  options: SkillLoaderOptions,
  previous: SkillRegistry,
  {
    observer,
    selection,
  }: { observer?: ScanObserver; selection?: Selection } = {}
): Promise<SkillRegistry> {
  const registry: SkillRegistry = new Map();
  const hidden = new Set(options.includeHiddenDirs);
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;

  async function scan(
    root: string,
    dir: string,
    depth: number,
    visited: Map<string, number>
  ) {
    let entries;
    try {
      entries = selection
        ? await selectedEntries(root, selection, registry)
        : await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      selection?.index.delete(root);
      if (observer) observer.error(dir, error as NodeJS.ErrnoException);
      else if (
        depth === 0 &&
        (error as NodeJS.ErrnoException).code !== "ENOENT"
      ) {
        console.error(
          `Error reading directory ${root}: ${(error as Error).message}`
        );
      }
      return;
    }

    const candidates = entries
      .filter(
        (entry) =>
          (entry.isDirectory() || entry.isSymbolicLink()) &&
          // The parent already looked for this file.
          !MAIN_FILE.test(entry.name) &&
          (!options.recursive ||
            !entry.name.startsWith(".") ||
            hidden.has(entry.name))
      )
      .sort((a, b) => compareNames(a.name, b.name));

    const probes = await mapConcurrent(candidates, async (entry) => {
      const child = path.join(dir, entry.name);
      const revision = await skillRevision(child, observer);
      // Avoid descending into links to ordinary files in recursive scans.
      if (!revision && entry.isSymbolicLink() && options.recursive) {
        try {
          if (!(await fs.stat(child)).isDirectory()) return;
        } catch {
          return;
        }
      }
      // A successful SKILL.md stat already establishes that the parent is a
      // directory. Only resolve real paths when checking for cycles.
      if (!revision && (!options.recursive || depth >= maxDepth)) return;
      let real: string | undefined;
      if (!revision || entry.isSymbolicLink()) {
        try {
          real = await fs.realpath(child);
        } catch (error) {
          observer?.error(child, error as NodeJS.ErrnoException);
          return;
        }
      }
      return { name: entry.name, child, revision, real };
    });

    // Ordinary flat entries cannot lead to a cycle. Resolve the root only
    // when a group or symlink actually needs its canonical identity.
    if (depth === 0 && probes.some((probe) => probe?.real)) {
      try {
        visited.set(await fs.realpath(root), 0);
      } catch (error) {
        observer?.error(root, error as NodeJS.ErrnoException);
        return;
      }
    }

    for (const probe of probes) {
      if (!probe) continue;
      // A longer alias can reach the depth bound before the canonical route.
      // Revisit a group only if this route leaves more depth to explore.
      if (probe.real && (visited.get(probe.real) ?? Infinity) <= depth + 1)
        continue;
      if (probe.revision) {
        if (!isSkillName(probe.name)) {
          observer?.error(
            probe.child,
            new Error(
              "Skill directory name cannot be used as an MCP skill_name"
            )
          );
          continue;
        }
        const overridden = registry.get(probe.name);
        if (overridden) observer?.shadowed(probe.name, overridden);
        const known = previous.get(probe.name);
        const unchanged =
          known?.path === probe.child &&
          known.source === root &&
          known.revision === probe.revision;
        registry.set(
          probe.name,
          unchanged
            ? known
            : {
                name: probe.name,
                path: probe.child,
                source: root,
                revision: probe.revision,
              }
        );
      } else if (probe.real) {
        visited.set(probe.real, depth + 1);
        await scan(root, probe.child, depth + 1, visited);
      }
    }
  }

  // Direct lookups in flat catalogs still match the actual directory entry
  // (including case). Never construct a path from an unchecked input name.
  for (const root of selection ? [...roots].reverse() : roots) {
    await scan(root, root, 0, new Map());
    if (
      selection &&
      "names" in selection &&
      registry.size === selection.names.size
    )
      break;
  }
  return registry;
}
