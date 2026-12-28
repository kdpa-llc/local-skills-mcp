import { MAX_FILE_BYTES, openRegularFile } from "./skill-files.js";
import { isUtf8 } from "node:buffer";
import { StringDecoder } from "node:string_decoder";
import YAML from "yaml";
import type { Skill, SkillMetadata } from "./types.js";

const HEADER_CHUNK_BYTES = 4096;
const MAX_HEADER_BYTES = 64 * 1024;
const HEADER_TOO_LARGE = `SKILL.md frontmatter exceeds ${MAX_HEADER_BYTES} bytes`;
export const NOT_UTF8 =
  "SKILL.md is not valid UTF-8. Save it in that encoding.";

export interface SkillDocument {
  frontmatter: Record<string, unknown>;
  body: string;
  /** Fields whose value needs quotes. Other clients cannot read the header. */
  unquoted: string[];
  /** Whether only a person may start the skill. */
  onRequest: boolean;
}

/** Report mistakes, but do not print warnings about odd values. */
const parseYaml = (yaml: string): unknown =>
  YAML.parse(yaml, { logLevel: "error" });

/** A field with its value, including indented lines that continue it. */
const FIELD = /^([\w-]+):[ \t]+(\S.*(?:(?:\r?\n[ \t]*)*\r?\n[ \t]+\S.*)*)$/gm;

