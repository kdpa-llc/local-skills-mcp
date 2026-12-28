import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  getAllSkillsDirectories,
  LocalSkillsServer,
  SkillLoader,
  optionalNumber,
  optionalString,
  parseCliOptions,
  requireSkillName,
} from "./index.js";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { evaluateSkill, hasEvaluator } from "./eval-runner.js";
import type { StdioTransport } from "./stdio.js";
import fs from "fs";
import path from "path";
import os from "os";

// Retry actual Windows file-lock failures without delaying every test.
async function removeDir(dir: string) {
  await fs.promises.rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}

// Mock MCP SDK
vi.mock("@modelcontextprotocol/server", async (original) => {
  class MockServer {
    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    handlers = new Map<any, Function>();
    onerror: any = null;
    close = vi.fn();
    connect = vi.fn();

    constructor(
      public config: any,
      public capabilities: any
    ) {}

    // eslint-disable-next-line @typescript-eslint/no-unsafe-function-type
    setRequestHandler(schema: any, handler: Function) {
      this.handlers.set(schema, handler);
    }
  }

  return { ...(await original<object>()), Server: MockServer };
});

vi.mock("@modelcontextprotocol/server/stdio", async (original) => ({
  ...(await original<object>()),
  serveStdio: vi.fn(),
}));

// Most checkouts leave out the submodule with the evaluation script.
vi.mock("./eval-runner.js", async (original) => {
  const runner = await original<typeof import("./eval-runner.js")>();
  return {
    ...runner,
    hasEvaluator: vi.fn(() => true),
    evaluateSkill: vi.fn(runner.evaluateSkill),
  };
});

/** What the SDK passes to a handler with each request. */
const ctx = { mcpReq: { signal: new AbortController().signal } };

describe("getAllSkillsDirectories", () => {
  let originalCwd: string;
  let tempDir: string;
  let homeSkillsExist: boolean;
  let restoreExistsSync: () => void;
  const homeClaudeSkills = path.join(os.homedir(), ".claude", "skills");
  const packageSkills = path.resolve(__dirname, "..", "skills");

  beforeEach(() => {
    originalCwd = process.cwd();
    // Test the defaults even when the caller has a custom catalog.
    for (const key of [
      "SKILLS_DIR",
      "SKILLS_DIRS",
      "LOCAL_SKILLS_NO_DEFAULTS",
      "LOCAL_SKILLS_NO_BUILTINS",
      "LOCAL_SKILLS_PROJECT_DIRS",
    ])
      vi.stubEnv(key, undefined);

    // Create temp directory for testing
    // Use realpathSync to resolve any symlinks (important on macOS where /var -> /private/var)
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "skills-test-"))
    );
    process.chdir(tempDir);

    // Simulate home-directory presence without inspecting its contents or
    // changing the process home. All other paths belong to test fixtures/repo.
    homeSkillsExist = false;
    const existsSync = fs.existsSync;
    const spy = vi.spyOn(fs, "existsSync").mockImplementation((target) => {
      if (target === homeClaudeSkills) return homeSkillsExist;
      return existsSync(target);
    });
    restoreExistsSync = () => spy.mockRestore();
  });

  afterEach(async () => {
    // Restore original state
    restoreExistsSync();
    process.chdir(originalCwd);
    vi.unstubAllEnvs();

    // Clean up temp directory (with Windows retry logic)
    await removeDir(tempDir);
  });

  it("should include home .claude/skills directory if it exists", () => {
    homeSkillsExist = true;

    const dirs = getAllSkillsDirectories();
    expect(dirs).toEqual([packageSkills, homeClaudeSkills]);
  });

  it("should omit home .claude/skills directory if it does not exist", () => {
    const dirs = getAllSkillsDirectories();
    expect(dirs).not.toContain(homeClaudeSkills);
    expect(dirs).toEqual([packageSkills]);
  });

  it("should include project .claude/skills directory if it exists", () => {
    const projectClaudeSkills = path.join(tempDir, ".claude", "skills");
    fs.mkdirSync(projectClaudeSkills, { recursive: true });

    const dirs = getAllSkillsDirectories();
    expect(dirs).toContain(projectClaudeSkills);
  });

  it("should include default skills directory", () => {
    const defaultSkills = path.join(tempDir, "skills");
    fs.mkdirSync(defaultSkills, { recursive: true });

    const dirs = getAllSkillsDirectories();
    expect(dirs).toContain(defaultSkills);
  });

  it("should include SKILLS_DIR from environment if set", () => {
    const customSkillsDir = path.join(tempDir, "custom-skills");
    fs.mkdirSync(customSkillsDir, { recursive: true });

    vi.stubEnv("SKILLS_DIR", customSkillsDir);

    const dirs = getAllSkillsDirectories();
    expect(dirs).toContain(customSkillsDir);
  });

  it("should return default directory if no directories exist", () => {
    // Create a clean directory with no skills folders
    const emptyDir = path.join(tempDir, "empty");
    fs.mkdirSync(emptyDir, { recursive: true });
    process.chdir(emptyDir);
    const dirs = getAllSkillsDirectories();

    expect(dirs).toEqual([packageSkills]);
  });

  it("keeps explicit roots available when the built-in directory is missing", () => {
    vi.mocked(fs.existsSync).mockImplementationOnce((candidate) => {
      expect(candidate).toBe(packageSkills);
      return false;
    });
    expect(
      getAllSkillsDirectories({ noDefaultDirs: true, dirs: [tempDir] })
    ).toEqual([tempDir]);
  });

  it("should prioritize directories correctly", () => {
    // Create all possible directories
    homeSkillsExist = true;
    const projectClaudeSkills = path.join(tempDir, ".claude", "skills");
    const defaultSkills = path.join(tempDir, "skills");
    const customSkills = path.join(tempDir, "custom");

    fs.mkdirSync(projectClaudeSkills, { recursive: true });
    fs.mkdirSync(defaultSkills, { recursive: true });
    fs.mkdirSync(customSkills, { recursive: true });

    vi.stubEnv("SKILLS_DIR", customSkills);

    const dirs = getAllSkillsDirectories();
    expect(dirs).toEqual([
      packageSkills,
      homeClaudeSkills,
      projectClaudeSkills,
      defaultSkills,
      customSkills,
    ]);
  });

  it("should use discovered defaults when no constructor directories are supplied", async () => {
    homeSkillsExist = true;
    const projectSkills = path.join(tempDir, "skills");
    fs.mkdirSync(projectSkills);

    const defaultServer = new LocalSkillsServer();
    try {
      expect((defaultServer as any).skillsDirs).toEqual([
        packageSkills,
        homeClaudeSkills,
        projectSkills,
      ]);
    } finally {
      await defaultServer.close();
    }
  });
});

