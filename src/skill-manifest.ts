import { createHash } from "node:crypto";
import { isUtf8 } from "node:buffer";
import { setTimeout } from "node:timers/promises";
import {
  type SkillCatalogError,
  skillEntry,
} from "@modelcontextprotocol/server/ext/skills";
import { mapConcurrent } from "./skill-discovery.js";
import { parseSkillDocument } from "./skill-document.js";
import { SkillProblem, walkFiles } from "./skill-files.js";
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

/**
 * A client compares this header with its own reading of the same bytes. The
 * official client only reads a part of YAML, so let its reader decide.
 */
async function readHeader(content: Buffer): Promise<HashedFile["header"]> {
  if (!isUtf8(content)) return { problem: "SKILL.md is not valid UTF-8" };
  const text = content.toString("utf8");
  const [error] = validateSkillContent(text).errors;
  if (error) return { problem: error };
  const { frontmatter } = parseSkillDocument(text);
  // One refused entry can make a strict client drop the whole list.
  const [problem] = optionalFieldProblems(frontmatter);
  if (problem) return { problem };
  try {
    const files = { "SKILL.md": content };
    return await skillEntry(String(frontmatter.name), files);
  } catch (error) {
    return { problem: (error as SkillCatalogError).problems[0].message };
  }
}

/** Give an update of a skill, such as a git pull, a moment to finish. */
const RETRY_DELAYS_MS = [100, 400];

/** Lists the files of a skill with their digests. Hashes a file only once. */
export class ManifestReader {
  /** The files of each skill directory, from the last time it was read. */
  private hashed = new Map<string, Map<string, HashedFile>>();

  /**
   * @param name - The name that the skill is offered under
   * @throws {Error} With a reason that names no path outside the skill, if a
   *   client would refuse the skill
   */
  async read(name: string, dir: string): Promise<SkillManifest> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.build(name, dir);
      } catch (error) {
        if (error instanceof SkillProblem) throw error;
        if (attempt < RETRY_DELAYS_MS.length) {
          await setTimeout(RETRY_DELAYS_MS[attempt]);
          continue;
        }
        const { code, message } = error as NodeJS.ErrnoException;
        throw new Error(code ? `its files cannot be read (${code})` : message, {
          cause: error,
        });
      }
    }
  }

  private async build(name: string, dir: string): Promise<SkillManifest> {
    const found = await walkFiles(dir, name, MAX_FILES, MAX_SKILL_BYTES);
    if (found.reduce((sum, { bytes }) => sum + bytes, 0) > MAX_SKILL_BYTES)
      throw new SkillProblem("its files are larger than 16 MiB together");

    const known = this.hashed.get(dir);
    const hashed = new Map<string, HashedFile>();
    let header: HashedFile["header"];
    const files = await mapConcurrent(
      found,
      async ({ path, revision, read }) => {
        let file = known?.get(path);
        if (file?.revision !== revision) {
          const { content, revision: current } = await read();
          file = {
            revision: current,
            digest: `sha256:${createHash("sha256").update(content).digest("hex")}`,
            size: content.length,
            ...(path === "SKILL.md" && { header: await readHeader(content) }),
          };
        }
        hashed.set(path, file);
        header ??= file.header;
        return { path, digest: file.digest, size: file.size };
      }
    );
    this.hashed.set(dir, hashed);
    // A disk that ignores case also finds a file named "skill.md".
    if (!header) throw new SkillProblem("its main file must be named SKILL.md");
    if ("problem" in header) throw new SkillProblem(header.problem);
    const { frontmatter } = header;
    if (frontmatter.name !== name)
      throw new SkillProblem(
        `another skill already has the name "${frontmatter.name}", in its header or as its folder`
      );
    return { frontmatter, files };
  }
}
