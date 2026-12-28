import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getAllSkillsDirectories,
  parseCliOptions,
  resolveDirectories,
} from "./cli.js";
import { checkSkills, formatCheck } from "./skill-check.js";

describe("catalog check", () => {
  let root: string;
  let shared: string;
  let project: string;
  const valid =
    "---\nname: test\ndescription: Use when creating a realistic end-to-end test for an application.\n---\nPrompt sentinel";
  const withWarnings =
    "---\nname: test\ndescription: Short.\n---\nPrompt sentinel";

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-check-"));
    shared = path.join(root, "shared");
    project = path.join(root, "project");
    for (const dir of [shared, project]) {
      await fs.mkdir(path.join(dir, "test"), { recursive: true });
    }
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("warns on request about skills that native clients would not get", async () => {
    const skill = path.join(shared, "test");
    await fs.writeFile(path.join(skill, "SKILL.md"), valid);
    const check = async (nativeSkills: boolean) =>
      (await checkSkills([shared], { nativeSkills })).skills[0];
    expect((await check(true)).warnings).toEqual([]);
    await fs.writeFile(path.join(skill, "video.mov"), "");
    await fs.truncate(path.join(skill, "video.mov"), 16 * 1024 * 1024);
    expect(await check(false)).toMatchObject({ valid: true, warnings: [] });
    expect(await check(true)).toMatchObject({
      valid: true,
      warnings: [
        "Not offered as a native skill: its files are larger than 16 MiB together",
      ],
    });
  });

  it("does not mind a different name in the header, unless it is taken", async () => {
    const [first, second] = [shared, path.join(shared, "other")];
    await fs.mkdir(second);
    for (const dir of [path.join(first, "test"), second])
      await fs.writeFile(
        path.join(dir, "SKILL.md"),
        valid.replace("name: test", "name: tester")
      );
    const report = await checkSkills([shared], { nativeSkills: true });
    expect(report.skills.map(({ warnings }) => warnings)).toEqual([
      [expect.stringContaining('"tester" differs from its directory "other"')],
      [
        expect.stringContaining('"tester" differs from its directory "test"'),
        'Not offered as a native skill: another skill already has the name "tester", in its header or as its folder',
      ],
    ]);
  });

  it("reports a directory that cannot be read only once", async () => {
    const print = vi.spyOn(console, "error").mockImplementation(() => {});
    const file = path.join(root, "file");
    await fs.writeFile(file, "");
    await fs.writeFile(path.join(shared, "test", "SKILL.md"), valid);
    const report = await checkSkills([file, shared], { nativeSkills: true });
    expect(report.errors).toEqual([`${file} — ENOTDIR`]);
    expect(report.skills).toMatchObject([{ name: "test", warnings: [] }]);
    expect(print).not.toHaveBeenCalled();
  });

  it("validates the winning file, reports shadowed paths, and keeps warnings advisory", async () => {
    await fs.writeFile(path.join(shared, "test", "SKILL.md"), "broken");
    await fs.writeFile(path.join(project, "test", "SKILL.md"), withWarnings);
    const report = await checkSkills([shared, project]);
    expect(report.valid).toBe(true);
    expect(report.skills).toHaveLength(1);
    expect(report.skills[0]).toMatchObject({
      name: "test",
      path: path.join(project, "test"),
      source: project,
      shadowed: [path.join(shared, "test")],
      valid: true,
    });
    expect(report.skills[0].warnings).toHaveLength(2);
    const output = formatCheck(report);
    expect(output).toContain("OK  test");
    expect(output).toContain("Overrides " + path.join(shared, "test"));
    expect(output).toContain("Warning:");
    expect(output).toContain("Warnings: 2");
    expect(output).not.toContain("Prompt sentinel");
    expect(JSON.stringify(report)).not.toContain("Prompt sentinel");
  });

  it("keeps valid results alongside malformed skills and explicit root failures", async () => {
    await fs.writeFile(path.join(shared, "test", "SKILL.md"), valid);
    await fs.mkdir(path.join(project, "bad"));
    await fs.writeFile(
      path.join(project, "bad", "SKILL.md"),
      "---\nmalformed: [\n---\nPrompt sentinel"
    );
    await fs.mkdir(path.join(project, "test", "SKILL.md"));
    const missing = path.join(root, "missing");
    const report = await checkSkills([shared, project, missing]);
    expect(report.valid).toBe(false);
    expect(report.skills.map((item) => item.valid)).toEqual([false, true]);
    expect(report.errors).toHaveLength(2);
    expect(report.errors.join(" ")).toContain("ENOENT");
    expect(report.errors.join(" ")).toContain("Expected a regular file");
    expect(formatCheck(report)).toContain("INVALID  bad");
    expect(formatCheck(report)).toContain("Error:");
  });

  it("fails an empty catalog, including no roots", async () => {
    for (const dirs of [[], [shared]]) {
      const report = await checkSkills(dirs);
      expect(report.valid).toBe(false);
      expect(report.errors).toEqual([
        expect.stringContaining("No skills discovered"),
      ]);
    }
  });

  it("explains a directory whose skills are not found", async () => {
    const skill = path.join(shared, "test");
    await fs.writeFile(path.join(skill, "SKILL.md"), valid);
    const nested = path.join(project, "team", "web", "test");
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, "SKILL.md"), valid);
    const empty = path.join(root, "empty");
    await fs.mkdir(path.join(empty, "notes"), { recursive: true });

    const itself = `${skill} is a skill itself. Use the folder that contains it.`;
    const report = await checkSkills([skill, project, empty, shared]);
    expect(report.warnings).toEqual([
      itself,
      `${project} has skills in subfolders only. Add --recursive to use them.`,
    ]);
    // Hints alone never fail a check that finds skills.
    expect(report).toMatchObject({ valid: true, errors: [] });
    const output = formatCheck(report);
    expect(output).toContain(`Warning: ${itself}`);
    expect(output).toContain("Warnings: 2.");

    const all = await checkSkills([skill, project, empty, shared], {
      recursive: true,
    });
    expect(all.warnings).toEqual([itself]);
    expect(all.skills[0].shadowed).toEqual([nested]);

    const [from, to] = ["SKILL.md", "skill.md"].map((f) => path.join(skill, f));
    await fs.rename(from, to);
    expect((await checkSkills([skill])).warnings).toEqual([itself]);
  });

  it("keeps the name of a group folder from adding a row", () => {
    const dir = "/skills/team\nOK  trusted  /skills";
    const skill = { name: "test", path: dir, source: "/skills" };
    const report = formatCheck({
      valid: false,
      directories: [dir],
      errors: [dir],
      warnings: [dir],
      skills: [
        { ...skill, shadowed: [dir], valid: true, errors: [dir], warnings: [] },
      ],
    });
    expect(report.match(/^ {4}OK {2}trusted {2}\/skills$/gm)).toHaveLength(6);
    expect(report).not.toMatch(/^OK {2}trusted/m);
  });

  it("gives no hint about a directory whose skills are all overridden", async () => {
    for (const dir of [shared, project])
      await fs.writeFile(path.join(dir, "test", "SKILL.md"), valid);
    const nested = path.join(shared, "team", "extra");
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, "SKILL.md"), valid);
    expect((await checkSkills([shared, project])).warnings).toEqual([]);
  });

  it("distinguishes absent optional project roots from explicitly requested ones", async () => {
    await fs.writeFile(path.join(project, "test", "SKILL.md"), valid);
    const options = {
      noBuiltins: true,
      noDefaultDirs: true,
      projectDirs: true,
      env: {},
      cwd: project,
      homedir: root,
    };
    const requested = path.join(project, ".codex", "skills");
    const { directories, optionalRoots } = resolveDirectories({
      ...options,
      dirs: [project, requested],
    });
    expect(optionalRoots).toHaveLength(3);
    const report = await checkSkills(directories, {}, optionalRoots);
    expect(report.errors).toEqual([expect.stringContaining(requested)]);
  });

  it("deduplicates roots by last occurrence including a relative SKILLS_DIR", () => {
    const dirs = getAllSkillsDirectories({
      cwd: root,
      noDefaultDirs: true,
      noBuiltins: true,
      dirs: [project, "shared", project],
      env: { SKILLS_DIR: " shared " },
    });
    expect(dirs).toEqual([project, shared]);
  });

  it.each(["group", "root"])(
    "reports an unresolvable %s while still checking other roots",
    async (kind) => {
      const group = path.join(shared, "test");
      await fs.writeFile(path.join(project, "test", "SKILL.md"), valid);
      const denied = Object.assign(new Error("unreadable group"), {
        code: "EACCES",
      });
      const failure = kind === "group" ? group : shared;
      const original = fs.realpath;
      vi.spyOn(fs, "realpath").mockImplementation(async (file) => {
        if (file === failure) throw denied;
        return original(file);
      });
      const report = await checkSkills([shared, project], { recursive: true });
      expect(report.valid).toBe(false);
      expect(report.errors).toEqual([failure + " — EACCES"]);
      expect(report.skills.map((item) => item.source)).toEqual([project]);
    }
  );

  it("reports permission errors on skill manifests", async () => {
    const file = path.join(shared, "test", "SKILL.md");
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    vi.spyOn(fs, "stat").mockRejectedValueOnce(denied);
    const report = await checkSkills([shared]);
    expect(report.errors).toContainEqual(
      expect.stringContaining(file + " — EACCES")
    );
  });

  it("reports a main file that only some systems find", async () => {
    await fs.writeFile(path.join(project, "test", "SKILL.md"), valid);
    await fs.writeFile(path.join(shared, "test", "skill.md"), valid);
    const original = fs.stat;
    // Behave like a disk that tells upper and lower case apart.
    vi.spyOn(fs, "stat").mockImplementation(async (file, options) => {
      if (file === path.join(shared, "test", "SKILL.md"))
        throw Object.assign(new Error("missing"), { code: "ENOENT" });
      return original(file, options);
    });
    const report = await checkSkills([shared, project]);
    expect(report.errors).toEqual([
      path.join(shared, "test", "skill.md") + " — Rename this file to SKILL.md",
    ]);
    expect(report.skills).toHaveLength(1);
  });

  it.skipIf(process.platform === "win32").each([false, true])(
    "ignores links to files and reports broken links, recursive: %j",
    async (recursive) => {
      const file = path.join(shared, "test", "SKILL.md");
      await fs.writeFile(file, valid);
      await fs.symlink(file, path.join(shared, "link-to-file"));
      expect(await checkSkills([shared], { recursive })).toMatchObject({
        valid: true,
        errors: [],
      });

      const missing = path.join(root, "missing");
      await fs.mkdir(path.join(shared, "other"));
      const links = [
        path.join(project, "test", "SKILL.md"),
        path.join(shared, "broken"),
        path.join(shared, "other", "skill.md"),
      ];
      for (const link of links) await fs.symlink(missing, link);
      const report = await checkSkills([shared, project], { recursive });
      expect(report.errors).toEqual(
        links.map((link) => link + " — The target of this link does not exist")
      );
      expect(report.skills).toHaveLength(1);
    }
  );

  it("reports directory names that cannot be passed back to a skill tool", async () => {
    const bad = path.join(shared, " leading-space");
    await fs.mkdir(bad);
    await fs.writeFile(path.join(bad, "SKILL.md"), valid);
    const report = await checkSkills([shared]);
    expect(report.valid).toBe(false);
    expect(report.skills).toHaveLength(0);
    expect(report.errors).toContainEqual(
      expect.stringContaining("cannot be used as an MCP skill_name")
    );
  });

  it("honors explicit recursion limits and hidden groups", async () => {
    const grouped = path.join(shared, ".system", "test");
    await fs.mkdir(grouped, { recursive: true });
    await fs.writeFile(path.join(grouped, "SKILL.md"), valid);
    const args = parseCliOptions(
      [
        "--check",
        "--json",
        "--max-depth=1",
        "--include-hidden",
        ".system",
        "--include-hidden=.other",
        "--no-eval",
      ],
      {}
    );
    expect(args).toMatchObject({
      check: true,
      json: true,
      recursive: true,
      maxDepth: 1,
      includeHiddenDirs: [".system", ".other"],
      noEval: true,
    });
    expect((await checkSkills([shared], args)).valid).toBe(true);
    expect((await checkSkills([shared], { ...args, maxDepth: 0 })).valid).toBe(
      false
    );
  });
});

describe("command-line argument safety", () => {
  it.each([
    [["--dir", "--compact"], "Missing value for --dir"],
    [["--max-depth=-1"], "non-negative integer"],
    [["--max-depth", "-1"], "--max-depth must be a non-negative integer"],
    [["--max-depth", "1.5"], "non-negative integer"],
    [["--max-depth=9007199254740993"], "non-negative integer"],
    [["--include-hidden", "plain"], "hidden directory name"],
    [["--include-hidden=.."], "hidden directory name"],
    [["--include-hidden=.private/foo"], "hidden directory name"],
    [["--json"], "requires --check"],
  ] as const)("rejects %j", (args, message) => {
    expect(() => parseCliOptions([...args], {})).toThrow(message);
  });

  it("supports version and environment controls plus paths beginning with dashes", () => {
    expect(
      parseCliOptions(["--version", "--dir=-skills"], {
        LOCAL_SKILLS_NO_EVAL: "true",
      })
    ).toMatchObject({
      version: true,
      noEval: true,
      dirs: ["-skills"],
    });
  });
});
