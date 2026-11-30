import fs from "fs/promises";
import path from "path";
import YAML from "yaml";
import {
  Skill,
  SkillLoaderOptions,
  SkillMetadata,
  SkillSearchResult,
} from "./types.js";

const DEFAULT_MAX_DEPTH = 8;
const MAX_SKILL_FILE_BYTES = 256 * 1024;
const MAX_SEARCH_DESCRIPTION_CHARS = 240;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 200;

function isWithinDirectory(rootDir: string, candidatePath: string): boolean {
  const rel = path.relative(rootDir, candidatePath);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function formatSearchDescription(description: string): string {
  const singleLine = description.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_SEARCH_DESCRIPTION_CHARS) {
    return singleLine;
  }
  return `${singleLine.slice(0, MAX_SEARCH_DESCRIPTION_CHARS - 3)}...`;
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
  private recursive: boolean;
  private maxDepth: number;
  private includeHiddenDirs: Set<string>;
  private skillRegistry = new Map<string, { path: string; source: string }>();

  /**
   * Creates a new SkillLoader instance.
   *
   * @param skillsPaths - Array of directory paths to search for skills
   * @param options - Optional discovery settings (recursive scanning, depth limit, hidden dirs)
   */
  constructor(skillsPaths: string[], options: SkillLoaderOptions = {}) {
    this.skillsPaths = skillsPaths;
    this.recursive = options.recursive ?? false;
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    this.includeHiddenDirs = new Set(options.includeHiddenDirs ?? []);
  }

  /**
   * Parse SKILL.md file with YAML frontmatter
   */
  private parseSkillFile(content: string): {
    metadata: SkillMetadata;
    content: string;
  } {
    // Check if file starts with frontmatter delimiter
    if (!content.startsWith("---\n")) {
      throw new Error("SKILL.md must start with YAML frontmatter (---)");
    }

    // Find the closing delimiter
    const endDelimiterIndex = content.indexOf("\n---\n", 4);
    if (endDelimiterIndex === -1) {
      throw new Error("SKILL.md frontmatter must end with --- delimiter");
    }

    // Extract and parse YAML frontmatter
    const frontmatterText = content.substring(4, endDelimiterIndex);
    const metadata = YAML.parse(frontmatterText) as SkillMetadata;

    // Validate required fields
    if (!metadata.name) {
      throw new Error('SKILL.md frontmatter must include "name" field');
    }
    if (!metadata.description) {
      throw new Error('SKILL.md frontmatter must include "description" field');
    }

    // Extract content after frontmatter
    const skillContent = content.substring(endDelimiterIndex + 5).trim();

    return { metadata, content: skillContent };
  }

  /**
   * Resolve a skill's location, refreshing the registry when the name is unknown.
   *
   * The registry is only populated by {@link discoverSkills}. MCP clients are
   * free to call a tool without first listing tools (or may hold a cached tool
   * list across a restart), so an unknown name triggers a rescan before the
   * lookup is treated as a genuine miss. This also picks up skills added to
   * disk since the last scan.
   *
   * @param skillName - The name of the skill to locate
   * @returns The registry entry for the skill
   * @throws {Error} If the skill cannot be found after a refresh
   */
  private async resolveSkillInfo(
    skillName: string
  ): Promise<{ path: string; source: string }> {
    let skillInfo = this.skillRegistry.get(skillName);
    if (!skillInfo) {
      await this.discoverSkills();
      skillInfo = this.skillRegistry.get(skillName);
    }

    if (!skillInfo) {
      throw new Error(
        `Skill "${skillName}" not found. ${this.describeAvailableSkills()}`
      );
    }

    return skillInfo;
  }

  /**
   * Build a human-readable hint listing what is currently available.
   */
  private describeAvailableSkills(): string {
    const available = Array.from(this.skillRegistry.keys()).sort();
    if (available.length === 0) {
      return `No skills were discovered in: ${this.skillsPaths.join(", ") || "(no directories configured)"}`;
    }

    const MAX_LISTED = 25;
    const listed = available.slice(0, MAX_LISTED).join(", ");
    const remainder = available.length - MAX_LISTED;
    return remainder > 0
      ? `Available skills: ${listed} (and ${remainder} more)`
      : `Available skills: ${listed}`;
  }

  private async scanDirectory(
    rootPath: string,
    currentDir: string,
    depth: number,
    visited: Set<string>,
    allSkills: Map<string, { path: string; source: string }>
  ): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (error) {
      if (depth === 0 && (error as NodeJS.ErrnoException).code !== "ENOENT") {
        console.error(`Error reading directory ${rootPath}:`, error);
      }
      return;
    }

    entries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of entries) {
      if (
        this.recursive &&
        entry.name.startsWith(".") &&
        !this.includeHiddenDirs.has(entry.name)
      ) {
        continue;
      }

      if (!entry.isDirectory() && !entry.isSymbolicLink()) {
        continue;
      }

      const candidatePath = path.join(currentDir, entry.name);

      if (entry.isSymbolicLink()) {
        try {
          const stats = await fs.stat(candidatePath);
          if (!stats.isDirectory()) {
            continue;
          }
        } catch {
          // Skip broken or unreadable symlinks without failing discovery
          continue;
        }
      }

      let canonicalPath: string;
      try {
        canonicalPath = await fs.realpath(candidatePath);
      } catch {
        continue;
      }

      if (visited.has(canonicalPath)) {
        continue;
      }

      const skillFilePath = path.join(candidatePath, "SKILL.md");
      let hasSkillFile: boolean;
      try {
        const skillStat = await fs.stat(skillFilePath);
        hasSkillFile = skillStat.isFile();
      } catch {
        hasSkillFile = false;
      }

      if (hasSkillFile) {
        // Later directories override earlier ones for duplicate names
        allSkills.set(entry.name, {
          path: candidatePath,
          source: rootPath,
        });
        continue;
      }

      if (this.recursive && depth < this.maxDepth) {
        visited.add(canonicalPath);
        await this.scanDirectory(
          rootPath,
          candidatePath,
          depth + 1,
          visited,
          allSkills
        );
      }
    }
  }

  /**
   * Discover all available skills aggregated from all directories.
   *
   * Scans all configured directories for subdirectories (including symlinks to
   * directories) containing SKILL.md files. Later directories override earlier
   * ones for duplicate skill names. The internal skill registry is rebuilt on
   * each call.
   *
   * @returns Promise resolving to a sorted array of skill names
   */
  async discoverSkills(): Promise<string[]> {
    this.skillRegistry.clear();
    const allSkills = new Map<string, { path: string; source: string }>();

    for (const skillsPath of this.skillsPaths) {
      const visited = new Set<string>();
      try {
        visited.add(await fs.realpath(skillsPath));
      } catch {
        // Non-existent or unreadable root is handled in scanDirectory
      }
      await this.scanDirectory(skillsPath, skillsPath, 0, visited, allSkills);
    }

    // Update registry
    this.skillRegistry = allSkills;

    // Return sorted skill names
    return Array.from(allSkills.keys()).sort();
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
    // Get skill location from registry, refreshing it if the name is unknown.
    // The registry is empty until discoverSkills() runs, and clients are not
    // required to call tools/list before tools/call, so resolve lazily here.
    const skillInfo = await this.resolveSkillInfo(skillName);

    const skillFilePath = path.join(skillInfo.path, "SKILL.md");

    try {
      // Load and parse SKILL.md fresh from disk
      const fileContent = await fs.readFile(skillFilePath, "utf-8");
      const { metadata, content } = this.parseSkillFile(fileContent);

      const skill: Skill = {
        // The registry is keyed on directory name, so that is the identity a
        // caller can feed back to get_skill. The frontmatter name is a label.
        name: skillName,
        title: metadata.name,
        description: metadata.description,
        content,
        path: skillInfo.path,
        source: skillInfo.source,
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
      const fileContent = await fs.readFile(skillFilePath, "utf-8");
      const { metadata } = this.parseSkillFile(fileContent);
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
  async getSkillLocation(
    skillName: string
  ): Promise<{ path: string; source: string }> {
    return this.resolveSkillInfo(skillName);
  }

  /**
   * Search discovered skills fresh from disk.
   *
   * Without a query, returns a sorted list of all discovered skills (up to limit).
   * With a query, ranks skills by token overlap across skill name and description,
   * weighting name matches higher than description matches.
   */
  async searchSkills(
    query?: string,
    limit = DEFAULT_SEARCH_LIMIT
  ): Promise<SkillSearchResult[]> {
    const normalizedLimit = Math.max(
      1,
      Math.min(MAX_SEARCH_LIMIT, Math.floor(limit))
    );
    const skillNames = await this.discoverSkills();

    const entries: SkillSearchResult[] = [];
    for (const skillName of skillNames) {
      const location = this.skillRegistry.get(skillName);
      try {
        const metadata = await this.getSkillMetadata(skillName);
        entries.push({
          name: skillName,
          description: formatSearchDescription(metadata.description),
          source: metadata.source,
        });
      } catch {
        entries.push({
          name: skillName,
          description: "",
          source: location?.source ?? "",
        });
      }
    }

    const trimmedQuery = query?.trim() ?? "";
    if (trimmedQuery.length === 0) {
      return entries.slice(0, normalizedLimit);
    }

    const queryLower = trimmedQuery.toLowerCase();
    const queryTokens = tokenize(trimmedQuery);

    const scored: Array<{ entry: SkillSearchResult; score: number }> = [];
    for (const entry of entries) {
      const nameLower = entry.name.toLowerCase();
      const descLower = entry.description.toLowerCase();
      const nameTokens = tokenize(entry.name);
      const descTokens = tokenize(entry.description);

      let score = 0;
      if (nameLower === queryLower) {
        score += 100;
      } else if (nameLower.startsWith(queryLower)) {
        score += 50;
      } else if (nameLower.includes(queryLower)) {
        score += 30;
      }

      if (descLower.includes(queryLower)) {
        score += 15;
      }

      for (const token of queryTokens) {
        if (nameTokens.includes(token)) {
          score += 20;
        } else if (nameLower.includes(token)) {
          score += 10;
        }

        if (descTokens.includes(token)) {
          score += 6;
        } else if (descLower.includes(token)) {
          score += 3;
        }
      }

      if (score > 0) {
        scored.push({ entry, score });
      }
    }

    scored.sort(
      (a, b) => b.score - a.score || a.entry.name.localeCompare(b.entry.name)
    );
    return scored.slice(0, normalizedLimit).map((item) => item.entry);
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
    if (typeof relativePath !== "string" || relativePath.trim().length === 0) {
      throw new Error(
        "relative_path is required and must be a non-empty string"
      );
    }

    const trimmed = relativePath.trim();
    if (
      trimmed.includes("\0") ||
      path.isAbsolute(trimmed) ||
      trimmed.startsWith("/") ||
      trimmed.startsWith("\\") ||
      /^[A-Za-z]:/.test(trimmed)
    ) {
      throw new Error(
        `Invalid relative_path "${trimmed}". Path must be relative to the skill directory.`
      );
    }

    const normalizedPosix = trimmed.replace(/\\/g, "/");
    if (normalizedPosix.split("/").some((segment) => segment === "..")) {
      throw new Error(
        `Invalid relative_path "${trimmed}". Path traversal is not allowed.`
      );
    }

    const skillInfo = await this.resolveSkillInfo(skillName);
    const skillDirResolved = path.resolve(skillInfo.path);
    const candidatePath = path.resolve(skillDirResolved, trimmed);
    if (!isWithinDirectory(skillDirResolved, candidatePath)) {
      throw new Error(
        `Invalid relative_path "${trimmed}". Path must stay inside skill "${skillName}".`
      );
    }

    const skillRealRoot = await fs.realpath(skillInfo.path);
    let skillFileRealDir = skillRealRoot;
    try {
      skillFileRealDir = path.dirname(
        await fs.realpath(path.join(skillInfo.path, "SKILL.md"))
      );
    } catch {
      // Keep skillRealRoot if SKILL.md cannot be resolved
    }

    let targetReal: string;
    try {
      targetReal = await fs.realpath(candidatePath);
    } catch (error) {
      throw new Error(`File "${trimmed}" not found in skill "${skillName}"`, {
        cause: error,
      });
    }

    const insideSkillRoot = isWithinDirectory(skillRealRoot, targetReal);
    const insideSkillFileDir =
      skillFileRealDir !== skillRealRoot &&
      isWithinDirectory(skillFileRealDir, targetReal);
    if (!insideSkillRoot && !insideSkillFileDir) {
      throw new Error(
        `Access denied: "${trimmed}" resolves outside skill "${skillName}"`
      );
    }

    const handle = await fs.open(targetReal, "r").catch((error) => {
      throw new Error(
        `"${trimmed}" in skill "${skillName}" is not a regular file`,
        { cause: error }
      );
    });

    let buffer: Buffer;
    try {
      const fileStat = await handle.stat();
      if (!fileStat.isFile()) {
        throw new Error(
          `"${trimmed}" in skill "${skillName}" is not a regular file`
        );
      }
      if (fileStat.size > MAX_SKILL_FILE_BYTES) {
        throw new Error(
          `File "${trimmed}" exceeds maximum size of ${MAX_SKILL_FILE_BYTES} bytes (${fileStat.size} bytes)`
        );
      }

      buffer = await handle.readFile();
    } finally {
      await handle.close();
    }

    if (buffer.includes(0)) {
      throw new Error(
        `File "${trimmed}" appears to be binary; only UTF-8 text files are supported`
      );
    }

    let content: string;
    try {
      content = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch (error) {
      throw new Error(`File "${trimmed}" is not valid UTF-8 text`, {
        cause: error,
      });
    }

    return {
      path: normalizedPosix,
      content,
      bytes: buffer.byteLength,
    };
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
    return this.skillsPaths;
  }
}
