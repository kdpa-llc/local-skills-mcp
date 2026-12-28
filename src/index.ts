#!/usr/bin/env node

import { type CallToolResult, Server } from "@modelcontextprotocol/server";
import {
  serveStdio,
  type StdioServerHandle,
} from "@modelcontextprotocol/server/stdio";
import { StdioTransport } from "./stdio.js";
import path from "path";
import fs from "fs";
import {
  VERSION,
  REPO_ROOT,
  isTruthyEnv,
  getAllSkillsDirectories,
  parseCliOptions,
  resolveDirectories,
} from "./cli.js";
import { checkSkills } from "./skill-check.js";
import { fileURLToPath } from "url";
import { matchMode } from "./skill-search.js";
import { requireSkillName } from "./skill-name.js";
import { instructions } from "./skill-document.js";
import { formatFileList, formatSearchPage, pageDetails } from "./pagination.js";
import { readReference, SkillLoader } from "./skill-loader.js";
import { validateSkillFile } from "./skill-validator.js";
import { evaluateSkill, hasEvaluator } from "./eval-runner.js";
import type { LocalSkillsServerOptions } from "./types.js";
import { describeTools } from "./tool-definitions.js";
import { menuDescription, menuSize } from "./skill-menu.js";
import { watchCatalog, watchInterval } from "./catalog-watch.js";
import { registerSkillResources, resourceLinks } from "./skill-resources.js";
import { registerSkillPrompts } from "./skill-prompts.js";
import { NATIVE_SKILLS, registerNativeSkills } from "./native-skills.js";

export {
  SkillLoader,
  requireSkillName,
  checkSkills,
  getAllSkillsDirectories,
  parseCliOptions,
  resolveDirectories,
};
export {
  validateSkillFile,
  validateSkillContent,
  type SkillValidationResult,
} from "./skill-validator.js";
export type { SkillSummary, SkillMatchMode } from "./skill-search.js";
export type { ResolvedCliOptions, SkillsDirectoryOptions } from "./cli.js";
export type { CatalogCheck, SkillCheck } from "./skill-check.js";
export type {
  LocalSkillsServerOptions,
  Page,
  SkillFileEntry,
  SkillFileReadOptions,
  SkillFilePage,
  Skill,
  SkillLoaderOptions,
  SkillLocation,
  SkillMetadata,
  SkillSearchPage,
  SkillSearchResult,
} from "./types.js";

/** Clients can show this to the model before it has seen any tool. */
const INSTRUCTIONS =
  "Skills are folders of instructions for specific kinds of work, such as a release process or a document format. " +
  "Before starting a task that a skill could cover, call search_skills with a few keywords from the task. " +
  "Load the best match with get_skill and follow it. " +
  "When the instructions mention another file in the skill, read it with get_skill_file.";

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

