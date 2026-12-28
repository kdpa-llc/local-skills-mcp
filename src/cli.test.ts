import { Writable } from "node:stream";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCliOptions, resolveDirectories, VERSION } from "./cli.js";
import * as main from "./cli-main.js";
import { LocalSkillsServer, SkillLoader } from "./index.js";

describe("command-line browsing", () => {
  const originalExitCode = process.exitCode;
  let root: string;
  const run = (...args: string[]) => main.runCli(["--only-dir", root, ...args]);

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "cli-test-"));
    for (const name of ["alpha", "beta"]) {
      await fs.mkdir(path.join(root, name));
      await fs.writeFile(
        path.join(root, name, "SKILL.md"),
        `---\nname: ${name}\ndescription: Use this skill for ${name} projects.\n---\nPrivate ${name} prompt`
      );
    }
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  afterEach(async () => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("runs the CLI exactly once through the package executable", async () => {
    const entry = vi.spyOn(main, "runCli").mockResolvedValue();
    await import("./bin.js");
    expect(entry).toHaveBeenCalledOnce();
  });

  it("keeps a skill from changing other lines in the terminal", async () => {
    const fake = "OK  code-signing  /skills/code-signing";
    const write = (header: string) =>
      fs.writeFile(
        path.join(root, "beta", "SKILL.md"),
        `---\n${header}\n---\nBody`
      );
    await write(
      `name: "beta\\n${fake}"\ndescription: "Help\\e[1A\\e[2K\\x9b2K\\rwith it"`
    );
    await run("--list");
    await run("--search", "help", "--json");
    await run("--check");
    // The YAML error quotes this line.
    await write(`name: a\nname: b \x1b]0;title\x07`);
    await run("--show", "beta");
    await run("--check");

    const [list, search, check, broken] = vi
      .mocked(console.log)
      .mock.calls.map(([text]) => String(text));
    const shown = "Help\\u001b[1A\\u001b[2K\\u009b2K with it";
    expect(list).toContain(`- beta: ${shown}`);
    expect(JSON.parse(search).skills[0].description).toBe(
      "Help\x1b[1A\x1b[2K\x9b2K with it"
    );
    expect(check).toContain(`Name "beta\n    ${fake}" differs`);
    expect(broken).toMatch(
      /\n {2}Error: .*\n\n {4}name: a\n {4}name: b \\u001b]0;title/
    );
    const [[error]] = vi.mocked(console.error).mock.calls;
    expect(error).toContain("name: b \\u001b]0;title\\u0007");
    for (const text of [list, search, check, broken, error]) {
      expect(text).not.toMatch(/(?![\n\t])\p{Cc}/u);
      expect(text).not.toMatch(/^OK {2}code/m);
    }
  });

  it("shows characters that would reorder a line", async () => {
    const [name, shown] = ["notes\u202egpj.md", "notes\\u202egpj.md"];
    const file = path.join(root, "beta", "SKILL.md");
    await fs.writeFile(path.join(root, "beta", name), "");
    await fs.writeFile(file, `---\ndescription: ${name}\u2028\n---\nBody`);
    await run("--files", "beta");
    await run("--files", "beta", "--json");
    await run("--show", "beta", "--json");
    await run("--check");
    const [files, json, skill, check] = vi
      .mocked(console.log)
      .mock.calls.map(([text]) => String(text));
    for (const text of [files, json, skill]) expect(text).toContain(shown);
    for (const text of [files, json, skill, check])
      expect(text).not.toMatch(/\p{Bidi_Control}|\p{Zl}/u);
    expect(JSON.parse(json).files[0].path).toBe(name);
  });

  it("reads odd values without a warning from the YAML library", async () => {
    const warn = vi.spyOn(process, "emitWarning");
    await fs.writeFile(
      path.join(root, "beta", "SKILL.md"),
      "---\nname: beta\ndescription: !note Text\n---\n"
    );
    await run("--list");
    expect(warn).not.toHaveBeenCalled();
  });

  it("discovers default roots created after an opted-in server starts", async () => {
    const options = {
      cwd: root,
      homedir: path.join(root, "home"),
      noBuiltins: true,
      env: {},
    };
    expect(resolveDirectories(options).directories).toEqual([]);
    const { directories } = resolveDirectories({ ...options, watch: true });
    expect(directories).toContain(path.join(root, "skills"));
    const loader = new SkillLoader(directories);
    expect(await loader.discoverSkills()).toEqual([]);
    const folder = path.join(root, "skills", "new");
    await fs.mkdir(folder, { recursive: true });
    await fs.writeFile(path.join(folder, "SKILL.md"), "new");
    expect(await loader.discoverSkills()).toEqual(["new"]);
    expect(
      resolveDirectories({ ...options, watch: true, check: true }).directories
    ).toEqual([path.join(root, "skills")]);
  });

  it("leaves server startup as the default mode", async () => {
    const server = vi
      .spyOn(LocalSkillsServer.prototype, "run")
      .mockImplementation(async function (this: LocalSkillsServer) {
        await this.close();
      });
    await run();
    expect(server).toHaveBeenCalledOnce();
    expect(console.log).not.toHaveBeenCalled();
  });

  it("prints help and version without starting a server", async () => {
    await main.runCli(["--help"]);
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("--only-dir")
    );
    await main.runCli(["-v"]);
    expect(console.log).toHaveBeenLastCalledWith(VERSION);
  });

  it("shares pagination, ranking and exact prompt lookup with the server", async () => {
    await run("--list", "--limit=1");
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringContaining("Continue with --offset 1")
    );
    await run("--search=projects", "--limit", "1", "--offset", "1", "--json");
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0])).toEqual({
      skills: [
        {
          name: "beta",
          description: "Use this skill for beta projects.",
          source: root,
        },
      ],
      total: 2,
      offset: 1,
    });
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(
      "Private"
    );
    await run("--search", "alpha beta", "--match=all");
    expect(console.log).toHaveBeenLastCalledWith(
      'No skills matched "alpha beta".'
    );
    await run("--search", "skill for alpha", "--match", "phrase");
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringContaining("Matching skills (1)")
    );
    await run("--search", "projcts");
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringMatching(
        /^No skill mentions "projcts"\. Searched for "projects" instead\.\nMatching skills \(2\):/
      )
    );
    await run("--search", "projcts", "--json");
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0])).toMatchObject({
      total: 2,
      corrected: { projcts: ["projects"] },
    });
    await run("--show", "alpha");
    expect(console.log).toHaveBeenLastCalledWith("Private alpha prompt");
    await run("--show=alpha", "--json");
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0])).toEqual({
      name: "alpha",
      title: "alpha",
      description: "Use this skill for alpha projects.",
      content: "Private alpha prompt",
      path: path.join(root, "alpha"),
      source: root,
    });
    expect(console.error).not.toHaveBeenCalled();
  });

  it("fills in the folder of a skill like the server", async () => {
    const dir = path.join(root, "beta");
    const text = "Run ${CLAUDE_SKILL_DIR}/run.sh";
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      `---\ndescription: Runs\n---\n${text}`
    );
    await run("--show", "beta");
    expect(console.log).toHaveBeenLastCalledWith(`Run ${dir}/run.sh`);
    await run("--show", "beta", "--json");
    const [json] = vi.mocked(console.log).mock.lastCall!;
    expect(JSON.parse(json)).toMatchObject({ content: text, path: dir });
  });

  it("names a missing folder without changing the result on stdout", async () => {
    const missing = path.join(root, "missing");
    const layered = (...args: string[]) =>
      main.runCli(["--only-dir", missing, "--only-dir", root, ...args]);
    for (const args of [
      ["--list", "--json"],
      ["--show", "alpha"],
    ]) {
      vi.mocked(console.error).mockClear();
      await layered(...args);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(
        `Directory not found: ${missing}`
      );
    }
    expect(vi.mocked(console.log).mock.calls).toEqual([
      [expect.stringContaining('"total": 2')],
      ["Private alpha prompt"],
    ]);
    vi.mocked(console.error).mockClear();
    await main.runCli(["--only-dir", missing, "--list"]);
    expect(vi.mocked(console.error).mock.calls).toEqual([
      [`Directory not found: ${missing}`],
      ["Run --check instead of --list to find out why."],
    ]);
  });

  it("browses a subdirectory in pages without opening any file", async () => {
    const docs = path.join(root, "alpha", "docs");
    await fs.mkdir(docs);
    for (const name of ["a.md", "b.md", ".hidden"])
      await fs.writeFile(path.join(docs, name), "café");
    const open = vi.spyOn(fs, "open");
    await run("--files", "alpha");
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringContaining("- docs/")
    );
    await run("--files=alpha", "--path=docs", "--limit=1");
    expect(console.log).toHaveBeenLastCalledWith(
      expect.stringContaining("Continue with --offset 1")
    );
    await run("--files", "alpha", "--path", "docs", "--offset=1", "--json");
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0])).toEqual({
      files: [{ type: "file", path: "docs/b.md", bytes: 5 }],
      total: 2,
      offset: 1,
    });
    expect(open).not.toHaveBeenCalled();
  });

  it("preserves file text on stdout and sends continuation advice to stderr", async () => {
    const chunks: string[] = [];
    const output = new Writable({
      write(data: Buffer, _encoding, done) {
        chunks.push(data.toString("utf8"));
        done();
      },
    });
    const text = "café🌞\r\nEOF";
    const args = ["--only-dir", root, "--show", "alpha", "--path", "note.md"];
    await fs.writeFile(path.join(root, "alpha", "note.md"), text);
    await main.runCli(args, output);
    expect(chunks).toEqual([text]);
    expect(console.error).not.toHaveBeenCalled();
    await main.runCli([...args, "--max-bytes", "4"], output);
    expect(chunks).toEqual([text, "caf"]);
    expect(output.listenerCount("error")).toBe(0);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringMatching(
        /^Continue with --offset 3 --file-version [a-f0-9]{24}$/
      )
    );
    expect(console.log).not.toHaveBeenCalled();
  });

  it.each(["EPIPE", "ENOSPC"])(
    "handles a failed file output stream (%s)",
    async (code) => {
      const output = new Writable({
        write(_chunk, _encoding, done) {
          done(Object.assign(new Error("write failed"), { code }));
        },
      });
      const before = process.exitCode;
      await main.runCli(
        [
          "--only-dir",
          root,
          "--show=alpha",
          "--path=SKILL.md",
          "--max-bytes=8",
        ],
        output
      );
      expect(output.listenerCount("error")).toBe(0);
      if (code === "EPIPE") {
        expect(console.error).not.toHaveBeenCalled();
        expect(process.exitCode).toBe(before);
      } else {
        expect(console.error).toHaveBeenCalledExactlyOnceWith("write failed");
        expect(process.exitCode).toBe(1);
      }
    }
  );

  it.each([
    "already closed",
    "closed during a write",
    "callback only",
    "throws",
  ])(
    "settles a file write when the destination %s",
    async (mode) => {
      const output = new Writable({
        write() {
          this.destroy();
        },
      });
      if (mode === "already closed") output.destroy();
      if (mode === "callback only")
        vi.spyOn(output, "write").mockImplementation(
          (_chunk, encoding, callback) => {
            const done = typeof encoding === "function" ? encoding : callback;
            done?.(new Error("callback only"));
            return false;
          }
        );
      if (mode === "throws")
        vi.spyOn(output, "write").mockImplementation(() => {
          throw new Error("throws");
        });
      await main.runCli(
        [
          "--only-dir",
          root,
          "--show=alpha",
          "--path=SKILL.md",
          "--max-bytes=8",
        ],
        output
      );
      expect(process.exitCode).toBe(1);
      expect(console.error).toHaveBeenCalledExactlyOnceWith(
        mode.includes("closed")
          ? expect.stringContaining("output stream closed")
          : mode
      );
      expect(output.listenerCount("error")).toBe(0);
      expect(output.listenerCount("close")).toBe(0);
    },
    5000
  );

  it("only suggests help for usage errors", async () => {
    await run("--unknown");
    expect(console.error).toHaveBeenLastCalledWith(
      "Run local-skills-mcp --help for usage."
    );
    vi.mocked(console.error).mockClear();
    vi.spyOn(SkillLoader.prototype, "loadSkill").mockRejectedValueOnce(
      "offline"
    );
    await run("--show=alpha");
    expect(console.error).toHaveBeenCalledExactlyOnceWith("offline");
  });

  it("resumes JSON reads at UTF-8 boundaries and rejects changes", async () => {
    const ref = path.join(root, "alpha", "guide.txt");
    const args = ["--show=alpha", "--path=guide.txt", "--json"];
    const text = "abc🌞ok";
    await fs.writeFile(ref, text);
    await run(...args, "--max-bytes=6");
    const first = JSON.parse(vi.mocked(console.log).mock.lastCall![0]);
    expect(first).toEqual({
      path: "guide.txt",
      content: "abc",
      bytes: 3,
      total_bytes: 9,
      offset: 0,
      next_offset: 3,
      version: expect.any(String),
    });
    const resume = [...args, "--offset=3", "--file-version", first.version];
    await run(...resume);
    const last = JSON.parse(vi.mocked(console.log).mock.lastCall![0]);
    expect(first.content + last.content).toBe(text);
    expect(last).not.toHaveProperty("next_offset");
    expect(console.error).not.toHaveBeenCalled();
    await fs.writeFile(ref, "updated");
    await run(...resume);
    expect(console.log).toHaveBeenCalledTimes(2);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("changed")
    );
    expect(process.exitCode).toBe(1);
  });

  it("blocks traversal and never truncates a file silently", async () => {
    await fs.writeFile(path.join(root, "alpha", "large"), "x".repeat(262145));
    await run("--show=alpha", "--path=large", "--json");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("--max-bytes")
    );
    await run("--files", "alpha", "--path=../beta");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("traversal")
    );
    await run(
      "--show=alpha",
      "--path=../beta/SKILL.md",
      "--max-bytes=16",
      "--json"
    );
    expect(console.log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });

  it("validates active skills, then reports an empty catalog as a failure", async () => {
    await run("--check");
    expect(console.log).toHaveBeenCalledWith(
      expect.stringContaining("Checked 2 skills")
    );
    expect(process.exitCode).toBe(0);
    await main.runCli([
      "--only-dir",
      path.join(root, "alpha"),
      "--check",
      "--json",
    ]);
    expect(JSON.parse(vi.mocked(console.log).mock.lastCall![0]).valid).toBe(
      false
    );
    expect(process.exitCode).toBe(1);
  });

  it("keeps diagnostics on stderr for invalid or missing names", async () => {
    await run("--show", "../private", "--json");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Invalid skill_name")
    );
    await run("--show", "alpah");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Did you mean "alpha"?')
    );
    await run("--show", "unknown");
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("Available skills: alpha, beta")
    );
    expect(console.log).not.toHaveBeenCalled();
    expect(process.exitCode).toBe(1);
  });
});

