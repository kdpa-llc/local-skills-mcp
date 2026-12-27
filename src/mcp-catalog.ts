import { ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import { DEFAULT_LIMIT } from "./pagination.js";
import type { SkillLoader } from "./skill-loader.js";

export const invalidParams = (message: string) =>
  new ProtocolError(ProtocolErrorCode.InvalidParams, message);

/** A cursor holds the menu it belongs to and the offset of its page. */
export function cursorOffset(menu: string, cursor?: string): number {
  if (cursor === undefined) return 0;
  const [, prefix, digits] = /^([a-z-]+):([1-9]\d*)$/.exec(cursor) ?? [];
  const offset = Number(digits);
  if (prefix !== menu || !Number.isSafeInteger(offset))
    throw invalidParams(`Invalid cursor for ${menu}`);
  return offset;
}

export function nextCursor(menu: string, nextOffset?: number) {
  return nextOffset === undefined
    ? {}
    : { nextCursor: `${menu}:${nextOffset}` };
}

/** The prompt and resource menus use the same ordered, metadata-only pages.
 * People choose prompts, while some clients let the model list resources. */
export async function menuPage(
  loader: SkillLoader,
  menu: "prompts" | "resources",
  cursor?: string
) {
  const { results, nextOffset } = await loader.searchSkillsPage(
    undefined,
    DEFAULT_LIMIT,
    cursorOffset(menu, cursor),
    "any",
    menu === "resources"
  );
  return { results, continuation: nextCursor(menu, nextOffset) };
}
