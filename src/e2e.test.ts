import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client } from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/client/stdio";
import { describe, expect, test } from "vitest";

const cli = path.resolve(__dirname, "../dist/bin.js");
const legacy = path.resolve(__dirname, "../dist/index.js");
const flags = ["--no-default-dirs", "--no-builtins", "--dir", "local skills"];
// Only a checkout with the submodule can evaluate a skill.
const evaluator = existsSync(
  path.resolve(
    __dirname,
    "../vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
  )
);

interface Reply {
  id: number;
  result: Record<string, unknown>;
}

function textOf(response: unknown): string {
  const [first] = CallToolResultSchema.parse(response).content;
  if (first?.type !== "text") throw new Error("Expected MCP text content");
  return first.text;
}

function structuredOf(response: unknown) {
  const { structuredContent } = CallToolResultSchema.parse(response);
  return structuredContent as Record<string, unknown>;
}

interface Fixture {
  root: string;
  dir: string;
}

interface Connection {
  client: Client;
  connect: (...extra: string[]) => Promise<void>;
}

// Spawn the real CLI with fixture-only roots. The SDK waits for initialization
// and process exit, including on Windows. No sleep or global environment patch.
// Every test has its own folder and process, so they can run side by side.
const offline = test.extend<Fixture>({
  // eslint-disable-next-line no-empty-pattern
  root: async ({}, use) => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-e2e-"));
    const dir = path.join(root, "local skills", "e2e-fixture");
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: Fixture title\ndescription: Use this deterministic fixture for MCP end-to-end tests.\n---\nVerified E2E fixture content."
    );
    await use(root);
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  },
  dir: ({ root }, use) => use(path.join(root, "local skills", "e2e-fixture")),
});