describe("LocalSkillsServer", () => {
  let tempDir: string;
  let skillsDir: string;
  let server: LocalSkillsServer | null = null;

  beforeEach(() => {
    // Use realpathSync to resolve any symlinks (important on macOS where /var -> /private/var)
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "server-test-"))
    );

    skillsDir = path.join(tempDir, "skills");
    fs.mkdirSync(skillsDir, { recursive: true });

    // Create test skills
    const testSkillDir = path.join(skillsDir, "test-skill");
    fs.mkdirSync(testSkillDir, { recursive: true });
    const skillFile = path.join(testSkillDir, "SKILL.md");
    fs.writeFileSync(
      skillFile,
      `---
name: test-skill
description: A test skill for unit testing
---

This is test skill content.`
    );
  });

  afterEach(async () => {
    try {
      await server?.close();
    } finally {
      server = null;
      await removeDir(tempDir);
    }
  });

  it("should create server instance successfully", () => {
    server = new LocalSkillsServer([skillsDir]);
    expect(server).toBeDefined();
  });

  it("should register ListTools handler", async () => {
    server = new LocalSkillsServer([skillsDir]);

    // Access the server's internal state through type assertion
    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    expect(mockServer.handlers.size).toBeGreaterThan(0);
  });

  it("should handle ListTools request with available skills", async () => {
    server = new LocalSkillsServer([skillsDir], { noEval: false });

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    // Get the ListTools handler
    const listToolsHandler = mockServer.handlers.get("tools/list");

    expect(listToolsHandler).toBeDefined();

    const result = await listToolsHandler();

    expect(result.tools).toBeDefined();
    expect(result.tools.length).toBeGreaterThanOrEqual(3);
    expect(result.tools[0].name).toBe("get_skill");
    expect(result.tools.some((t: any) => t.name === "validate_skill")).toBe(
      true
    );
    expect(result.tools.some((t: any) => t.name === "evaluate_skill")).toBe(
      true
    );
    expect(result.tools[0].description).toContain("Available skills");
    expect(result.tools[0].description).toContain("test-skill");
    expect(result.tools[0].inputSchema).toBeDefined();
    expect(result.tools[0].inputSchema.required).toContain("skill_name");
  });

  it("should show message when no skills available", async () => {
    // Create empty directory with no skills
    const emptyDir = path.join(tempDir, "empty");
    fs.mkdirSync(emptyDir, { recursive: true });
    server = new LocalSkillsServer([emptyDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const listToolsHandler = mockServer.handlers.get("tools/list");

    const result = await listToolsHandler();

    expect(result.tools[0].description).toContain(
      "No skills currently available"
    );
    expect(result.tools[0].description).toContain(
      "Check configured directories"
    );
    expect(result.tools[0].description).toContain(emptyDir);
  });

  it("should handle empty skill lists in tool description", async () => {
    const isolatedDir = path.join(tempDir, "isolated");
    fs.mkdirSync(isolatedDir, { recursive: true });
    server = new LocalSkillsServer([isolatedDir]);

    const mockServer = (server as any).server;
    const listToolsHandler = mockServer.handlers.get("tools/list");
    const result = await listToolsHandler();
    const description = result.tools[0].description;

    expect(description).toContain("No skills currently available");
    expect(description).toContain(isolatedDir);
  });

  it("should display empty skills message when no skills directories exist", async () => {
    server = new LocalSkillsServer([]);
    const mockServer = (server as any).server;
    const listToolsHandler = mockServer.handlers.get("tools/list");
    const result = await listToolsHandler();
    const description = result.tools[0].description;

    expect(description).toContain("No skills currently available");
    expect(description).toContain("Check configured directories");
    expect(description).toContain("(none configured)");
  });

  it("should show appropriate message based on skill availability", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const serverInternal = server as any;
    const skillNames = await serverInternal.skillLoader.discoverSkills();
    expect(skillNames).toEqual(["test-skill"]);

    const listToolsHandler = serverInternal.server.handlers.get("tools/list");
    const result = await listToolsHandler();
    expect(result.tools[0].description).toContain("Available skills");
    expect(result.tools[0].description).toContain("test-skill");
  });

  it("should handle CallTool request with valid skill", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    // First get available skills
    const listToolsHandler = mockServer.handlers.get("tools/list");
    const listResult = await listToolsHandler();

    // Extract available skill names from description
    const description = listResult.tools[0].description;
    const match = description.match(/Available skills:\n((?:- .+\n?)+)/);
    expect(match).not.toBeNull();
    if (!match) throw new Error("Fixture skill was not listed");
    const skillNames = match[1]
      .split("\n")
      .map((line: string) => line.replace(/^-/u, "").trim())
      .filter(Boolean)
      .map((line: string) => line.split(":")[0]?.trim())
      .filter(Boolean);
    expect(skillNames).toEqual(["test-skill"]);

    const testSkillName = skillNames[0];
    const callToolHandler = mockServer.handlers.get("tools/call");
    expect(callToolHandler).toBeDefined();
    const result = await callToolHandler({
      params: {
        name: "get_skill",
        arguments: { skill_name: testSkillName },
      },
    });

    expect(result.content).toBeDefined();
    expect(result.content[0].type).toBe("text");
    const responseText = result.content[0].text;
    expect(responseText).toContain(`# Skill: ${testSkillName}`);
    expect(responseText).toContain("**Description:**");
    expect(responseText).toContain("**Source:**");
    expect(responseText).toContain("---");
  });

  it("should fall back to skill name when metadata cannot be loaded", async () => {
    fs.writeFileSync(path.join(skillsDir, "test-skill", "SKILL.md"), "broken");
    server = new LocalSkillsServer([skillsDir]);
    const list = (server as any).server.handlers.get("tools/list");
    expect((await list()).tools[0].description).toMatch(/^- test-skill$/m);
  });

  it("should truncate long skill descriptions in tool metadata", async () => {
    fs.writeFileSync(
      path.join(skillsDir, "test-skill", "SKILL.md"),
      `---\nname: test-skill\ndescription: ${"A".repeat(1100)}\n---\nBody`
    );
    server = new LocalSkillsServer([skillsDir]);
    const list = (server as any).server.handlers.get("tools/list");
    expect((await list()).tools[0].description).toContain(
      `- test-skill: ${"A".repeat(1021)}...`
    );
  });

  it("should handle CallTool with missing skill_name", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "get_skill",
        arguments: {},
      },
    });

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("skill_name is required");
  });

  it("should handle CallTool with unknown tool name", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "unknown_tool",
        arguments: {},
      },
    });

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("Unknown tool");
  });

  it("should handle CallTool with non-existent skill", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "get_skill",
        arguments: { skill_name: "non-existent" },
      },
    });

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("not found");
  });

  it("should set up error handler", () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    expect(mockServer.onerror).not.toBeNull();
  });

  it("should register SIGINT handler", () => {
    const listenersBefore = process.listeners("SIGINT").length;

    server = new LocalSkillsServer([skillsDir]);

    const listenersAfter = process.listeners("SIGINT").length;

    expect(listenersAfter).toBeGreaterThanOrEqual(listenersBefore);
  });

  it("should handle server errors via onerror handler", () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    expect(mockServer.onerror).not.toBeNull();

    // Mock console.error to avoid test output noise
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    // Trigger the error handler
    if (typeof mockServer.onerror === "function") {
      mockServer.onerror(new Error("Test error"));
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        "[MCP Error]",
        expect.any(Error)
      );
    }

    consoleErrorSpy.mockRestore();
  });

  it("should properly close server on SIGINT", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;
    const previousExitCode = process.exitCode;

    // shutdown() is what the SIGINT listener delegates to. Awaiting it
    // directly makes the assertion deterministic - the listener itself is
    // fire-and-forget, so awaiting that returns before close() settles, which
    // is how the real process.exit() previously escaped the spy.
    await server.shutdown();

    expect(mockServer.close).toHaveBeenCalled();
    expect(process.exitCode).toBe(0);

    process.exitCode = previousExitCode;
  });

  it("should remove its SIGINT listener on close", async () => {
    const before = process.listenerCount("SIGINT");

    const scoped = new LocalSkillsServer([skillsDir]);
    expect(process.listenerCount("SIGINT")).toBe(before + 1);

    await scoped.close();

    // The leak this guards: one listener per constructed server, never
    // removed, which tripped MaxListenersExceededWarning across a test run.
    expect(process.listenerCount("SIGINT")).toBe(before);
  });

  it("should shut down when the registered SIGINT listener fires", async () => {
    const before = process.listeners("SIGINT");
    server = new LocalSkillsServer([skillsDir]);
    const previousExitCode = process.exitCode;

    const serverInternal = server as any;
    const added = process
      .listeners("SIGINT")
      .filter((listener) => !before.includes(listener));
    expect(added).toHaveLength(1);

    // Invoke the listener the way Node would. It returns void, so wait on the
    // end state rather than the call: close() being invoked does not mean the
    // shutdown finished, and the exit status is set a microtask later.
    process.exitCode = undefined;
    (added[0] as () => void)();
    await vi.waitFor(() => {
      expect(process.exitCode).toBe(0);
    });

    expect(serverInternal.server.close).toHaveBeenCalled();
    process.exitCode = previousExitCode;
  });

  it("should report a non-zero exit status when close fails", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const previousExitCode = process.exitCode;
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    serverInternal.server.close = vi
      .fn()
      .mockRejectedValueOnce(new Error("transport already gone"));

    // shutdown() must swallow the failure rather than reject: it runs from a
    // signal handler, where an unhandled rejection would replace a clean
    // shutdown with a crash. The status is how the failure is reported.
    await expect(server.shutdown()).resolves.toBeUndefined();

    expect(process.exitCode).toBe(1);
    expect(consoleErrorSpy).toHaveBeenCalled();

    process.exitCode = previousExitCode;
    consoleErrorSpy.mockRestore();
  });

  it("should run the server over stdio", async () => {
    server = new LocalSkillsServer([skillsDir]);

    // Mock console.error to avoid test output noise
    const consoleErrorSpy = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    // Call run method
    await server.run();

    expect(serveStdio).toHaveBeenCalled();

    // Verify console.error was called with version info
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Local Skills MCP Server")
    );
    expect(consoleErrorSpy).toHaveBeenCalledWith(
      expect.stringContaining("Aggregating skills from")
    );

    consoleErrorSpy.mockRestore();
  });

  it("replaces the server when a client falls back to an older protocol", async () => {
    const listeners = process.listenerCount("SIGINT");
    const scan = vi
      .spyOn(SkillLoader.prototype, "listSkillSummaries")
      .mockResolvedValue([]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const close = vi.fn(async () => {});
    vi.mocked(serveStdio).mockReturnValueOnce({ close });
    try {
      server = new LocalSkillsServer([skillsDir], { watch: true });
      await server.run();
      const [factory, options] = vi.mocked(serveStdio).mock.lastCall!;
      const probe = (await factory({ era: "modern" })) as any;
      // A client that skips the handshake never reports "initialized".
      expect(scan).toHaveBeenCalledOnce();
      probe.onclose();
      expect(process.listenerCount("SIGINT")).toBe(listeners);
      const next = (await factory({ era: "legacy" })) as any;
      expect(next).not.toBe(probe);
      expect(process.listenerCount("SIGINT")).toBe(listeners + 1);
      expect(scan).toHaveBeenCalledOnce();
      next.oninitialized();
      expect(scan).toHaveBeenCalledTimes(2);
      // The transport passes each of its errors to the server as well.
      log.mockClear();
      for (const error of [new Error("broken pipe"), new Error("closed")]) {
        options?.onerror?.(error);
        next.onerror(error);
      }
      expect(log.mock.calls.map(([, error]) => error.message)).toEqual([
        "broken pipe",
        "closed",
      ]);
      await server.close();
      expect(close).toHaveBeenCalledOnce();
      expect(next.close).toHaveBeenCalledOnce();
      expect(process.listenerCount("SIGINT")).toBe(listeners);
    } finally {
      scan.mockRestore();
      log.mockRestore();
    }
  });

  it("reports multiple roots in override order on stderr", async () => {
    const roots = ["project", "file.md"].map((name) =>
      path.join(tempDir, name)
    );
    roots.unshift(skillsDir);
    fs.writeFileSync(roots[2], "");
    server = new LocalSkillsServer(roots);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      await server.run();
      expect(log.mock.calls.slice(-4)).toEqual([
        ["Aggregating skills from 3 directories:"],
        [`  - ${roots[0]}`],
        [`  - ${roots[1]} (not found)`],
        [`  - ${roots[2]} (not a directory)`],
      ]);
    } finally {
      log.mockRestore();
    }
  });

  it("tells a person in a terminal what it is waiting for", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { isTTY } = process.stdin;
    process.stdin.isTTY = true;
    try {
      await server.run();
      expect(log).toHaveBeenLastCalledWith(
        expect.stringMatching(/^Waiting for an MCP client\..*--help/)
      );
    } finally {
      process.stdin.isTTY = isTTY;
      log.mockRestore();
    }
  });

  it("should handle validate_skill CallTool request", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;
    const skillLoader = serverInternal.skillLoader;

    const callToolHandler = mockServer.handlers.get("tools/call");

    // First discover available skills
    const skillNames = await skillLoader.discoverSkills();
    expect(skillNames).toEqual(["test-skill"]);
    const result = await callToolHandler({
      params: {
        name: "validate_skill",
        arguments: { skill_name: skillNames[0] },
      },
    });

    expect(result.content).toBeDefined();
    expect(result.content[0].type).toBe("text");
    const parsed = JSON.parse(result.content[0].text);
    expect(parsed).toHaveProperty("valid");
    expect(parsed).toHaveProperty("errors");
    expect(parsed).toHaveProperty("warnings");
  });

  it("should return error for validate_skill with missing skill_name", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "validate_skill",
        arguments: {},
      },
    });

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("skill_name is required");
  });

  it("should return error for validate_skill with non-existent skill", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "validate_skill",
        arguments: { skill_name: "totally-nonexistent-skill" },
      },
    });

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("not found");
  });

  it("should return error for evaluate_skill with missing skill_name", async () => {
    server = new LocalSkillsServer([skillsDir], { noEval: false });

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler(
      {
        params: {
          name: "evaluate_skill",
          arguments: {},
        },
      },
      ctx
    );

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("skill_name is required");
  });

  it("should return error for evaluate_skill with non-existent skill", async () => {
    server = new LocalSkillsServer([skillsDir], { noEval: false });

    const serverInternal = server as any;
    const mockServer = serverInternal.server;

    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler(
      {
        params: {
          name: "evaluate_skill",
          arguments: { skill_name: "totally-nonexistent-skill" },
        },
      },
      ctx
    );

    expect(result.content[0].text).toContain("Error");
    expect(result.content[0].text).toContain("not found");
  });
});

