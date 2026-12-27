import {
  listFiles,
  normalizeSkillPath,
  readFileInsideSkill,
} from "./skill-files.js";
import { foldSkillText, isSkillName, similarSkillNames } from "./skill-name.js";
import { DEFAULT_LIMIT, makePage, pageSize } from "./pagination.js";
import path from "path";
import {
  hasOnRequestLine,
  parseSkillDocument,
  readSkillMetadata,
  readSkillPrefix,
  readSkillText,
  requireMetadata,
} from "./skill-document.js";
import {
  type DirectoryIndex,
  mapConcurrent,
  scanSkills,
  type DiscoveredSkill,
  type SkillRegistry,
} from "./skill-discovery.js";
import {
  descriptionLine,
  matchMode,
  offeredToAgents,
  type SkillMatchMode,
  rankedPage,
  searchResult,
  type SkillSummary,
} from "./skill-search.js";
import type {
  Skill,
  SkillLocation,
  Page,
  SkillFileEntry,
  SkillFileReadOptions,
  SkillFilePage,
  SkillLoaderOptions,
  SkillMetadata,
  SkillSearchResult,
  SkillSearchPage,
} from "./types.js";

async function summarize(
  name: string,
  skill: DiscoveredSkill
): Promise<SkillSummary> {
  const mark = { disableModelInvocation: true };
  let content = "";
  try {
    content = await readSkillPrefix(
      path.join(skill.path, "SKILL.md"),
      "metadata"
    );
    const metadata = requireMetadata(parseSkillDocument(content));
    return {
      name,
      title: metadata.name,
      description: metadata.description
        .replace(/\s+/g, " ")
        .trim()
        .normalize("NFC"),
      source: skill.source,
      ...(metadata.disableModelInvocation && mark),
    };
  } catch {
    // Retry a failed read next time. Malformed skills remain findable by name.
    delete skill.summary;
    return {
      name,
      title: "",
      description: "",
      source: skill.source,
      ...(hasOnRequestLine(content) && mark),
    };
  }
}

function readSummary([name, skill]: [
  string,
  DiscoveredSkill,
]): Promise<SkillSummary> {
  // Overlapping searches share the same read and single-line summary.
  skill.summary ??= summarize(name, skill);
  return skill.summary;
}

/**
 * Manages skill discovery and loading across multiple directories.
 *
 * SkillLoader is responsible for:
 * - Discovering skills in configured directories (including symlinked skill directories)
 * - Optional bounded recursive discovery for grouped skill directories
 * - Loading and parsing SKILL.md files with YAML frontmatter
 * - Searching discovered skills and safely reading sibling skill files
 *
 * Skills are loaded fresh from disk on each request to support hot reload.
 */
export class SkillLoader {
  private skillsPaths: string[];
  private options: SkillLoaderOptions;
  private skillRegistry: SkillRegistry = new Map();
  private discovering?: Promise<SkillRegistry>;
  private directoryIndex: DirectoryIndex = new Map();
  private batch?: { names: Set<string>; result: Promise<SkillRegistry> };

  /**
   * Creates a new SkillLoader instance.
   *
   * @param skillsPaths - Array of directory paths to search for skills
   * @param options - Optional discovery settings (recursive scanning, depth limit, hidden dirs)
   */
  constructor(skillsPaths: string[], options: SkillLoaderOptions = {}) {
    this.skillsPaths = [...skillsPaths];
    this.options = {
      ...options,
      includeHiddenDirs: options.includeHiddenDirs?.slice(),
    };
  }

  /** Concurrent callers share a scan, never a registry under construction. */
  private refresh(): Promise<SkillRegistry> {
    this.discovering ??= scanSkills(
      this.skillsPaths,
      this.options,
      this.skillRegistry
    )
      .then((registry) => {
        this.skillRegistry = registry;
        return registry;
      })
      .finally(() => {
        this.discovering = undefined;
      });
    return this.discovering;
  }

  /** Batch requests made in the same turn. A pending full scan takes priority. */
  private async findFlatSkill(name: string) {
    if (!this.batch) {
      const names = new Set<string>();
      const result = Promise.resolve().then(() => {
        this.batch = undefined;
        return (
          this.discovering ??
          scanSkills(this.skillsPaths, {}, this.skillRegistry, {
            selection: { names, index: this.directoryIndex },
          })
        );
      });
      this.batch = { names, result };
    }
    const { names, result } = this.batch;
    names.add(name);
    return (await result).get(name);
  }

