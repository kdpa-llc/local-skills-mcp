import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { registerSkillResources, resourceLinks } from "./skill-resources.js";
import { mapConcurrent } from "./skill-discovery.js";
import { SkillLoader } from "./skill-loader.js";

describe("read-only skill resources", () => {
  let root: string;
  let primary: string;
  let project: string;
  let server: Server;
  let client: Client;

  async function add(name: string, dir = primary, body = "Prompt sentinel") {
    const folder = path.join(dir, name);
    await fs.mkdir(folder, { recursive: true });
    const contents = `---\nname: Title\ndescription: Help with ${name}\n---\n${body}\n`;
    await fs.writeFile(path.join(folder, "SKILL.md"), contents);
    return contents;
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-resources-"));
    primary = path.join(root, "skills");
    project = path.join(root, "project");
    server = new Server(
      { name: "resources", version: "1" },
      { capabilities: { resources: {}, completions: {} } }
    );
    client = new Client({ name: "test", version: "1" });
    registerSkillResources(server, new SkillLoader([primary, project]));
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

  it("lists pages of metadata, including malformed documents, without local paths", async () => {
    const names = Array.from(
      { length: 51 },
      (_, i) => "skill-" + String(i).padStart(2, "0")
    );
    await mapConcurrent(names, (name) => add(name));
    await fs.writeFile(path.join(primary, names[0], "SKILL.md"), "bad header");
    const open = vi.spyOn(fs, "open");
    const first = await client.listResources();
    // Every header says whether its skill belongs in the menu.
    expect(open).toHaveBeenCalledTimes(51);
    expect(first.resources.map(({ name }) => name)).toEqual(names.slice(0, 50));
    expect(first.resources[0]).toEqual({
      name: "skill-00",
      uri: "skill://local/skill-00/SKILL.md",
      mimeType: "text/markdown",
    });
    expect(first.resources[1].description).toBe("Help with skill-01");
    expect(JSON.stringify(first)).not.toContain("Prompt sentinel");
    expect(JSON.stringify(first)).not.toContain(root);
    const last = await client.listResources({ cursor: first.nextCursor });
    expect(last.resources.map(({ name }) => name)).toEqual(["skill-50"]);
    expect(last.nextCursor).toBeUndefined();
    // Only the malformed header is read again.
    expect(open).toHaveBeenCalledTimes(52);
    expect(
      (await client.readResource({ uri: first.resources[0].uri })).contents[0]
    ).toMatchObject({ text: "bad header" });
    for (const cursor of [
      "skills:1",
      "resources:0",
      "invalid",
      "resources:9007199254740992",
    ]) {
      await expect(client.listResources({ cursor })).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
    }
  });

  it("round-trips Unicode and reserved characters and follows overrides using a stable URI", async () => {
    const name = "docs #100% 🌐";
    const base = await add(name);
    const {
      resources: [item],
    } = await client.listResources();
    expect(item.uri).toBe(
      "skill://local/docs%20%23100%25%20%F0%9F%8C%90/SKILL.md"
    );
    const read = () => client.readResource({ uri: item.uri });
    expect((await read()).contents).toEqual([
      { uri: item.uri, text: base, mimeType: "text/markdown" },
    ]);
    const override = await add(name, project, "Project instructions");
    expect((await read()).contents[0]).toMatchObject({ text: override });
    await fs.unlink(path.join(project, name, "SKILL.md"));
    expect((await read()).contents[0]).toMatchObject({ text: base });
    const templates = await client.listResourceTemplates();
    expect(templates.resourceTemplates).toMatchObject([
      { uriTemplate: "skill://local/{skill_name}/SKILL.md" },
    ]);
  });

  it("completes names from disk without opening metadata or exposing paths", async () => {
    const name = "Help #100% 🌐";
    await add(name);
    await add(name, project);
    await add("other");
    const open = vi.spyOn(fs, "open");
    const { resourceTemplates } = await client.listResourceTemplates();
    const ref = {
      type: "ref/resource",
      uri: resourceTemplates[0].uriTemplate,
    } as const;
    const complete = (value: string) =>
      client.complete({ ref, argument: { name: "skill_name", value } });
    expect((await complete("heLP #")).completion).toEqual({
      values: [name],
      total: 1,
      hasMore: false,
    });
    expect((await complete("missing")).completion).toEqual({
      values: [],
      total: 0,
      hasMore: false,
    });
    await fs.unlink(path.join(primary, "other", "SKILL.md"));
    expect((await complete("")).completion.values).toEqual([name]);
    expect(open).not.toHaveBeenCalled();
  });

  it("caps suggestions at 100, counts the full set and preserves the real spelling", async () => {
    const names = Array.from(
      { length: 101 },
      (_, i) => "skill-" + String(i).padStart(3, "0")
    );
    await mapConcurrent(names, (name) => add(name));
    await add("café");
    const { resourceTemplates } = await client.listResourceTemplates();
    const ref = {
      type: "ref/resource",
      uri: resourceTemplates[0].uriTemplate,
    } as const;
    const complete = (value: string) =>
      client.complete({ ref, argument: { name: "skill_name", value } });
    expect((await complete("skill")).completion).toEqual({
      values: names.slice(0, 100),
      total: 101,
      hasMore: true,
    });
    expect((await complete("CAFE\u0301")).completion.values).toEqual([
      (await fs.readdir(primary)).find(
        (name) => name.normalize("NFC") === "café"
      ),
    ]);
  });

  it("does not search for free-form task text, other fields or other templates", async () => {
    await add("notes");
    const read = vi.spyOn(fs, "readdir");
    const argument = { name: "skill_name", value: "" };
    for (const result of [
      await client.complete({
        ref: { type: "ref/prompt", name: "notes" },
        argument,
      }),
      await client.complete({
        ref: { type: "ref/resource", uri: "file:///{skill_name}" },
        argument,
      }),
      await client.complete({
        ref: {
          type: "ref/resource",
          uri: "skill://local/{skill_name}/SKILL.md",
        },
        argument: { name: "path", value: "" },
      }),
    ])
      expect(result.completion.values).toEqual([]);
    expect(read).not.toHaveBeenCalled();
  });

  it("links visible text-sized files and reads paths relative to their skill", async () => {
    await add("guide");
    const relative = "examples/a #1.txt";
    await fs.mkdir(path.join(primary, "guide", "examples"));
    await fs.writeFile(path.join(primary, "guide", relative), "hello");
    const links = resourceLinks("guide", [
      { type: "directory", path: "examples" },
      { type: "file", path: relative, bytes: 5 },
      { type: "file", path: ".hidden/file", bytes: 5 },
      { type: "file", path: "docs /sub/data.md", bytes: 5 },
      { type: "file", path: "large", bytes: 262145 },
    ]);
    const uri = "skill://local/guide/examples/a%20%231.txt";
    expect(links).toEqual([
      {
        type: "resource_link",
        name: relative,
        size: 5,
        uri,
        mimeType: "text/plain",
      },
    ]);
    expect((await client.readResource({ uri })).contents).toEqual([
      { uri, mimeType: "text/plain", text: "hello" },
    ]);
  });

  it("rejects invalid URIs before resolving any skill", async () => {
    await add("guide");
    const open = vi.spyOn(fs, "open");
    for (const uri of [
      "file:///etc/file",
      "skill://other/guide/SKILL.md",
      "skill://local/guide",
      "skill://local/guide/SKILL.md?raw",
      "skill://local/guide/SKILL.md#heading",
      "skill://local/guide/%",
      "skill://local/guide/%2E%2E/file",
      "skill://local/guide/.hidden",
      "skill://local/guide/docs%20/sub/data.md",
      "skill://local/%2Froot/SKILL.md",
      "skill://local/guide/files%2Fitem",
      "skill://local/guide/files%5Citem",
      "skill://local/guide/%00",
      "skill://local/guide//SKILL.md",
    ])
      await expect(client.readResource({ uri })).rejects.toMatchObject({
        code: ErrorCode.InvalidParams,
      });
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects inaccessible, oversized and binary resources without revealing roots", async () => {
    await add("guide");
    await fs.writeFile(
      path.join(primary, "guide", "binary"),
      Buffer.from([0, 1])
    );
    await fs.writeFile(
      path.join(primary, "guide", "large"),
      "x".repeat(262145)
    );
    const read = (file: string) =>
      client.readResource({ uri: "skill://local/" + file });
    for (const file of ["missing/SKILL.md", "guide/binary", "guide/gone"]) {
      await expect(read(file)).rejects.toThrow("Skill resource unavailable");
      await expect(read(file)).rejects.not.toThrow(root);
    }
    await expect(read("guide/large")).rejects.toThrow("max_bytes");
  });

  it.skipIf(process.platform === "win32")(
    "applies the file reader's link containment rules",
    async () => {
      await add("guide");
      await fs.writeFile(path.join(root, "outside"), "not available");
      await fs.symlink(
        path.join(root, "outside"),
        path.join(primary, "guide", "escape")
      );
      await expect(
        client.readResource({ uri: "skill://local/guide/escape" })
      ).rejects.toThrow("unavailable");
    }
  );
});
