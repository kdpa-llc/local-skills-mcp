import { createHash } from "node:crypto";
import { type BigIntStats, constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { compareNames, isSkillName } from "./skill-name.js";
import { fileRevision, mapConcurrent } from "./skill-discovery.js";
import { makePage, pageSize } from "./pagination.js";
import type {
  Page,
  SkillFileEntry,
  SkillFilePage,
  SkillFileReadOptions,
} from "./types.js";

export const MAX_FILE_BYTES = 256 * 1024;
export const MIN_PAGE_BYTES = 4;

/** O_NONBLOCK avoids stalling a worker thread on a FIFO before fstat. */
export async function openRegularFile(filePath: string, resolved = false) {
  const flags =
    constants.O_RDONLY |
    (constants.O_NONBLOCK ?? 0) |
    (resolved ? (constants.O_NOFOLLOW ?? 0) : 0);
  const handle = await fs.open(filePath, flags);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile()) throw new Error("Expected a regular file");
    return { handle, stat };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

function isWithin(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(".." + path.sep) &&
    !path.isAbsolute(rel)
  );
}

export function normalizeSkillPath(input: string): string {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("relative_path is required and must be a non-empty string");
  }
  const relative = input.trim().replace(/\\/g, "/");
  const normalized = path.posix.normalize(relative).replace(/\/$/, "");
  if (
    /\p{Cc}/u.test(relative) ||
    relative.startsWith("/") ||
    /^[A-Za-z]:/.test(normalized) ||
    (process.platform === "win32" && relative.includes(":"))
  ) {
    throw new Error(
      `Invalid relative_path "${input}". Path must be relative to the skill directory.`
    );
  }
  if (relative.split("/").includes("..")) {
    throw new Error(
      `Invalid relative_path "${input}". Path traversal is not allowed.`
    );
  }
  return normalized;
}

export async function skillRoots(dir: string) {
  const root = await fs.realpath(dir);
  // A file-level stow can link SKILL.md and each of its siblings separately.
  const source = path.dirname(await fs.realpath(path.join(root, "SKILL.md")));
  return { root, source };
}

type Roots = Awaited<ReturnType<typeof skillRoots>>;

/** The roots for one request. Another program can remove the skill meanwhile. */
function currentRoots(dir: string, name: string): Promise<Roots> {
  return skillRoots(dir).catch((error) => {
    throw new Error(
      `Skill "${name}" changed or cannot be read. Retry the request.`,
      { cause: error }
    );
  });
}

async function resolveInside(roots: Roots, relative: string, name: string) {
  const candidate = path.resolve(roots.root, relative);
  if (!isWithin(roots.root, candidate)) {
    throw new Error(
      `Invalid relative_path "${relative}". Path must stay inside skill "${name}".`
    );
  }
  let target: string;
  try {
    target = await fs.realpath(candidate);
  } catch (error) {
    throw new Error(`File "${relative}" not found in skill "${name}"`, {
      cause: error,
    });
  }
  if (!isWithin(roots.root, target) && !isWithin(roots.source, target)) {
    throw new Error(
      `Access denied: "${relative}" resolves outside skill "${name}"`
    );
  }
  return target;
}

/** A problem with the skill itself, which trying again cannot solve. */
export class SkillProblem extends Error {}

interface FolderEntry {
  path: string;
  /** Resolved location, checked to stay inside the skill. */
  target: string;
  type: SkillFileEntry["type"];
}

/**
 * Read the visible, addressable entries of one resolved directory. `checked`
 * also counts the links that turned out to be unusable.
 */
async function readFolder(
  roots: Roots,
  relative: string,
  target: string,
  name: string
): Promise<{ entries: FolderEntry[]; checked: number }> {
  const entries = await fs
    .readdir(target, { withFileTypes: true })
    .catch((error) => {
      throw new Error(
        `"${relative}" in skill "${name}" is not a readable directory`,
        { cause: error }
      );
    });
  const visible = entries
    .filter(
      (entry) =>
        !entry.name.startsWith(".") &&
        isSkillName(entry.name) &&
        (entry.isFile() || entry.isDirectory() || entry.isSymbolicLink())
    )
    .sort((a, b) => compareNames(a.name, b.name));

  // Directory entries already distinguish ordinary files from directories.
  // Only links need resolution.
  const usable = await mapConcurrent(
    visible,
    async (entry): Promise<FolderEntry | undefined> => {
      const child = path.posix.join(relative, entry.name);
      const direct = path.join(target, entry.name);
      try {
        normalizeSkillPath(child);
        if (entry.isDirectory())
          return { path: child, target: direct, type: "directory" };
        if (entry.isFile())
          return { path: child, target: direct, type: "file" };
        const resolved = await resolveInside(roots, child, name);
        const stat = await fs.lstat(resolved);
        if (stat.isDirectory())
          return { path: child, target: resolved, type: "directory" };
        if (stat.isFile())
          return { path: child, target: resolved, type: "file" };
      } catch {
        // Skip unaddressable paths and broken or out-of-scope links.
      }
    }
  );
  return {
    entries: usable.filter((entry) => entry !== undefined),
    checked: visible.length,
  };
}

