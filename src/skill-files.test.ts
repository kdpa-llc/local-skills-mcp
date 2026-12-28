import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeSkillPath, readBytes, skillRoots } from "./skill-files.js";
import { SkillLoader } from "./skill-loader.js";

describe("skill file browsing", () => {
  let root: string;
  let dir: string;
  let note: string;
  let loader: SkillLoader;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-files-"));
    dir = path.join(root, "docs");
    note = path.join(dir, "templates", "note.md");
    await fs.mkdir(path.dirname(note), { recursive: true });
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      "---\nname: docs\ndescription: Guide\n---\nContent"
    );
    await fs.writeFile(note, "café");
    loader = new SkillLoader([root]);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("paginates visible entries in one directory without opening file contents", async () => {
    await fs.writeFile(path.join(dir, "a.txt"), "");
    await fs.writeFile(path.join(dir, ".ignored"), "private");
    await fs.mkdir(path.join(dir, ".hidden"));
    const open = vi.spyOn(fs, "open");
    expect(await loader.listSkillFiles("docs", ".", 1)).toEqual({
      results: [{ path: "a.txt", type: "file", bytes: 0 }],
      total: 3,
      offset: 0,
      nextOffset: 1,
    });
    expect(
      (await loader.listSkillFiles("docs", undefined, 1, 2)).results
    ).toEqual([{ type: "directory", path: "templates" }]);
    expect(
      (await loader.listSkillFiles("docs", "./templates/")).results
    ).toEqual([{ type: "file", path: "templates/note.md", bytes: 5 }]);
    expect(open).not.toHaveBeenCalled();

    expect(await loader.readSkillFile("docs", "templates\\note.md")).toEqual({
      path: "templates/note.md",
      content: "café",
      bytes: 5,
    });
    expect((await loader.readSkillFile("docs", "a.txt")).content).toBe("");
    await fs.unlink(note);
    expect((await loader.listSkillFiles("docs", "templates")).total).toBe(0);
  });

  it("treats alternate data stream syntax according to the host filesystem", () => {
    const name = "notes/file.txt:stream";
    if (process.platform === "win32")
      expect(() => normalizeSkillPath(name)).toThrow("Invalid relative_path");
    else expect(normalizeSkillPath(name)).toBe(name);
  });

  it("only requests sizes for ordinary files on the selected page", async () => {
    const folder = path.dirname(note);
    for (let i = 0; i < 20; i++) {
      await fs.writeFile(path.join(folder, `example-${i}.txt`), "hello");
    }
    const lstat = vi.spyOn(fs, "lstat");
    const page = await loader.listSkillFiles("docs", "templates", 3, 4);
    expect(page).toMatchObject({ total: 21, nextOffset: 7 });
    expect(
      page.results.map((item) => item.type === "file" && item.bytes)
    ).toEqual([5, 5, 5]);
    expect(lstat).toHaveBeenCalledTimes(3);
    expect(
      lstat.mock.calls.map(([file]) => path.basename(String(file))).sort()
    ).toEqual(
      page.results.map((item) => path.posix.basename(item.path)).sort()
    );
  });

  it("fails safely if a listed file vanishes before its size can be checked", async () => {
    vi.spyOn(fs, "lstat").mockRejectedValueOnce(new Error("gone"));
    await expect(loader.listSkillFiles("docs", "templates")).rejects.toThrow(
      /changed or became inaccessible/
    );
  });

  it.each([
    "",
    "..",
    "templates/../",
    "..\\docs",
    "/tmp",
    "C:folder",
    "./C:/folder",
    "child\nsecond-line",
    "\\\\host\\share",
    "a\0b",
  ])("rejects %j for both tools", async (input) => {
    await expect(loader.listSkillFiles("docs", input)).rejects.toThrow(
      /relative_path/
    );
    await expect(loader.readSkillFile("docs", input)).rejects.toThrow(
      /relative_path/
    );
  });

  it.skipIf(process.platform === "win32")(
    "only lists names that can round-trip through a single text entry",
    async () => {
      for (const name of [
        " leading",
        "trailing ",
        "line\nbreak",
        "windows\\separator",
        "C:drive",
      ]) {
        await fs.writeFile(path.join(dir, name), "ignored");
      }
      const listed = await loader.listSkillFiles("docs");
      expect(listed.results.map((entry) => entry.path)).toEqual([
        "SKILL.md",
        "templates",
      ]);
      expect(listed.total).toBe(2);
    }
  );

  it("returns useful errors for non-directories and absent paths", async () => {
    await expect(loader.listSkillFiles("docs", "SKILL.md")).rejects.toThrow(
      /not a readable directory/
    );
    await expect(loader.listSkillFiles("docs", "missing")).rejects.toThrow(
      /not found/
    );
    await expect(loader.listSkillFiles("missing")).rejects.toThrow(/not found/);
  });

  it.skipIf(process.platform === "win32")(
    "omits broken, self and escaping links but accepts internal links",
    async () => {
      const outside = path.join(root, "outside");
      await fs.mkdir(outside);
      await fs.writeFile(path.join(outside, "private.md"), "unlisted");
      await fs.symlink(outside, path.join(dir, "escape"));
      await fs.symlink(
        path.join(outside, "private.md"),
        path.join(dir, "outside.md")
      );
      await fs.symlink(path.join(outside, "missing"), path.join(dir, "broken"));
      await fs.symlink(dir, path.join(dir, "self"));
      await fs.symlink(note, path.join(dir, "inside.md"));
      await fs.symlink(path.dirname(note), path.join(dir, "internal"));

      const { results } = await loader.listSkillFiles("docs");
      expect(results.map((entry) => entry.path)).toEqual([
        "inside.md",
        "internal",
        "SKILL.md",
        "templates",
      ]);
      expect(
        (await loader.listSkillFiles("docs", "internal")).results[0].path
      ).toBe("internal/note.md");
      expect((await loader.readSkillFile("docs", "inside.md")).content).toBe(
        "café"
      );
      await expect(loader.listSkillFiles("docs", "escape")).rejects.toThrow(
        "Access denied"
      );
      await expect(
        loader.readSkillFile("docs", "escape/private.md")
      ).rejects.toThrow("Access denied");
    }
  );

  it.skipIf(process.platform === "win32")(
    "skips special files without waiting for a FIFO writer",
    async () => {
      execFileSync("mkfifo", [path.join(dir, "pipe")]);
      await fs.symlink(path.join(dir, "pipe"), path.join(dir, "pipe-link"));
      expect((await loader.listSkillFiles("docs")).total).toBe(2);
      await expect(loader.readSkillFile("docs", "pipe")).rejects.toThrow(
        /regular file/
      );
    }
  );

  it("says that it may not read a file and hides the path of a lost skill", async () => {
    const denied = Object.assign(new Error(root), { code: "EACCES" });
    vi.spyOn(fs, "open").mockRejectedValueOnce(denied);
    await expect(
      loader.readSkillFile("docs", "templates/note.md")
    ).rejects.toThrow(
      new Error('"templates/note.md" in skill "docs" cannot be read (EACCES)')
    );
    vi.spyOn(fs, "realpath").mockRejectedValue(new Error(root));
    const lost = new Error(
      'Skill "docs" changed or cannot be read. Retry the request.'
    );
    await expect(loader.listSkillFiles("docs")).rejects.toThrow(lost);
    await expect(loader.readSkillFile("docs", "a.md")).rejects.toThrow(lost);
  });

  it("reads the exact 256 KiB limit without truncation", async () => {
    const text = "a".repeat(256 * 1024);
    await fs.writeFile(note, text);
    expect(
      (await loader.readSkillFile("docs", "templates/note.md")).content
    ).toBe(text);
  });

  it("reconstructs UTF-8 across all byte boundaries and strips only the initial BOM", async () => {
    const text = "🌐é漢\uFEFFa\u0301🌍\r\nbåç☕️\uFEFFend";
    const raw = "\uFEFF" + text;
    await fs.writeFile(note, raw);
    for (let maxBytes = 4; maxBytes < 12; maxBytes++) {
      let offset = 0;
      let version: string | undefined;
      let combined = "";
      while (offset < Buffer.byteLength(raw)) {
        const page = await loader.readSkillFilePage(
          "docs",
          "templates\\note.md",
          {
            offset,
            maxBytes,
            version,
          }
        );
        expect(page.path).toBe("templates/note.md");
        expect(page.totalBytes).toBe(Buffer.byteLength(raw));
        expect(page.bytes).toBeGreaterThan(0);
        expect(page.bytes).toBeLessThanOrEqual(maxBytes);
        expect(page.offset).toBe(offset);
        if (version) expect(page.version).toBe(version);
        version = page.version;
        combined += page.content;
        offset += page.bytes;
        expect(page.nextOffset).toBe(
          offset < page.totalBytes ? offset : undefined
        );
      }
      expect(combined).toBe(text);
    }
  });

  it("seeks directly into a large file and only allocates a page", async () => {
    const offset = 512 * 1024;
    await fs.writeFile(note, "x".repeat(offset) + "🌐more content");
    await expect(
      loader.readSkillFile("docs", "templates/note.md")
    ).rejects.toThrow("max_bytes");
    const handle = await fs.open(note, "r");
    const read = vi.spyOn(handle, "read");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    const page = await loader.readSkillFilePage("docs", "templates/note.md", {
      offset,
      maxBytes: 4,
    });
    expect(page).toMatchObject({
      content: "🌐",
      bytes: 4,
      offset,
      nextOffset: offset + 4,
    });
    expect(read).toHaveBeenCalledOnce();
    expect(read.mock.calls[0][0]).toHaveLength(4);
    expect(read.mock.calls[0].slice(1)).toEqual([0, 4, offset]);
    expect(handle.fd).toBe(-1);
  });

  it("reads an empty page at EOF and rejects invalid offsets and budgets", async () => {
    const page = (offset: number, maxBytes?: number) =>
      loader.readSkillFilePage("docs", "templates/note.md", {
        offset,
        maxBytes,
      });
    expect(await page(5)).toMatchObject({
      content: "",
      bytes: 0,
      totalBytes: 5,
      offset: 5,
    });
    await expect(page(6)).rejects.toThrow(/out of range/);
    await expect(page(4)).rejects.toThrow(/character boundary/);
    for (const invalid of [-1, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1])
      await expect(page(invalid)).rejects.toThrow("non-negative integer");
    for (const invalid of [0, 3, 5.5, NaN, 262145])
      await expect(page(0, invalid)).rejects.toThrow("max_bytes");
    await fs.writeFile(note, "");
    expect(
      await loader.readSkillFilePage("docs", "templates/note.md")
    ).toMatchObject({
      content: "",
      bytes: 0,
      totalBytes: 0,
      offset: 0,
    });
  });

  it("rejects NUL and invalid UTF-8 in the requested page, including incomplete EOF", async () => {
    for (const bytes of [
      [0],
      [0xc0, 0xaf],
      [0xf0, 0x9f, 0x8c],
      [0x61, 0x62, 0x63, 0xff, 0x64],
    ]) {
      await fs.writeFile(note, Buffer.from([65, 66, 67, 68, ...bytes]));
      const first = await loader.readSkillFilePage(
        "docs",
        "templates/note.md",
        { maxBytes: 4 }
      );
      expect(first.content).toBe("ABCD");
      await expect(
        loader.readSkillFilePage("docs", "templates/note.md", {
          offset: first.nextOffset,
          version: first.version,
          maxBytes: 4,
        })
      ).rejects.toThrow(/binary|UTF-8/);
    }
  });

  it("detects in-place edits, truncation and same-size atomic replacements between pages", async () => {
    const page = () =>
      loader.readSkillFilePage("docs", "templates/note.md", { maxBytes: 4 });
    const resume = (version: string) =>
      loader.readSkillFilePage("docs", "templates/note.md", {
        offset: 3,
        version,
      });
    const first = await page();
    expect(first.nextOffset).toBe(3);
    await fs.writeFile(note, "hello");
    await fs.utimes(note, new Date(0), new Date(0));
    await expect(resume(first.version)).rejects.toThrow(
      "Restart from offset 0"
    );
    const second = await page();
    await fs.writeFile(note + ".tmp", "there");
    await fs.utimes(note + ".tmp", new Date(0), new Date(0));
    await fs.rename(note + ".tmp", note);
    await expect(resume(second.version)).rejects.toThrow("changed");
    const third = await page();
    await fs.truncate(note, 0);
    await expect(resume(third.version)).rejects.toThrow("changed");
  });

  it("rejects a revision change during a partial read and closes the handle", async () => {
    const handle = await fs.open(note, "r");
    const original = handle.stat.bind(handle);
    vi.spyOn(handle, "stat").mockImplementationOnce(async () => {
      const stat = await original({ bigint: true });
      await fs.appendFile(note, "tail");
      return stat;
    });
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    await expect(
      loader.readSkillFilePage("docs", "templates/note.md", { maxBytes: 4 })
    ).rejects.toThrow("changed while reading");
    expect(handle.fd).toBe(-1);
  });

  it("rejects a different descriptor before reading any bytes", async () => {
    const wrong = await fs.open(path.join(dir, "SKILL.md"), "r");
    const read = vi.spyOn(wrong, "read");
    vi.spyOn(fs, "open").mockResolvedValueOnce(wrong);
    await expect(
      loader.readSkillFile("docs", "templates/note.md")
    ).rejects.toThrow("changed while opening");
    expect(read).not.toHaveBeenCalled();
    expect(wrong.fd).toBe(-1);
  });

  it("bounds work and rejects a file that grows after the size check", async () => {
    const handle = await fs.open(note, "r");
    const original = handle.stat.bind(handle);
    vi.spyOn(handle, "stat").mockImplementationOnce(async () => {
      const stat = await original({ bigint: true });
      await fs.appendFile(note, "extra data");
      return stat;
    });
    const read = vi.spyOn(handle, "read");
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    await expect(
      loader.readSkillFile("docs", "templates/note.md")
    ).rejects.toThrow("changed while reading");
    expect(read.mock.calls[0][0]).toHaveLength(6);
    expect(handle.fd).toBe(-1);
  });

  it("reads exact bytes, but never a file that is too large or shrinks", async () => {
    const file = path.join(dir, "exact.bin");
    await fs.writeFile(file, Buffer.from([0xef, 0xbb, 0xbf, 0, 0xff]));
    const roots = await skillRoots(dir);
    const read = (max: number) => readBytes(roots, "docs", "exact.bin", max);
    expect([...(await read(5)).content]).toEqual([0xef, 0xbb, 0xbf, 0, 0xff]);
    await expect(read(4)).rejects.toThrow("larger than 4 bytes");

    const handle = await fs.open(file);
    vi.spyOn(handle, "read").mockImplementationOnce(async () => {
      await fs.truncate(file, 0);
      return { bytesRead: 0, buffer: Buffer.alloc(0) };
    });
    vi.spyOn(fs, "open").mockResolvedValueOnce(handle);
    await expect(read(5)).rejects.toThrow("changed while reading");
  });
});
