import { isUtf8 } from "node:buffer";
import type {
  ReadResourceResult,
  ResourceLink,
  Server,
} from "@modelcontextprotocol/server";
import { invalidParams, menuPage } from "./mcp-catalog.js";
import {
  MAX_FILE_BYTES,
  normalizeSkillPath,
  readBytes,
  skillRoots,
} from "./skill-files.js";
import { MAX_SKILL_BYTES } from "./skill-manifest.js";
import type { SkillLoader } from "./skill-loader.js";
import { isSkillName } from "./skill-name.js";
import type { SkillFileEntry } from "./types.js";

const PREFIX = "skill://local/";
const DOCUMENT_TEMPLATE = PREFIX + "{skill_name}/SKILL.md";
const MAX_COMPLETIONS = 100;

const MIME_TYPES: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  html: "text/html",
  css: "text/css",
  csv: "text/csv",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  pdf: "application/pdf",
};

/** Undefined for an extension that does not settle the type. */
export function mimeType(relative: string): string | undefined {
  const extension = /\.([a-z]+)$/i.exec(relative)?.[1].toLowerCase() ?? "";
  return Object.hasOwn(MIME_TYPES, extension)
    ? MIME_TYPES[extension]
    : undefined;
}

export function skillUri(name: string, relative: string): string {
  const segments = [name, ...relative.split("/")];
  return PREFIX + segments.map(encodeURIComponent).join("/");
}

function resource(name: string, relative: string) {
  return {
    uri: skillUri(name, relative),
    mimeType:
      mimeType(relative) === "text/markdown" ? "text/markdown" : "text/plain",
  };
}

function visiblePath(segments: string[]) {
  return segments.every(
    (segment) => isSkillName(segment) && !segment.startsWith(".")
  );
}

// Parse the original segments before any URL implementation can normalize away
// "..". A URI is always a logical skill key plus a path, never a filesystem URL.
// The path of the skill itself is empty.
export function parseSkillUri(uri: string) {
  const invalid = invalidParams("Invalid skill resource URI");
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

type Content = ReadResourceResult["contents"][number];

/** One readable page of text, for a person or model that opens a link. */
async function readText(
  loader: SkillLoader,
  uri: string,
  name: string,
  relative: string
): Promise<Content> {
  const page = await loader.readSkillFilePage(name, relative).catch(() => {
    // Do not expose absolute directories, filesystem errors or other skill names.
    throw invalidParams(
      "Skill resource unavailable. Choose an existing UTF-8 text file from the skill."
    );
  });
  if (page.nextOffset !== undefined)
    throw invalidParams(
      "Resource exceeds 256 KiB. Use get_skill_file with max_bytes to read it in parts."
    );
  return {
    uri,
    mimeType: resource(name, relative).mimeType,
    text: page.content,
  };
}

/** Clients built on the MCP SDK drop the connection above 10 MiB per message. */
const MAX_REPLY_BYTES = 10 * 1024 * 1024 - 4096;

/** The exact bytes, because a client checks them against the skill's digests. */
async function readExact(
  loader: SkillLoader,
  uri: string,
  name: string,
  relative: string
): Promise<Content> {
  let content: Buffer;
  try {
    const { path } = await loader.getSkillLocation(name);
    ({ content } = await readBytes(
      await skillRoots(path),
      name,
      normalizeSkillPath(relative),
      MAX_SKILL_BYTES
    ));
  } catch {
    throw invalidParams(
      "Skill resource unavailable. Choose an existing file from the skill."
    );
  }
  const type = mimeType(relative);
  // JSON needs six bytes for a NUL, and text files do not have one.
  const text = isUtf8(content) && !content.includes(0);
  const body = content.toString(text ? "utf8" : "base64");
  if (Buffer.byteLength(JSON.stringify(body)) > MAX_REPLY_BYTES)
    throw invalidParams(
      "The file is too large to send in one message (10 MiB). Open it from the disk, or read text in parts with get_skill_file."
    );
  return text
    ? { uri, mimeType: type ?? "text/plain", text: body }
    : { uri, mimeType: type ?? "application/octet-stream", blob: body };
}

/** Opt-in read-only access to Markdown sources and visible supporting files. */
export function registerSkillResources(
  server: Server,
  loader: SkillLoader,
  exact = false
) {
  server.setRequestHandler("resources/list", async ({ params }) => {
    const page = await menuPage(loader, "resources", params?.cursor);
    return {
      resources: page.results.map(({ name, description }) => ({
        name,
        ...resource(name, "SKILL.md"),
        ...(description ? { description } : {}),
      })),
      ...page.continuation,
    };
  });

  server.setRequestHandler("resources/templates/list", () => ({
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
    "completion/complete",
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

  server.setRequestHandler("resources/read", async ({ params: { uri } }) => {
    const { name, relative } = parseSkillUri(uri);
    if (!relative) throw invalidParams("Choose a file in the skill");
    const read = exact ? readExact : readText;
    return { contents: [await read(loader, uri, name, relative)] };
  });
}