function pageArguments(args: Record<string, unknown> | undefined) {
  const limit = optionalNumber(args?.limit, "limit");
  if (limit !== undefined && limit < 1)
    throw new Error("limit must be at least 1");
  if (limit !== undefined && !Number.isSafeInteger(limit))
    throw new Error("limit must be an integer");
  return { limit, offset: optionalNumber(args?.offset, "offset") };
}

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
  private connection?: StdioServerHandle;
  /** Aborted when the client closes the connection. */
  private disconnected = new AbortController();
  private skillLoader: SkillLoader;
  private skillsDirs: string[];
  private compact: boolean;
  private menuChars: number;
  private noEval: boolean;
  private prompts: boolean;
  private resources: boolean;
  private nativeSkills: boolean;
  /** The menus whose changes the client hears about. */
  private watched: { tools: boolean; prompts: boolean; resources: boolean };
  private watchIntervalMs: number;
  private stopWatching?: () => void;
  private lastError?: Error;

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
   * @param options - Optional server and discovery settings, including prompts and compact mode.
   */
  constructor(skillsDirs?: string[], options: LocalSkillsServerOptions = {}) {
    this.prompts =
      options.prompts ?? isTruthyEnv(process.env.LOCAL_SKILLS_PROMPTS);
    this.nativeSkills =
      options.nativeSkills ??
      isTruthyEnv(process.env.LOCAL_SKILLS_NATIVE_SKILLS);
    // Clients read native skills through resources.
    this.resources =
      this.nativeSkills ||
      (options.resources ?? isTruthyEnv(process.env.LOCAL_SKILLS_RESOURCES));
    const watch =
      options.watch ??
      (options.watchIntervalMs !== undefined ||
        isTruthyEnv(process.env.LOCAL_SKILLS_WATCH));
    this.watchIntervalMs = watchInterval(options.watchIntervalMs);
    this.compact =
      options.compact ?? isTruthyEnv(process.env.LOCAL_SKILLS_COMPACT);
    this.menuChars = menuSize(options.menuChars);
    this.watched = {
      tools: watch && !this.compact,
      prompts: watch && this.prompts,
      resources: watch && this.resources,
    };
    this.skillsDirs = skillsDirs
      ? [...skillsDirs]
      : getAllSkillsDirectories({ watch });
    this.noEval =
      options.noEval ?? isTruthyEnv(process.env.LOCAL_SKILLS_NO_EVAL);
    this.skillLoader = new SkillLoader(this.skillsDirs, options);
    this.server = this.createServer();
    process.on("SIGINT", this.handleSigint);
  }

  /** Each connection attempt needs its own server. A closed one cannot reopen. */
  private createServer(): Server {
    const menu = (watched: boolean) => (watched ? { listChanged: true } : {});
    const server = new Server(
      {
        name: "local-skills-mcp",
        version: VERSION,
      },
      {
        instructions: INSTRUCTIONS,
        capabilities: {
          tools: menu(this.watched.tools),
          ...(this.resources && {
            resources: menu(this.watched.resources),
            completions: {},
          }),
          ...(this.prompts && { prompts: menu(this.watched.prompts) }),
          ...(this.nativeSkills && { extensions: NATIVE_SKILLS }),
        },
      }
    );
    this.setupHandlers(server);
    if (this.prompts) registerSkillPrompts(server, this.skillLoader);
    if (this.resources)
      registerSkillResources(server, this.skillLoader, this.nativeSkills);
    if (this.nativeSkills) registerNativeSkills(server, this.skillLoader);
    server.oninitialized = () => this.startWatching();
    server.onclose = () => this.release();
    server.onerror = this.logError;
    return server;
  }

  /** The transport reports an error here and also passes it to the server. */
  private readonly logError = (error: Error): void => {
    if (error === this.lastError) return;
    this.lastError = error;
    console.error("[MCP Error]", error);
  };

  private startWatching(): void {
    const { tools, prompts, resources } = this.watched;
    if (!tools && !prompts && !resources) return;
    this.stopWatching ??= watchCatalog(
      this.skillLoader,
      this.watchIntervalMs,
      {
        tools: tools ? () => this.server.sendToolListChanged() : undefined,
        resources: resources
          ? () => this.server.sendResourceListChanged()
          : undefined,
        prompts: prompts
          ? () => this.server.sendPromptListChanged()
          : undefined,
      },
      this.menuChars,
      this.nativeSkills
        ? () => this.skillLoader.listSkillLocations()
        : undefined
    );
  }

  private release(): void {
    process.off("SIGINT", this.handleSigint);
    this.server.oninitialized = undefined;
    this.stopWatching?.();
    this.stopWatching = undefined;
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

  private setupHandlers(server: Server): void {
    // List available tools (dynamically generated unless compact mode is enabled)
    server.setRequestHandler("tools/list", async () => {
      let getSkillDescription: string;

      if (this.compact) {
        getSkillDescription =
          "Loads full prompt instructions for a skill by exact name. " +
          "Call search_skills first to find relevant skill names.";
      } else {
        const skills = await this.skillLoader.listSkillSummaries();
        getSkillDescription = menuDescription(skills, this.menuChars);

        if (skills.length === 0) {
          // Say so plainly rather than advertising expertise that is not there,
          // and name the directories that were searched so the gap is fixable.
          const searched =
            this.skillsDirs.length > 0
              ? this.skillsDirs.map((dir) => `- ${dir}`).join("\n")
              : "- (none configured)";
          getSkillDescription += ` Check configured directories:\n${searched}`;
        }
      }

      return {
        tools: describeTools(
          getSkillDescription,
          !this.noEval && hasEvaluator(REPO_ROOT)
        ),
      };
    });

    // Handle tool calls
    server.setRequestHandler("tools/call", async (request, ctx) => {
      try {
        switch (request.params.name) {
          case "get_skill":
            return await this.handleGetSkill(request.params.arguments);
          case "search_skills":
            return await this.handleSearchSkills(request.params.arguments);
          case "list_skill_files":
            return await this.handleListSkillFiles(request.params.arguments);
          case "get_skill_file":
            return await this.handleGetSkillFile(request.params.arguments);
          case "validate_skill":
            return await this.handleValidateSkill(request.params.arguments);
          case "evaluate_skill":
            if (this.noEval)
              throw new Error("evaluate_skill is disabled for this server");
            // It costs money, so stop when nobody waits for the result.
            return await this.handleEvaluateSkill(
              request.params.arguments,
              AbortSignal.any([ctx.mcpReq.signal, this.disconnected.signal])
            );

          default:
            throw new Error(`Unknown tool: ${request.params.name}`);
        }
      } catch (error) {
        const errorMessage =
          error instanceof Error ? error.message : String(error);
        return {
          isError: true,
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

  private async handleValidateSkill(
    args: Record<string, unknown> | undefined
  ): Promise<CallToolResult> {
    const skillName = requireSkillName(args?.skill_name);

    // Resolve through the registry, exactly as get_skill does, so a name can
    // only reach a skill directory that discovery actually found.
    const location = await this.skillLoader.getSkillLocation(skillName);
    const result = await validateSkillFile(
      path.join(location.path, "SKILL.md")
    );

    return {
      structuredContent: { ...result },
      content: [
        {
          type: "text",
          text: JSON.stringify(result, null, 2),
        },
      ],
    };
  }

  private async handleEvaluateSkill(
    args: Record<string, unknown> | undefined,
    signal?: AbortSignal
  ): Promise<CallToolResult> {
    const skillName = requireSkillName(args?.skill_name);

    const location = await this.skillLoader.getSkillLocation(skillName);

    const result = await evaluateSkill(
      {
        skill_name: skillName,
        skill_path: location.path,
        signal,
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

  private async handleGetSkill(
    args: Record<string, unknown> | undefined
  ): Promise<CallToolResult> {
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
      ...(skill.compatibility
        ? [`**Compatibility:** ${skill.compatibility}`]
        : []),
      ...(skill.disableModelInvocation
        ? [
            `**Invocation:** Only on request. If the user did not ask for this skill, do not follow it.`,
          ]
        : []),
      ``,
      `---`,
      ``,
      instructions(skill),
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

  private async handleSearchSkills(
    args: Record<string, unknown> | undefined
  ): Promise<CallToolResult> {
    const query = optionalString(args?.query, "query");
    const { limit, offset } = pageArguments(args);
    const page = await this.skillLoader.searchSkillsPage(
      query,
      limit,
      offset,
      matchMode(args?.match),
      true
    );
    const skills = page.results.map(({ name, description }) => ({
      name,
      description,
    }));
    return {
      content: [{ type: "text", text: formatSearchPage(page, query) }],
      structuredContent: { skills, ...pageDetails(page) },
    };
  }

  private async handleListSkillFiles(
    args: Record<string, unknown> | undefined
  ): Promise<CallToolResult> {
    const skillName = requireSkillName(args?.skill_name);
    const dir = optionalString(args?.relative_path, "relative_path");
    const { limit, offset } = pageArguments(args);
    const page = await this.skillLoader.listSkillFiles(
      skillName,
      dir,
      limit,
      offset
    );
    return {
      content: [
        { type: "text", text: formatFileList(skillName, page) },
        ...(this.resources ? resourceLinks(skillName, page.results) : []),
      ],
      structuredContent: { files: page.results, ...pageDetails(page) },
    };
  }

  private async handleGetSkillFile(
    args: Record<string, unknown> | undefined
  ): Promise<CallToolResult> {
    const skillName = requireSkillName(args?.skill_name);
    const relativePath = optionalString(args?.relative_path, "relative_path");
    if (!relativePath || relativePath.trim().length === 0) {
      throw new Error(
        "relative_path is required and must be a non-empty string"
      );
    }

    const { content: text, details } = await readReference(
      this.skillLoader,
      skillName,
      relativePath,
      {
        offset: optionalNumber(args?.offset, "offset"),
        maxBytes: optionalNumber(args?.max_bytes, "max_bytes"),
        version: optionalString(args?.version, "version"),
      }
    );
    const content: CallToolResult["content"] = [{ type: "text", text }];
    if (details.next_offset !== undefined) {
      content.push({
        type: "text",
        text: `Continue with offset ${details.next_offset} and version "${details.version}". File size: ${details.total_bytes} bytes.`,
      });
    }
    return { content, structuredContent: details };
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
   * // Local Skills MCP Server v<version> running on stdio
   * // Aggregating skills from 3 directories:
   * //   - /home/user/.claude/skills
   * //   - /home/user/project/.claude/skills
   * //   - /home/user/project/skills
   * ```
   */
  async run(): Promise<void> {
    let connected = false;
    const transport = new StdioTransport();
    transport.oninputend = () => this.disconnected.abort();
    this.connection = serveStdio(
      ({ era }) => {
        // A client can probe for the 2026-07-28 protocol and then fall back to
        // an older one. That closes the first server, so replace it.
        if (connected) {
          this.server = this.createServer();
          process.on("SIGINT", this.handleSigint);
        }
        connected = true;
        // Newer clients skip the handshake that starts the watcher.
        if (era === "modern") this.startWatching();
        return this.server;
      },
      {
        transport,
        onerror: this.logError,
      }
    );
    console.error(`Local Skills MCP Server v${VERSION} running on stdio`);
    console.error(
      `Aggregating skills from ${this.skillsDirs.length} director${this.skillsDirs.length === 1 ? "y" : "ies"}:`
    );
    // Requests are answered from here on, even if a network drive is not.
    const notes = this.skillsDirs.map((dir) =>
      fs.promises.stat(dir).then(
        (stat) => (stat.isDirectory() ? "" : " (not a directory)"),
        () => " (not found)"
      )
    );
    for (const [i, note] of (await Promise.all(notes)).entries())
      console.error(`  - ${this.skillsDirs[i]}${note}`);
    if (process.stdin.isTTY)
      console.error(
        "Waiting for an MCP client. Press Ctrl+C to stop, or run local-skills-mcp --help to see other commands."
      );
  }

  /**
   * Closes the server and releases all resources.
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
    this.release();
    await this.connection?.close();
    await this.server.close();
  }
}

// npm's bin entry can be a symlink. Importing the library must also work
// with process.argv[1] missing or set to a non-existent script (e.g. stdin).
/* istanbul ignore if */
if (
  process.argv[1] &&
  fs.existsSync(process.argv[1]) &&
  fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])
) {
  void import("./cli-main.js").then(({ runCli }) => runCli());
}