/** Do not follow an entry replaced with a link after the folder was read. */
async function statEntry({ path: relative, target }: FolderEntry) {
  const stat = await fs.lstat(target, { bigint: true }).catch(() => undefined);
  if (!stat?.isFile())
    throw new Error(
      `File "${relative}" changed or became inaccessible during listing. Retry the request.`
    );
  return stat;
}

/** List one directory only. Never follow an unchecked entry to obtain its size. */
export async function listFiles(
  dir: string,
  name: string,
  relative: string,
  limit: number,
  offset: number
): Promise<Page<SkillFileEntry>> {
  const size = pageSize(limit, offset);
  const roots = await currentRoots(dir, name);
  const target =
    relative === "." ? roots.root : await resolveInside(roots, relative, name);
  const { entries } = await readFolder(roots, relative, target, name);
  const page = await mapConcurrent(
    entries.slice(offset, offset + size),
    async (entry): Promise<SkillFileEntry> => {
      if (entry.type === "directory")
        return { path: entry.path, type: "directory" };
      const { size: bytes } = await statEntry(entry);
      return { path: entry.path, type: "file", bytes: Number(bytes) };
    }
  );
  return makePage(page, entries.length, offset);
}

/** A file found by {@link walkFiles}, with a checked way to read its bytes. */
export interface WalkedFile {
  path: string;
  bytes: number;
  revision: string;
  read: () => Promise<{ content: Buffer; revision: string }>;
}

/**
 * Every visible file of a skill, including those in its folders.
 *
 * @throws {SkillProblem} If there are too many
 */
export async function walkFiles(
  dir: string,
  name: string,
  maxFiles: number,
  maxBytes: number
): Promise<WalkedFile[]> {
  const roots = await skillRoots(dir);
  const files: FolderEntry[] = [];
  const folders = [
    { path: ".", target: roots.root, above: new Set([roots.root]) },
  ];
  let total = 0;
  // The loop also visits the folders that it adds.
  for (const { path: relative, target, above } of folders) {
    const folder = await readFolder(roots, relative, target, name);
    total += folder.checked;
    for (const entry of folder.entries) {
      if (entry.type === "file") files.push(entry);
      // A link to a folder above it would never end.
      else if (!above.has(entry.target))
        folders.push({ ...entry, above: new Set(above).add(entry.target) });
    }
    // Folders and links are not files, but following them takes time as well.
    if (files.length > maxFiles || total > 2 * maxFiles)
      throw new SkillProblem(
        `it has more than ${maxFiles} files, or too many folders and links`
      );
  }
  return mapConcurrent(files, async (entry) => {
    const stat = await statEntry(entry);
    return {
      path: entry.path,
      bytes: Number(stat.size),
      revision: fileRevision(stat),
      read: () => readBytes(roots, name, entry.path, maxBytes),
    };
  });
}

const changed = (relative: string, when: string) =>
  new Error(`File "${relative}" changed while ${when}. Retry the request.`);

/**
 * Give `use` an open file whose path stays inside the skill. Fail when
 * something replaced or changed the file while it was opened or read.
 */
async function withFile<T>(
  roots: Roots,
  name: string,
  relative: string,
  use: (handle: fs.FileHandle, stat: BigIntStats) => Promise<T>
): Promise<T> {
  const target = await resolveInside(roots, relative, name);
  const { handle, stat } = await openRegularFile(target, true).catch(
    (error: NodeJS.ErrnoException) => {
      const denied = error.code === "EACCES" || error.code === "EPERM";
      throw new Error(
        `"${relative}" in skill "${name}" ${denied ? `cannot be read (${error.code})` : "is not a regular file"}`,
        { cause: error }
      );
    }
  );
  try {
    // Recheck the resolved path and descriptor before reading. A swapped link
    // or directory must not silently redirect the operation after resolution.
    const current = await fs.lstat(await resolveInside(roots, relative, name), {
      bigint: true,
    });
    if (current.dev !== stat.dev || current.ino !== stat.ino)
      throw changed(relative, "opening");
    const result = await use(handle, stat);
    if (
      fileRevision(await handle.stat({ bigint: true })) !== fileRevision(stat)
    )
      throw changed(relative, "reading");
    return result;
  } finally {
    await handle.close();
  }
}

