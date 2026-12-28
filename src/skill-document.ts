import { MAX_FILE_BYTES, openRegularFile } from "./skill-files.js";
import { StringDecoder } from "node:string_decoder";
import YAML from "yaml";
import type { SkillMetadata } from "./types.js";

const HEADER_CHUNK_BYTES = 4096;
const MAX_HEADER_BYTES = 64 * 1024;
const HEADER_TOO_LARGE = `SKILL.md frontmatter exceeds ${MAX_HEADER_BYTES} bytes`;

export interface SkillDocument {
  frontmatter: Record<string, unknown>;
  body: string;
}

/** Preserve the original line endings in the prompt, including fenced code. */
export function parseSkillDocument(content: string): SkillDocument {
  const opening = /^\uFEFF?---\r?\n/.exec(content);
  if (!opening) {
    throw new Error("SKILL.md must start with YAML frontmatter (---)");
  }

  const closing = /\r?\n---(?:\r?\n|$)/.exec(content);
  if (!closing) {
    if (Buffer.byteLength(content) > MAX_HEADER_BYTES)
      throw new Error(HEADER_TOO_LARGE);
    throw new Error("SKILL.md frontmatter must end with --- delimiter");
  }
  const bodyStart = closing.index + closing[0].length;
  if (Buffer.byteLength(content.slice(0, bodyStart)) > MAX_HEADER_BYTES) {
    throw new Error(HEADER_TOO_LARGE);
  }

  // An empty line stands in for the first "---", so that errors name the line
  // of the file.
  const parsed: unknown = YAML.parse(
    "\n" + content.slice(opening[0].length, closing.index)
  );
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("SKILL.md frontmatter must be a YAML object");
  }

  return {
    frontmatter: parsed as Record<string, unknown>,
    body: content.slice(bodyStart).trim(),
  };
}

/**
 * Clients such as Claude Code hide a skill with this field from the model. They
 * also read "yes", "on" and "1" as true. Hide the skill for those too, because
 * running it unasked is worse than having to ask for it.
 */
function onlyOnRequest(frontmatter: SkillDocument["frontmatter"]): boolean {
  return /^(?:true|yes|on|1)$/i.test(
    String(frontmatter["disable-model-invocation"]).trim()
  );
}

/** A broken header must not put a marked skill back in an agent's list, so look
 * for the line itself when the metadata cannot be read. */
export function hasOnRequestLine(content: string): boolean {
  const [header] = content.split(/\n---(?:\r?\n|$)/, 1);
  return /^["']?disable-model-invocation["']?[ \t]*:[ \t]*["']?(?:true|yes|on|1)\b/im.test(
    header
  );
}

/** Loading accepts display titles and extra fields. Authoring rules live in the validator. */
export function requireMetadata({ frontmatter }: SkillDocument): SkillMetadata {
  const { name, description } = frontmatter;
  if (typeof name !== "string" || !name.trim()) {
    throw new Error(
      'SKILL.md frontmatter must include "name" field with a non-empty string'
    );
  }
  if (typeof description !== "string" || !description.trim()) {
    throw new Error(
      'SKILL.md frontmatter must include "description" field with a non-empty string'
    );
  }
  return {
    name,
    description,
    ...(onlyOnRequest(frontmatter) && { disableModelInvocation: true }),
  };
}

export async function readSkillText(filePath: string): Promise<string> {
  const { handle: file, stat } = await openRegularFile(filePath);
  try {
    // For a small prompt, reuse the size we already checked. readFile() would
    // request it again. Keep Node's chunked reader for larger documents.
    const size = Number(stat.size);
    if (size > MAX_FILE_BYTES) return await file.readFile("utf8");
    const first = Buffer.allocUnsafe(size + 1);
    const { bytesRead } = await file.read(first, 0, first.length, null);
    if (bytesRead === size) return first.toString("utf8", 0, bytesRead);

    // A short read or growth can split a code point. Read the remainder from
    // the current position and decode the combined bytes exactly once.
    const tail = await file.readFile();
    return Buffer.concat([first.subarray(0, bytesRead), tail]).toString("utf8");
  } finally {
    await file.close();
  }
}

/**
 * Read just enough for metadata or authoring checks. A line ending in "---"
 * at a chunk boundary could be part of a longer YAML line. Only accept a
 * closing delimiter without a newline when we reach EOF.
 */
export async function readSkillPrefix(
  filePath: string,
  mode: "metadata" | "validation"
): Promise<string> {
  const { handle: file } = await openRegularFile(filePath);
  try {
    const buffer = Buffer.allocUnsafe(HEADER_CHUNK_BYTES);
    const decoder = new StringDecoder("utf8");
    let content = "";
    let headerBytes = 0;
    let awaitingBody = false;
    while (true) {
      // One extra byte distinguishes a full-size header at EOF from overflow.
      const size = awaitingBody
        ? buffer.length
        : Math.min(buffer.length, MAX_HEADER_BYTES + 1 - headerBytes);
      const { bytesRead } = await file.read(buffer, 0, size, null);
      if (!bytesRead) return content + decoder.end();
      const chunk = decoder.write(buffer.subarray(0, bytesRead));
      if (awaitingBody) {
        // Ignore arbitrarily long blank runs without retaining them in memory.
        if (chunk.trim()) return content + chunk;
        continue;
      }

      headerBytes += bytesRead;
      content += chunk;
      const closing = /\n---\r?\n/.exec(content);
      if (closing) {
        if (
          mode === "metadata" ||
          content.slice(closing.index + closing[0].length).trim()
        )
          return content;
        awaitingBody = true;
      } else if (headerBytes > MAX_HEADER_BYTES) {
        // Include any partial UTF-8 character so parsing sees the overflow.
        return content + decoder.end();
      }
    }
  } finally {
    await file.close();
  }
}

export async function readSkillMetadata(
  filePath: string
): Promise<SkillMetadata> {
  return requireMetadata(
    parseSkillDocument(await readSkillPrefix(filePath, "metadata"))
  );
}