describe("Version handling", () => {
  it("should read version from package.json", () => {
    const projectRoot = path.resolve(__dirname, "..");
    const packageJsonPath = path.join(projectRoot, "package.json");

    expect(fs.existsSync(packageJsonPath)).toBe(true);

    const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf-8"));

    expect(packageJson.version).toBeDefined();
    expect(typeof packageJson.version).toBe("string");
    expect(packageJson.version).toMatch(/^\d+\.\d+\.\d+/);
  });
});

describe("requireSkillName", () => {
  it("should accept a plain skill name", () => {
    expect(requireSkillName("code-reviewer")).toBe("code-reviewer");
  });

  it("should trim surrounding whitespace", () => {
    expect(requireSkillName("  code-reviewer  ")).toBe("code-reviewer");
  });

  it("should reject a missing name", () => {
    expect(() => requireSkillName(undefined)).toThrow(
      "skill_name is required and must be a non-empty string"
    );
  });

  it("should reject an empty or whitespace-only name", () => {
    expect(() => requireSkillName("")).toThrow("skill_name is required");
    expect(() => requireSkillName("   ")).toThrow("skill_name is required");
  });

  it("should reject non-string values", () => {
    expect(() => requireSkillName(123)).toThrow("skill_name is required");
    expect(() => requireSkillName({ skill: "x" })).toThrow(
      "skill_name is required"
    );
    expect(() => requireSkillName(null)).toThrow("skill_name is required");
  });

  it("should reject POSIX path traversal", () => {
    expect(() => requireSkillName("../../etc")).toThrow("Invalid skill_name");
    expect(() => requireSkillName("nested/skill")).toThrow(
      "Invalid skill_name"
    );
    expect(() => requireSkillName("/etc/passwd")).toThrow("Invalid skill_name");
  });

  it("should reject Windows path traversal", () => {
    expect(() => requireSkillName("..\\..\\windows")).toThrow(
      "Invalid skill_name"
    );
    expect(() => requireSkillName("nested\\skill")).toThrow(
      "Invalid skill_name"
    );
  });

  it("should reject relative directory references", () => {
    expect(() => requireSkillName(".")).toThrow("Invalid skill_name");
    expect(() => requireSkillName("..")).toThrow("Invalid skill_name");
  });

  it("should reject names containing a null byte", () => {
    expect(() => requireSkillName("skill\0.md")).toThrow("Invalid skill_name");
  });
});

