import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type MockInstance,
  vi,
} from "vitest";
import {
  Client,
  InMemoryTransport,
  ProtocolErrorCode,
} from "@modelcontextprotocol/client";
import { SkillsClient } from "@modelcontextprotocol/client/ext/skills";
import {
  GetSkillResultSchema,
  ListSkillsResultSchema,
  ReadResourceDirectoryResultSchema,
} from "@modelcontextprotocol/core/ext/skills";
import { Server } from "@modelcontextprotocol/server";
import { NATIVE_SKILLS, registerNativeSkills } from "./native-skills.js";
import { mapConcurrent } from "./skill-discovery.js";
import { SkillLoader } from "./skill-loader.js";
import { registerSkillResources } from "./skill-resources.js";

const INVALID = { code: ProtocolErrorCode.InvalidParams };

describe("native skills", () => {
  let root: string;
  let shared: string;
  let team: string;
  let server: Server;
  let client: Client;
  /** The SDK's own host. It checks every rule, digest, size and header. */
  let host: SkillsClient;
  let log: MockInstance<typeof console.error>;

  const header = (name: string, extra = "") =>
    `---\nname: ${name}\ndescription: Help with ${name}\n${extra}---\nBody of ${name}\n`;

  async function add(
    name: string,
    files: Record<string, string | Buffer> = {},
    dir = team
  ) {
    const folder = path.join(dir, name);
    const all = { "SKILL.md": header(name), ...files };
    for (const [relative, content] of Object.entries(all)) {
      const file = path.join(folder, relative);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content);
    }
    return folder;
  }

  const listPage = (cursor?: string) =>
    client.request(
      { method: "skills/list", params: { cursor } },
      ListSkillsResultSchema
    );
  const get = async (uri: string) =>
    (
      await client.request(
        { method: "skills/get", params: { uri } },
        GetSkillResultSchema
      )
    ).skill;
  const directory = (uri: string, cursor?: string) =>
    client.request(
      { method: "resources/directory/read", params: { uri, cursor } },
      ReadResourceDirectoryResultSchema
    );
  const uriOf = (name: string, file = "SKILL.md") =>
    `skill://local/${name}/${file}`;
  const messages = () => log.mock.calls.map(([message]) => String(message));

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-native-"));
    shared = path.join(root, "shared");
    team = path.join(root, "team");
    log = vi.spyOn(console, "error").mockImplementation(() => {});
    server = new Server(
      { name: "native", version: "1" },
      {
        capabilities: {
          resources: {},
          completions: {},
          extensions: NATIVE_SKILLS,
        },
      }
    );
    const loader = new SkillLoader([shared, team]);
    registerSkillResources(server, loader, true);
    registerNativeSkills(server, loader);
    client = new Client({ name: "test", version: "1" });
    host = new SkillsClient(client);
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

  it("lists every visible file with a digest that matches its exact bytes", async () => {
    const files = {
      "SKILL.md":
        '\uFEFF---\r\nname: reports\r\ndescription: Write reports\r\nlicense: MIT\r\nmetadata:\r\n  version: "1.5"\r\ndisable-model-invocation: true\r\nreleased: 2026-01-02\r\n---\r\nBody\r\n',
      "references/a b#1.md": "\uFEFFalpha",
      "references/deep/table.csv": "a,b\n",
      "assets/logo.png": Buffer.from([0x89, 0x50, 0xff, 0x00]),
      "assets/data.bin": Buffer.from([0xff, 0xfe]),
      "assets/zero.txt": "",
      "large.txt": "0123456789abcdef".repeat(20_000),
    };
    await add("reports", {
      ...files,
      ".env": "hidden",
      ".cache/notes.md": "hidden",
    });

    const { skills, invalid } = await host.list();
    expect(invalid).toEqual([]);
    expect(skills).toHaveLength(1);
    const [skill] = skills;
    expect(skill.uri).toBe(uriOf("reports"));
    // The header passes through unchanged. The client applies its fields.
    expect(skill.frontmatter).toEqual({
      name: "reports",
      description: "Write reports",
      license: "MIT",
      metadata: { version: "1.5" },
      "disable-model-invocation": true,
      released: "2026-01-02",
    });
    const listed = skill.resources as { uri: string; size: number }[];
    expect(listed.map(({ uri }) => uri).sort()).toEqual(
      Object.keys(files)
        .map((file) =>
          uriOf("reports", file.split("/").map(encodeURIComponent).join("/"))
        )
        .sort()
    );
    expect(JSON.stringify(skills)).not.toContain(root);

    // Every read fails here if a single byte differs.
    const read = await mapConcurrent(listed, ({ uri }) =>
      host.read(skill, uri)
    );
    expect(read).toHaveLength(7);
    const contents = async (file: string) =>
      (await client.readResource({ uri: uriOf("reports", file) })).contents[0];
    expect(await contents("SKILL.md")).toMatchObject({
      mimeType: "text/markdown",
      text: files["SKILL.md"],
    });
    expect(await contents("references/deep/table.csv")).toMatchObject({
      mimeType: "text/csv",
      text: "a,b\n",
    });
    expect(await contents("large.txt")).toMatchObject({
      mimeType: "text/plain",
    });
    expect(await contents("assets/logo.png")).toMatchObject({
      mimeType: "image/png",
      blob: files["assets/logo.png"].toString("base64"),
    });
    expect(await contents("assets/data.bin")).toMatchObject({
      mimeType: "application/octet-stream",
    });
  });

  it("starts with the directory of the highest priority and follows pages", async () => {
    const names = Array.from({ length: 51 }, (_, i) => `z-${100 + i}`);
    await mapConcurrent(names, (name) => add(name));
    await add("a-shared", {}, shared);
    await add("z-100", { "old.md": "old" }, shared);

    const first = await listPage();
    expect(first).toMatchObject({ ttlMs: 0, cacheScope: "private" });
    expect(first.skills.map(({ uri }) => uri)).toEqual(
      names.slice(0, 50).map((name) => uriOf(name))
    );
    expect(first.skills[0].resources).toHaveLength(1);
    const last = await listPage(first.nextCursor);
    expect(last.skills.map(({ frontmatter }) => frontmatter.name)).toEqual([
      "z-150",
      "a-shared",
    ]);
    expect(last.nextCursor).toBeUndefined();
    for (const cursor of [
      "resources:50",
      "50",
      "skill-list:1",
      "skill-list:x:z-100",
      "skill-list:1:%E0",
    ])
      await expect(listPage(cursor)).rejects.toMatchObject(INVALID);

    // A new skill before the cursor must not repeat an earlier one, because a
    // strict client then refuses the whole list.
    await add("a-first");
    const again = await listPage(first.nextCursor);
    expect(again.skills).toEqual(last.skills);
  });

  it("follows pages past names that a language treats as equal", async () => {
    const names = Array.from({ length: 49 }, (_, i) => `a-${100 + i}`);
    await mapConcurrent(names, (name) => add(name));
    const [plain, hidden] = ["same", "same\u200b"];
    await add(plain, { "SKILL.md": header("first") });
    await add(hidden, { "SKILL.md": header("second") });
    const { skills } = await host.list();
    expect(skills.map(({ frontmatter }) => frontmatter.name)).toEqual([
      ...names,
      "first",
      "second",
    ]);
  });

  it("leaves out skills that clients refuse and says why once", async () => {
    await add("good");
    await add("copy-of-good", { "SKILL.md": header("good") });
    await add("nameless", { "SKILL.md": "---\ndescription: x\n---\n" });
    await add("Title Case", { "SKILL.md": header("Title Case") });
    await add("broken", { "SKILL.md": "no header" });
    await add("latin", {
      "SKILL.md": Buffer.concat([
        Buffer.from(header("latin")),
        Buffer.from([0xe9]),
      ]),
    });
    await add("numbers", {
      "SKILL.md": header("numbers", "metadata:\n  version: 1.5\n"),
    });
    await add("wrapped", {
      "SKILL.md": header("wrapped", "allowed-tools: [\n  Read\n  ]\n"),
    });
    await add("endless", { "SKILL.md": header("endless", "a: &a [*a]\n") });
    await add("infinite", { "SKILL.md": header("infinite", "a: .inf\n") });
    const large = await add("large", { "video.mov": "" });
    await fs.truncate(path.join(large, "video.mov"), 16 * 1024 * 1024);
    const many = await add("many");
    await mapConcurrent(
      Array.from({ length: 512 }, (_, i) => i),
      (i) => fs.writeFile(path.join(many, `${i}.md`), "")
    );
    const tangled = await add("tangled");
    await mapConcurrent(
      Array.from({ length: 1025 }, (_, i) => i),
      (i) => fs.symlink("missing", path.join(tangled, `${i}`))
    );

    const reasons: Record<string, string> = {
      "copy-of-good": 'another skill already has the name "good"',
      nameless: 'must include non-empty "name"',
      "Title Case": "must be kebab-case",
      broken: "must start with YAML frontmatter",
      latin: "not valid UTF-8",
      numbers: "with quotes around numbers",
      wrapped: "line 4: a flow collection must close on the same line",
      endless: "line 4: anchors, aliases and tags are not supported",
      infinite: 'line 4: ".inf" cannot be represented in JSON',
      large: "larger than 16 MiB together",
      many: "more than 512 files, or too many",
      tangled: "more than 512 files, or too many",
    };
    for (let repeat = 0; repeat < 2; repeat++) {
      const { skills, invalid } = await host.list();
      expect(skills.map(({ uri }) => uri)).toEqual([uriOf("good")]);
      expect(invalid).toEqual([]);
    }
    expect(messages()).toHaveLength(Object.keys(reasons).length);
    for (const [name, reason] of Object.entries(reasons)) {
      expect(messages()).toContainEqual(
        expect.stringMatching(new RegExp(`"${name}" is not offered.*${reason}`))
      );
      const error = await get(uriOf(encodeURIComponent(name))).catch(
        (error) => error
      );
      expect(error).toMatchObject(INVALID);
      expect(error.message).toContain(reason);
      expect(error.message).not.toContain(root);
    }

    // A new problem is worth a new line. A fixed skill joins the list.
    await add("broken", { "SKILL.md": header("still_wrong") });
    await add("copy-of-good");
    expect((await host.list()).skills).toHaveLength(2);
    expect(messages()).toHaveLength(Object.keys(reasons).length + 1);
  });

  it("offers a skill under the name in its header", async () => {
    await add("hf-cli", {
      "SKILL.md": header("hugging-face-cli"),
      "references/a b.md": "alpha",
    });
    await add("reports-v1", { "SKILL.md": header("reports") });
    // The first of these gets the name. A directory always keeps its own.
    await add("reports-v2", { "SKILL.md": header("reports") }, shared);
    await add("old-hf-cli", { "SKILL.md": header("hf-cli") });

    const { skills } = await host.list();
    expect(skills.map(({ uri }) => uri)).toEqual([
      uriOf("hugging-face-cli"),
      uriOf("reports"),
    ]);
    expect(messages().sort()).toEqual([
      expect.stringContaining('"old-hf-cli" is not offered'),
      expect.stringContaining('"reports-v2" is not offered'),
    ]);
    const [skill, reports] = skills;
    const guide = uriOf("hugging-face-cli", "references/a%20b.md");
    expect(await host.read(skill, guide)).toMatchObject({ text: "alpha" });
    expect(await host.read(skill)).toMatchObject({
      frontmatter: { name: "hugging-face-cli" },
    });
    expect(await host.read(reports)).toMatchObject({ verified: true });
    expect(await get(uriOf("hugging-face-cli"))).toEqual(skill);
    const { resources } = await directory(
      "skill://local/hugging-face-cli/references"
    );
    expect(resources).toMatchObject([{ uri: guide }]);
    await expect(get(uriOf("hf-cli"))).rejects.toMatchObject(INVALID);
  });

  it("waits for a skill that changes while it is listed", async () => {
    const folder = await add("busy", { "a.md": "old" });
    const file = path.join(folder, "a.md");
    const lstat = fs.lstat.bind(fs);
    let deleted = false;
    vi.spyOn(fs, "lstat").mockImplementation(
      async (...args: Parameters<typeof fs.lstat>) => {
        if (!deleted && path.basename(String(args[0])) === "a.md") {
          deleted = true;
          await fs.rm(file);
        }
        return lstat(...args);
      }
    );
    const [skill] = (await host.list()).skills;
    expect(deleted).toBe(true);
    expect(skill.resources).toHaveLength(1);
    expect(messages()).toEqual([]);
  });

  it("refuses a reply that would make clients drop the connection", async () => {
    const mebibyte = 1024 * 1024;
    await add("heavy", {
      "small.bin": Buffer.alloc(7 * mebibyte, 0xff),
      "large.bin": Buffer.alloc(8 * mebibyte, 0xff),
      // Each NUL would take six bytes in a JSON string.
      "zeros.dat": Buffer.alloc(100),
    });
    const [skill] = (await host.list()).skills;
    await host.read(skill, uriOf("heavy", "small.bin"));
    expect(await host.read(skill, uriOf("heavy", "zeros.dat"))).toMatchObject({
      bytes: new Uint8Array(100),
    });
    await expect(
      client.readResource({ uri: uriOf("heavy", "large.bin") })
    ).rejects.toMatchObject({
      ...INVALID,
      message: expect.stringContaining("too large to send"),
    });
  });

  it("serves exactly the files that it lists", async () => {
    // Windows would read the colon as a drive or a data stream.
    if (process.platform === "win32") return;
    await add("colon", { "q:a.md": "root", "refs/q:a.md": "nested" });
    const [skill] = (await host.list()).skills;
    expect(skill.resources).toHaveLength(2);
    await host.read(skill, uriOf("colon", "refs/q%3Aa.md"));
    await expect(
      client.readResource({ uri: uriOf("colon", "q%3Aa.md") })
    ).rejects.toMatchObject(INVALID);
  });

  it("requires the exact file name SKILL.md on disks that ignore case", async () => {
    const folder = await add("lower");
    await fs.rename(
      path.join(folder, "SKILL.md"),
      path.join(folder, "skill.md")
    );
    expect((await listPage()).skills).toEqual([]);
    const ignoresCase = await fs
      .access(path.join(folder, "SKILL.md"))
      .then(() => true)
      .catch(() => false);
    expect(messages().some((line) => line.includes("must be named"))).toBe(
      ignoresCase
    );
  });

  it("hashes only new and changed files and serves the new version", async () => {
    const folder = await add("notes", { "a.md": "first", "b.md": "same" });
    const [before] = (await host.list()).skills;
    const open = vi.spyOn(fs, "open");
    expect((await host.list()).skills).toEqual([before]);
    expect(open).not.toHaveBeenCalled();

    await fs.writeFile(path.join(folder, "a.md"), "a second version");
    open.mockClear();
    const after = await get(uriOf("notes"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(after.resources).toHaveLength(3);
    await expect(
      host.read(before, uriOf("notes", "a.md"))
    ).rejects.toMatchObject({ reason: "size" });
    expect(await host.read(after, uriOf("notes", "a.md"))).toMatchObject({
      text: "a second version",
    });
  });

  it("stays inside the skill when it follows links, also in a circle", async () => {
    const folder = await add("linked", { "real/inner/a.md": "alpha" });
    await fs.writeFile(path.join(root, "secret.md"), "secret");
    const link = (target: string, name: string) =>
      fs.symlink(target, path.join(folder, name));
    await link(path.join("real", "inner"), "alias");
    await link(path.join("real", "inner", "a.md"), "b.md");
    await link(path.join(root, "secret.md"), "outside.md");
    await link("missing.md", "dangling.md");
    await link(path.join("..", "..", "real"), path.join("real/inner/circle"));

    const [skill] = (await host.list()).skills;
    const resources = skill.resources as { uri: string }[];
    expect(resources.map(({ uri }) => uri).sort()).toEqual(
      ["SKILL.md", "alias/a.md", "b.md", "real/inner/a.md"].map((file) =>
        uriOf("linked", file)
      )
    );
    for (const { uri } of resources) await host.read(skill, uri);
    await expect(
      client.readResource({ uri: uriOf("linked", "outside.md") })
    ).rejects.toMatchObject(INVALID);
  });

  it("lists one directory at a time", async () => {
    await add("docs", { "guide/intro.md": "hello", "guide/img/x.bin": "x" });
    const base = "skill://local/docs";
    expect(await directory(base)).toMatchObject({
      resources: [
        {
          uri: `${base}/guide`,
          name: "guide",
          mimeType: "inode/directory",
        },
        {
          uri: `${base}/SKILL.md`,
          name: "SKILL.md",
          mimeType: "text/markdown",
        },
      ],
      ttlMs: 0,
      cacheScope: "private",
    });
    const { resources } = await directory(`${base}/guide`);
    expect(resources).toContainEqual({
      uri: `${base}/guide/intro.md`,
      name: "intro.md",
      mimeType: "text/markdown",
      size: 5,
    });
    expect((await directory(`${base}/guide/img`)).resources).toEqual([
      { uri: `${base}/guide/img/x.bin`, name: "x.bin", size: 1 },
    ]);

    await add(
      "wide",
      Object.fromEntries(
        Array.from({ length: 200 }, (_, i) => [`${1000 + i}.md`, ""])
      )
    );
    const first = await directory("skill://local/wide");
    expect(first.resources).toHaveLength(200);
    const last = await directory("skill://local/wide", first.nextCursor);
    expect(last.resources.map(({ name }) => name)).toEqual(["SKILL.md"]);
    expect(last.nextCursor).toBeUndefined();
  });

  it("answers unknown and unsafe addresses with invalid params", async () => {
    await add("docs", { "guide.md": "hello" });
    for (const uri of [
      "skill://local/docs",
      uriOf("docs", "guide.md"),
      uriOf("missing"),
      uriOf("..%2Fshared"),
      "file:///etc/passwd",
    ]) {
      await expect(get(uri)).rejects.toMatchObject(INVALID);
    }
    for (const uri of [
      uriOf("docs", "guide.md"),
      uriOf("docs", "missing"),
      "skill://local/missing",
      "skill://local/docs/",
      "skill://local/docs/../docs",
      "skill://local",
    ]) {
      await expect(directory(uri)).rejects.toMatchObject(INVALID);
    }
    for (const uri of [
      "skill://local/docs",
      uriOf("docs", "missing.md"),
      uriOf("missing"),
    ]) {
      const error = await client.readResource({ uri }).catch((error) => error);
      expect(error).toMatchObject(INVALID);
      expect(error.message).not.toContain(root);
    }
  });

  it("reports a file error by its code, without the local path", async () => {
    await add("locked");
    const failure = Object.assign(new Error(`EACCES: ${root}`), {
      code: "EACCES",
    });
    vi.spyOn(fs, "realpath").mockRejectedValue(failure);
    expect((await listPage()).skills).toEqual([]);
    expect(messages()).toEqual([
      expect.stringContaining("its files cannot be read (EACCES)"),
    ]);
  });
});