/** Quotes around a whole value. In `"a" or "b"` the first one closes earlier. */
const QUOTED = /^(["'])(?!(?:(?!\s\1).)*\S\1[\s,.;:!?)])(.*)\1$/;

/**
 * Many skills have a value that YAML only allows in quotes, such as
 * "Use when: …" or "[file] [format]". Read just those values as plain text.
 */
function parseHeader(yaml: string): { parsed: unknown; unquoted: string[] } {
  const unquoted: string[] = [];
  try {
    return { parsed: parseYaml(yaml), unquoted };
  } catch (error) {
    const quoted = yaml.replace(FIELD, (field, key: string, value: string) => {
      try {
        parseYaml(field);
        return field;
      } catch {
        unquoted.push(key);
        const lines = value.split("\n").map((line) => line.trim());
        const text = lines.filter(Boolean).join(" ").replace(QUOTED, "$2");
        return `${key}: ${JSON.stringify(text)}`;
      }
    });
    try {
      return { parsed: parseYaml(quoted), unquoted };
    } catch {
      throw error;
    }
  }
}

/**
 * Clients such as Claude Code hide a skill with this field from the model. They
 * also read "yes", "on" and "1" as true. Hide the skill for those too, because
 * running it unasked is worse than having to ask for it.
 */
const isMark = (value: unknown) =>
  /^(?:true|yes|on|1)$/i.test(String(value).trim());

/** A broken header must not put a marked skill back in an agent's list, so look
 * for the line itself. */
const hasMark = (header: string) =>
  /^[ \t]*["']?disable-model-invocation["']?[ \t]*:[ \t]*["']?(?:true|yes|on|1)\b/im.test(
    header
  );

/** Preserve the original line endings in the prompt, including fenced code. */
export function parseSkillDocument(content: string): SkillDocument {
  const opening = /^\uFEFF?---[ \t]*\r?\n/.exec(content);
  if (!opening) {
    // Text in UTF-16, as older versions of PowerShell write it, looks like this.
    if (/^\uFFFD|\0/.test(content)) throw new Error(NOT_UTF8);
    throw new Error("SKILL.md must start with YAML frontmatter (---)");
  }

  const closing = /\r?\n---[ \t]*(?:\r?\n|$)/.exec(content);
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
  const header = `\n${content.slice(opening[0].length, closing.index)}\n`;
  const { parsed, unquoted } = parseHeader(header);
  // YAML reads a header without any fields as null.
  const fields = parsed ?? {};
  if (typeof fields !== "object" || Array.isArray(fields)) {
    throw new Error("SKILL.md frontmatter must be a YAML object");
  }

  const frontmatter = fields as Record<string, unknown>;
  return {
    frontmatter,
    body: content.slice(bodyStart).trim(),
    unquoted,
    onRequest:
      isMark(frontmatter["disable-model-invocation"]) ||
      (unquoted.length > 0 && hasMark(header)),
  };
}

/** Also for a file that cannot be read as a skill. */
export function isOnRequest(content: string): boolean {
  try {
    return parseSkillDocument(content).onRequest;
  } catch {
    const [header] = content.split(/\n---[ \t]*(?:\r?\n|$)/, 1);
    return hasMark(header);
  }
}

export const textOf = (value: unknown) =>
  typeof value === "string" && value.trim() ? value : undefined;

/**
 * Claude Code requires neither field, and its own tutorial leaves out the name.
 * Use the directory name and the first line of the instructions, as it does.
 * Authoring rules live in the validator.
 */
export function skillMetadata(
  { frontmatter, body, onRequest }: SkillDocument,
  directory: string
): SkillMetadata {
  const [firstLine] = body.replace(/^(?:#+\s+)+/, "").split(/\r?\n/, 1);
  const description = textOf(frontmatter.description) ?? firstLine;
  if (!description)
    throw new Error("SKILL.md has no description and no instructions");
  return {
    name: textOf(frontmatter.name) ?? directory,
    description,
    ...(onRequest && { disableModelInvocation: true }),
  };
}

/** Claude Code fills in this variable. A shell that does not know it would run
 * `${CLAUDE_SKILL_DIR}/scripts/x.sh` as `/scripts/x.sh`. */
export const instructions = ({ content, path }: Skill): string =>
  content.replaceAll("${CLAUDE_SKILL_DIR}", () => path);

async function readBytes(filePath: string): Promise<Buffer> {
  const { handle: file, stat } = await openRegularFile(filePath);
  try {
    // For a small prompt, reuse the size we already checked. readFile() would
    // request it again. Keep Node's chunked reader for larger documents.
    const size = Number(stat.size);
    if (size > MAX_FILE_BYTES) return await file.readFile();
    const first = Buffer.allocUnsafe(size + 1);
    const { bytesRead } = await file.read(first, 0, first.length, null);
    const start = first.subarray(0, bytesRead);
    if (bytesRead === size) return start;

    // After a short read or growth, read the rest from the current position.
    return Buffer.concat([start, await file.readFile()]);
  } finally {
    await file.close();
  }
}

/** Decode all bytes at once, because a short read can split a character. */
export const readSkillText = async (filePath: string): Promise<string> =>
  (await readBytes(filePath)).toString("utf8");

/** Gives nothing for a file that is not UTF-8 and would lose characters. */
export async function readTextToCheck(
  filePath: string
): Promise<string | undefined> {
  const bytes = await readBytes(filePath);
  return isUtf8(bytes) ? bytes.toString("utf8") : undefined;
}

/** A complete first line of the instructions. */
const FIRST_LINE = /\S[^\n]*\n/;

/**
 * Read the header and the first line after it, which is enough to list a skill.
 * A line ending in "---" at a chunk boundary could be part of a longer YAML
 * line. Only accept a closing delimiter without a newline when we reach EOF.
 */
export async function readSkillPrefix(filePath: string): Promise<string> {
  const { handle: file } = await openRegularFile(filePath);
  try {
    const buffer = Buffer.allocUnsafe(HEADER_CHUNK_BYTES);
    const decoder = new StringDecoder("utf8");
    let content = "";
    let headerBytes = 0;
    /** The instructions so far, once the header is complete. */
    let body: string | undefined;
    while (true) {
      // One extra byte distinguishes a full-size header at EOF from overflow.
      const size =
        body === undefined
          ? Math.min(buffer.length, MAX_HEADER_BYTES + 1 - headerBytes)
          : buffer.length;
      const { bytesRead } = await file.read(buffer, 0, size, null);
      if (!bytesRead) return content + decoder.end();
      const chunk = decoder.write(buffer.subarray(0, bytesRead));
      if (body !== undefined) {
        // Ignore arbitrarily long blank runs without retaining them in memory.
        if (!body && !chunk.trim()) continue;
        content += chunk;
        // One more chunk is enough for a line that a chunk cuts off.
        if (body || FIRST_LINE.test(chunk)) return content;
        body = chunk;
        continue;
      }

      headerBytes += bytesRead;
      content += chunk;
      const closing = /\n---[ \t]*\r?\n/.exec(content);
      if (closing) {
        body = content.slice(closing.index + closing[0].length).trimStart();
        if (FIRST_LINE.test(body)) return content;
      } else if (headerBytes > MAX_HEADER_BYTES) {
        // Include any partial UTF-8 character so parsing sees the overflow.
        return content + decoder.end();
      }
    }
  } finally {
    await file.close();
  }
}