describe("optionalString / optionalNumber", () => {
  it("should return undefined for omitted values", () => {
    expect(optionalString(undefined, "model")).toBeUndefined();
    expect(optionalString(null, "model")).toBeUndefined();
    expect(optionalNumber(undefined, "holdout")).toBeUndefined();
    expect(optionalNumber(null, "holdout")).toBeUndefined();
  });

  it("should pass through well-typed values", () => {
    expect(optionalString("sonnet", "model")).toBe("sonnet");
    expect(optionalNumber(0, "holdout")).toBe(0);
    expect(optionalNumber(0.4, "holdout")).toBe(0.4);
  });

  it("should reject wrong-typed strings", () => {
    expect(() => optionalString(5, "model")).toThrow("model must be a string");
  });

  it("should reject wrong-typed and non-finite numbers", () => {
    expect(() => optionalNumber("5", "holdout")).toThrow(
      "holdout must be a finite number"
    );
    expect(() => optionalNumber(Number.NaN, "holdout")).toThrow(
      "holdout must be a finite number"
    );
    expect(() => optionalNumber(Number.POSITIVE_INFINITY, "holdout")).toThrow(
      "holdout must be a finite number"
    );
  });
});

describe("Path traversal hardening", () => {
  let server: LocalSkillsServer | null = null;
  let outsideDir = "";

  beforeEach(() => {
    outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-skills-"));
    const secretSkill = path.join(outsideDir, "secret");
    fs.mkdirSync(secretSkill, { recursive: true });
    fs.writeFileSync(
      path.join(secretSkill, "SKILL.md"),
      "---\nname: secret\ndescription: Should be unreachable from a configured skills directory.\n---\n\nsecret body\n"
    );
  });

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    await removeDir(outsideDir);
  });

  it("should refuse to validate a SKILL.md outside the skills directories", async () => {
    server = new LocalSkillsServer([]);
    const mockServer = (server as any).server;
    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: {
        name: "validate_skill",
        arguments: { skill_name: `../${path.basename(outsideDir)}/secret` },
      },
    });

    expect(result.content[0].text).toContain("Invalid skill_name");
    expect(result.content[0].text).not.toContain("secret body");
  });

  // Symlink creation needs elevated privileges on Windows.
  it.skipIf(process.platform === "win32")(
    "should still serve a skill whose SKILL.md is a symlink into another repo",
    async () => {
      // Managing skills in a dotfiles repo and symlinking them into
      // ~/.claude/skills is a common setup; the file is a link but the skill
      // directory is real, so discovery finds it and validation must too.
      const skillsDir = fs.mkdtempSync(
        path.join(os.tmpdir(), "linked-skills-")
      );
      try {
        const skillDir = path.join(skillsDir, "linked");
        fs.mkdirSync(skillDir);
        fs.symlinkSync(
          path.join(outsideDir, "secret", "SKILL.md"),
          path.join(skillDir, "SKILL.md")
        );

        const { SkillLoader } = await import("./skill-loader.js");
        const loader = new SkillLoader([skillsDir]);

        const location = await loader.getSkillLocation("linked");
        expect(location.path).toBe(skillDir);
      } finally {
        fs.rmSync(skillsDir, { recursive: true, force: true });
      }
    }
  );

  it("should treat an encoded separator as a literal name, not a traversal", () => {
    // %2f is not a path separator at the filesystem layer, so this is just an
    // unusual name — the registry simply has no such key.
    expect(() => requireSkillName("..%2f..%2fsecret")).not.toThrow();
  });

  it("cancels an evaluation when the client closes the connection", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(evaluateSkill).mockResolvedValueOnce({});
    server = new LocalSkillsServer(undefined, { noEval: false });
    await server.run();
    log.mockRestore();
    await (server as any).server.handlers.get("tools/call")(
      {
        params: {
          name: "evaluate_skill",
          arguments: { skill_name: "skill-creator" },
        },
      },
      ctx
    );
    const [input] = vi.mocked(evaluateSkill).mock.lastCall!;
    expect(input.signal?.aborted).toBe(false);
    const { transport } = vi.mocked(serveStdio).mock.lastCall![1]!;
    (transport as StdioTransport).oninputend?.();
    expect(input.signal?.aborted).toBe(true);
  });

  it("should refuse to evaluate a skill outside the skills directories", async () => {
    server = new LocalSkillsServer([], { noEval: false });
    const mockServer = (server as any).server;
    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler(
      {
        params: {
          name: "evaluate_skill",
          arguments: { skill_name: "../../../../tmp" },
        },
      },
      ctx
    );

    expect(result.content[0].text).toContain("Invalid skill_name");
  });
});