/** Read the exact bytes of a file, whatever its format. */
export async function readBytes(
  roots: Roots,
  name: string,
  relative: string,
  maxBytes: number
): Promise<{ content: Buffer; revision: string }> {
  return withFile(roots, name, relative, async (handle, stat) => {
    if (stat.size > maxBytes)
      throw new Error(`File "${relative}" is larger than ${maxBytes} bytes`);
    const content = Buffer.allocUnsafe(Number(stat.size));
    let read = 0;
    while (read < content.length) {
      const { bytesRead } = await handle.read(content, read);
      if (!bytesRead) throw changed(relative, "reading");
      read += bytesRead;
    }
    return { content, revision: fileRevision(stat) };
  });
}

/** A streamed decode holds an incomplete trailing character for the next page.
 * Count bytes before dropping the initial BOM, including a literal BOM at any
 * later position. The final page always flushes the decoder to detect bad EOF.
 */
function decodePage(
  buffer: Buffer,
  relative: string,
  offset: number,
  more: boolean
) {
  if (buffer.includes(0))
    throw new Error(
      `File "${relative}" appears to be binary; only UTF-8 text files are supported`
    );
  if (offset && (buffer[0] & 0xc0) === 0x80)
    throw new Error("offset must start on a UTF-8 character boundary");
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
    const text = decoder.decode(buffer, { stream: more });
    return {
      bytes: more ? Buffer.byteLength(text) : buffer.length,
      content: offset === 0 && text.startsWith("\uFEFF") ? text.slice(1) : text,
    };
  } catch (error) {
    throw new Error(`File "${relative}" is not valid UTF-8 text`, {
      cause: error,
    });
  }
}

export async function readFileInsideSkill(
  dir: string,
  name: string,
  relative: string,
  options?: SkillFileReadOptions
): Promise<SkillFilePage> {
  const { offset = 0, maxBytes = MAX_FILE_BYTES } = options ?? {};
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new Error("offset must be a non-negative integer");
  if (
    !Number.isSafeInteger(maxBytes) ||
    maxBytes < MIN_PAGE_BYTES ||
    maxBytes > MAX_FILE_BYTES
  )
    throw new Error(
      `max_bytes must be an integer from ${MIN_PAGE_BYTES} to ${MAX_FILE_BYTES}`
    );

  const roots = await currentRoots(dir, name);
  const { buffer, more, totalBytes, version } = await withFile(
    roots,
    name,
    relative,
    async (handle, stat) => {
      const totalBytes = Number(stat.size);
      if (!options && totalBytes > MAX_FILE_BYTES) {
        throw new Error(
          `File "${relative}" exceeds maximum size of ${MAX_FILE_BYTES} bytes (${stat.size} bytes). Use max_bytes, --max-bytes or readSkillFilePage() to read it in parts.`
        );
      }
      const version = createHash("sha256")
        .update(fileRevision(stat))
        .digest("hex")
        .slice(0, 24);
      if (options?.version !== undefined && options.version !== version)
        throw new Error(
          `File "${relative}" changed. Restart from offset 0 without version.`
        );
      if (!Number.isSafeInteger(totalBytes) || offset > totalBytes)
        throw new Error(
          `File size or offset is out of range (${stat.size} bytes)`
        );

      // Seek directly to the requested byte. At EOF allow one guard byte for growth.
      const length = Math.min(maxBytes, totalBytes - offset);
      const more = offset + length < totalBytes;
      const buffer = Buffer.allocUnsafe(length + (more ? 0 : 1));
      let read = 0;
      while (read < buffer.length) {
        const { bytesRead } = await handle.read(
          buffer,
          read,
          buffer.length - read,
          offset + read
        );
        if (!bytesRead) break;
        read += bytesRead;
      }
      if (read !== length) throw changed(relative, "reading");
      return { buffer: buffer.subarray(0, read), more, totalBytes, version };
    }
  );
  const { content, bytes } = decodePage(buffer, relative, offset, more);
  return {
    path: relative,
    content,
    bytes,
    offset,
    totalBytes,
    version,
    ...(more ? { nextOffset: offset + bytes } : {}),
  };
}