  /** Grouped skills can be hidden by a new SKILL.md at any ancestor. */
  private async resolveSkillInfo(skillName: string): Promise<SkillLocation> {
    if (
      !this.options.recursive &&
      !this.discovering &&
      isSkillName(skillName)
    ) {
      const found = await this.findFlatSkill(skillName);
      if (found) return found;
    }

    // Full discovery supplies suggestions on a miss and is required for groups.
    const registry = await this.refresh();
    const location = registry.get(skillName);
    if (!location) {
      throw new Error(
        `Skill ${JSON.stringify(skillName)} not found. ${await this.describeAvailableSkills(skillName, registry)}`
      );
    }
    return location;
  }

  /**
   * Build a human-readable hint listing what is currently available. Count the
   * skills that only a person may start, but do not name them.
   */
  private async describeAvailableSkills(
    requested: string,
    registry: SkillRegistry
  ): Promise<string> {
    const available = Array.from(registry.keys()).sort();
    if (available.length === 0) {
      return `No skills were discovered in: ${this.skillsPaths.join(", ") || "(no directories configured)"}`;
    }

    const suggestions = similarSkillNames(requested, available);
    if (suggestions.length)
      return `Did you mean ${suggestions.map((name) => JSON.stringify(name)).join(" or ")}?`;

    const MAX_LISTED = 25;
    const listed = (await mapConcurrent(Array.from(registry), readSummary))
      .filter(offeredToAgents)
      .map(({ name }) => name)
      .sort()
      .slice(0, MAX_LISTED);
    if (!listed.length) return "Use the exact name of a skill.";
    const remainder = available.length - listed.length;
    return remainder > 0
      ? `Available skills: ${listed.join(", ")} (and ${remainder} more)`
      : `Available skills: ${listed.join(", ")}`;
  }

  /**
   * Discover all available skills aggregated from all directories.
   *
   * Scans all configured directories for subdirectories (including symlinks to
   * directories) containing SKILL.md files. Later directories override earlier
   * ones for duplicate skill names. A prefix narrows a flat scan before
   * accessing manifests. Full and recursive scans refresh the whole registry.
   *
   * @param prefix - Optional case-insensitive directory name prefix.
   * @returns Original directory names in sorted order.
   */
  async discoverSkills(prefix = ""): Promise<string[]> {
    if (!prefix) return Array.from((await this.refresh()).keys()).sort();
    // A user can pause between a base letter and its combining mark.
    const folded = foldSkillText(prefix, "NFD");
    const matches = (name: string) =>
      name.startsWith(prefix) || foldSkillText(name, "NFD").startsWith(folded);

    // A group can have a different name than every skill inside it.
    if (this.options.recursive || this.discovering)
      return Array.from((await this.refresh()).keys())
        .filter(matches)
        .sort();
    const registry = await scanSkills(
      this.skillsPaths,
      {},
      this.skillRegistry,
      {
        selection: { matches, index: this.directoryIndex },
      }
    );
    return Array.from(registry.keys()).sort();
  }

  /**
   * Load a specific skill by name, reading fresh from disk each time.
   *
   * Loads the SKILL.md file, parses YAML frontmatter, and validates metadata.
   * Skills are always read fresh to support hot reload of content changes.
   *
   * @param skillName - The name of the skill to load
   * @returns Promise resolving to the complete Skill object
   * @throws {Error} If skill is not found in registry or file cannot be loaded/parsed
   *
   * @example
   * ```typescript
   * const skill = await loader.loadSkill('code-reviewer');
   * console.log(skill.name);        // 'code-reviewer' (directory name, round-trips)
   * console.log(skill.title);       // 'Code Reviewer' (frontmatter name)
   * console.log(skill.description); // 'Expert code review assistant'
   * console.log(skill.content);     // Full skill prompt content
   * console.log(skill.source);      // '/home/user/.claude/skills'
   * ```
   *
   * @example
   * ```typescript
   * // Error handling
   * try {
   *   const skill = await loader.loadSkill('non-existent');
   * } catch (error) {
   *   console.error(error.message);
   *   // "Skill "non-existent" not found. Available skills: code-reviewer, test-generator"
   * }
   * ```
   */
  async loadSkill(skillName: string): Promise<Skill> {
    const skillInfo = await this.resolveSkillInfo(skillName);

    const skillFilePath = path.join(skillInfo.path, "SKILL.md");

    try {
      // Load and parse SKILL.md fresh from disk
      const document = parseSkillDocument(await readSkillText(skillFilePath));
      const metadata = requireMetadata(document);

      const skill: Skill = {
        // The registry is keyed on directory name, so that is the identity a
        // caller can feed back to get_skill. The frontmatter name is a label.
        name: skillName,
        title: metadata.name,
        description: metadata.description,
        content: document.body,
        path: skillInfo.path,
        source: skillInfo.source,
        ...(metadata.disableModelInvocation && {
          disableModelInvocation: true,
        }),
      };

      return skill;
    } catch (error) {
      throw new Error(
        `Failed to load skill "${skillName}": ${(error as Error).message}`,
        { cause: error }
      );
    }
  }