describe("get_skill name round-trip", () => {
  let server: LocalSkillsServer | null = null;
  let skillsDir = "";

  beforeEach(() => {
    skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), "roundtrip-skills-"));
    const skillPath = path.join(skillsDir, "session-start-hook");
    fs.mkdirSync(skillPath, { recursive: true });
    fs.writeFileSync(
      path.join(skillPath, "SKILL.md"),
      "---\nname: startup-hook-skill\ndescription: Directory name and frontmatter name deliberately disagree.\n---\n\nhook body\n"
    );
  });

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    await removeDir(skillsDir);
  });

  it("should return a name the caller can pass straight back to get_skill", async () => {
    server = new LocalSkillsServer([skillsDir]);

    const mockServer = (server as any).server;
    const callToolHandler = mockServer.handlers.get("tools/call");

    const first = await callToolHandler({
      params: {
        name: "get_skill",
        arguments: { skill_name: "session-start-hook" },
      },
    });

    const header = (first.content[0].text as string).split("\n")[0];
    expect(header).toBe("# Skill: session-start-hook");
    expect(first.content[0].text).toContain("**Title:** startup-hook-skill");

    // Feed the returned name back in; it must resolve to the same skill.
    const returnedName = header.replace("# Skill: ", "").trim();
    const second = await callToolHandler({
      params: { name: "get_skill", arguments: { skill_name: returnedName } },
    });

    expect(second.content[0].text).toBe(first.content[0].text);
    expect(second.content[0].text).not.toContain("not found");
  });

  it("should omit the title line when it matches the directory name", async () => {
    const matching = path.join(skillsDir, "plain-skill");
    fs.mkdirSync(matching, { recursive: true });
    fs.writeFileSync(
      path.join(matching, "SKILL.md"),
      "---\nname: plain-skill\ndescription: Directory name and frontmatter name agree here.\n---\n\nbody\n"
    );

    server = new LocalSkillsServer([skillsDir]);

    const mockServer = (server as any).server;
    const callToolHandler = mockServer.handlers.get("tools/call");

    const result = await callToolHandler({
      params: { name: "get_skill", arguments: { skill_name: "plain-skill" } },
    });

    expect(result.content[0].text).toContain("# Skill: plain-skill");
    expect(result.content[0].text).not.toContain("**Title:**");
    expect(result.content[0].text).toContain(`**Path:** ${matching}\n\n---\n`);
  });

  it("should tell what the skill needs and fill in its folder", async () => {
    const folder = path.join(skillsDir, "with-script");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(
      path.join(folder, "SKILL.md"),
      "---\nname: with-script\ndescription: Runs a script.\ncompatibility: Needs git 2.40.\n---\n\nRun ${CLAUDE_SKILL_DIR}/run.sh $ARGUMENTS\n"
    );

    server = new LocalSkillsServer([skillsDir]);

    const mockServer = (server as any).server;
    const result = await mockServer.handlers.get("tools/call")({
      params: { name: "get_skill", arguments: { skill_name: "with-script" } },
    });

    expect(result.content[0].text).toMatch(/\nRun .+\/run\.sh \$ARGUMENTS$/);
    expect(result.content[0].text).toContain(`Run ${folder}/run.sh`);
    expect(result.content[0].text).toContain(
      `**Path:** ${folder}\n**Compatibility:** Needs git 2.40.\n\n---\n`
    );
  });
});

