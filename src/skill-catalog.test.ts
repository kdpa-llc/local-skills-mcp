import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SkillLoader } from "./skill-loader.js";
import { similarSkillNames } from "./skill-name.js";
import { mapConcurrent } from "./skill-discovery.js";

describe("skill catalog", () => {
  let root: string;
  let first: string;
  let last: string;
  let loader: SkillLoader;

  async function write(
    name: string,
    description = "Example",
    dir = first,
    title = name
  ) {
    const folder = path.join(dir, name);
    await fs.mkdir(folder, { recursive: true });
    const file = path.join(folder, "SKILL.md");
    await fs.writeFile(
      file,
      `---\nname: ${title}\ndescription: ${description}\n---\nPrivate body: ${description}`
    );
    return file;
  }

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skill-catalog-"));
    first = path.join(root, "first");
    last = path.join(root, "last");
    await fs.mkdir(first);
    await fs.mkdir(last);
    loader = new SkillLoader([first, last]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("opens just the requested page and reuses unchanged metadata across operations", async () => {
    await write("alpha");
    await write("bravo");
    await write("charlie");
    const opened = vi.spyOn(fs, "open");

    const page = await loader.searchSkillsPage("   ", 1, 1);
    expect(page).toEqual({
      results: [{ name: "bravo", description: "Example", source: first }],
      offset: 1,
      nextOffset: 2,
      total: 3,
    });
    expect(opened).toHaveBeenCalledOnce();
    expect(opened.mock.calls[0][0]).toBe(path.join(first, "bravo", "SKILL.md"));
    expect(await loader.searchSkills(undefined, 1, 1)).toEqual(page.results);
    expect(opened).toHaveBeenCalledOnce();
    expect(await loader.listSkillDescriptions()).toHaveLength(3);
    expect(await loader.searchSkills("example")).toHaveLength(3);
    expect(opened).toHaveBeenCalledTimes(3);
    expect((await loader.loadSkill("bravo")).content).toContain("Private body");
    expect(opened).toHaveBeenCalledTimes(4);
  });

  it("isolates summary callers from cached metadata and preserves full descriptions", async () => {
    const description = "a".repeat(1200);
    await write("full", description, first, "Full title");
    await fs.mkdir(path.join(first, "broken"));
    await fs.writeFile(path.join(first, "broken", "SKILL.md"), "bad");
    const summaries = await loader.listSkillSummaries();
    expect(summaries).toEqual([
      { name: "broken", title: "", description: "", source: first },
      { name: "full", title: "Full title", description, source: first },
    ]);
    summaries[1].description = "tampered";
    expect((await loader.listSkillSummaries())[1].description).toBe(
      description
    );
    expect(await loader.searchSkills("tampered")).toEqual([]);
  });

  it("invalidates metadata after a same-size edit, replacement, and removal", async () => {
    const file = await write("alpha", "red");
    const older = new Date("2000-01-02");
    await fs.utimes(file, older, older);
    expect(await loader.searchSkills("red")).toHaveLength(1);

    await write("alpha", "tan");
    expect(await loader.searchSkills("red")).toEqual([]);
    expect(await loader.searchSkills("tan")).toHaveLength(1);

    const stats = await fs.stat(file);
    const replacement = await write("alpha", "sky", path.join(root, "tmp"));
    await fs.utimes(replacement, stats.atime, stats.mtime);
    await fs.rename(replacement, file);
    expect(await loader.listSkillDescriptions()).toEqual(["- alpha: sky"]);
    await fs.unlink(file);
    expect(await loader.searchSkills()).toEqual([]);
  });

  it("retries transient metadata failures even when a file hasn't changed", async () => {
    await write("alpha");
    vi.spyOn(fs, "open").mockRejectedValueOnce(new Error("busy"));
    expect(await loader.listSkillDescriptions()).toEqual(["- alpha"]);
    expect(await loader.listSkillDescriptions()).toEqual(["- alpha: Example"]);
  });

  it("shares cold scans and in-flight metadata, and refreshes on the next request", async () => {
    await write("shared");
    const readDir = vi.spyOn(fs, "readdir");
    const opened = vi.spyOn(fs, "open");
    const [names, page, list, location] = await Promise.all([
      loader.discoverSkills(),
      loader.searchSkills(),
      loader.listSkillDescriptions(),
      loader.getSkillLocation("shared"),
    ]);
    expect(names).toEqual(["shared"]);
    expect(page[0].name).toBe("shared");
    expect(list).toEqual(["- shared: Example"]);
    expect(location).toEqual({
      path: path.join(first, "shared"),
      source: first,
    });
    expect(readDir).toHaveBeenCalledTimes(2);
    expect(opened).toHaveBeenCalledOnce();

    await write("new-skill");
    expect(await loader.discoverSkills()).toEqual(["new-skill", "shared"]);
    expect(readDir).toHaveBeenCalledTimes(4);
  });

  it("checks only matching, unshadowed names during a prefix lookup", async () => {
    await write("guide");
    const primary = await write("Guide team");
    await write("notes");
    const winner = await write("guide", "override", last);
    await write("unrelated", "irrelevant", last);
    const stat = vi.spyOn(fs, "stat");
    const opened = vi.spyOn(fs, "open");
    expect(await loader.discoverSkills("GuI")).toEqual(["Guide team", "guide"]);
    const probes = stat.mock.calls
      .map(([file]) => file)
      .filter((file) => String(file).endsWith("SKILL.md"));
    expect(probes).toEqual([winner, primary]);
    expect(opened).not.toHaveBeenCalled();
    expect(await loader.discoverSkills("ide")).toEqual([]);
    expect(await loader.discoverSkills("../")).toEqual([]);
    await fs.unlink(winner);
    expect(await loader.discoverSkills("gui")).toEqual(["Guide team", "guide"]);
    expect((await loader.getSkillLocation("guide")).source).toBe(first);
    expect(await loader.discoverSkills()).toContain("unrelated");
  });

  it("preserves typed prefixes across Greek sigma forms and combining marks", async () => {
    await write("ΟΣ");
    await write("ΟΣΑ");
    await write("e\u0301clair");
    const keys = await loader.discoverSkills();
    const greek = keys.filter((name) => name.startsWith("ΟΣ"));
    expect(greek).toHaveLength(2);
    for (const prefix of ["ΟΣ", "ος", "οσ"]) {
      expect(await loader.discoverSkills(prefix)).toEqual(greek);
      expect(
        (await loader.searchSkills(prefix)).map((item) => item.name)
      ).toEqual(greek);
    }
    for (const prefix of ["e", "E", "é", "e\u0301"]) {
      expect(
        (await loader.discoverSkills(prefix)).map((name) =>
          name.normalize("NFC")
        )
      ).toEqual(["éclair"]);
    }
    expect(similarSkillNames("🌏🌏", ["🌏🌎"])).toEqual([]);
  });

  it("filters an in-flight scan and finds prefixed keys in unrelated groups", async () => {
    await write("other");
    await write("notes");
    await write("nested", "group", path.join(last, "team"));
    const read = vi.spyOn(fs, "readdir");
    const [full, prefix] = await Promise.all([
      loader.discoverSkills(),
      loader.discoverSkills("n"),
    ]);
    expect(full).toEqual(["notes", "other"]);
    expect(prefix).toEqual(["notes"]);
    expect(read).toHaveBeenCalledTimes(2);
    const grouped = new SkillLoader([first, last], { recursive: true });
    expect(await grouped.discoverSkills("N")).toEqual(["nested", "notes"]);
    expect(await grouped.discoverSkills("")).toEqual([
      "nested",
      "notes",
      "other",
    ]);
  });

  it("probes only the winning manifest on concurrent cold direct calls", async () => {
    await write("one");
    await write("winner");
    const winner = await write("winner", "last wins", last);
    await write("unrelated", "not needed", last);
    const readDir = vi.spyOn(fs, "readdir");
    const stat = vi.spyOn(fs, "stat");
    const [location, metadata] = await Promise.all([
      loader.getSkillLocation("winner"),
      loader.getSkillMetadata("winner"),
    ]);
    expect(location.source).toBe(last);
    expect(metadata.description).toBe("last wins");
    expect(readDir).toHaveBeenCalledOnce();
    expect(stat.mock.calls.map(([file]) => file)).toEqual([last, winner]);
    expect(await loader.discoverSkills()).toEqual([
      "one",
      "unrelated",
      "winner",
    ]);
  });

  it("batches distinct lookups while preserving root precedence per name", async () => {
    for (const name of ["alpha", "beta", "gamma"]) await write(name);
    await write("alpha", "override", last);
    const readDir = vi.spyOn(fs, "readdir");
    const stat = vi.spyOn(fs, "stat");
    const locations = await Promise.all(
      ["beta", "alpha", "gamma", "beta"].map((name) =>
        loader.getSkillLocation(name)
      )
    );
    expect(locations.map((loc) => loc.source)).toEqual([
      first,
      last,
      first,
      first,
    ]);
    expect(readDir).toHaveBeenCalledTimes(2);
    expect(
      stat.mock.calls.filter(([file]) => String(file).endsWith("SKILL.md"))
    ).toHaveLength(3);
    await loader.getSkillLocation("alpha");
    expect(readDir).toHaveBeenCalledTimes(2);
    await fs.rename(path.join(last, "alpha"), path.join(last, "delta"));
    expect((await loader.getSkillLocation("alpha")).source).toBe(first);
    expect((await loader.getSkillLocation("delta")).source).toBe(last);
  });

  it("joins a full scan that starts immediately after a direct lookup", async () => {
    await write("shared");
    const readDir = vi.spyOn(fs, "readdir");
    const [location, names] = await Promise.all([
      loader.getSkillLocation("shared"),
      loader.discoverSkills(),
    ]);
    expect(location.source).toBe(first);
    expect(names).toEqual(["shared"]);
    expect(readDir).toHaveBeenCalledTimes(2);
  });

  it("forgets the old exact key after a case-only rename", async () => {
    await write("Example", undefined, undefined, "Title");
    await loader.loadSkill("Example");
    await fs.rename(path.join(first, "Example"), path.join(first, "example"));
    await expect(loader.getSkillLocation("Example")).rejects.toThrow(
      "not found"
    );
    expect((await loader.loadSkill("example")).name).toBe("example");
  });

  it.skipIf(process.platform === "win32")(
    "rechecks a warm alias replaced by a link to the catalog root",
    async () => {
      await write("alias");
      await fs.writeFile(
        path.join(first, "SKILL.md"),
        "---\nname: Root\ndescription: Never load\n---\nRoot body"
      );
      await loader.loadSkill("alias");
      await fs.rename(path.join(first, "alias"), path.join(first, "original"));
      await fs.symlink(first, path.join(first, "alias"));
      // The header still has the old name. The root itself is never a skill.
      expect((await loader.loadSkill("alias")).name).toBe("original");
      await expect(loader.loadSkill("Root")).rejects.toThrow("not found");
    }
  );

  it("requires exact directory keys and never probes a caller-supplied path", async () => {
    const file = await write("Sample");
    await write("outside", "hidden", root);
    const stat = vi.spyOn(fs, "stat");
    for (const name of ["sample", "../outside", "Sample/.", " Sample", ""]) {
      await expect(loader.getSkillLocation(name)).rejects.toThrow("not found");
    }
    expect(
      new Set(
        stat.mock.calls
          .map(([file]) => file)
          .filter((item) => item !== first && item !== last)
      )
    ).toEqual(new Set([file]));
  });

  it.skipIf(process.platform === "win32")(
    "ignores a root alias even in a direct lookup of a linked directory",
    async () => {
      await fs.writeFile(path.join(last, "SKILL.md"), "Not a child");
      await fs.symlink(last, path.join(last, "alias"));
      await write("alias", "real child");
      expect((await loader.getSkillLocation("alias")).source).toBe(first);
    }
  );

  it("picks up overrides and falls back on deletion even without listing again", async () => {
    const base = await write("shared", "base");
    expect((await loader.loadSkill("shared")).description).toBe("base");
    const override = await write("shared", "override", last);
    expect((await loader.loadSkill("shared")).description).toBe("override");
    await fs.unlink(override);
    expect((await loader.getSkillMetadata("shared")).description).toBe("base");
    await fs.unlink(base);
    await expect(loader.readSkillFile("shared", "leftover.md")).rejects.toThrow(
      'Skill "shared" not found'
    );
  });

  it("does not let callers redirect a registered location or root", async () => {
    await write("shared");
    const location = await loader.getSkillLocation("shared");
    location.path = last;
    loader.getSkillsPaths().splice(0);
    expect((await loader.loadSkill("shared")).path).toBe(
      path.join(first, "shared")
    );
    expect(await loader.discoverSkills()).toEqual(["shared"]);
  });

  it("preserves traversal order with duplicate names in grouped folders", async () => {
    await write("common", "second", path.join(first, "z"));
    await write("common", "first", path.join(first, "a"));
    const recursive = new SkillLoader([first, last], { recursive: true });
    expect((await recursive.loadSkill("common")).description).toBe("second");
    await write("common", "last", path.join(last, "a"));
    expect((await recursive.loadSkill("common")).description).toBe("last");
    expect(await recursive.listSkillDescriptions()).toEqual(["- common: last"]);
  });

  it("stops serving a nested skill when an ancestor becomes a skill", async () => {
    await write("child", "nested", path.join(first, "group"));
    const recursive = new SkillLoader([first], { recursive: true });
    await recursive.loadSkill("child");
    await write("group", "now a skill");
    await expect(recursive.getSkillLocation("child")).rejects.toThrow(
      /not found/
    );
    expect(await recursive.discoverSkills()).toEqual(["group"]);
  });

  it.skipIf(process.platform === "win32")(
    "revisits a group reached earlier by a deeper alias",
    async () => {
      const group = path.join(first, "z");
      await write("child", "nested", path.join(group, "b"));
      await fs.mkdir(path.join(first, "a"));
      await fs.symlink(group, path.join(first, "a", "alias"));
      const recursive = new SkillLoader([first], {
        recursive: true,
        maxDepth: 2,
      });
      expect(await recursive.discoverSkills()).toEqual(["child"]);
    }
  );

  it("does not split Unicode characters at either end of an excerpt", async () => {
    const leading = "a".repeat(236) + "🌐" + "x".repeat(100);
    const trailing =
      "b".repeat(199) + "🌍" + "y".repeat(58) + " keyword " + "z".repeat(300);
    await write("leading", leading);
    await write("trailing", trailing);
    const firstPage = await loader.searchSkills();
    const [found] = await loader.searchSkills("keyword");
    expect(firstPage[0].description).toBe("a".repeat(236) + "...");
    expect(
      found.description.startsWith("..." + "y".repeat(58) + " keyword")
    ).toBe(true);
    for (const item of [...firstPage, found]) {
      expect(Buffer.from(item.description).toString()).toBe(item.description);
      expect(item.description.length).toBeLessThanOrEqual(240);
    }
  });

  it("keeps the hit visible when case conversion changes the text length", async () => {
    await write("manual", "İ".repeat(140) + " TARGET " + "x".repeat(300));
    const [hit] = await loader.searchSkills("target");
    expect(hit.description).toContain(" TARGET ");
    expect(hit.description).toContain("İ");
  });

  it("centers multi-term snippets on the earliest hit regardless of query order", async () => {
    await write("doc", "early " + "word ".repeat(70) + "late");
    const [found] = await loader.searchSkills("late early");
    expect(found.description.startsWith("early ")).toBe(true);
    expect(found.description).not.toContain("late");
  });

  it("keeps keywords spanning the snippet boundary intact", async () => {
    await write("guide", "x".repeat(232) + " keyword " + "y".repeat(90));
    expect((await loader.searchSkills("keyword"))[0].description).toContain(
      "keyword"
    );
  });

  it("limits concurrent work without changing the order of results", async () => {
    let peak = 0;
    let active = 0;
    const values = Array.from({ length: 53 }, (_, i) => i);
    const results = await mapConcurrent(values, async (value) => {
      peak = Math.max(peak, ++active);
      if (value % 2) await new Promise((resolve) => setImmediate(resolve));
      active--;
      return value;
    });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
    expect(results).toEqual(values);
  });

  it("matches full descriptions and titles but keeps prompt text private", async () => {
    await write(
      "plain",
      "word ".repeat(75) + "endometriosis",
      first,
      "A Guide to Forms"
    );
    const [match] = await loader.searchSkills("endometriosis");
    expect(match.description).toContain("endometriosis");
    expect(match.description.length).toBeLessThanOrEqual(240);
    expect(match.description.startsWith("...")).toBe(true);
    for (const query of [
      "A Guide to Forms",
      "forms",
      "guide",
      "gui",
      "form unknown",
    ]) {
      expect((await loader.searchSkills(query))[0].name).toBe("plain");
    }
    expect(await loader.searchSkills("private")).toEqual([]);
  });

  it("supports all terms across fields and phrase matching within one field", async () => {
    await write("release", "Notes for tagged changes");
    await write("write", "Summarize the release notes");
    await write("publish", "Changes only", first, "Release handbook");
    await write("group", "Notes about others", first, "Release helper");
    const names = async (mode: "any" | "all" | "phrase") =>
      (await loader.searchSkills("ReLeAsE   Notes", 50, 0, mode))
        .map(({ name }) => name)
        .sort();
    expect(await names("any")).toEqual([
      "group",
      "publish",
      "release",
      "write",
    ]);
    expect(await names("all")).toEqual(["group", "release", "write"]);
    expect(await names("phrase")).toEqual(["write"]);
    const page = await loader.searchSkillsPage("notes release", 1, 1, "all");
    expect(page.total).toBe(3);
    expect(page.nextOffset).toBe(2);
    expect(
      await loader.searchSkills("release handbook", 1, 0, "phrase")
    ).toMatchObject([{ name: "publish" }]);
    expect(await loader.searchSkills("notes notes", 50, 0, "all")).toHaveLength(
      3
    );
    expect(await loader.searchSkills("not-in-body", 50, 0, "phrase")).toEqual(
      []
    );
    await expect(loader.searchSkills(" ", 50, 0, "all")).rejects.toThrow(
      "query is required"
    );
    await expect(
      loader.searchSkills("word", 50, 0, "bad" as "any")
    ).rejects.toThrow("match must be");
  });

  it("matches repeated spaces consistently but puts the precise directory key first", async () => {
    await write("Release  Notes", "helpers", first, "Project  Title");
    await write("Release Notes", "other helpers");
    expect(
      (await loader.searchSkills("Release  Notes", 5, 0, "phrase")).map(
        ({ name }) => name
      )
    ).toEqual(["Release  Notes", "Release Notes"]);
    expect((await loader.searchSkills("Release Notes"))[0].name).toBe(
      "Release Notes"
    );
    expect(
      (await loader.searchSkills("project   title", 5, 0, "phrase"))[0].name
    ).toBe("Release  Notes");
  });

  it("finds literal punctuation and Unicode phrases without interpreting patterns", async () => {
    await write("one", "Build C++ and 日本語 guides for café members");
    await write("two", "Building C and 日本語 guides for everyone");
    const exact = (query: string) => loader.searchSkills(query, 5, 0, "phrase");
    expect(await exact("C++")).toMatchObject([{ name: "one" }]);
    expect(await exact("for CAFE\u0301")).toMatchObject([{ name: "one" }]);
    expect(await exact("日本語 guides")).toHaveLength(2);
    expect(await exact(".*")).toEqual([]);
  });

  it("rewards later whole words and respects astral Unicode word boundaries", async () => {
    await write("aaa", "𐐀team and teamwork");
    await write("bbb", "team𐐀");
    await write("zzz", "teamwork and team");
    expect((await loader.searchSkills("team")).map(({ name }) => name)).toEqual(
      ["zzz", "aaa", "bbb"]
    );
    await write("zzz", "retired");
    expect((await loader.searchSkills("team")).map(({ name }) => name)).toEqual(
      ["aaa", "bbb"]
    );
  });

  it("skips a long run of partial hits and still rewards the next complete word", async () => {
    const repeated = "memo".repeat(8000);
    await write("first", repeated);
    await write("last", repeated + " memo");
    expect((await loader.searchSkills("memo")).map(({ name }) => name)).toEqual(
      ["last", "first"]
    );
  });

  it("ranks the exact directory first and tokenizes non-ASCII words", async () => {
    await write("café", "Pâtisserie");
    await write("team", "Café et pâtisserie. 日本語 用語");
    const all = await loader.searchSkills("CAFE\u0301");
    expect(all.map((skill) => skill.name)).toEqual(["café", "team"]);
    expect(
      (await loader.searchSkills("日本語 absent")).map((s) => s.name)
    ).toEqual(["team"]);
    expect(
      (await loader.searchSkills("absent pâtisserie")).map((s) => s.name)
    ).toHaveLength(2);
  });

  it("enforces the maximum page size and limits missing-skill hints for large catalogs", async () => {
    const names = Array.from(
      { length: 205 },
      (_, index) => "doc-" + String(index).padStart(3, "0")
    );
    await mapConcurrent(names, (name) => write(name));
    const firstPage = await loader.searchSkillsPage(undefined, 999);
    expect(firstPage.results.map((item) => item.name)).toEqual(
      names.slice(0, 200)
    );
    expect(firstPage.nextOffset).toBe(200);
    expect(firstPage.total).toBe(names.length);
    const lastPage = await loader.searchSkillsPage(
      undefined,
      999,
      firstPage.nextOffset
    );
    expect(lastPage.results.map((item) => item.name)).toEqual(names.slice(200));
    expect(lastPage.nextOffset).toBeUndefined();
    await expect(loader.loadSkill("DOC_204")).rejects.toThrow(
      'Did you mean "doc-204"'
    );
    await expect(loader.loadSkill("missing")).rejects.toThrow(
      /doc-024 \(and 180 more\)/
    );
  });

  it.each([
    "release-note",
    "rellease-notes",
    "release-n0tes",
    "releaes-notes",
    "Release Notes",
    "release_notes",
  ])(
    "suggests the right key for %s instead of loading a near match",
    async (requested) => {
      await write("release-notes");
      await expect(loader.loadSkill(requested)).rejects.toThrow(
        'Did you mean "release-notes"?'
      );
    }
  );

  it("suggests the name in the header of a skill too", async () => {
    await write("hf-cli", "Hub", first, "hugging-face-cli");
    await write("reviewer", "Reviews", first, "Code Reviewer");
    await write("path", "Refers to a file", first, "a/b/skill");
    for (const [requested, name] of [
      ["hugging-face-cil", "hugging-face-cli"],
      ["code-reviewer", "Code Reviewer"],
    ])
      await expect(loader.loadSkill(requested)).rejects.toThrow(
        `Did you mean "${name}"?`
      );
    await expect(loader.loadSkill("a-b-skill")).rejects.toThrow("Available");
  });

  it("names the closest skills when there are too many to list", async () => {
    for (let i = 10; i < 34; i++) await write(`a${i}`);
    await write("code-review", "Looks for mistakes");
    await write("review-all", "Asks\ndisable-model-invocation: true");
    await expect(loader.loadSkill("review-code")).rejects.toThrow(
      /not found\. Available skills: a10, .*, a33, code-review$/
    );

    await write("notes", "Writes a review");
    await expect(loader.loadSkill("review-code")).rejects.toThrow(
      'Skill "review-code" not found. Closest matches: code-review, notes'
    );
    await expect(loader.loadSkill("something-else")).rejects.toThrow(
      /not found\. Available skills: a10, .*, a33, code-review \(and 1 more\)$/
    );
  });

  it("finds a skill by the name in its header, after all directory names", async () => {
    await write("hf-cli", "Hub", first, "hugging-face-cli");
    await write("reviewer", "Reviews", first, "Code Reviewer");
    const both = { name: "hf-cli", title: "hugging-face-cli" };
    expect(await loader.loadSkill("hugging-face-cli")).toMatchObject(both);
    expect(await loader.loadSkill("hf-cli")).toMatchObject(both);
    expect(await loader.getSkillMetadata("Code Reviewer")).toMatchObject({
      description: "Reviews",
    });
    expect(
      (await loader.readSkillFile("hugging-face-cli", "SKILL.md")).content
    ).toContain("Private body: Hub");
    await expect(loader.loadSkill("code reviewer")).rejects.toThrow(
      'Skill "code reviewer" not found.'
    );

    // The directory with the higher priority comes first, then the first name.
    await write("b-copy", "b", last, "hugging-face-cli");
    await write("c-copy", "c", last, "hugging-face-cli");
    const named = async () => (await loader.loadSkill("hugging-face-cli")).name;
    expect(await named()).toBe("b-copy");
    await write("hugging-face-cli", "Renamed", first, "Other");
    expect(await named()).toBe("hugging-face-cli");
    const recursive = new SkillLoader([first, last], { recursive: true });
    expect((await recursive.loadSkill("Code Reviewer")).name).toBe("reviewer");
  });

  it("accepts either way to store an accented letter", async () => {
    // Finder stores "é" in a directory name as two characters.
    const decomposed = "cafe\u0301-notes";
    const composed = "caf\u00e9-notes";
    await write(decomposed, "Coffee", first, "Reuni\u00e3o");
    for (const name of [composed, decomposed, "Reuni\u00e3o", "Reunia\u0303o"])
      expect(await loader.loadSkill(name)).toMatchObject({
        description: "Coffee",
        path: path.join(first, decomposed),
      });
  });

  it("prioritizes matching spelling and limits suggestions using Unicode characters", () => {
    expect(
      similarSkillNames("TEAM_GUIDE", [
        "team-guard",
        "team-guides",
        "team-guide",
        "team guide",
        "Team__Guide",
      ])
    ).toEqual(["team-guide", "team guide", "Team__Guide"]);
    expect(
      similarSkillNames("file🌏one", [
        "fileone",
        "file🌏on",
        "file🌏two",
        "file😀one",
        "file🌏once",
      ])
    ).toEqual(["fileone", "file🌏on", "file😀one"]);
    expect(similarSkillNames("CAFE\u0301", ["café"])).toEqual(["café"]);
    expect(similarSkillNames("cat", ["bat"])).toEqual([]);
    expect(similarSkillNames("abcdefghijkl", ["short"])).toEqual([]);
    expect(similarSkillNames("🌏🌏", ["read"])).toEqual([]);
    expect(similarSkillNames("abcde", ["🌍🌍🌍a"])).toEqual([]);
  });

  it("returns disjoint ranked pages and no continuation past the end", async () => {
    await write("z", "report");
    await write("a", "report");
    await write("report");
    const page = await loader.searchSkillsPage("report", 2);
    expect(page.results.map((s) => s.name)).toEqual(["report", "a"]);
    expect(page.nextOffset).toBe(2);
    expect(page.total).toBe(3);
    const next = await loader.searchSkillsPage("report", 2, page.nextOffset);
    expect(next.results.map((s) => s.name)).toEqual(["z"]);
    expect(next.nextOffset).toBeUndefined();
    expect(await loader.searchSkillsPage("report", 2, 20)).toEqual({
      total: 3,
      offset: 20,
      results: [],
    });
    await expect(loader.searchSkills(undefined, NaN)).rejects.toThrow(/finite/);
    await expect(loader.searchSkills(undefined, 2, -1)).rejects.toThrow(
      /offset/
    );
  });
});
