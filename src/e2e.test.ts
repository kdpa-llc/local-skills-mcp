import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  CallToolResultSchema,
  ToolListChangedNotificationSchema,
  ResourceListChangedNotificationSchema,
  PromptListChangedNotificationSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const cli = path.resolve(__dirname, "../dist/bin.js");
const legacy = path.resolve(__dirname, "../dist/index.js");
const flags = ["--no-default-dirs", "--no-builtins", "--dir", "local skills"];

function textOf(response: unknown): string {
  const [first] = CallToolResultSchema.parse(response).content;
  if (first?.type !== "text") throw new Error("Expected MCP text content");
  return first.text;
}

// Spawn the real CLI with fixture-only roots. The SDK waits for initialization
// and process exit, including on Windows. No sleep or global environment patch.
describe("compiled CLI over MCP stdio", () => {
  let root: string;
  let dir: string;
  let client: Client;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-e2e-"));
    dir = path.join(root, "local skills", "e2e-fixture");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: Fixture title\ndescription: Use this deterministic fixture for MCP end-to-end tests.\n---\nVerified E2E fixture content."
    );
    client = new Client({ name: "e2e-test-client", version: "1.0.0" });
  });

  afterEach(async () => {
    try {
      await client.close();
    } finally {
      await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  async function connect(...extra: string[]) {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, ...flags, ...extra],
      cwd: root,
      stderr: "pipe",
    });
    await client.connect(transport);
  }

  it("negotiates with an older client and keeps stdout limited to JSON-RPC", () => {
    const request = {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "legacy-test", version: "1.0.0" },
      },
    };
    const output = execFileSync(process.execPath, [legacy, ...flags], {
      input: JSON.stringify(request) + "\n",
      cwd: root,
      env: getDefaultEnvironment(),
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: 15000,
    });
    expect(JSON.parse(output)).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2024-11-05",
        serverInfo: { name: "local-skills-mcp" },
      },
    });
  });

  it("initializes, lists all tools and only advertises the explicit root", async () => {
    await connect();
    expect(client.getServerVersion()?.name).toBe("local-skills-mcp");
    expect(client.getServerCapabilities()?.tools).toEqual({});
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
    expect(client.getServerCapabilities()?.resources).toBeUndefined();
    expect(client.getServerCapabilities()?.completions).toBeUndefined();
    const { tools } = await client.listTools();
    expect(tools.map((tool) => tool.name).sort()).toEqual([
      "evaluate_skill",
      "get_skill",
      "get_skill_file",
      "list_skill_files",
      "search_skills",
      "validate_skill",
    ]);
    const get = tools.find((tool) => tool.name === "get_skill");
    expect(get?.description).toContain("- e2e-fixture: Use this deterministic");
    expect(get?.description).not.toContain("skill-creator");
    expect(get?.inputSchema.required).toEqual(["skill_name"]);
    expect(
      tools.filter((tool) => tool.outputSchema).map((tool) => tool.name)
    ).toEqual([
      "search_skills",
      "list_skill_files",
      "get_skill_file",
      "validate_skill",
    ]);
    for (const { name, annotations } of tools) {
      expect(annotations?.readOnlyHint).toBe(name !== "evaluate_skill");
      expect(annotations?.openWorldHint).toBe(name === "evaluate_skill");
    }
    expect((await client.listTools()).tools).toEqual(tools);
  });

  it("serves documents and file links with an independently refreshed resource picker", async () => {
    await fs.writeFile(path.join(dir, "notes #1.md"), "A linked example");
    await connect("--resources", "--compact", "--watch-interval=250");
    expect(client.getServerCapabilities()?.resources).toEqual({
      listChanged: true,
    });
    expect(client.getServerCapabilities()?.prompts).toBeUndefined();
    expect(client.getServerCapabilities()?.tools?.listChanged).toBeUndefined();
    expect(client.getServerCapabilities()?.completions).toEqual({});
    const { resourceTemplates } = await client.listResourceTemplates();
    const complete = () =>
      client.complete({
        ref: { type: "ref/resource", uri: resourceTemplates[0].uriTemplate },
        argument: { name: "skill_name", value: "e2e-" },
      });
    expect((await complete()).completion.values).toEqual(["e2e-fixture"]);
    const listed = await client.listResources();
    expect(listed.resources.map((item) => item.name)).toEqual(["e2e-fixture"]);
    const document = await client.readResource({
      uri: listed.resources[0].uri,
    });
    expect(document.contents[0]).toMatchObject({
      text: expect.stringContaining("---\nname: Fixture title"),
    });
    await client.listTools();
    const result = CallToolResultSchema.parse(
      await client.callTool({
        name: "list_skill_files",
        arguments: { skill_name: "e2e-fixture" },
      })
    );
    const link = result.content.find(
      (item) => item.type === "resource_link" && item.name === "notes #1.md"
    );
    if (link?.type !== "resource_link")
      throw new Error("Expected resource link");
    expect(
      (await client.readResource({ uri: link.uri })).contents[0]
    ).toMatchObject({ text: "A linked example" });
    const changed = new Promise<void>((resolve) =>
      client.setNotificationHandler(ResourceListChangedNotificationSchema, () =>
        resolve()
      )
    );
    await fs.unlink(path.join(dir, "SKILL.md"));
    await changed;
    expect((await client.listResources()).resources).toEqual([]);
    expect((await complete()).completion.values).toEqual([]);
  }, 15000);

  it("refreshes both menus on edit and deletion without reconnecting", async () => {
    await connect("--watch-interval", "250", "--prompts");
    expect(client.getServerCapabilities()).toMatchObject({
      tools: { listChanged: true },
      prompts: { listChanged: true },
    });
    const changed = () =>
      Promise.all([
        new Promise<void>((resolve) =>
          client.setNotificationHandler(ToolListChangedNotificationSchema, () =>
            resolve()
          )
        ),
        new Promise<void>((resolve) =>
          client.setNotificationHandler(
            PromptListChangedNotificationSchema,
            () => resolve()
          )
        ),
      ]);
    expect((await client.listPrompts()).prompts).toHaveLength(1);
    const file = path.join(dir, "SKILL.md");
    const edited = changed();
    await fs.writeFile(
      file + ".tmp",
      "---\nname: example\ndescription: Updated picker entry\n---\nNew content"
    );
    await fs.rename(file + ".tmp", file);
    await edited;
    expect((await client.listTools()).tools[0].description).toContain(
      "Updated picker entry"
    );
    expect((await client.listPrompts()).prompts[0].description).toBe(
      "Updated picker entry"
    );
    const deleted = changed();
    await fs.unlink(file);
    await deleted;
    expect((await client.listTools()).tools[0].description).toContain(
      "No skills currently available"
    );
    expect((await client.listPrompts()).prompts).toEqual([]);
  }, 15000);

  it("advertises only live prompt changes when the tool listing is compact", async () => {
    await connect("--prompts", "--compact", "--watch-interval=250");
    expect(client.getServerCapabilities()).toMatchObject({
      tools: {},
      prompts: { listChanged: true },
    });
    expect(client.getServerCapabilities()?.tools?.listChanged).toBeUndefined();
    await client.listPrompts();
    const changed = new Promise<void>((resolve) =>
      client.setNotificationHandler(PromptListChangedNotificationSchema, () =>
        resolve()
      )
    );
    await fs.unlink(path.join(dir, "SKILL.md"));
    await changed;
    expect((await client.listPrompts()).prompts).toEqual([]);
  }, 15000);

  it("opts into the prompt picker independently of tool listing and evaluation", async () => {
    await connect("--prompts", "--compact", "--no-eval");
    expect(client.getServerCapabilities()?.prompts).toBeDefined();
    const { prompts } = await client.listPrompts();
    expect(prompts).toMatchObject([
      {
        name: "e2e-fixture",
        arguments: [{ name: "task", required: false }],
      },
    ]);
    await fs.appendFile(path.join(dir, "SKILL.md"), "\nUpdated.");
    const result = await client.getPrompt({
      name: prompts[0].name,
      arguments: { task: "Write the notes" },
    });
    expect(result.messages).toEqual([
      {
        role: "user",
        content: {
          type: "text",
          text: "Verified E2E fixture content.\nUpdated.\n\n## Task\n\nWrite the notes",
        },
      },
    ]);
    expect(
      (await client.listTools()).tools.some(
        (tool) => tool.name === "evaluate_skill"
      )
    ).toBe(false);
  });

  it("returns the same validation findings to structured and text clients", async () => {
    await connect();
    await client.listTools(); // Enable SDK validation against the advertised schemas.
    const check = () =>
      client.callTool({
        name: "validate_skill",
        arguments: { skill_name: "e2e-fixture" },
      });
    const invalid = await check();
    expect(invalid.isError).not.toBe(true);
    expect(invalid.structuredContent).toMatchObject({
      valid: false,
      errors: [expect.stringContaining("kebab-case")],
    });
    expect(invalid.structuredContent).toEqual(JSON.parse(textOf(invalid)));
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: e2e-fixture\ndescription: Use when checking structured output across different clients.\n---\nBody"
    );
    const valid = await check();
    expect(valid.structuredContent).toEqual({
      valid: true,
      errors: [],
      warnings: [],
    });
    expect(valid.structuredContent).toEqual(JSON.parse(textOf(valid)));
  });

  it("loads a cold skill, handles UTF-8 across transport chunks and sees edits", async () => {
    await connect();
    const get = () =>
      client.callTool({
        name: "get_skill",
        arguments: { skill_name: "e2e-fixture" },
      });
    const original = await get();
    expect(original.isError).not.toBe(true);
    expect(textOf(original)).toContain("# Skill: e2e-fixture");
    expect(textOf(original)).toContain("Verified E2E fixture content.");
    const extra = "🌏é日本語".repeat(8000);
    await fs.appendFile(path.join(dir, "SKILL.md"), extra);
    expect(textOf(await get())).toContain(extra);
    expect((await client.listTools()).tools[0].description).not.toContain(
      extra
    );
  });

  it("paginates search in compact mode and reads a path returned by browsing", async () => {
    const folder = path.join(root, "local skills", "group", "another");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(
      path.join(folder, "SKILL.md"),
      "---\nname: another\ndescription: Another fixture\n---\nContent"
    );
    await fs.mkdir(path.join(dir, "examples"));
    await fs.writeFile(path.join(dir, "examples", "report.md"), "Résumé");
    await connect("--compact", "--recursive");
    expect((await client.listTools()).tools[0].description).not.toContain(
      "e2e-fixture"
    );

    const search = (offset: number) =>
      client.callTool({
        name: "search_skills",
        arguments: { query: "fixture", limit: 1, offset },
      });
    const first = await search(0);
    expect(textOf(first)).toContain("Continue with offset 1");
    expect(first.structuredContent).toMatchObject({
      skills: [{ name: "e2e-fixture" }],
      offset: 0,
      total: 2,
      next_offset: 1,
    });
    const next = await search(1);
    expect(next.structuredContent).toMatchObject({
      skills: [{ name: "another" }],
      offset: 1,
      total: 2,
    });
    expect(next.structuredContent).not.toHaveProperty("next_offset");
    expect(textOf(await search(2))).toContain("No skills at offset 2");
    const args = { skill_name: "e2e-fixture" };
    const entries = await client.callTool({
      name: "list_skill_files",
      arguments: { ...args, limit: 1 },
    });
    expect(entries.structuredContent).toMatchObject({
      next_offset: 1,
      files: [{ type: "directory", path: "examples" }],
    });
    const nested = await client.callTool({
      name: "list_skill_files",
      arguments: { ...args, relative_path: "examples" },
    });
    const listed = CallToolResultSchema.parse(nested).structuredContent?.files;
    if (!Array.isArray(listed)) throw new Error("Expected a file list");
    expect(listed).toEqual([
      { path: "examples/report.md", type: "file", bytes: 8 },
    ]);
    const reference = await client.callTool({
      name: "get_skill_file",
      arguments: { ...args, relative_path: listed[0].path },
    });
    expect(reference.content).toEqual([{ type: "text", text: "Résumé" }]);
  });

  it("streams large UTF-8 references to the SDK and rejects stale continuations", async () => {
    const file = path.join(dir, "reference.md");
    const prefix = "a".repeat(256 * 1024 - 1);
    await fs.writeFile(file, prefix + "🌐 done");
    await connect("--compact");
    await client.listTools();
    const read = (args: Record<string, unknown>) =>
      client.callTool({
        name: "get_skill_file",
        arguments: {
          skill_name: "e2e-fixture",
          relative_path: "reference.md",
          ...args,
        },
      });
    expect((await read({})).isError).toBe(true);
    const first = await read({ offset: 0 });
    expect(textOf(first)).toBe(prefix);
    const metadata = CallToolResultSchema.parse(first).structuredContent;
    expect(metadata).toMatchObject({
      next_offset: prefix.length,
      bytes: prefix.length,
      version: expect.any(String),
    });
    const args = { offset: metadata?.next_offset, version: metadata?.version };
    const last = await read(args);
    expect(textOf(last)).toBe("🌐 done");
    expect(last.structuredContent).not.toHaveProperty("next_offset");
    await fs.appendFile(file, " now edited");
    const stale = await read(args);
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain("Restart from offset 0");
    expect(
      (await read({ relative_path: "../outside", max_bytes: 4 })).isError
    ).toBe(true);
  });

  it("browses offline with isolated roots and leaves stdout empty on failure", () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, "--only-dir=local skills", ...args], {
        cwd: root,
        env: {
          ...getDefaultEnvironment(),
          SKILLS_DIR: "do-not-use",
          SKILLS_DIRS: "no-extra-folders",
          LOCAL_SKILLS_PROJECT_DIRS: "1",
        },
        encoding: "utf8",
        timeout: 15000,
      });
    const listed = run("--list", "--json");
    expect(listed.status).toBe(0);
    expect(listed.stderr).toBe("");
    expect(JSON.parse(listed.stdout)).toMatchObject({
      skills: [{ name: "e2e-fixture" }],
      total: 1,
      offset: 0,
    });
    expect(listed.stdout).not.toContain("Verified E2E");
    expect(run("--search", "Fixture title").stdout).toContain("- e2e-fixture:");
    expect(run("--show=e2e-fixture").stdout.trim()).toBe(
      "Verified E2E fixture content."
    );
    const missing = run("--show", "missing", "--json");
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe("");
    expect(missing.stderr).toContain("Available skills: e2e-fixture");
  });

  it("checks catalogs as text and JSON and returns a failing exit status for invalid files", async () => {
    const run = (...args: string[]) =>
      spawnSync(process.execPath, [cli, ...flags, "--check", ...args], {
        cwd: root,
        env: getDefaultEnvironment(),
        encoding: "utf8",
        timeout: 15000,
      });
    const invalid = run("--json");
    expect(invalid.status).toBe(1);
    expect(invalid.stderr).toBe("");
    expect(JSON.parse(invalid.stdout)).toMatchObject({
      valid: false,
      skills: [
        {
          name: "e2e-fixture",
          valid: false,
          errors: [expect.stringContaining("kebab-case")],
        },
      ],
    });
    expect(invalid.stdout).not.toContain("Verified E2E");
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: e2e-fixture\ndescription: Use when checking explicit CLI diagnostics on a temporary directory.\n---\nExample"
    );
    const valid = run();
    expect(valid.status).toBe(0);
    expect(valid.stderr).toBe("");
    expect(valid.stdout).toContain("OK  e2e-fixture");
  });

  it("does not advertise or dispatch disabled evaluation", async () => {
    await connect("--no-eval");
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name)).not.toContain("evaluate_skill");
    const result = await client.callTool({
      name: "evaluate_skill",
      arguments: { skill_name: "../invalid" },
    });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("evaluate_skill is disabled");
  });

  it("flags tool failures and accepts a subsequent valid request", async () => {
    await connect();
    const failures = [
      ["get_skill", {}, "skill_name is required"],
      ["get_skill", { skill_name: "missing" }, "not found"],
      ["get_skill", { skill_name: "../outside" }, "Invalid skill_name"],
      ["unknown_tool", {}, "Unknown tool"],
      ["search_skills", { limit: 1.5 }, "integer"],
      ["search_skills", { offset: -1 }, "non-negative"],
      [
        "list_skill_files",
        { skill_name: "e2e-fixture", relative_path: "../" },
        "traversal",
      ],
    ] as const;
    for (const [name, args, message] of failures) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).toBe(true);
      expect(textOf(result)).toContain(message);
    }
    const valid = await client.callTool({ name: "search_skills" });
    expect(valid.isError).not.toBe(true);
    expect(valid.structuredContent).toMatchObject({ total: 1 });
  });
});