describe("parseCliOptions and multi-root directory flags", () => {
  let tempDir: string;

  beforeEach(() => {
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "cli-flags-test-"))
    );
  });

  afterEach(async () => {
    await removeDir(tempDir);
  });

  it("should parse repeatable --dir flags, boolean flags, and env equivalents", () => {
    const fakeHome = path.join(tempDir, "home");
    const parsed = parseCliOptions(
      [
        "--dir",
        "~",
        "--dir",
        "~/skills-a",
        "--dir=/opt/skills-b",
        "--no-default-dirs",
        "--no-builtins",
        "--project-dirs",
        "--recursive",
        "--compact",
        "--prompts",
      ],
      {
        SKILLS_DIRS: `${path.join(tempDir, "env-a")}${path.delimiter}${path.delimiter}~/env-b`,
      },
      fakeHome
    );

    expect(parsed.dirs).toEqual([
      path.join(tempDir, "env-a"),
      path.join(fakeHome, "env-b"),
      fakeHome,
      path.join(fakeHome, "skills-a"),
      "/opt/skills-b",
    ]);
    expect(parsed.noDefaultDirs).toBe(true);
    expect(parsed.noBuiltins).toBe(true);
    expect(parsed.projectDirs).toBe(true);
    expect(parsed.recursive).toBe(true);
    expect(parsed.compact).toBe(true);
    expect(parsed.prompts).toBe(true);
    expect(parsed.help).toBe(false);
  });

  it("should honor env var flags and reject invalid CLI flags", () => {
    const parsed = parseCliOptions(
      ["--help"],
      {
        LOCAL_SKILLS_NO_DEFAULTS: "1",
        LOCAL_SKILLS_NO_BUILTINS: "true",
        LOCAL_SKILLS_PROJECT_DIRS: "1",
        LOCAL_SKILLS_RECURSIVE: "1",
        LOCAL_SKILLS_COMPACT: "1",
        LOCAL_SKILLS_PROMPTS: "1",
      },
      tempDir
    );
    expect(parsed.noDefaultDirs).toBe(true);
    expect(parsed.noBuiltins).toBe(true);
    expect(parsed.projectDirs).toBe(true);
    expect(parsed.recursive).toBe(true);
    expect(parsed.compact).toBe(true);
    expect(parsed.prompts).toBe(true);
    expect(parsed.help).toBe(true);

    expect(() => parseCliOptions(["--dir"], {}, tempDir)).toThrow(
      "Missing value for --dir"
    );
    expect(() => parseCliOptions(["--dir="], {}, tempDir)).toThrow(
      "Missing value for --dir"
    );
    expect(() => parseCliOptions(["--unknown"], {}, tempDir)).toThrow(
      "Unknown option: --unknown"
    );
  });

  it("should exclude default dirs and builtins when requested and append project dirs unless cwd is homedir", () => {
    const fakeHome = path.join(tempDir, "home");
    const projectDir = path.join(tempDir, "project");
    const explicitDir = path.join(tempDir, "explicit");
    fs.mkdirSync(path.join(fakeHome, ".claude", "skills"), { recursive: true });
    fs.mkdirSync(projectDir, { recursive: true });
    fs.mkdirSync(explicitDir, { recursive: true });

    const projectResult = getAllSkillsDirectories({
      dirs: [explicitDir, "relative-skills"],
      noDefaultDirs: true,
      noBuiltins: true,
      projectDirs: true,
      cwd: projectDir,
      homedir: fakeHome,
      env: {},
    });

    expect(projectResult).toEqual([
      explicitDir,
      path.join(projectDir, "relative-skills"),
      path.join(projectDir, ".claude", "skills"),
      path.join(projectDir, ".codex", "skills"),
      path.join(projectDir, ".agents", "skills"),
      path.join(projectDir, "skills"),
    ]);

    const homeResult = getAllSkillsDirectories({
      dirs: [explicitDir],
      noDefaultDirs: true,
      noBuiltins: true,
      projectDirs: true,
      cwd: fakeHome,
      homedir: fakeHome,
      env: {},
    });

    expect(homeResult).toEqual([explicitDir]);

    // Deduplicates project dirs when default dirs already included them
    const projectClaude = path.join(projectDir, ".claude", "skills");
    fs.mkdirSync(projectClaude, { recursive: true });
    const dedupResult = getAllSkillsDirectories({
      noDefaultDirs: false,
      noBuiltins: true,
      projectDirs: true,
      cwd: projectDir,
      homedir: fakeHome,
      env: {},
    });
    expect(dedupResult.filter((d) => d === projectClaude)).toHaveLength(1);

    // Gracefully handles a non-existent cwd in safeRealpath
    const missingCwd = path.join(tempDir, "missing-cwd");
    const missingResult = getAllSkillsDirectories({
      noDefaultDirs: true,
      noBuiltins: true,
      projectDirs: true,
      cwd: missingCwd,
      homedir: fakeHome,
      env: {},
    });
    expect(missingResult).toContain(path.join(missingCwd, "skills"));
  });
});

