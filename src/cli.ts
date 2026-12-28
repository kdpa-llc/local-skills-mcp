import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { matchMode, type SkillMatchMode } from "./skill-search.js";
import { DEFAULT_WATCH_INTERVAL_MS, watchInterval } from "./catalog-watch.js";
import { MAX_FILE_BYTES, MIN_PAGE_BYTES } from "./skill-files.js";
import { DEFAULT_MENU_CHARS, menuSize } from "./skill-menu.js";

export interface ResolvedCliOptions {
  dirs: string[];
  /** When present, ignore all other sources of directory paths. */
  onlyDirs?: string[];
  list?: boolean;
  search?: string;
  match?: SkillMatchMode;
  show?: string;
  files?: string;
  relativePath?: string;
  maxBytes?: number;
  fileVersion?: string;
  limit?: number;
  offset?: number;
  noDefaultDirs: boolean;
  noBuiltins: boolean;
  projectDirs: boolean;
  recursive: boolean;
  compact: boolean;
  menuChars?: number;
  noEval: boolean;
  prompts: boolean;
  resources?: boolean;
  nativeSkills?: boolean;
  watch?: boolean;
  watchIntervalMs?: number;
  maxDepth?: number;
  includeHiddenDirs: string[];
  check: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
}

export interface SkillsDirectoryOptions extends Partial<ResolvedCliOptions> {
  cwd?: string;
  env?: Record<string, string | undefined>;
  homedir?: string;
}

export const REPO_ROOT = path.dirname(
  fileURLToPath(new URL("../package.json", import.meta.url))
);
export const { version: VERSION } = JSON.parse(
  fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")
) as { version: string };

const COMMANDS = new Set([
  "--check",
  "--list",
  "--search",
  "--show",
  "--files",
]);
const MODIFIERS = new Set([
  "--path",
  "--file-version",
  "--max-bytes",
  "--offset",
  "--limit",
  "--match",
]);
const VALUE_FLAGS = new Set([
  ...MODIFIERS,
  "--search",
  "--show",
  "--files",
  "--dir",
  "--only-dir",
  "--max-depth",
  "--watch-interval",
  "--menu-chars",
  "--include-hidden",
]);

const PROJECT_SKILL_SUBDIRS = [
  path.join(".claude", "skills"),
  path.join(".codex", "skills"),
  path.join(".agents", "skills"),
  "skills",
];

export function isTruthyEnv(value: string | undefined): boolean {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true";
}

function expandHomeDir(inputPath: string, home: string): string {
  if (inputPath === "~") {
    return home;
  }
  if (inputPath.startsWith("~/") || inputPath.startsWith("~\\")) {
    return path.join(home, inputPath.slice(2));
  }
  return inputPath;
}

function safeRealpath(targetPath: string): string {
  try {
    return fs.realpathSync(targetPath);
  } catch {
    return path.resolve(targetPath);
  }
}

/**
 * Parse CLI flags and environment variable equivalents for local-skills-mcp.
 */
