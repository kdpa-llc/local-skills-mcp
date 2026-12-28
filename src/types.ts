/**
 * Skill metadata from YAML frontmatter in SKILL.md
 */
export interface SkillMetadata {
  name: string;
  description: string;
  /** True when only a person may start the skill. Absent otherwise. */
  disableModelInvocation?: boolean;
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
  /** What the skill needs, such as programs or network access, if it says so. */
  compatibility?: string;
  /** True when only a person may start the skill. Absent otherwise. */
  disableModelInvocation?: boolean;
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

/** A discovered directory and the configured root it belongs to. */
export interface SkillLocation {
  path: string;
  source: string;
}

/**
 * Summary entry returned by skill search.
 */
export interface SkillSearchResult {
  name: string;
  description: string;
  source: string;
  /** True when only a person may start the skill. Absent otherwise. */
  disableModelInvocation?: boolean;
}

/** One page from a single scan. Offsets are zero-based. */
export interface Page<T> {
  results: T[];
  total: number;
  offset: number;
  nextOffset?: number;
}

export interface SkillSearchPage extends Page<SkillSearchResult> {
  /** Words that no skill mentions, with the words searched for instead. */
  corrected?: Record<string, string[]>;
}

/** Paths are relative to the skill, including for entries in a subdirectory. */
export type SkillFileEntry =
  | { path: string; type: "directory" }
  | { path: string; type: "file"; bytes: number };

/** A bounded UTF-8 read. Offsets and sizes refer to the original file bytes. */
export interface SkillFileReadOptions {
  /** Start of a UTF-8 code point. Defaults to the start of the file. */
  offset?: number;
  /** Byte budget per page, from 4 through 262144. Defaults to 256 KiB. */
  maxBytes?: number;
  /** Pass the previous page's token to reject changes between reads. */
  version?: string;
}

export interface SkillFilePage {
  path: string;
  content: string;
  /** Bytes consumed, including a leading UTF-8 BOM when present. */
  bytes: number;
  offset: number;
  totalBytes: number;
  /** Byte offset to use for the next request. Absent at EOF. */
  nextOffset?: number;
  /** Opaque change detector based on the open file's identity and metadata. */
  version: string;
}

/**
 * Options for LocalSkillsServer.
 */
export interface LocalSkillsServerOptions extends SkillLoaderOptions {
  /** Keep get_skill description short instead of listing every discovered skill. */
  compact?: boolean;
  /** Size limit for the get_skill description, which lists the skills. Defaults to 16000. */
  menuChars?: number;
  /** Omit evaluate_skill and reject direct requests to run it. */
  noEval?: boolean;
  /** Notify MCP clients when a tool, prompt or resource menu changes. */
  watch?: boolean;
  /** Milliseconds between scans. Defaults to 5000. Setting an interval enables watching. */
  watchIntervalMs?: number;
  /** Offer skill Markdown, name completions and visible reference links through MCP. */
  resources?: boolean;
  /**
   * Offer skills through the MCP Skills extension, for clients such as Claude
   * Code that load them as their own. Also enables resources. Default: false.
   */
  nativeSkills?: boolean;
  /** Offer the catalog to clients that implement MCP prompts. Default: false. */
  prompts?: boolean;
}
