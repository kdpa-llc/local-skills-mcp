import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { mapConcurrent } from "./skill-discovery.js";
import { parseSkillDocument } from "./skill-document.js";
import { walkFiles } from "./skill-files.js";
import {
  optionalFieldProblems,
  validateSkillContent,
} from "./skill-validator.js";

/** Every client must accept a skill up to these limits. */
const MAX_FILES = 512;
export const MAX_SKILL_BYTES = 16 * 1024 * 1024;

export interface SkillFrontmatter {
  name: string;
  description: string;
  [field: string]: unknown;
}

export interface SkillManifest {
  frontmatter: SkillFrontmatter;
  files: { path: string; digest: string; size: number }[];
}

interface HashedFile {
  revision: string;
  digest: string;
  size: number;
  /** For SKILL.md, its header or the reason why a client would refuse it. */
  header?: { frontmatter: SkillFrontmatter } | { problem: string };
}

/** A client compares this header with its own reading of the same bytes. */
function readHeader(content: Buffer): HashedFile["header"] {
  if (!isUtf8(content)) return { problem: "SKILL.md is not valid UTF-8" };
  const text = content.toString("utf8");
  const [error] = validateSkillContent(text).errors;
  if (error) return { problem: error };
  const { frontmatter } = parseSkillDocument(text);
  // One refused entry can make a strict client drop the whole list.
  const [problem] = optionalFieldProblems(frontmatter);
  if (problem) return { problem };
  try {
    const sent: unknown = JSON.parse(JSON.stringify(frontmatter));
    if (isDeepStrictEqual(sent, frontmatter))
      return { frontmatter: sent as SkillFrontmatter };
  } catch {
    // A YAML anchor can make a value contain itself.
  }
  return { problem: "its frontmatter has a value that JSON cannot represent" };
}

/** Lists the files of a skill with their digests. Hashes a file only once. */
export class ManifestReader {
  private hashed = new Map<string, HashedFile>();

  /**
   * @throws {Error} With a reason that names no path outside the skill, if a
   *   client would refuse the skill
   */
  async read(name: string, dir: string): Promise<SkillManifest> {
    try {
      return await this.build(name, dir);
    } catch (error) {
      const { code, message } = error as NodeJS.ErrnoException;
      throw new Error(code ? `its files cannot be read (${code})` : message, {
        cause: error,
      });
    }
  }

  private async build(name: string, dir: string): Promise<SkillManifest> {
    const found = await walkFiles(dir, name, MAX_FILES, MAX_SKILL_BYTES);
    if (found.reduce((sum, { bytes }) => sum + bytes, 0) > MAX_SKILL_BYTES)
      throw new Error("its files are larger than 16 MiB together");

    let header: HashedFile["header"];
    const files = await mapConcurrent(
      found,
      async ({ path, revision, read }) => {
        // Two skills can link to the same file, so keep them apart.
        const key = `${dir}\0${path}`;
        let file = this.hashed.get(key);
        if (file?.revision !== revision) {
          const { content, revision: current } = await read();
          file = {
            revision: current,
            digest: `sha256:${createHash("sha256").update(content).digest("hex")}`,
            size: content.length,
            ...(path === "SKILL.md" && { header: readHeader(content) }),
          };
          this.hashed.set(key, file);
        }
        header ??= file.header;
        return { path, digest: file.digest, size: file.size };
      }
    );
    // A disk that ignores case also finds a file named "skill.md".
    if (!header) throw new Error("its main file must be named SKILL.md");
    if ("problem" in header) throw new Error(header.problem);
    const { frontmatter } = header;
    if (frontmatter.name !== name)
      throw new Error(
        `its name "${frontmatter.name}" differs from its directory`
      );
    return { frontmatter, files };
  }
}
