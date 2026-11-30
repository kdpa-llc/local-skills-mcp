#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import path from "path";
import fs from "fs";
import os from "os";
import { fileURLToPath } from "url";
import { SkillLoader } from "./skill-loader.js";
import { validateSkillFile } from "./skill-validator.js";
import { evaluateSkill } from "./eval-runner.js";
import { LocalSkillsServerOptions } from "./types.js";

// Get version from package.json (single source of truth)
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.join(__dirname, "..");
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
const packageJson = JSON.parse(
  fs.readFileSync(path.join(__dirname, "../package.json"), "utf-8")
);
// eslint-disable-next-line @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access
const VERSION = packageJson.version;

export interface ResolvedCliOptions {
  dirs: string[];
  noDefaultDirs: boolean;
  noBuiltins: boolean;
  projectDirs: boolean;
  recursive: boolean;
  compact: boolean;
  help: boolean;
}

export interface SkillsDirectoryOptions extends Partial<ResolvedCliOptions> {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  homedir?: string;
}

const PROJECT_SKILL_SUBDIRS = [
  path.join(".claude", "skills"),
  path.join(".codex", "skills"),
  path.join(".agents", "skills"),
  "skills",
];

function isTruthyEnv(value: string | undefined): boolean {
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
  env: NodeJS.ProcessEnv = process.env,
  home: string = os.homedir()
): ResolvedCliOptions {
  const dirs: string[] = [];
  if (env.SKILLS_DIRS) {
    for (const rawDir of env.SKILLS_DIRS.split(path.delimiter)) {
      const trimmed = rawDir.trim();
      if (trimmed.length > 0) {
        dirs.push(expandHomeDir(trimmed, home));
      }
    }
  }

  let noDefaultDirs = isTruthyEnv(env.LOCAL_SKILLS_NO_DEFAULTS);
  let noBuiltins = isTruthyEnv(env.LOCAL_SKILLS_NO_BUILTINS);
  let projectDirs = isTruthyEnv(env.LOCAL_SKILLS_PROJECT_DIRS);
  let recursive = isTruthyEnv(env.LOCAL_SKILLS_RECURSIVE);
  let compact = isTruthyEnv(env.LOCAL_SKILLS_COMPACT);
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dir") {
      const value = argv[i + 1]?.trim();
      if (!value) {
        throw new Error("Missing value for --dir");
      }
      dirs.push(expandHomeDir(value, home));
      i++;
    } else if (arg.startsWith("--dir=")) {
      const value = arg.slice("--dir=".length).trim();
      if (!value) {
        throw new Error("Missing value for --dir");
      }
      dirs.push(expandHomeDir(value, home));
    } else if (arg === "--no-default-dirs") {
      noDefaultDirs = true;
    } else if (arg === "--no-builtins") {
      noBuiltins = true;
    } else if (arg === "--project-dirs") {
      projectDirs = true;
    } else if (arg === "--recursive") {
      recursive = true;
    } else if (arg === "--compact") {
      compact = true;
    } else if (arg === "--help" || arg === "-h") {
      help = true;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  return {
    dirs,
    noDefaultDirs,
    noBuiltins,
    projectDirs,
    recursive,
    compact,
    help,
  };
}

const CLI_USAGE = `Usage: local-skills-mcp [options]

Options:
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
  --compact           Keep get_skill description short instead of listing every skill
                      (env: LOCAL_SKILLS_COMPACT=1)
  -h, --help          Show this help message`;

/**
 * Get all skills directories to aggregate from (ordered low to high priority).
 */
