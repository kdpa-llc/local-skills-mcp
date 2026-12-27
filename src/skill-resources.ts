import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CompleteRequestSchema,
  ErrorCode,
  ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema,
  McpError,
  ReadResourceRequestSchema,
  type ResourceLink,
} from "@modelcontextprotocol/sdk/types.js";
import { menuPage } from "./mcp-catalog.js";
import { MAX_FILE_BYTES } from "./skill-files.js";
import type { SkillLoader } from "./skill-loader.js";
import { isSkillName } from "./skill-name.js";
import type { SkillFileEntry } from "./types.js";

const PREFIX = "skill://local/";
const DOCUMENT_TEMPLATE = PREFIX + "{skill_name}/SKILL.md";
const MAX_COMPLETIONS = 100;

function resource(name: string, relative: string) {
  const segments = [name, ...relative.split("/")];
  return {
    uri: PREFIX + segments.map(encodeURIComponent).join("/"),
    mimeType: /\.(md|markdown)$/i.test(relative)
      ? "text/markdown"
      : "text/plain",
  };
}

function visiblePath(segments: string[]) {
  return (
    segments.length > 0 &&
    segments.every(
      (segment) => isSkillName(segment) && !segment.startsWith(".")
    )
  );
}

// Parse the original segments before any URL implementation can normalize away
// "..". A URI is always a logical skill key plus a path, never a filesystem URL.
function parseResource(uri: string) {
  const invalid = new McpError(
    ErrorCode.InvalidParams,
    "Invalid skill resource URI"
  );
  if (!uri.startsWith(PREFIX) || /[?#]/.test(uri)) throw invalid;
  let segments: string[];
  try {
    segments = uri.slice(PREFIX.length).split("/").map(decodeURIComponent);
  } catch {
    throw invalid;
  }
  const [name, ...parts] = segments;
  if (!isSkillName(name) || !visiblePath(parts)) throw invalid;
  return { name, relative: parts.join("/") };
}

/** Add links only for addressable files small enough for one resource read. */
export function resourceLinks(
  name: string,
  entries: SkillFileEntry[]
): ResourceLink[] {
  const links: ResourceLink[] = [];
  for (const entry of entries) {
    if (
      entry.type === "file" &&
      entry.bytes <= MAX_FILE_BYTES &&
      visiblePath(entry.path.split("/"))
    ) {
      links.push({
        type: "resource_link",
        name: entry.path,
        size: entry.bytes,
        ...resource(name, entry.path),
      });
    }
  }
  return links;
}

/** Opt-in read-only access to Markdown sources and visible supporting files. */
export function registerSkillResources(server: Server, loader: SkillLoader) {
  server.setRequestHandler(ListResourcesRequestSchema, async ({ params }) => {
    const page = await menuPage(loader, "resource", params?.cursor);
    return {
      resources: page.results.map(({ name, description }) => ({
        name,
        ...resource(name, "SKILL.md"),
        ...(description ? { description } : {}),
      })),
      ...page.continuation,
    };
  });

  server.setRequestHandler(ListResourceTemplatesRequestSchema, () => ({
    resourceTemplates: [
      {
        name: "Skill document",
        uriTemplate: DOCUMENT_TEMPLATE,
        mimeType: "text/markdown",
        description:
          "Raw Markdown including YAML frontmatter. Use the exact skill directory name.",
      },
    ],
  }));

  // Completion values are unescaped keys. The client expands the URI template.
  // Discovery checks for a manifest without opening it or reading metadata.
  server.setRequestHandler(
    CompleteRequestSchema,
    async ({ params: { ref, argument } }) => {
      if (
        ref.type !== "ref/resource" ||
        ref.uri !== DOCUMENT_TEMPLATE ||
        argument.name !== "skill_name"
      )
        return { completion: { values: [] } };

      const names = await loader.discoverSkills(argument.value);
      return {
        completion: {
          values: names.slice(0, MAX_COMPLETIONS),
          total: names.length,
          hasMore: names.length > MAX_COMPLETIONS,
        },
      };
    }
  );

  server.setRequestHandler(
    ReadResourceRequestSchema,
    async ({ params: { uri } }) => {
      const { name, relative } = parseResource(uri);
      const page = await loader.readSkillFilePage(name, relative).catch(() => {
        // Do not expose absolute directories, filesystem errors or other skill names.
        throw new McpError(
          ErrorCode.InvalidParams,
          "Skill resource unavailable. Choose an existing UTF-8 text file from the skill."
        );
      });
      if (page.nextOffset !== undefined)
        throw new McpError(
          ErrorCode.InvalidParams,
          "Resource exceeds 256 KiB. Use get_skill_file with max_bytes to read it in parts."
        );
      return {
        contents: [
          {
            uri,
            mimeType: resource(name, relative).mimeType,
            text: page.content,
          },
        ],
      };
    }
  );
}