describe.concurrent("compiled CLI", () => {
  const it = offline;

  it("negotiates with an older client and keeps stdout limited to JSON-RPC", ({
    root,
  }) => {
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

  it("answers every request of a script that closes its pipe right away", ({
    root,
  }) => {
    const request = (id: number, method: string, params: object = {}) =>
      JSON.stringify({ jsonrpc: "2.0", id, method, params });
    const input = [
      request(1, "initialize", {
        protocolVersion: "2025-11-25",
        capabilities: {},
        clientInfo: { name: "script", version: "1.0.0" },
      }),
      '{"jsonrpc":"2.0","method":"notifications/initialized"}',
      request(2, "tools/list"),
      request(3, "tools/call", { name: "search_skills", arguments: {} }),
    ];
    const run = spawnSync(process.execPath, [cli, ...flags, "--watch"], {
      cwd: root,
      env: getDefaultEnvironment(),
      // A script can also leave out the last line break.
      input: input.join("\n"),
      encoding: "utf8",
      timeout: 5000,
    });
    expect(run.status).toBe(0);
    const replies = run.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Reply);
    expect(replies.map(({ id }) => id).sort()).toEqual([1, 2, 3]);
    expect(replies.every(({ result }) => result)).toBe(true);
  });

  it("picks the same copy of a skill in every language", async ({ root }) => {
    for (const team of ["aa-team", "b-team"]) {
      const dir = path.join(root, "teams", team, "deploy");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(
        path.join(dir, "SKILL.md"),
        `---\nname: deploy\ndescription: Deploys\n---\nFrom ${team}`
      );
    }
    const args = ["--only-dir=teams", "--recursive", "--show=deploy"];
    // Danish sorts "aa" after "z".
    for (const LC_ALL of ["en_US.UTF-8", "da_DK.UTF-8"]) {
      const { stdout } = spawnSync(process.execPath, [cli, ...args], {
        cwd: root,
        env: { ...getDefaultEnvironment(), LC_ALL },
        encoding: "utf8",
        timeout: 15000,
      });
      expect(stdout.trim()).toBe("From b-team");
    }
  });

  it("browses offline with isolated roots and leaves stdout empty on failure", ({
    root,
  }) => {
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

  it("checks catalogs as text and JSON and returns a failing exit status for invalid files", async ({
    root,
    dir,
  }) => {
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

  it("follows a client that tries the new protocol and falls back", async ({
    root,
  }) => {
    const child = spawn(process.execPath, [cli, ...flags, "--watch"], {
      cwd: root,
      env: getDefaultEnvironment(),
      stdio: ["pipe", "pipe", "ignore"],
    });
    const exited = once(child, "exit");
    const lines = createInterface({ input: child.stdout })[
      Symbol.asyncIterator
    ]();
    const ask = async (id: number, method: string, params: object) => {
      child.stdin.write(
        JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n"
      );
      const reply = JSON.parse((await lines.next()).value) as Reply;
      expect(reply.id).toBe(id);
      return reply.result;
    };
    const probe = await ask(1, "server/discover", {
      _meta: {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
      },
    });
    expect(probe.supportedVersions).toEqual(["2026-07-28"]);
    expect(probe.instructions).toContain("search_skills");
    const opened = await ask(2, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "fallback-test", version: "1.0.0" },
    });
    expect(opened.protocolVersion).toBe("2025-11-25");
    expect((await ask(3, "tools/list", {})).tools).toHaveLength(
      evaluator ? 6 : 5
    );
    // Closing the pipe is enough. The watcher must not keep the process alive.
    child.stdin.end();
    expect(await exited).toEqual([0, null]);
  });

  describe.each([
    ["2025-11-25", {}],
    ["2026-07-28", { versionNegotiation: { mode: { pin: "2026-07-28" } } }],
  ] as const)("over MCP stdio, protocol %s", (protocol, options) => {
    const it = offline.extend<Connection>({
      // eslint-disable-next-line no-empty-pattern
      client: async ({}, use) => {
        const info = { name: "e2e-test-client", version: "1.0.0" };
        await use(new Client(info, options));
      },
      connect: async ({ root, client }, use) => {
        await use(async (...extra) => {
          const transport = new StdioClientTransport({
            command: process.execPath,
            args: [cli, ...flags, ...extra],
            cwd: root,
            stderr: "pipe",
          });
          await client.connect(transport);
          expect(client.getNegotiatedProtocolVersion()).toBe(protocol);
          // Newer servers only send the notifications that a client asks for.
          const watched = extra.some((arg) => arg.startsWith("--watch"));
          if (protocol === "2026-07-28" && watched)
            await client.listen({
              toolsListChanged: true,
              promptsListChanged: true,
              resourcesListChanged: true,
            });
        });
        // Stop the server here, because this fixture is the only one that is
        // always cleaned up before the root. Windows cannot delete a folder
        // while a process runs in it.
        await client.close();
      },
    });

    it("initializes, lists all tools and only advertises the explicit root", async ({
      client,
      connect,
    }) => {
      await connect();
      expect(client.getServerVersion()?.name).toBe("local-skills-mcp");
      expect(client.getServerCapabilities()?.tools).toEqual({});
      expect(client.getServerCapabilities()?.prompts).toBeUndefined();
      expect(client.getServerCapabilities()?.resources).toBeUndefined();
      expect(client.getServerCapabilities()?.completions).toBeUndefined();
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name).sort()).toEqual([
        ...(evaluator ? ["evaluate_skill"] : []),
        "get_skill",
        "get_skill_file",
        "list_skill_files",
        "search_skills",
        "validate_skill",
      ]);
      const get = tools.find((tool) => tool.name === "get_skill");
      expect(get?.description).toContain(
        "- e2e-fixture: Use this deterministic"
      );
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

    it("serves documents and file links with an independently refreshed resource picker", async ({
      dir,
      client,
      connect,
    }) => {
      await fs.writeFile(path.join(dir, "notes #1.md"), "A linked example");
      await connect("--resources", "--compact", "--watch-interval=250");
      expect(client.getServerCapabilities()?.resources).toEqual({
        listChanged: true,
      });
      expect(client.getServerCapabilities()?.prompts).toBeUndefined();
      expect(
        client.getServerCapabilities()?.tools?.listChanged
      ).toBeUndefined();
      expect(client.getServerCapabilities()?.completions).toEqual({});
      const { resourceTemplates } = await client.listResourceTemplates();
      const complete = () =>
        client.complete({
          ref: { type: "ref/resource", uri: resourceTemplates[0].uriTemplate },
          argument: { name: "skill_name", value: "e2e-" },
        });
      expect((await complete()).completion.values).toEqual(["e2e-fixture"]);
      const listed = await client.listResources();
      expect(listed.resources.map((item) => item.name)).toEqual([
        "e2e-fixture",
      ]);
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
        client.setNotificationHandler(
          "notifications/resources/list_changed",
          () => resolve()
        )
      );
      await fs.unlink(path.join(dir, "SKILL.md"));
      await changed;
      expect((await client.listResources()).resources).toEqual([]);
      expect((await complete()).completion.values).toEqual([]);
    });

    it("refreshes both menus on edit and deletion without reconnecting", async ({
      dir,
      client,
      connect,
    }) => {
      await connect("--watch-interval", "250", "--prompts");
      expect(client.getServerCapabilities()).toMatchObject({
        tools: { listChanged: true },
        prompts: { listChanged: true },
      });
      const changed = () =>
        Promise.all([
          new Promise<void>((resolve) =>
            client.setNotificationHandler(
              "notifications/tools/list_changed",
              () => resolve()
            )
          ),
          new Promise<void>((resolve) =>
            client.setNotificationHandler(
              "notifications/prompts/list_changed",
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
    });

    it("advertises only live prompt changes when the tool listing is compact", async ({
      dir,
      client,
      connect,
    }) => {
      await connect("--prompts", "--compact", "--watch-interval=250");
      expect(client.getServerCapabilities()).toMatchObject({
        tools: {},
        prompts: { listChanged: true },
      });
      expect(
        client.getServerCapabilities()?.tools?.listChanged
      ).toBeUndefined();
      await client.listPrompts();
      const changed = new Promise<void>((resolve) =>
        client.setNotificationHandler(
          "notifications/prompts/list_changed",
          () => resolve()
        )
      );
      await fs.unlink(path.join(dir, "SKILL.md"));
      await changed;
      expect((await client.listPrompts()).prompts).toEqual([]);
    });

    it("offers native skills that the client can verify, also after an edit", async ({
      dir,
      client,
      connect,
    }) => {
      const file = path.join(dir, "SKILL.md");
      const header = "---\nname: e2e-fixture\ndescription: Native.\n---\n";
      await fs.writeFile(file, header + "First body");
      await fs.writeFile(path.join(dir, "logo.png"), Buffer.from([0xff, 0]));
      await connect("--native-skills", "--watch-interval=250");
      const host = new SkillsClient(client);
      expect(host.supported).toBe(true);
      const { skills } = await host.list();
      expect(skills).toHaveLength(1);
      expect(skills[0].resources).toHaveLength(2);
      expect(await host.read(skills[0])).toMatchObject({
        text: header + "First body",
      });
      expect(
        (await host.readDirectory("skill://local/e2e-fixture")).resources
      ).toHaveLength(2);

      // Only the body changes, so no menu text does.
      const changed = new Promise<void>((resolve) =>
        client.setNotificationHandler(
          "notifications/resources/list_changed",
          () => resolve()
        )
      );
      await fs.writeFile(file, header + "Second, longer body");
      await changed;
      const [updated] = (await host.list()).skills;
      expect(await host.read(updated)).toMatchObject({
        text: header + "Second, longer body",
      });
    });

    it("opts into the prompt picker independently of tool listing and evaluation", async ({
      dir,
      client,
      connect,
    }) => {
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

    it("returns the same validation findings to structured and text clients", async ({
      dir,
      client,
      connect,
    }) => {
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

    it("loads a cold skill, handles UTF-8 across transport chunks and sees edits", async ({
      dir,
      client,
      connect,
    }) => {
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

    it("paginates search in compact mode and reads a path returned by browsing", async ({
      root,
      dir,
      client,
      connect,
    }) => {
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
      expect(next.structuredContent).not.toHaveProperty("corrected");
      expect(textOf(await search(2))).toContain("No skills at offset 2");
      const corrected = await client.callTool({
        name: "search_skills",
        arguments: { query: "fixtrue" },
      });
      expect(textOf(corrected)).toMatch(
        /^No skill mentions "fixtrue"\. Searched for "fixture" instead\.\n/
      );
      expect(corrected.structuredContent).toMatchObject({
        total: 2,
        corrected: { fixtrue: ["fixture"] },
      });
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
      const listed = structuredOf(nested).files;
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

    it("streams large UTF-8 references to the SDK and rejects stale continuations", async ({
      dir,
      client,
      connect,
    }) => {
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
      const metadata = structuredOf(first);
      expect(metadata).toMatchObject({
        next_offset: prefix.length,
        bytes: prefix.length,
        version: expect.any(String),
      });
      const args = { offset: metadata.next_offset, version: metadata.version };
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

    it("does not advertise or dispatch disabled evaluation", async ({
      client,
      connect,
    }) => {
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

    it("flags tool failures and accepts a subsequent valid request", async ({
      client,
      connect,
    }) => {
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
});