export function getAllSkillsDirectories(
  options: SkillsDirectoryOptions = {}
): string[] {
  const env = options.env ?? process.env;
  const cwd = options.cwd ?? process.cwd();
  const home = options.homedir ?? os.homedir();
  const envDefaults = parseCliOptions([], env, home);

  const noBuiltins = options.noBuiltins ?? envDefaults.noBuiltins;
  const noDefaultDirs = options.noDefaultDirs ?? envDefaults.noDefaultDirs;
  const projectDirs = options.projectDirs ?? envDefaults.projectDirs;
  const explicitDirs = options.dirs ?? envDefaults.dirs;

  const directories: string[] = [];

  // 1. Package built-in skills (lowest priority)
  if (!noBuiltins) {
    const packageRoot = path.join(__dirname, "..");
    const packageSkills = path.join(packageRoot, "skills");
    if (fs.existsSync(packageSkills)) {
      directories.push(packageSkills);
    }
  }

  // 2. Standard default locations (when enabled)
  if (!noDefaultDirs) {
    const homeClaudeSkills = path.join(home, ".claude", "skills");
    if (fs.existsSync(homeClaudeSkills)) {
      directories.push(homeClaudeSkills);
    }

    const projectClaudeSkills = path.join(cwd, ".claude", "skills");
    if (fs.existsSync(projectClaudeSkills)) {
      directories.push(projectClaudeSkills);
    }

    const defaultSkills = path.join(cwd, "skills");
    if (fs.existsSync(defaultSkills)) {
      directories.push(defaultSkills);
    }
  }

  // 3. Explicit --dir / SKILLS_DIRS entries
  for (const dir of explicitDirs) {
    const expanded = expandHomeDir(dir, home);
    directories.push(
      path.isAbsolute(expanded) ? expanded : path.resolve(cwd, expanded)
    );
  }

  // 4. Legacy single SKILLS_DIR environment variable
  if (env.SKILLS_DIR) {
    directories.push(expandHomeDir(env.SKILLS_DIR, home));
  }

  // 5. Optional project roots relative to cwd (skipped when cwd === homedir)
  if (projectDirs && safeRealpath(cwd) !== safeRealpath(home)) {
    for (const subDir of PROJECT_SKILL_SUBDIRS) {
      const candidate = path.join(cwd, subDir);
      const existingIndex = directories.indexOf(candidate);
      if (existingIndex !== -1) {
        directories.splice(existingIndex, 1);
      }
      directories.push(candidate);
    }
  }

  return directories;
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

  if (
    skillName.includes("/") ||
    skillName.includes("\\") ||
    skillName.includes("\0") ||
    skillName === "." ||
    skillName === ".."
  ) {
    throw new Error(
      `Invalid skill_name "${skillName}". A skill name is a single directory name, not a path.`
    );
  }

  return skillName;
}

/**
 * Read an optional string tool argument, rejecting wrong-typed values.
 *
 * @param value - The raw argument value
 * @param field - Argument name, used in the error message
 * @returns The string, or undefined when the argument was omitted
 * @throws {Error} If the value is present but not a string
 */
export function optionalString(
  value: unknown,
  field: string
): string | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string`);
  }
  return value;
}

/**
 * Read an optional numeric tool argument, rejecting wrong-typed values.
 *
 * @param value - The raw argument value
 * @param field - Argument name, used in the error message
 * @returns The number, or undefined when the argument was omitted
 * @throws {Error} If the value is present but not a finite number
 */
export function optionalNumber(
  value: unknown,
  field: string
): number | undefined {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number`);
  }
  return value;
}

const SKILLS_DIRS = getAllSkillsDirectories();

/**
 * Main MCP server class for serving skills to AI clients.
 *
 * LocalSkillsServer handles MCP protocol communication, manages skill discovery
 * and loading through SkillLoader, and formats responses for clients.
 *
 * @example
 * ```typescript
 * const server = new LocalSkillsServer();
 * await server.run();
 * // Server is now running and listening on stdio
 * ```
 */
export class LocalSkillsServer {
  private server: Server;
  private skillLoader: SkillLoader;
  private skillsDirs: string[];
  private compact: boolean;

  /**
   * Creates a new LocalSkillsServer instance.
   *
   * Initializes the MCP server with capabilities, creates a SkillLoader
   * for the given directories, and sets up request handlers.
   *
   * @param skillsDirs - Directories to serve skills from. Defaults to the
   *   directories discovered at startup by {@link getAllSkillsDirectories}.
   *   Pass an explicit list to serve a fixed set — tests use this to stay
   *   independent of whatever the host machine has in `~/.claude/skills`.
   * @param options - Optional server and discovery settings (recursive, compact).
   */
  constructor(
    skillsDirs: string[] = SKILLS_DIRS,
    options: LocalSkillsServerOptions = {}
  ) {
    this.server = new Server(
      {
        name: "local-skills-mcp",
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        version: VERSION,
      },
      {
        capabilities: {
          tools: {},
        },
      }
    );

    this.skillsDirs = skillsDirs;
    this.compact = options.compact ?? false;
    this.skillLoader = new SkillLoader(skillsDirs, options);

    this.setupHandlers();
    this.setupErrorHandling();
  }

  private setupErrorHandling(): void {
    this.server.onerror = (error) => {
      console.error("[MCP Error]", error);
    };

    process.on("SIGINT", this.handleSigint);
  }

  /**
   * SIGINT handler, kept as a stable reference so {@link close} can remove it.
   *
   * Registering an inline listener per instance leaked one listener per server
   * that was ever constructed: nothing removed them, so a process creating
   * several servers — every test run — walked into
   * MaxListenersExceededWarning.
   */
  private readonly handleSigint = (): void => {
    void this.shutdown();
  };

