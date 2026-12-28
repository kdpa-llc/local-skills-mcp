import { createHash } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isSkillName } from "./skill-name.js";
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

async function skillRoots(dir: string) {
  const root = await fs.realpath(dir);
  // A file-level stow can link SKILL.md and each of its siblings separately.
  const source = path.dirname(await fs.realpath(path.join(root, "SKILL.md")));
  return { root, source };
}

type Roots = Awaited<ReturnType<typeof skillRoots>>;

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

/** List one directory only. Never follow an unchecked entry to obtain its size. */
export async function listFiles(
  dir: string,
  name: string,
  relative: string,
  limit: number,
  offset: number
): Promise<Page<SkillFileEntry>> {
  const size = pageSize(limit, offset);
  const roots = await skillRoots(dir);
  const target =
    relative === "." ? roots.root : await resolveInside(roots, relative, name);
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
    .sort((a, b) => a.name.localeCompare(b.name));

  // Directory entries already distinguish ordinary files from directories.
  // Only links need resolution before pagination to calculate an accurate total.
  type Entry = SkillFileEntry | { path: string; regularFile: string };
  const files = await mapConcurrent(
    visible,
    async (entry): Promise<Entry | undefined> => {
      const child = path.posix.join(relative, entry.name);
      try {
        normalizeSkillPath(child);
        if (entry.isDirectory()) return { path: child, type: "directory" };
        if (entry.isFile())
          return { path: child, regularFile: path.join(target, entry.name) };
        const resolved = await resolveInside(roots, child, name);
        const stat = await fs.lstat(resolved);
        if (stat.isDirectory()) return { path: child, type: "directory" };
        if (stat.isFile())
          return { path: child, type: "file", bytes: stat.size };
      } catch {
        // Skip unaddressable paths and broken or out-of-scope links.
      }
    }
  );
  const results = files.filter((file) => file !== undefined);
  const page = await mapConcurrent(
    results.slice(offset, offset + size),
    async (entry): Promise<SkillFileEntry> => {
      if (!("regularFile" in entry)) return entry;
      // Do not follow an entry replaced with a link after readdir.
      const stat = await fs.lstat(entry.regularFile).catch(() => undefined);
      if (!stat?.isFile()) {
        throw new Error(
          `File "${entry.path}" changed or became inaccessible during listing. Retry the request.`
        );
      }
      return { path: entry.path, type: "file", bytes: stat.size };
    }
  );
  return makePage(page, results.length, offset);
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

  const roots = await skillRoots(dir);
  const target = await resolveInside(roots, relative, name);
  const { handle, stat } = await openRegularFile(target, true).catch(
    (error) => {
      throw new Error(
        `"${relative}" in skill "${name}" is not a regular file`,
        { cause: error }
      );
    }
  );
  try {
    const totalBytes = Number(stat.size);
    if (!options && totalBytes > MAX_FILE_BYTES) {
      throw new Error(
        `File "${relative}" exceeds maximum size of ${MAX_FILE_BYTES} bytes (${stat.size} bytes). Use max_bytes, --max-bytes or readSkillFilePage() to read it in parts.`
      );
    }
    const revision = fileRevision(stat);
    const version = createHash("sha256")
      .update(revision)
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

    // Recheck the resolved path and descriptor before reading. A swapped link
    // or directory must not silently redirect the operation after resolution.
    const current = await fs.lstat(await resolveInside(roots, relative, name), {
      bigint: true,
    });
    if (current.dev !== stat.dev || current.ino !== stat.ino) {
      throw new Error(
        `File "${relative}" changed while opening. Retry the request.`
      );
    }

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
    if (
      read !== length ||
      fileRevision(await handle.stat({ bigint: true })) !== revision
    ) {
      throw new Error(
        `File "${relative}" changed while reading. Retry the request.`
      );
    }
    const { content, bytes } = decodePage(
      buffer.subarray(0, read),
      relative,
      offset,
      more
    );
    return {
      path: relative,
      content,
      bytes,
      offset,
      totalBytes,
      version,
      ...(more ? { nextOffset: offset + bytes } : {}),
    };
  } finally {
    await handle.close();
  }
}
