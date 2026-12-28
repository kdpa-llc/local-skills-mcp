import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseSkillDocument,
  readSkillText,
  skillMetadata,
} from "./skill-document.js";
import { SkillLoader } from "./skill-loader.js";
import { validateSkillContent, validateSkillFile } from "./skill-validator.js";

describe("SKILL.md across loading, listing, and validation", () => {
  let root: string;
  let file: string;
  let loader: SkillLoader;
  const name = "guide";
  const description =
    "Use when checking cross-platform skills with non-ASCII text.";

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skill-document-"));
    await fs.mkdir(path.join(root, name));
    file = path.join(root, name, "SKILL.md");
    loader = new SkillLoader([root]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it.each(["\n", "\r\n"])(
    "accepts a BOM and %j without rewriting the prompt",
    async (newline) => {
      const body = ["# Instructions", "", "---", "Next section"].join(newline);
      const content = [
        "\uFEFF---",
        "name: guide",
        `description: ${description}`,
        "---",
        body,
      ].join(newline);
      await fs.writeFile(file, content);

      expect(await loader.loadSkill(name)).toMatchObject({
        name,
        description,
        content: body,
      });
      expect(await loader.getSkillMetadata(name)).toEqual({
        name,
        description,
        source: root,
      });
      expect(await validateSkillFile(file)).toEqual({
        valid: true,
        errors: [],
        warnings: [],
      });
    }
  );

  it("accepts the closing delimiter at EOF and warns about the empty body", async () => {
    await fs.writeFile(
      file,
      `---\nname: guide\ndescription: ${description}\n---`
    );
    expect((await loader.loadSkill(name)).content).toBe("");
    expect((await loader.getSkillMetadata(name)).description).toBe(description);
    expect((await validateSkillFile(file)).warnings).toEqual([
      "No content found after frontmatter.",
    ]);
  });

  it("reads small prompts using the size from the open handle", async () => {
    const text = "café🌍\r\n".repeat(1200);
    await fs.writeFile(file, text);
    const handle = await fs.open(file, "r");
    const read = vi.spyOn(handle, "read");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await readSkillText(file)).toBe(text);
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][0]).toHaveLength(Buffer.byteLength(text) + 1);
    expect(fullReads).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
  });

  it("handles a short read inside a multibyte character without losing data", async () => {
    const text = "ab🌍cd";
    await fs.writeFile(file, text);
    const handle = await fs.open(file, "r");
    const read = handle.read.bind(handle);
    vi.spyOn(handle, "read").mockImplementationOnce((buffer) => {
      if (!Buffer.isBuffer(buffer)) throw new Error("Expected a buffer");
      return read(buffer, 0, 4, null);
    });
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await readSkillText(file)).toBe(text);
    expect(handle.fd).toBe(-1);
  });

  it("keeps large documents readable without applying the reference file limit", async () => {
    const text = "🌍".repeat(65537);
    await fs.writeFile(file, text);
    const handle = await fs.open(file, "r");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await readSkillText(file)).toBe(text);
    expect(fullReads).toHaveBeenCalledOnce();
  });

  it("stops after the first header chunk for a large prompt", async () => {
    await fs.writeFile(
      file,
      `---\nname: guide\ndescription: ${description}\n---\n# Guide\n${"x".repeat(1024 * 1024)}`
    );
    const handle = await fs.open(file, "r");
    const reads = vi.spyOn(handle, "read");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await loader.getSkillMetadata(name)).toEqual({
      name,
      description,
      source: root,
    });
    expect(reads).toHaveBeenCalledOnce();
    expect(reads.mock.calls[0][0]).toHaveLength(4096);
    expect(fullReads).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
  });

  it("lists a large prompt without reading beyond its first line", async () => {
    const header = "---\nname: guide\n---\n";
    // A non-whitespace character starting in the last byte of a chunk.
    const blankLines = "\n".repeat(12287 - Buffer.byteLength(header));
    const content = header + blankLines + "🌍\n" + "x".repeat(1024 * 1024);
    await fs.writeFile(file, content);
    const handle = await fs.open(file, "r");
    const reads = vi.spyOn(handle, "read");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect((await loader.getSkillMetadata(name)).description).toBe("🌍");
    expect(reads).toHaveBeenCalledTimes(4);
    expect(fullReads).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
  });

  it("asks for UTF-8 when a character is broken, wherever it is", async () => {
    const start = `---\nname: guide\ndescription: ${description}\n---\n`;
    const reason = "SKILL.md is not valid UTF-8. Save it in that encoding.";
    const invalid = { valid: false, errors: [reason], warnings: [] };
    const long = start + "x\n".repeat(200_000);
    for (const content of [start, long]) {
      await fs.writeFile(file, content + "café �");
      expect((await validateSkillFile(file)).valid).toBe(true);
      await fs.writeFile(file, content + "café", "latin1");
      expect(await validateSkillFile(file)).toEqual(invalid);
      // Every other character is still useful.
      expect((await loader.loadSkill(name)).content).toMatch(/caf�$/);
    }

    // Older versions of PowerShell write this with ">". Without the mark at the
    // start, every other byte is zero, which is valid UTF-8.
    for (const mark of ["\uFEFF", ""]) {
      await fs.writeFile(file, mark + start, "utf16le");
      expect(await validateSkillFile(file)).toEqual(invalid);
      await expect(loader.loadSkill(name)).rejects.toThrow(reason);
    }
  });

  it("reads past several blank chunks to report an empty body", async () => {
    const blank = `---\nname: guide\ndescription: ${description}\n---\n${"\n".repeat(12_000)} \t\r\n`;
    await fs.writeFile(file, blank);
    expect(await validateSkillFile(file)).toEqual(validateSkillContent(blank));
    expect((await validateSkillFile(file)).warnings).toContain(
      "No content found after frontmatter."
    );
  });

  it("honors the byte limit for a multibyte header ending exactly at EOF", async () => {
    const header = `---\nname: guide\ndescription: ${description}\n# 🌍`;
    const full =
      header + "x".repeat(65536 - Buffer.byteLength(header) - 4) + "\n---";
    await fs.writeFile(file, full);
    expect(await loader.getSkillMetadata(name)).toEqual({
      name,
      description,
      source: root,
    });
    expect(await validateSkillFile(file)).toEqual(validateSkillContent(full));
    await fs.appendFile(file, "\n");
    await expect(loader.getSkillMetadata(name)).rejects.toThrow(
      /exceeds 65536/
    );
    expect((await validateSkillFile(file)).valid).toBe(false);
  });

  it("preserves UTF-8 and recognizes a closing line split across chunks", async () => {
    const prefix = "---\nname: guide\ndescription: ";
    const text = "a".repeat(4095 - prefix.length) + "🌍";
    const first = prefix + text + "\n#";
    const padding = "x".repeat(8192 - Buffer.byteLength(first) - 4);
    await fs.writeFile(file, first + padding + "\n---\r\nBody");
    expect((await loader.getSkillMetadata(name)).description).toBe(text);
    expect((await loader.loadSkill(name)).content).toBe("Body");
  });

  it("does not accept the beginning of a longer line as an end delimiter", async () => {
    const prefix = `---\nname: guide\ndescription: ${description}\n#`;
    const padding = "x".repeat(4096 - prefix.length - 4);
    await fs.writeFile(
      file,
      prefix + padding + "\n---extra: value\nname: duplicate\n---\nbody"
    );
    await expect(loader.getSkillMetadata(name)).rejects.toThrow(/unique/);
  });

  it("bounds metadata work on malformed or excessively long headers", async () => {
    const prefix = `---\nname: guide\ndescription: ${"a".repeat(65536)}`;
    await fs.writeFile(file, prefix);
    await expect(loader.getSkillMetadata(name)).rejects.toThrow(
      /exceeds 65536 bytes/
    );
    await fs.writeFile(file, prefix + "\n---\nBody");
    await expect(loader.getSkillMetadata(name)).rejects.toThrow(
      /exceeds 65536 bytes/
    );
    await expect(loader.loadSkill(name)).rejects.toThrow(/exceeds 65536 bytes/);
    expect((await validateSkillFile(file)).errors).toEqual([
      "SKILL.md frontmatter exceeds 65536 bytes",
    ]);
  });

  it.each([
    // The first skill in Claude Code's own tutorial has no name.
    ["description: A guide", name, "A guide"],
    ["name: []\ndescription: A guide", name, "A guide"],
    ['name: "  "\ndescription: A guide', name, "A guide"],
    ["name: Guide", "Guide", "How to begin"],
    ["name: Guide\ndescription: 100", "Guide", "How to begin"],
    ["name: Guide\ndescription: {}", "Guide", "How to begin"],
    ["license: MIT", name, "How to begin"],
    ["# To do", name, "How to begin"],
    ["", name, "How to begin"],
  ])(
    "loads %j as Claude Code does, but reports it",
    async (fields, title, description) => {
      const header = ["---", ...fields.split("\n").filter(Boolean), "---"];
      const content = `${header.join("\n")}\n\n# How to begin\r\nBody`;
      await fs.writeFile(file, content);
      expect(await loader.loadSkill(name)).toMatchObject({
        name,
        title,
        description,
        content: "# How to begin\r\nBody",
      });
      expect(await loader.getSkillMetadata(name)).toEqual({
        name: title,
        description,
        source: root,
      });
      expect(await loader.searchSkills("guide")).toEqual([
        { name, description, source: root },
      ]);
      expect(validateSkillContent(content)).toMatchObject({
        valid: false,
        errors: expect.arrayContaining([
          expect.stringMatching(/must include non-empty "(name|description)"/),
        ]),
      });
    }
  );

  it("skips an empty heading to find a description", async () => {
    await fs.writeFile(
      file,
      "---\nname: guide\n---\n# \n\n## Begin here\nBody"
    );
    expect((await loader.loadSkill(name)).description).toBe("Begin here");
  });

  it("cannot load a skill with neither a description nor instructions", async () => {
    await fs.writeFile(file, "---\nname: guide\n---\n\n");
    await expect(loader.loadSkill(name)).rejects.toThrow(
      "SKILL.md has no description and no instructions"
    );
    expect(await loader.searchSkills()).toEqual([
      { name, description: "", source: root },
    ]);
  });

  it("finds the first line of the instructions after a long header", async () => {
    const start = "---\nname: guide\n#";
    const padding = "x".repeat(4096 - start.length - 5);
    await fs.writeFile(file, `${start}${padding}\n---\n\nFirst line\nSecond`);
    expect(await loader.searchSkills()).toEqual([
      { name, description: "First line", source: root },
    ]);
  });

  it("does not cut that line where a chunk of the file ends", async () => {
    const line = "The first line is the description that every list shows.";
    for (const missing of [1, 20, line.length, line.length + 1]) {
      const start = "---\nname: guide\n#";
      const padding = "x".repeat(4096 - start.length - 6 - missing);
      await fs.writeFile(file, `${start}${padding}\n---\n\n${line}\nMore`);
      const [{ description }] = await loader.searchSkills();
      expect(description).toBe(line);
    }
    // The header fills the first chunk, and empty lines almost the second.
    const start = "---\nname: guide\n#";
    const header = `${start}${"x".repeat(4096 - start.length - 5)}\n---\n`;
    await fs.writeFile(file, `${header}${"\n".repeat(4090)}${line}\nMore`);
    expect((await loader.searchSkills())[0].description).toBe(line);

    await fs.writeFile(file, `---\nname: guide\n---\n${"long ".repeat(9999)}`);
    const [{ description }] = await loader.listSkillSummaries();
    expect(description.length).toBeGreaterThan(4000);
    expect(description.length).toBeLessThan(9000);
  });

  it.each([
    ["Use when: the user asks", "Use when: the user asks"],
    [
      "`build` runs. Use when\n  needed: often",
      "`build` runs. Use when needed: often",
    ],
    ["[file] [format]", "[file] [format]"],
    ["*.md files", "*.md files"],
    ["'It's a guide'", "It's a guide"],
    ['"Fast" guide', '"Fast" guide'],
    ['"Use "guide" when asked"', 'Use "guide" when asked'],
    ['"fast" or "short"', '"fast" or "short"'],
    ["'Don't stop' and 'go on'", "'Don't stop' and 'go on'"],
    ["Use when: asked\n\n  or told", "Use when: asked or told"],
  ])("reads %j as text and asks for quotes", async (value, description) => {
    for (const newline of ["\n", "\r\n"]) {
      const content = `---\nlicense: MIT # yes\ndescription: ${value}\nmetadata:\n  a: "1"\nname: guide\n---\nBody`;
      await fs.writeFile(file, content.replaceAll("\n", newline));
      expect((await loader.loadSkill(name)).description).toBe(description);
      expect(await validateSkillFile(file)).toMatchObject({
        valid: false,
        errors: [
          'Put quotes around the whole value of "description". Other clients cannot read the header otherwise.',
        ],
      });
    }
    // The other fields keep their types.
    expect(
      parseSkillDocument(
        `---\ndescription: ${value}\nlist: [1, b]\nflag: true\n---\n`
      ).frontmatter
    ).toEqual({ description, list: [1, "b"], flag: true });
  });

  it("leaves another text with an empty line as it is", async () => {
    await fs.writeFile(
      file,
      '---\ndescription: "Use when: asked\n\n  or told"\nargument-hint: [a] [b]\n---\n'
    );
    const { frontmatter } = parseSkillDocument(await fs.readFile(file, "utf8"));
    expect(frontmatter).toEqual({
      description: "Use when: asked\nor told",
      "argument-hint": "[a] [b]",
    });
  });

  it("names the first mistake if quotes do not solve all of them", async () => {
    await fs.writeFile(
      file,
      "---\nname: guide\ndescription: Use when: asked\nname: other\n---\nBody"
    );
    const reason = "not allowed in compact mappings at line 3, column 14";
    await expect(loader.loadSkill(name)).rejects.toThrow(reason);
    expect((await validateSkillFile(file)).errors).toEqual([
      expect.stringContaining(reason),
    ]);
  });

  it("accepts spaces after the lines around the header", async () => {
    await fs.writeFile(
      file,
      `--- \t\nname: guide\ndescription: ${description}\n---  \nBody`
    );
    expect(await loader.loadSkill(name)).toMatchObject({
      description,
      content: "Body",
    });
    expect((await loader.getSkillMetadata(name)).description).toBe(description);
    expect(await validateSkillFile(file)).toMatchObject({
      valid: true,
      warnings: [expect.stringContaining("Remove the spaces after the first")],
    });
  });

  it("keeps loading separate from stricter authoring rules", () => {
    const document = parseSkillDocument(
      "---\nname: Team Guide\ndescription: A guide\nlicense: MIT\n---\ntext"
    );
    expect(skillMetadata(document, "guide")).toEqual({
      name: "Team Guide",
      description: "A guide",
    });
    expect(document.frontmatter.license).toBe("MIT");
  });
});