export function parseCliOptions(
  argv: string[] = process.argv.slice(2),
  env: Record<string, string | undefined> = process.env,
  home: string = os.homedir()
): ResolvedCliOptions {
  const dirs: string[] = [];
  const onlyDirs: string[] = [];
  const options: ResolvedCliOptions = {
    dirs,
    noDefaultDirs: isTruthyEnv(env.LOCAL_SKILLS_NO_DEFAULTS),
    noBuiltins: isTruthyEnv(env.LOCAL_SKILLS_NO_BUILTINS),
    projectDirs: false,
    recursive: isTruthyEnv(env.LOCAL_SKILLS_RECURSIVE),
    compact: isTruthyEnv(env.LOCAL_SKILLS_COMPACT),
    noEval: isTruthyEnv(env.LOCAL_SKILLS_NO_EVAL),
    prompts: isTruthyEnv(env.LOCAL_SKILLS_PROMPTS),
    resources: isTruthyEnv(env.LOCAL_SKILLS_RESOURCES),
    nativeSkills: isTruthyEnv(env.LOCAL_SKILLS_NATIVE_SKILLS),
    watch: isTruthyEnv(env.LOCAL_SKILLS_WATCH),
    includeHiddenDirs: [],
    check: false,
    json: false,
    help: false,
    version: false,
  };

  let command: string | undefined;
  const seen = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const flag = arg.split("=", 1)[0];
    if (COMMANDS.has(flag)) {
      if (flag === command) throw new Error(`Repeated option: ${flag}`);
      if (command)
        throw new Error(
          "Choose one of --check, --list, --search, --files or --show"
        );
      command = flag;
    }
    if (MODIFIERS.has(flag)) {
      if (seen.has(flag)) throw new Error(`Repeated option: ${flag}`);
      seen.add(flag);
    }
    if (VALUE_FLAGS.has(flag)) {
      const inline = arg !== flag;
      const value = (inline ? arg.slice(flag.length + 1) : argv[++i])?.trim();
      // Another option is not a value, but "-1" deserves a better message.
      if (!value || (!inline && /^-(?!\d)/.test(value))) {
        throw new Error(`Missing value for ${flag}`);
      }
      if (flag === "--dir" || flag === "--only-dir") {
        (flag === "--dir" ? dirs : onlyDirs).push(expandHomeDir(value, home));
      } else if (flag === "--search") {
        options.search = value;
      } else if (flag === "--match") {
        options.match = matchMode(value);
      } else if (flag === "--show") {
        options.show = value;
      } else if (flag === "--files") {
        options.files = value;
      } else if (flag === "--path") {
        options.relativePath = value;
      } else if (flag === "--file-version") {
        options.fileVersion = value;
      } else if (flag === "--include-hidden") {
        if (!/^\.[^/\\\0]+$/.test(value) || value === "..") {
          throw new Error(
            "--include-hidden requires one hidden directory name such as .system"
          );
        }
        options.includeHiddenDirs.push(value);
        options.recursive = true;
      } else {
        const n = Number(value);
        if (!/^\d+$/.test(value) || !Number.isSafeInteger(n)) {
          throw new Error(`${flag} must be a non-negative integer`);
        }
        if (flag === "--limit") {
          if (!n) throw new Error("--limit must be at least 1");
          options.limit = n;
        } else if (flag === "--offset") {
          options.offset = n;
        } else if (flag === "--max-bytes") {
          if (n < MIN_PAGE_BYTES || n > MAX_FILE_BYTES)
            throw new Error(
              `--max-bytes must be from ${MIN_PAGE_BYTES} to ${MAX_FILE_BYTES}`
            );
          options.maxBytes = n;
        } else if (flag === "--menu-chars") {
          options.menuChars = menuSize(n);
        } else if (flag === "--watch-interval") {
          options.watchIntervalMs = watchInterval(n);
          options.watch = true;
        } else {
          options.maxDepth = n;
          options.recursive = true;
        }
      }
    } else if (arg === "--no-default-dirs") {
      options.noDefaultDirs = true;
    } else if (arg === "--no-builtins") {
      options.noBuiltins = true;
    } else if (arg === "--project-dirs") {
      options.projectDirs = true;
    } else if (arg === "--recursive") {
      options.recursive = true;
    } else if (arg === "--compact") {
      options.compact = true;
    } else if (arg === "--watch") {
      options.watch = true;
    } else if (arg === "--resources") {
      options.resources = true;
    } else if (arg === "--native-skills") {
      options.nativeSkills = true;
    } else if (arg === "--prompts") {
      options.prompts = true;
    } else if (arg === "--no-eval") {
      options.noEval = true;
    } else if (arg === "--check") {
      options.check = true;
    } else if (arg === "--list") {
      options.list = true;
    } else if (arg === "--json") {
      options.json = true;
    } else if (arg === "--version" || arg === "-v") {
      options.version = true;
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  if (options.match && !options.search)
    throw new Error("--match requires --search");
  if (options.json && !command)
    throw new Error(
      "--json requires --check, --list, --search, --files or --show"
    );
  if (options.relativePath && !options.files && !options.show)
    throw new Error("--path requires --files or --show");
  const reading = options.show && options.relativePath;
  const listing = options.list || options.search || options.files;
  if (!reading && (options.maxBytes !== undefined || options.fileVersion))
    throw new Error(
      "--max-bytes and --file-version require --show with --path"
    );
  if (!listing && options.limit !== undefined)
    throw new Error("--limit requires --list, --search or --files");
  if (!listing && !reading && options.offset !== undefined)
    throw new Error(
      "--offset requires --list, --search, --files or --show with --path"
    );

  if (onlyDirs.length) {
    if (dirs.length || options.projectDirs)
      throw new Error(
        "--only-dir cannot be combined with --dir or --project-dirs"
      );
    options.onlyDirs = onlyDirs;
    options.noBuiltins = options.noDefaultDirs = true;
  } else {
    options.projectDirs ||= isTruthyEnv(env.LOCAL_SKILLS_PROJECT_DIRS);
    const inherited = env.SKILLS_DIRS?.split(path.delimiter) ?? [];
    options.dirs = [
      ...inherited
        .map((dir) => dir.trim())
        .filter(Boolean)
        .map((dir) => expandHomeDir(dir, home)),
      ...dirs,
    ];
  }
  return options;
}

export const CLI_USAGE = `Usage: local-skills-mcp [options]

Offline commands (choose one):
  --list              List skill names and descriptions
  --search <query>    Rank matches by name, title and description
  --match <mode>      Match any term (default), all terms or a phrase (any|all|phrase)
  --show <name>       Print skill instructions or the file selected with --path
  --files <name>      List one folder of a skill (default: the skill root)
  --path <relative>   Choose a directory for --files or a file for --show
  --limit <n>         Skills or files per page (default 50, maximum 200)
  --offset <n>        Skip n results, or n bytes for --show with --path
  --max-bytes <n>     Read a page of UTF-8 text (${MIN_PAGE_BYTES} to ${MAX_FILE_BYTES} bytes)
  --file-version <id> Reject changes since a previous file page
  --check             Validate the active skills and report overrides
  --json              Print the selected command's result as JSON

Directories (later roots take precedence):
  --only-dir <path>   Use only these directories, ignoring inherited roots (repeatable)
  --dir <path>        Add an explicit skills directory (repeatable; env: SKILLS_DIRS)
  --no-default-dirs   Do not auto-add ~/.claude/skills, ./.claude/skills, or ./skills
                      (env: LOCAL_SKILLS_NO_DEFAULTS=1)
  --no-builtins       Do not include package built-in skills
                      (env: LOCAL_SKILLS_NO_BUILTINS=1)
  --project-dirs      Append cwd project roots (.claude/skills, .codex/skills,
                      .agents/skills, skills); skipped when cwd is the home directory
                      (env: LOCAL_SKILLS_PROJECT_DIRS=1)
  --recursive         Enable bounded recursive discovery (depth 8)
                      (env: LOCAL_SKILLS_RECURSIVE=1)
  --max-depth <n>     Set the group depth limit and enable recursion (0 scans direct children)
  --include-hidden <name>
                      Include a hidden folder such as .system during recursion
                      (repeatable, enables recursion)

MCP server (default when no command is selected):
  --compact           Keep get_skill description short instead of listing every skill
                      (env: LOCAL_SKILLS_COMPACT=1)
  --menu-chars <n>    Shorten the skill list to fit get_skill's description into
                      this many characters (default ${DEFAULT_MENU_CHARS}, minimum 1000)
  --prompts           Offer skills in MCP prompt menus (env: LOCAL_SKILLS_PROMPTS=1)
  --resources         Offer skill documents and reference links (env: LOCAL_SKILLS_RESOURCES=1)
  --native-skills     Let clients such as Claude Code load skills as their own.
                      With --check, report the skills that they would refuse
                      (env: LOCAL_SKILLS_NATIVE_SKILLS=1)
  --watch             Notify clients of menu changes (env: LOCAL_SKILLS_WATCH=1)
  --watch-interval <ms>
                      Enable watching and set the interval (default ${DEFAULT_WATCH_INTERVAL_MS}, minimum 250)
  --no-eval           Disable evaluate_skill (env: LOCAL_SKILLS_NO_EVAL=1)

  -v, --version       Print the package version
  -h, --help          Show this help message`;

/**
 * Get all skills directories to aggregate from (ordered low to high priority).
 */
export function getAllSkillsDirectories(
  options: SkillsDirectoryOptions = {}
): string[] {
  return resolveDirectories(options).directories;
}

/** Return the ordered roots and the optional project paths for catalog checks. */
export function resolveDirectories(options: SkillsDirectoryOptions) {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const home = options.homedir ?? os.homedir();
  const resolveDir = (dir: string) =>
    path.resolve(cwd, expandHomeDir(dir, home));
  const unique = (roots: string[]) => [...new Set(roots.reverse())].reverse();
  if (options.onlyDirs) {
    return {
      directories: unique(options.onlyDirs.map(resolveDir)),
      optionalRoots: [],
    };
  }

  const envDefaults = parseCliOptions([], env, home);

  const noBuiltins = options.noBuiltins ?? envDefaults.noBuiltins;
  const noDefaultDirs = options.noDefaultDirs ?? envDefaults.noDefaultDirs;
  const projectDirs = options.projectDirs ?? envDefaults.projectDirs;
  const explicitDirs = options.dirs ?? envDefaults.dirs;
  const watch =
    options.watch ??
    (options.watchIntervalMs !== undefined || envDefaults.watch);

  const directories: string[] = [];
  const optionalRoots: string[] = [];

  // 1. Package built-in skills (lowest priority)
  if (!noBuiltins) {
    const packageSkills = fileURLToPath(new URL("../skills", import.meta.url));
    if (fs.existsSync(packageSkills)) {
      directories.push(packageSkills);
    }
  }

  // 2. Standard default locations (when enabled)
  if (!noDefaultDirs) {
    for (const dir of [
      path.join(home, ".claude", "skills"),
      path.join(cwd, ".claude", "skills"),
      path.join(cwd, "skills"),
    ]) {
      if (fs.existsSync(dir)) directories.push(dir);
      else if (watch && !options.check) {
        directories.push(dir);
        optionalRoots.push(dir);
      }
    }
  }

  // 3. Explicit --dir / SKILLS_DIRS entries
  for (const dir of explicitDirs) {
    directories.push(resolveDir(dir));
  }

  // 4. Legacy single SKILLS_DIR environment variable
  if (env.SKILLS_DIR?.trim()) {
    directories.push(
      path.resolve(cwd, expandHomeDir(env.SKILLS_DIR.trim(), home))
    );
  }

  // 5. Optional project roots relative to cwd (skipped when cwd === homedir)
  if (projectDirs && safeRealpath(cwd) !== safeRealpath(home)) {
    for (const subDir of PROJECT_SKILL_SUBDIRS) {
      const candidate = path.join(cwd, subDir);
      if (!directories.includes(candidate)) optionalRoots.push(candidate);
      directories.push(candidate);
    }
  }

  // Keep the last occurrence so deduplication preserves override precedence.
  return {
    directories: unique(directories),
    optionalRoots,
  };
}
