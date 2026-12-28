import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Client,
  InMemoryTransport,
  ProtocolErrorCode,
} from "@modelcontextprotocol/client";
import { mapConcurrent } from "./skill-discovery.js";
import { SkillLoader } from "./skill-loader.js";
import { registerSkillPrompts } from "./skill-prompts.js";

describe("MCP prompt picker", () => {
  let root: string;
  let client: Client;
  let server: Server;

  async function add(name: string, body = "Prompt sentinel", dir = root) {
    const folder = path.join(dir, name);
    await fs.mkdir(folder, { recursive: true });
    const file = path.join(folder, "SKILL.md");
    await fs.writeFile(
      file,
      `---\nname: Display title\ndescription: Guide to ${name}\n---\n${body}`
    );
    return file;
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-prompts-"));
    const loader = new SkillLoader([root, path.join(root, "overrides")]);
    server = new Server(
      { name: "test", version: "1" },
      { capabilities: { prompts: {} } }
    );
    client = new Client({ name: "prompt-client", version: "1" });
    registerSkillPrompts(server, loader);
    const [remote, local] = InMemoryTransport.createLinkedPair();
    await server.connect(local);
    await client.connect(remote);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("uses metadata for only one page, with no prompt text or source paths", async () => {
    const names = Array.from(
      { length: 51 },
      (_, i) => "skill-" + String(i).padStart(2, "0")
    );
    await mapConcurrent(names, (name) => add(name));
    const open = vi.spyOn(fs, "open");
    // listPrompts() would join the pages.
    const first = await client.request({ method: "prompts/list" });
    expect(first.prompts.map((prompt) => prompt.name)).toEqual(
      names.slice(0, 50)
    );
    expect(open).toHaveBeenCalledTimes(50);
    expect(JSON.stringify(first)).not.toContain("Prompt sentinel");
    expect(JSON.stringify(first)).not.toContain(root);
    expect(first.nextCursor).toEqual(expect.any(String));
    const last = await client.listPrompts({ cursor: first.nextCursor });
    expect(open).toHaveBeenCalledTimes(51);
    expect(last.prompts.map((prompt) => prompt.name)).toEqual(["skill-50"]);
    expect(last.nextCursor).toBeUndefined();
  });

  it("loads a cold prompt, appends an optional task and follows overrides", async () => {
    await add("example");
    const get = (task?: string) =>
      client.getPrompt({ name: "example", arguments: task ? { task } : {} });
    expect((await get()).messages).toEqual([
      { role: "user", content: { type: "text", text: "Prompt sentinel" } },
    ]);
    const file = await add(
      "example",
      "Latest body.",
      path.join(root, "overrides")
    );
    expect((await get("Summarize 🌏")).messages[0].content).toEqual({
      type: "text",
      text: "Latest body.\n\n## Task\n\nSummarize 🌏",
    });
    await fs.unlink(file);
    expect((await get("  ")).messages[0].content).toEqual({
      type: "text",
      text: "Prompt sentinel",
    });
  });

  it("puts the task where the instructions ask for it", async () => {
    const file = await add(
      "fix-issue",
      "Fix issue $ARGUMENTS.\nRun ${CLAUDE_SKILL_DIR}/check.sh $ARGUMENTS"
    );
    await add("other", "Fix $ARGUMENTS[0], $ARGUMENTS_LIST or \\$ARGUMENTS");
    const get = async (name: string, task?: string) => {
      const args = task === undefined ? undefined : { task };
      const prompt = await client.getPrompt({ name, arguments: args });
      return (prompt.messages[0].content as { text: string }).text;
    };
    const script = `${path.dirname(file)}/check.sh`;
    expect(await get("fix-issue", " 12 & $& ")).toBe(
      `Fix issue 12 & $&.\nRun ${script} 12 & $&`
    );
    // Without a task the agent can still see that something is missing.
    expect(await get("fix-issue")).toBe(
      `Fix issue $ARGUMENTS.\nRun ${script} $ARGUMENTS`
    );
    expect(await get("other", "12")).toBe(
      "Fix $ARGUMENTS[0], $ARGUMENTS_LIST or \\$ARGUMENTS\n\n## Task\n\n12"
    );
  });

  it("hides malformed entries and reports invalid requests as protocol errors", async () => {
    await fs.writeFile(await add("broken"), "not a skill");
    await add("empty", "");
    expect(
      (await client.listPrompts()).prompts.map((item) => item.name)
    ).toEqual(["empty"]);
    for (const cursor of ["0", "skills:1.2", "skills:99999999999999999"]) {
      await expect(client.listPrompts({ cursor })).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams,
      });
    }
    for (const name of ["../outside", "missing", "empty", "broken"]) {
      await expect(client.getPrompt({ name })).rejects.toMatchObject({
        code: ProtocolErrorCode.InvalidParams,
      });
    }
    await expect(
      client.getPrompt({ name: "empty", arguments: { other: "no" } })
    ).rejects.toMatchObject({ code: ProtocolErrorCode.InvalidParams });
  });
});