  /**
   * Get skill metadata without loading the full content.
   *
   * Lightweight operation that loads only the YAML frontmatter without
   * the full skill content. Useful for listing skills with descriptions.
   *
   * @param skillName - The name of the skill
   * @returns Promise resolving to metadata with source directory
   * @throws {Error} If skill is not found or metadata cannot be loaded
   *
   * @example
   * ```typescript
   * const metadata = await loader.getSkillMetadata('code-reviewer');
   * console.log(metadata.name);        // 'Code Reviewer'
   * console.log(metadata.description); // 'Expert code review assistant'
   * console.log(metadata.source);      // '/home/user/.claude/skills'
   * // Note: metadata does not include 'content' field
   * ```
   */
  async getSkillMetadata(
    skillName: string
  ): Promise<SkillMetadata & { source: string }> {
    const skillInfo = await this.resolveSkillInfo(skillName);

    const skillFilePath = path.join(skillInfo.path, "SKILL.md");

    try {
      const metadata = await readSkillMetadata(skillFilePath);
      return {
        ...metadata,
        source: skillInfo.source,
      };
    } catch (error) {
      throw new Error(
        `Failed to load metadata for skill "${skillName}": ${(error as Error).message}`,
        { cause: error }
      );
    }
  }

  /**
   * Resolve a skill's on-disk location without reading or parsing its file.
   *
   * Uses the same registry lookup as {@link loadSkill}, so a name can only ever
   * resolve to a directory that discovery actually found. Callers that need to
   * inspect a `SKILL.md` which may not parse — validation, for instance — can
   * use this instead of {@link loadSkill}, which would throw on malformed
   * frontmatter before they get the chance.
   *
   * @param skillName - The name of the skill to locate
   * @returns The skill's directory and the skills directory it came from
   * @throws {Error} If the skill is not found after a registry refresh
   *
   * @example
   * ```typescript
   * const { path, source } = await loader.getSkillLocation('code-reviewer');
   * // path:   '/home/user/.claude/skills/code-reviewer'
   * // source: '/home/user/.claude/skills'
   * ```
   */
  async getSkillLocation(skillName: string): Promise<SkillLocation> {
    const { path, source } = await this.resolveSkillInfo(skillName);
    return { path, source };
  }

  /**
   * Where every skill is, without opening a file. Directories with a higher
   * priority come first, and names are sorted within each directory.
   *
   * @internal
   */
  async listSkillLocations(): Promise<
    (SkillLocation & { name: string; revision: string })[]
  > {
    const rank = (source: string) => this.skillsPaths.lastIndexOf(source);
    return Array.from(await this.refresh())
      .map(([name, { path, source, revision }]) => ({
        name,
        path,
        source,
        revision,
      }))
      .sort(
        (a, b) =>
          rank(b.source) - rank(a.source) || a.name.localeCompare(b.name)
      );
  }

  /** Sorted metadata without prompt bodies. Malformed entries have empty titles and descriptions. */
  async listSkillSummaries(): Promise<SkillSummary[]> {
    const registry = await this.refresh();
    const entries = Array.from(registry).sort(([a], [b]) => a.localeCompare(b));
    const skills = await mapConcurrent(entries, readSummary);
    return skills.map((skill) => ({ ...skill }));
  }

  /** Full catalog for non-compact tools/list, with one line per skill. */
  async listSkillDescriptions(): Promise<string[]> {
    return (await this.listSkillSummaries()).map((skill) =>
      descriptionLine(skill)
    );
  }

