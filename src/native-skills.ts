import type { Server } from "@modelcontextprotocol/server";
import {
  DIRECTORY_MIME_TYPE,
  GetSkillRequestParamsSchema,
  ListSkillsRequestParamsSchema,
  ReadResourceDirectoryRequestParamsSchema,
  type Skill,
  SKILLS_EXTENSION_ID,
} from "@modelcontextprotocol/core/ext/skills";
import { cursorOffset, invalidParams, nextCursor } from "./mcp-catalog.js";
import { DEFAULT_LIMIT, makePage, MAX_LIMIT } from "./pagination.js";
import { mapConcurrent } from "./skill-discovery.js";
import type { SkillLoader } from "./skill-loader.js";
import { ManifestReader, type SkillManifest } from "./skill-manifest.js";
import { mimeType, parseSkillUri, skillUri } from "./skill-resources.js";

/** Declares the MCP Skills extension, including folder listings. */
export const NATIVE_SKILLS = { [SKILLS_EXTENSION_ID]: { directoryRead: true } };

/** Files can change at any time, and they belong to this user. */
const UNCACHED = { ttlMs: 0, cacheScope: "private" as const };

function entry(name: string, { frontmatter, files }: SkillManifest): Skill {
  return {
    uri: skillUri(name, "SKILL.md"),
    frontmatter,
    resources: files.map(({ path, digest, size }) => ({
      uri: skillUri(name, path),
      digest,
      size,
    })),
  };
}

/**
 * Offer skills through the MCP Skills extension, so a client can treat them as
 * its own. It decides who may start a skill, so list the marked ones as well.
 */
export function registerNativeSkills(server: Server, loader: SkillLoader) {
  const manifests = new ManifestReader();
  const reported = new Map<string, string>();

  /** The other tools still offer a skill that breaks the format rules. */
  function leaveOut(name: string, error: unknown) {
    const reason = (error as Error).message;
    if (reported.get(name) === reason) return;
    reported.set(name, reason);
    console.error(
      `[MCP] "${name}" is not offered as a native skill: ${reason}`
    );
  }

  server.setRequestHandler(
    "skills/list",
    { params: ListSkillsRequestParamsSchema },
    async ({ cursor }) => {
      const offset = cursorOffset("skill-list", cursor);
      const all = await loader.listSkillLocations();
      const { results, nextOffset } = makePage(
        all.slice(offset, offset + DEFAULT_LIMIT),
        all.length,
        offset
      );
      const skills = await mapConcurrent(results, async ({ name, path }) => {
        try {
          return entry(name, await manifests.read(name, path));
        } catch (error) {
          leaveOut(name, error);
        }
      });
      return {
        skills: skills.filter((skill) => skill !== undefined),
        ...nextCursor("skill-list", nextOffset),
        ...UNCACHED,
      };
    }
  );

  server.setRequestHandler(
    "skills/get",
    { params: GetSkillRequestParamsSchema },
    async ({ uri }) => {
      const { name, relative } = parseSkillUri(uri);
      const location =
        relative === "SKILL.md"
          ? await loader.getSkillLocation(name).catch(() => undefined)
          : undefined;
      if (!location) throw invalidParams(`No skill is served at ${uri}`);
      const manifest = await manifests
        .read(name, location.path)
        .catch((error) => {
          throw invalidParams(
            `"${name}" is not offered as a native skill: ${(error as Error).message}`
          );
        });
      return { skill: entry(name, manifest), ...UNCACHED };
    }
  );

  server.setRequestHandler(
    "resources/directory/read",
    { params: ReadResourceDirectoryRequestParamsSchema },
    async ({ uri, cursor }) => {
      const { name, relative } = parseSkillUri(uri);
      const offset = cursorOffset("files", cursor);
      const { results, nextOffset } = await loader
        .listSkillFiles(name, relative || ".", MAX_LIMIT, offset)
        .catch(() => {
          throw invalidParams(`No directory is served at ${uri}`);
        });
      return {
        resources: results.map((file) => {
          const type =
            file.type === "directory"
              ? DIRECTORY_MIME_TYPE
              : mimeType(file.path);
          return {
            uri: skillUri(name, file.path),
            name: file.path.slice(file.path.lastIndexOf("/") + 1),
            ...(type && { mimeType: type }),
            ...(file.type === "file" && { size: file.bytes }),
          };
        }),
        ...nextCursor("files", nextOffset),
        ...UNCACHED,
      };
    }
  );
}
