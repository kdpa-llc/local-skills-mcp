import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { DEFAULT_LIMIT } from "./pagination.js";
import type { SkillLoader } from "./skill-loader.js";

/** The prompt and resource menus use the same ordered, metadata-only pages.
 * People choose prompts, while some clients let the model list resources. */
export async function menuPage(
  loader: SkillLoader,
  kind: "prompt" | "resource",
  cursor?: string
) {
  const prefix = kind === "prompt" ? "skills" : "resources";
  let offset = 0;
  if (cursor !== undefined) {
    const match = /^(skills|resources):([1-9]\d*)$/.exec(cursor);
    if (match?.[1] !== prefix || !Number.isSafeInteger(Number(match[2])))
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Invalid ${kind} cursor`
      );
    offset = Number(match[2]);
  }
  const { results, nextOffset } = await loader.searchSkillsPage(
    undefined,
    DEFAULT_LIMIT,
    offset,
    "any",
    kind === "resource"
  );
  return {
    results,
    continuation:
      nextOffset === undefined ? {} : { nextCursor: `${prefix}:${nextOffset}` },
  };
}