describe("compact mode, search_skills, and get_skill_file tools", () => {
  let tempDir: string;
  let skillsDir: string;
  let server: LocalSkillsServer | null = null;

  beforeEach(() => {
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "compact-tools-test-"))
    );
    skillsDir = path.join(tempDir, "skills");
    const skillA = path.join(skillsDir, "design-review");
    fs.mkdirSync(skillA, { recursive: true });
    fs.writeFileSync(
      path.join(skillA, "SKILL.md"),
      "---\nname: design-review\ndescription: Audits UI contrast and typography\n---\n\nReview steps\n"
    );
    fs.writeFileSync(path.join(skillA, "reference.md"), "Contrast >= 4.5:1");
  });

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    await removeDir(tempDir);
  });

  it("defers watching until client initialization and releases it on disconnect", async () => {
    vi.useFakeTimers();
    vi.stubEnv("LOCAL_SKILLS_WATCH", "1");
    vi.stubEnv("LOCAL_SKILLS_RESOURCES", "true");
    const initial = process.listenerCount("SIGINT");
    const scan = vi
      .spyOn(SkillLoader.prototype, "listSkillSummaries")
      .mockResolvedValue([]);
    try {
      server = new LocalSkillsServer([skillsDir], { prompts: true });
      const mock = (server as any).server;
      mock.sendToolListChanged = vi.fn();
      mock.sendPromptListChanged = vi.fn();
      mock.sendResourceListChanged = vi.fn();
      expect(scan).not.toHaveBeenCalled();
      mock.oninitialized();
      mock.oninitialized();
      await vi.advanceTimersByTimeAsync(0);
      expect(scan).toHaveBeenCalledOnce();
      scan.mockResolvedValue([
        {
          name: "example",
          description: "text",
          title: "Example",
          source: skillsDir,
        },
      ]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(mock.sendToolListChanged).toHaveBeenCalledOnce();
      expect(mock.sendPromptListChanged).toHaveBeenCalledOnce();
      expect(mock.sendResourceListChanged).toHaveBeenCalledOnce();
      mock.onclose();
      expect(process.listenerCount("SIGINT")).toBe(initial);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(20000);
      expect(scan).toHaveBeenCalledTimes(2);
    } finally {
      scan.mockRestore();
      vi.unstubAllEnvs();
      vi.useRealTimers();
    }
  });

  it.each([
    [{ watch: true, compact: true, prompts: false }, false],
    [{ watch: true, compact: true, prompts: true }, true],
    [{ watchIntervalMs: 1000, prompts: false }, true],
    [{ watch: false, prompts: true }, false],
    [{ watch: true, compact: true, prompts: false, resources: true }, true],
  ] as const)(
    "only polls when an advertised menu can change (%j)",
    async (options, active) => {
      const scan = vi
        .spyOn(SkillLoader.prototype, "listSkillSummaries")
        .mockResolvedValue([]);
      try {
        server = new LocalSkillsServer([skillsDir], options);
        const mock = (server as any).server;
        mock.oninitialized?.();
        expect(scan).toHaveBeenCalledTimes(active ? 1 : 0);
        await server.close();
        expect(mock.oninitialized).toBeUndefined();
      } finally {
        scan.mockRestore();
      }
    }
  );

  it.each([
    [true, 1],
    [false, 0],
  ])(
    "reports an edit that no menu shows only for native skills (%j)",
    async (nativeSkills, times) => {
      vi.useFakeTimers();
      const skill = { name: "example", rank: 0, revision: "1" };
      const scan = vi
        .spyOn(SkillLoader.prototype, "listSkillSummaries")
        .mockResolvedValue([]);
      const locate = vi
        .spyOn(SkillLoader.prototype, "listSkillLocations")
        .mockImplementation(() => Promise.resolve([{ ...skill }] as any));
      try {
        server = new LocalSkillsServer([skillsDir], {
          watchIntervalMs: 1000,
          resources: true,
          nativeSkills,
        });
        const mock = (server as any).server;
        mock.sendToolListChanged = vi.fn();
        mock.sendResourceListChanged = vi.fn();
        mock.oninitialized();
        await vi.advanceTimersByTimeAsync(1000);
        expect(mock.sendResourceListChanged).not.toHaveBeenCalled();
        skill.revision = "2";
        await vi.advanceTimersByTimeAsync(2000);
        expect(mock.sendResourceListChanged).toHaveBeenCalledTimes(times);
        expect(mock.sendToolListChanged).not.toHaveBeenCalled();
      } finally {
        scan.mockRestore();
        locate.mockRestore();
        vi.useRealTimers();
      }
    }
  );

  it.each([
    [{}, "", false],
    [{ nativeSkills: true, resources: false }, "", true],
    [{}, "1", true],
    [{ nativeSkills: false }, "1", false],
  ])(
    "declares native skills only on request (%j, %j)",
    (options, variable, active) => {
      vi.stubEnv("LOCAL_SKILLS_NATIVE_SKILLS", variable);
      try {
        server = new LocalSkillsServer([skillsDir], options);
        const { handlers, capabilities } = (server as any).server;
        expect(handlers.has("skills/list")).toBe(active);
        // Clients read the files of a native skill as resources.
        expect(handlers.has("resources/read")).toBe(active);
        expect(capabilities.capabilities.extensions).toEqual(
          active
            ? { "io.modelcontextprotocol/skills": { directoryRead: true } }
            : undefined
        );
      } finally {
        vi.unstubAllEnvs();
      }
    }
  );

  it("leaves the list out of an embedded server via environment", async () => {
    vi.stubEnv("LOCAL_SKILLS_COMPACT", "true");
    try {
      const description = async (compact?: boolean) => {
        server = new LocalSkillsServer([skillsDir], { compact });
        const list = (server as any).server.handlers.get("tools/list");
        const text: string = (await list()).tools[0].description;
        await server.close();
        return text;
      };
      expect(await description()).not.toContain("design-review");
      expect(await description(false)).toContain("design-review");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("enables prompt handlers for embedded servers via environment", async () => {
    vi.stubEnv("LOCAL_SKILLS_PROMPTS", "true");
    try {
      server = new LocalSkillsServer([skillsDir]);
      const handlers = (server as any).server.handlers;
      expect(handlers.has("prompts/list")).toBe(true);
      expect(handlers.has("prompts/get")).toBe(true);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("disables listing and execution of evaluations via the environment", async () => {
    vi.stubEnv("LOCAL_SKILLS_NO_EVAL", "1");
    try {
      server = new LocalSkillsServer([skillsDir]);
      const handlers = (server as any).server.handlers;
      const { tools } = await handlers.get("tools/list")();
      expect(tools.some((t: any) => t.name === "evaluate_skill")).toBe(false);
      const result = await handlers.get("tools/call")({
        params: {
          name: "evaluate_skill",
          arguments: { skill_name: "../invalid" },
        },
      });
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("evaluate_skill is disabled");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("does not list an evaluator that this installation cannot run", async () => {
    vi.mocked(hasEvaluator).mockReturnValueOnce(false);
    server = new LocalSkillsServer([skillsDir], { noEval: false });
    const list = (server as any).server.handlers.get("tools/list");
    const names = async () =>
      (await list()).tools.map((tool: { name: string }) => tool.name);
    expect(await names()).not.toContain("evaluate_skill");
    expect(await names()).toContain("evaluate_skill");
  });

  it("reports non-Error rejections as MCP errors without losing the message", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const handler = (server as any).server.handlers.get("tools/call");
    vi.spyOn(
      (server as any).skillLoader,
      "searchSkillsPage"
    ).mockRejectedValueOnce("unavailable");
    expect(
      await handler({ params: { name: "search_skills", arguments: {} } })
    ).toEqual({
      isError: true,
      content: [{ type: "text", text: "Error: unavailable" }],
    });
  });

  it("offers paging metadata in text and structured results for both lists", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const handler = (server as any).server.handlers.get("tools/call");
    const call = async (name: string, args: Record<string, unknown>) =>
      handler({ params: { name, arguments: args } });
    const browse = async (args: Record<string, unknown> = {}) =>
      call("list_skill_files", { skill_name: "design-review", ...args });
    const another = path.join(skillsDir, "writing");
    fs.mkdirSync(another);
    fs.writeFileSync(path.join(another, "SKILL.md"), "invalid");
    const first = await call("search_skills", { limit: 1 });
    expect(first.structuredContent).toMatchObject({
      total: 2,
      offset: 0,
      next_offset: 1,
      skills: [{ name: "design-review" }],
    });
    expect(first.content[0].text).toContain("Continue with offset 1");
    const past = await call("search_skills", { offset: 2 });
    expect(past.content[0].text).toContain("No skills at offset 2");
    expect(past.structuredContent).toEqual({ total: 2, offset: 2, skills: [] });
    const empty = path.join(skillsDir, "design-review", "examples");
    fs.mkdirSync(empty);
    const files = await browse({ limit: 2 });
    expect(files.content[0].text).toContain("- examples/");
    expect(files.content[0].text).toContain("- reference.md (");
    expect(files.structuredContent).toMatchObject({
      files: [
        { path: "examples", type: "directory" },
        { path: "reference.md", type: "file" },
      ],
      total: 3,
      next_offset: 2,
      offset: 0,
    });
    expect((await browse({ offset: 3 })).content[0].text).toContain(
      "No entries at offset 3"
    );
    expect(
      (await browse({ relative_path: "examples" })).content[0].text
    ).toContain("No visible files");
    for (const invalid of [
      { offset: 1.2 },
      { offset: -1 },
      { limit: 2.2 },
      { limit: "2" },
    ]) {
      expect((await browse(invalid)).isError).toBe(true);
      expect((await call("search_skills", invalid)).isError).toBe(true);
    }
  });

  it("validates matching modes and filters results on the server", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const handler = (server as any).server.handlers.get("tools/call");
    const search = (match: unknown) =>
      handler({
        params: {
          name: "search_skills",
          arguments: { query: "design contrast", match },
        },
      });
    expect((await search("all")).structuredContent.total).toBe(1);
    expect((await search("phrase")).structuredContent.total).toBe(0);
    for (const value of [null, "ALL", "unknown", 42])
      expect((await search(value)).isError).toBe(true);

    const typo = await handler({
      params: { name: "search_skills", arguments: { query: "contarst" } },
    });
    expect(typo.content[0].text).toMatch(
      /^No skill mentions "contarst"\. Searched for "contrast" instead\.\n/
    );
    expect(typo.structuredContent).toMatchObject({
      total: 1,
      corrected: { contarst: ["contrast"] },
    });
    const clean = await handler({
      params: { name: "search_skills", arguments: { query: "contrast" } },
    });
    expect(clean.structuredContent).not.toHaveProperty("corrected");
  });

  it("attaches resource links after the existing text only when enabled", async () => {
    server = new LocalSkillsServer([skillsDir], { resources: true });
    const mock = (server as any).server;
    expect(mock.capabilities.capabilities.resources).toEqual({});
    const result = await mock.handlers.get("tools/call")({
      params: {
        name: "list_skill_files",
        arguments: { skill_name: "design-review" },
      },
    });
    expect(result.content[0].type).toBe("text");
    expect(result.content.slice(1)).toContainEqual(
      expect.objectContaining({
        type: "resource_link",
        uri: "skill://local/design-review/reference.md",
        size: 17,
      })
    );
    expect(result.structuredContent.files).toContainEqual({
      type: "file",
      path: "reference.md",
      bytes: 17,
    });
  });

  it("returns file metadata without duplicating page text and accepts a continuation", async () => {
    server = new LocalSkillsServer([skillsDir]);
    const handler = (server as any).server.handlers.get("tools/call");
    const read = (args: Record<string, unknown>) =>
      handler({
        params: {
          name: "get_skill_file",
          arguments: {
            skill_name: "design-review",
            relative_path: "reference.md",
            ...args,
          },
        },
      });
    const whole = await read({});
    expect(whole.structuredContent).toEqual({
      path: "reference.md",
      offset: 0,
      bytes: 17,
      total_bytes: 17,
    });
    const first = await read({ max_bytes: 8 });
    expect(first.content[0].text).toBe("Contrast");
    expect(first.structuredContent).toEqual({
      path: "reference.md",
      offset: 0,
      bytes: 8,
      total_bytes: 17,
      next_offset: 8,
      version: expect.any(String),
    });
    expect(first.content[1].text).toContain(first.structuredContent.version);
    const last = await read({
      offset: first.structuredContent.next_offset,
      version: first.structuredContent.version,
    });
    expect(last.content).toEqual([{ type: "text", text: " >= 4.5:1" }]);
    expect(last.structuredContent).not.toHaveProperty("next_offset");
    for (const invalid of [
      { max_bytes: 1 },
      { max_bytes: "4" },
      { offset: -1 },
      { offset: "1" },
      { version: 2 },
      { version: "stale" },
    ])
      expect((await read(invalid)).isError).toBe(true);
  });

  it("should keep get_skill description short in compact mode and serve search_skills and get_skill_file", async () => {
    server = new LocalSkillsServer([skillsDir], { compact: true });
    const mockServer = (server as any).server;
    const listToolsHandler = mockServer.handlers.get("tools/list");
    const callToolHandler = mockServer.handlers.get("tools/call");

    const listed = await listToolsHandler();
    const getSkillTool = listed.tools.find((t: any) => t.name === "get_skill");
    expect(getSkillTool.description).not.toContain("Available skills:");
    expect(getSkillTool.description).not.toContain("design-review");
    expect(listed.tools.some((t: any) => t.name === "search_skills")).toBe(
      true
    );
    expect(listed.tools.some((t: any) => t.name === "get_skill_file")).toBe(
      true
    );

    const searchAll = await callToolHandler({
      params: { name: "search_skills", arguments: {} },
    });
    expect(searchAll.content[0].text).toContain("Available skills (1):");
    expect(searchAll.content[0].text).toContain("design-review");

    const searchMatch = await callToolHandler({
      params: { name: "search_skills", arguments: { query: "contrast" } },
    });
    expect(searchMatch.content[0].text).toContain("Matching skills (1):");
    expect(searchMatch.content[0].text).toContain("- design-review:");

    // Skill with malformed frontmatter renders without a description suffix
    const brokenSkill = path.join(skillsDir, "broken-skill");
    fs.mkdirSync(brokenSkill, { recursive: true });
    fs.writeFileSync(path.join(brokenSkill, "SKILL.md"), "malformed");
    const searchWithBroken = await callToolHandler({
      params: { name: "search_skills", arguments: {} },
    });
    expect(searchWithBroken.content[0].text).toContain("- broken-skill\n");

    const searchMiss = await callToolHandler({
      params: { name: "search_skills", arguments: { query: "nonexistent" } },
    });
    expect(searchMiss.content[0].text).toContain(
      'No skills matched "nonexistent"'
    );

    // Empty server returns the empty-catalog message when query is omitted
    const emptyServer = new LocalSkillsServer([], { compact: true });
    try {
      const emptyCall = (emptyServer as any).server.handlers.get("tools/call");
      const emptySearch = await emptyCall({
        params: { name: "search_skills", arguments: {} },
      });
      expect(emptySearch.content[0].text).toBe(
        "No skills currently available."
      );
    } finally {
      await emptyServer.close();
    }

    const badLimit = await callToolHandler({
      params: { name: "search_skills", arguments: { limit: 0 } },
    });
    expect(badLimit.content[0].text).toContain(
      "Error: limit must be at least 1"
    );

    const fileResult = await callToolHandler({
      params: {
        name: "get_skill_file",
        arguments: {
          skill_name: "design-review",
          relative_path: "reference.md",
        },
      },
    });
    expect(fileResult.content[0].text).toBe("Contrast >= 4.5:1");

    const missingPath = await callToolHandler({
      params: {
        name: "get_skill_file",
        arguments: { skill_name: "design-review" },
      },
    });
    expect(missingPath.content[0].text).toContain("relative_path is required");
  });
});