  /**
   * Close the server and set the exit status, without calling process.exit().
   *
   * close() removes the SIGINT listener and closes the transport, leaving
   * nothing to hold the event loop, so the process ends on its own with this
   * status. Forcing the exit truncates whatever else is still unwinding, and
   * is untestable here: process.exit() inside a fire-and-forget handler
   * escapes any spy a test installs, because the handler returns before the
   * promise settles. Vitest then reports "process.exit unexpectedly called"
   * and fails the run even though every test passed.
   *
   * Returned so callers - and tests - can await the shutdown deterministically.
   */
  async shutdown(): Promise<void> {
    try {
      await this.close();
      process.exitCode = 0;
    } catch (error) {
      console.error("[MCP Error] Failed to close cleanly", error);
      process.exitCode = 1;
    }
  }

  private setupHandlers(): void {
    // List available tools (dynamically generated unless compact mode is enabled)
    this.server.setRequestHandler(ListToolsRequestSchema, async () => {
      let getSkillDescription: string;

      if (this.compact) {
        getSkillDescription =
          "Loads full prompt instructions for a skill by exact name. " +
          "Call search_skills first to find relevant skill names.";
      } else {
        // Discover skills to get current list
        const skillNames = await this.skillLoader.discoverSkills();

        // Build enhanced description for get_skill following Claude Skills best practices
        // Pattern: [What it does]. [Value proposition]. Use when [trigger conditions].
        getSkillDescription =
          "Loads specialized expert prompt instructions that transform your capabilities for specific tasks. " +
          "Each skill provides comprehensive guidance, proven methodologies, and domain-specific best practices. " +
          "Use when you need focused expertise, systematic approaches, or professional standards for any task that would benefit from specialized knowledge. " +
          "Invoke with the skill name to receive detailed instructions that enhance your problem-solving approach with structured, expert-level guidance.";

        // Package built-in skills ensure there are always skills available
        if (skillNames.length > 0) {
          // Fetch metadata for each skill to get descriptions
          const skillsWithDescriptions: string[] = [];
          for (const skillName of skillNames) {
            try {
              const metadata =
                await this.skillLoader.getSkillMetadata(skillName);
              // Truncate description if too long (max 1024 chars)
              let description = metadata.description;
              if (description.length > 1024) {
                description = description.substring(0, 1021) + "...";
              }
              skillsWithDescriptions.push(`- ${skillName}: ${description}`);
            } catch {
              // If metadata fails to load, just show the skill name
              skillsWithDescriptions.push(`- ${skillName}`);
            }
          }
          getSkillDescription += `\n\nAvailable skills:\n${skillsWithDescriptions.join("\n")}`;
        } else {
          // Say so plainly rather than advertising expertise that is not there,
          // and name the directories that were searched so the gap is fixable.
          const searched =
            this.skillsDirs.length > 0
              ? this.skillsDirs.map((dir) => `- ${dir}`).join("\n")
              : "- (none configured)";
          getSkillDescription += `\n\nNo skills currently available. Check configured directories:\n${searched}`;
        }
      }

      const tools: Tool[] = [
        {
          name: "get_skill",
          description: getSkillDescription,
          inputSchema: {
            type: "object",
            properties: {
              skill_name: {
                type: "string",
                description:
                  'The name of the skill to retrieve (e.g., "code-reviewer", "test-generator")',
              },
            },
            required: ["skill_name"],
          },
        },
        {
          name: "search_skills",
          description:
            "Searches available skills by keyword or lists all skills when query is omitted. " +
            "Returns matching skill names and short descriptions.",
          inputSchema: {
            type: "object",
            properties: {
              query: {
                type: "string",
                description:
                  "Optional keyword query to rank matching skills by name and description",
              },
              limit: {
                type: "number",
                description:
                  "Optional maximum number of skills to return (default 50, max 200)",
              },
            },
          },
        },
        {
          name: "get_skill_file",
          description:
            "Reads a UTF-8 text file (such as reference.md or a template) from inside a discovered skill directory. " +
            "Rejects paths outside the skill folder.",
          inputSchema: {
            type: "object",
            properties: {
              skill_name: {
                type: "string",
                description: "The skill directory name",
              },
              relative_path: {
                type: "string",
                description:
                  'Relative path inside the skill directory (e.g., "reference.md", "templates/report.md")',
              },
            },
            required: ["skill_name", "relative_path"],
          },
        },
        {
          name: "validate_skill",
          description:
            "Validates a SKILL.md file against name/description/frontmatter rules and returns errors + warnings.",
          inputSchema: {
            type: "object",
            properties: {
              skill_name: {
                type: "string",
                description: "The skill directory name to validate",
              },
            },
            required: ["skill_name"],
          },
        },
        {
          name: "evaluate_skill",
          description:
            "Runs Anthropic skill-creator eval loop for a skill (requires Python, Claude CLI auth, and an eval set JSON; legacy layouts may also require ANTHROPIC_API_KEY + anthropic package).",
          inputSchema: {
            type: "object",
            properties: {
              skill_name: {
                type: "string",
                description: "The skill directory name to evaluate",
              },
              eval_set_path: {
                type: "string",
                description:
                  "Optional path to eval set JSON. If omitted, common default locations are checked.",
              },
              max_iterations: {
                type: "number",
                description: "Optional max optimization iterations",
              },
              num_workers: {
                type: "number",
                description:
                  "Optional evaluator parallel workers (defaults to 1 for stable trigger measurements)",
              },
              runs_per_query: {
                type: "number",
                description:
                  "Optional repeats per query (defaults to 1; increase for variance analysis)",
              },
              timeout_seconds: {
                type: "number",
                description:
                  "Optional timeout per query in seconds (defaults to 120)",
              },
              holdout: {
                type: "number",
                description:
                  "Optional holdout fraction for run_loop test split (defaults to 0.4, use 0 to disable holdout)",
              },
              trigger_threshold: {
                type: "number",
                description:
                  "Optional trigger-rate threshold for pass/fail decisions (defaults to 0.5)",
              },
              description_override: {
                type: "string",
                description:
                  "Optional starting description override for what-if optimization without editing SKILL.md first",
              },
              model: {
                type: "string",
                description:
                  'Optional model passed to Claude CLI (defaults to "sonnet")',
              },
            },
            required: ["skill_name"],
          },
        },
      ];

      return { tools };
    });

    // Handle tool calls
    this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
      try {
        switch (request.params.name) {
          case "get_skill":
            return await this.handleGetSkill(request.params.arguments);
          case "search_skills":
            return await this.handleSearchSkills(request.params.arguments);
          case "get_skill_file":
            return await this.handleGetSkillFile(request.params.arguments);
          case "validate_skill":
            return await this.handleValidateSkill(request.params.arguments);
          case "evaluate_skill":
            return await this.handleEvaluateSkill(request.params.arguments);

          default:
            throw new Error(`Unknown tool: ${request.params.name}`);
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        return {
          content: [
            {
              type: "text",
              text: `Error: ${errorMessage}`,
            },
          ],
        };
      }
    });
  }

  private async handleValidateSkill(args: Record<string, unknown> | undefined) {
    const skillName = requireSkillName(args?.skill_name);

    // Resolve through the registry, exactly as get_skill does, so a name can
    // only reach a skill directory that discovery actually found.
    const location = await this.skillLoader.getSkillLocation(skillName);
    const result = await validateSkillFile(
      path.join(location.path, "SKILL.md")
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleEvaluateSkill(args: Record<string, unknown> | undefined) {
    const skillName = requireSkillName(args?.skill_name);

    const location = await this.skillLoader.getSkillLocation(skillName);

    const result = await evaluateSkill(
      {
        skill_name: skillName,
        skill_path: location.path,
        eval_set_path: optionalString(args?.eval_set_path, "eval_set_path"),
        max_iterations: optionalNumber(args?.max_iterations, "max_iterations"),
        num_workers: optionalNumber(args?.num_workers, "num_workers"),
        runs_per_query: optionalNumber(args?.runs_per_query, "runs_per_query"),
        timeout_seconds: optionalNumber(
          args?.timeout_seconds,
          "timeout_seconds"
        ),
        holdout: optionalNumber(args?.holdout, "holdout"),
        trigger_threshold: optionalNumber(
          args?.trigger_threshold,
          "trigger_threshold"
        ),
        description_override: optionalString(
          args?.description_override,
          "description_override"
        ),
        model: optionalString(args?.model, "model"),
      },
      REPO_ROOT
    );

    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleGetSkill(args: Record<string, unknown> | undefined) {
    const skillName = requireSkillName(args?.skill_name);

    const skill = await this.skillLoader.loadSkill(skillName);

    // The header carries skill.name (the directory name), which is the value
    // that can be passed straight back to get_skill. The frontmatter name is
    // shown separately, and only when it says something different.
    const output = [
      `# Skill: ${skill.name}`,
      ``,
      ...(skill.title !== skill.name ? [`**Title:** ${skill.title}`] : []),
      `**Description:** ${skill.description}`,
      `**Source:** ${skill.source}`,
      `**Path:** ${skill.path}`,
      ``,
      `---`,
      ``,
      skill.content,
    ];

    return {
      content: [
        {
          type: "text",
          text: output.join("\n"),
        },
      ],
    };
  }

  private async handleSearchSkills(args: Record<string, unknown> | undefined) {
    const query = optionalString(args?.query, "query");
    const limit = optionalNumber(args?.limit, "limit");
    if (limit !== undefined && limit < 1) {
      throw new Error("limit must be at least 1");
    }

    const results = await this.skillLoader.searchSkills(query, limit);
    const trimmedQuery = query?.trim() ?? "";

    if (results.length === 0) {
      return {
        content: [
          {
            type: "text",
            text:
              trimmedQuery.length > 0
                ? `No skills matched "${trimmedQuery}".`
                : "No skills currently available.",
          },
        ],
      };
    }

    const header =
      trimmedQuery.length > 0
        ? `Matching skills (${results.length}):`
        : `Available skills (${results.length}):`;
    const lines = results.map((item) =>
      item.description
        ? `- ${item.name}: ${item.description}`
        : `- ${item.name}`
    );

    return {
      content: [
        {
          type: "text",
          text: `${header}\n${lines.join("\n")}`,
        },
      ],
    };
  }

  private async handleGetSkillFile(args: Record<string, unknown> | undefined) {
    const skillName = requireSkillName(args?.skill_name);
    const relativePath = optionalString(args?.relative_path, "relative_path");
    if (!relativePath || relativePath.trim().length === 0) {
      throw new Error(
        "relative_path is required and must be a non-empty string"
      );
    }

    const file = await this.skillLoader.readSkillFile(skillName, relativePath);

    return {
      content: [
        {
          type: "text",
          text: file.content,
        },
      ],
    };
  }

  /**
   * Starts the MCP server and connects it to stdio transport.
   *
   * This method initializes the stdio transport for MCP communication,
   * connects the server, and logs startup information including the
   * list of skill directories being monitored.
   *
   * @throws {Error} If the server fails to connect or start
   *
   * @example
   * ```typescript
   * const server = new LocalSkillsServer();
   * await server.run();
   * // Output to stderr:
   * // Local Skills MCP Server v0.1.0 running on stdio
   * // Aggregating skills from 3 directories:
   * //   - /home/user/.claude/skills
   * //   - /home/user/project/.claude/skills
   * //   - /home/user/project/skills
   * ```
   */
  async run(): Promise<void> {
    const transport = new StdioServerTransport();
    await this.server.connect(transport);
    console.error(`Local Skills MCP Server v${VERSION} running on stdio`);
    console.error(
      `Aggregating skills from ${this.skillsDirs.length} director${this.skillsDirs.length === 1 ? "y" : "ies"}:`
    );
    this.skillsDirs.forEach((dir) => console.error(`  - ${dir}`));
  }

  /**
   * Closes the server and releases all resources.
   *
   * This method properly shuts down the MCP server and waits for all
   * file handles and resources to be released. This is particularly
   * important on Windows where file handles may take longer to release.
   *
   * @example
   * ```typescript
   * const server = new LocalSkillsServer();
   * await server.run();
   * // ... do work ...
   * await server.close();
   * ```
   */
  async close(): Promise<void> {
    // Drop the signal handler first so repeated construct/close cycles do not
    // accumulate listeners on the process.
    process.off("SIGINT", this.handleSigint);
    await this.server.close();
    // Allow time for all handles to be released (important on Windows)
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

// Start the server only if this module is being run directly
/* istanbul ignore if */
if (
  import.meta.url === `file://${process.argv[1]}` ||
  (process.argv[1] && __filename === fs.realpathSync(process.argv[1]))
) {
  let cliOptions: ResolvedCliOptions;
  try {
    cliOptions = parseCliOptions(process.argv.slice(2), process.env);
  } catch (error) {
    console.error(
      `Invalid arguments: ${error instanceof Error ? error.message : String(error)}`
    );
    console.error(CLI_USAGE);
    process.exit(1);
  }

  if (cliOptions.help) {
    console.log(CLI_USAGE);
    process.exit(0);
  }

  const dirs = getAllSkillsDirectories(cliOptions);
  const server = new LocalSkillsServer(dirs, {
    recursive: cliOptions.recursive,
    compact: cliOptions.compact,
  });
  server.run().catch((error) => {
    console.error("Fatal error running server:", error);
    process.exit(1);
  });
}