  /** Search by directory name, display title, or description. */
  async searchSkills(
    query?: string,
    limit = DEFAULT_LIMIT,
    offset = 0,
    match: SkillMatchMode = "any"
  ): Promise<SkillSearchResult[]> {
    return (await this.searchSkillsPage(query, limit, offset, match)).results;
  }

  /**
   * Return one page plus the total and, if available, the next offset. Pass
   * `forAgent` to leave out the skills that only a person may start.
   */
  async searchSkillsPage(
    query?: string,
    limit = DEFAULT_LIMIT,
    offset = 0,
    match: SkillMatchMode = "any",
    forAgent = false
  ): Promise<SkillSearchPage> {
    const size = pageSize(limit, offset);
    const mode = matchMode(match);
    const phrase = query?.trim();
    if (!phrase && mode !== "any")
      throw new Error("A query is required for all or phrase matching");
    const registry = await this.refresh();
    const entries = Array.from(registry);
    if (phrase || forAgent) {
      let skills = await mapConcurrent(entries, readSummary);
      if (forAgent) skills = skills.filter(offeredToAgents);
      // Ranked results sort by relevance and break ties by name.
      if (phrase) return rankedPage(skills, phrase, offset, size, mode);
      skills.sort((a, b) => a.name.localeCompare(b.name));
      return makePage(
        skills.slice(offset, offset + size).map((skill) => searchResult(skill)),
        skills.length,
        offset
      );
    }

    // With no ranking to do, open only the files on the requested page.
    entries.sort(([a], [b]) => a.localeCompare(b));
    const page = entries.slice(offset, offset + size);
    const summaries = await mapConcurrent(page, readSummary);
    return makePage(
      summaries.map((skill) => searchResult(skill)),
      entries.length,
      offset
    );
  }

  /** Browse one directory without reading the file contents. */
  async listSkillFiles(
    skillName: string,
    relativePath = ".",
    limit = DEFAULT_LIMIT,
    offset = 0
  ): Promise<Page<SkillFileEntry>> {
    const relative = normalizeSkillPath(relativePath);
    const skill = await this.resolveSkillInfo(skillName);
    return listFiles(skill.path, skillName, relative, limit, offset);
  }

  /**
   * Read a UTF-8 text file located inside a discovered skill's directory.
   *
   * Rejects absolute paths, path traversal, symlink escapes outside the skill
   * directory, non-regular files, binary files, and files over 256 KiB.
   */
  async readSkillFile(
    skillName: string,
    relativePath: string
  ): Promise<{ path: string; content: string; bytes: number }> {
    const relative = normalizeSkillPath(relativePath);
    const skill = await this.resolveSkillInfo(skillName);
    const { path, content, bytes } = await readFileInsideSkill(
      skill.path,
      skillName,
      relative
    );
    return { path, content, bytes };
  }

  /**
   * Read up to 256 KiB at a time, ending on a complete UTF-8 code point.
   * Pass the returned nextOffset and version to continue reading the same file.
   */
  async readSkillFilePage(
    skillName: string,
    relativePath: string,
    options: SkillFileReadOptions = {}
  ): Promise<SkillFilePage> {
    const relative = normalizeSkillPath(relativePath);
    const skill = await this.resolveSkillInfo(skillName);
    return readFileInsideSkill(skill.path, skillName, relative, options);
  }

  /**
   * Get all skills directories being monitored.
   *
   * @returns Array of directory paths configured for this loader
   *
   * @example
   * ```typescript
   * const paths = loader.getSkillsPaths();
   * console.log(paths);
   * // Output: ['/home/user/.claude/skills', '/home/user/project/skills']
   * ```
   */
  getSkillsPaths(): string[] {
    return [...this.skillsPaths];
  }
}

/** Shared CLI and tool response. Unpaged reads reject oversized files. */
export async function readReference(
  loader: SkillLoader,
  name: string,
  relative: string,
  options: SkillFileReadOptions
) {
  const page = Object.values(options).some((value) => value !== undefined)
    ? await loader.readSkillFilePage(name, relative, options)
    : undefined;
  const file = page ?? (await loader.readSkillFile(name, relative));
  return {
    content: file.content,
    details: {
      path: file.path,
      bytes: file.bytes,
      offset: page?.offset ?? 0,
      total_bytes: page?.totalBytes ?? file.bytes,
      ...(page && { version: page.version }),
      ...(page?.nextOffset !== undefined && { next_offset: page.nextOffset }),
    },
  };
}
