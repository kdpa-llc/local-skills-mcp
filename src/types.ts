/**
 * Skill metadata from YAML frontmatter in SKILL.md
 */
export interface SkillMetadata {
  name: string;
  description: string;
}

/**
 * Full skill definition including prompt content
 */
export interface Skill {
  name: string; // Directory name — the key that get_skill accepts
  title: string; // Display name from YAML frontmatter, may differ from name
  description: string;
  content: string;
  path: string;
  source: string; // Which directory the skill came from
}

/**
 * Options controlling skill discovery behavior.
 */
export interface SkillLoaderOptions {
  /** Recursively scan nested directories until SKILL.md is found. Default: false. */
  recursive?: boolean;
  /** Maximum recursion depth when recursive is enabled. Default: 8. */
  maxDepth?: number;
  /** Hidden directory names to descend into during recursive scan (for example, [".system"]). */
  includeHiddenDirs?: string[];
}

/**
 * Summary entry returned by skill search.
 */
export interface SkillSearchResult {
  name: string;
  description: string;
  source: string;
}

/**
 * Options for LocalSkillsServer.
 */
export interface LocalSkillsServerOptions extends SkillLoaderOptions {
  /** Keep get_skill description short instead of listing every discovered skill. */
  compact?: boolean;
}