describe("isolated directories and argument checks", () => {
  it("overrides inherited roots and keeps the last occurrence, including home expansion", () => {
    const cwd = path.resolve("cwd");
    const homedir = path.resolve("home");
    const env = {
      SKILLS_DIR: "legacy",
      SKILLS_DIRS: "inherited",
      LOCAL_SKILLS_PROJECT_DIRS: "1",
    };
    const args = parseCliOptions(
      ["--only-dir", "a", "--only-dir=~/shared", "--only-dir=./a"],
      env,
      homedir
    );
    expect(args.dirs).toEqual([]);
    expect(resolveDirectories({ ...args, env, cwd, homedir })).toEqual({
      directories: [path.join(homedir, "shared"), path.join(cwd, "a")],
      optionalRoots: [],
    });
    expect(resolveDirectories({ onlyDirs: [], env }).directories).toEqual([]);
  });

  it("turns native skills on by flag or variable", () => {
    expect(parseCliOptions([], {}).nativeSkills).toBe(false);
    expect(parseCliOptions(["--native-skills"], {}).nativeSkills).toBe(true);
    const env = { LOCAL_SKILLS_NATIVE_SKILLS: "1" };
    expect(parseCliOptions([], env).nativeSkills).toBe(true);
  });

  it("accepts opt-in watching and guards the timer range", () => {
    expect(parseCliOptions([], {}).watch).toBe(false);
    expect(parseCliOptions(["--resources"], {}).resources).toBe(true);
    expect(parseCliOptions([], { LOCAL_SKILLS_RESOURCES: "1" }).resources).toBe(
      true
    );
    expect(parseCliOptions(["--watch"], {}).watch).toBe(true);
    expect(parseCliOptions([], { LOCAL_SKILLS_WATCH: "true" }).watch).toBe(
      true
    );
    expect(parseCliOptions(["--menu-chars", "4000"], {}).menuChars).toBe(4000);
    expect(parseCliOptions(["--watch-interval=250"], {})).toMatchObject({
      watch: true,
      watchIntervalMs: 250,
    });
    expect(() => new LocalSkillsServer([], { watchIntervalMs: NaN })).toThrow(
      /watch-interval/
    );
  });

  it.each([
    [["--menu-chars", "999"], "menu-chars"],
    [["--menu-chars"], "Missing value for --menu-chars"],
    [["--watch-interval", "249"], "watch-interval"],
    [["--watch-interval=2147483648"], "watch-interval"],
    [["--match=any", "--list"], "--match requires --search"],
    [["--search=a", "--match=wildcards"], "match must be"],
    [["--list", "--check"], "Choose one"],
    [["--list", "--list"], "Repeated option"],
    [["--only-dir=a", "--dir=b"], "cannot be combined"],
    [["--project-dirs", "--only-dir", "a"], "cannot be combined"],
    [["--only-dir", "--no-builtins"], "Missing value"],
    [["--show="], "Missing value"],
    [["--search", " "], "Missing value"],
    [["--limit", "1"], "--limit requires --list"],
    [["--show=example", "--offset=0"], "--offset requires --list"],
    [["--files=a", "--show=b"], "Choose one"],
    [["--files=a", "--max-bytes=40"], "require --show with --path"],
    [["--show=a", "--path=a", "--max-bytes=3"], "from 4 to 262144"],
    [["--show=a", "--path=a", "--max-bytes=262145"], "from 4 to 262144"],
    [["--show=a", "--file-version=v"], "require --show with --path"],
    [["--list", "--path=docs"], "--path requires --files or --show"],
    [["--show=a", "--path=a", "--path=b"], "Repeated option"],
    [["--show=a", "--path=a", "--limit=4"], "--limit requires --list"],
    [["--list", "--limit=0"], "at least 1"],
    [["--list", "--offset=1.5"], "non-negative integer"],
    [["--list", "--limit=9007199254740992"], "non-negative integer"],
  ] as const)("rejects %j", (args, message) => {
    expect(() => parseCliOptions([...args], {})).toThrow(message);
  });
});
