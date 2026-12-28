import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parseSkillDocument,
  readSkillMetadata,
  readSkillText,
  requireMetadata,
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
      `---\nname: guide\ndescription: ${description}\n---\n${"x".repeat(1024 * 1024)}`
    );
    const handle = await fs.open(file, "r");
    const reads = vi.spyOn(handle, "read");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await readSkillMetadata(file)).toEqual({ name, description });
    expect(reads).toHaveBeenCalledOnce();
    expect(reads.mock.calls[0][0]).toHaveLength(4096);
    expect(fullReads).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
  });

  it("validates a large prompt without reading beyond its first body text", async () => {
    const header = `---\nname: guide\ndescription: ${description}\n---\n`;
    // A non-whitespace character starting in the last byte of a chunk.
    const blankLines = "\n".repeat(12287 - Buffer.byteLength(header));
    const content = header + blankLines + "🌍" + "x".repeat(1024 * 1024);
    await fs.writeFile(file, content);
    const handle = await fs.open(file, "r");
    const reads = vi.spyOn(handle, "read");
    const fullReads = vi.spyOn(handle, "readFile");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    expect(await validateSkillFile(file)).toEqual(
      validateSkillContent(content)
    );
    expect(reads).toHaveBeenCalledTimes(4);
    expect(fullReads).not.toHaveBeenCalled();
    expect(handle.fd).toBe(-1);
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
    expect(await readSkillMetadata(file)).toEqual({ name, description });
    expect(await validateSkillFile(file)).toEqual(validateSkillContent(full));
    await fs.appendFile(file, "\n");
    await expect(readSkillMetadata(file)).rejects.toThrow(/exceeds 65536/);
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
    await expect(readSkillMetadata(file)).rejects.toThrow(/unique/);
  });

  it("bounds metadata work on malformed or excessively long headers", async () => {
    const prefix = `---\nname: guide\ndescription: ${"a".repeat(65536)}`;
    await fs.writeFile(file, prefix);
    await expect(readSkillMetadata(file)).rejects.toThrow(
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
    "name: []\ndescription: text",
    'name: "  "\ndescription: text',
    "name: guide\ndescription: 100",
    "name: guide\ndescription: {}",
  ])("rejects non-text and blank metadata in %s", async (fields) => {
    const content = `---\n${fields}\n---\nBody`;
    await fs.writeFile(file, content);
    await expect(loader.loadSkill(name)).rejects.toThrow(/non-empty string/);
    expect(validateSkillContent(content).valid).toBe(false);
    expect(await loader.searchSkills("guide")).toEqual([
      { name, description: "", source: root },
    ]);
  });

  it("keeps loading separate from stricter authoring rules", () => {
    const document = parseSkillDocument(
      "---\nname: Team Guide\ndescription: A guide\nlicense: MIT\n---\ntext"
    );
    expect(requireMetadata(document)).toEqual({
      name: "Team Guide",
      description: "A guide",
    });
    expect(document.frontmatter.license).toBe("MIT");
  });
});
