import type { Page, SkillFileEntry, SkillSearchPage } from "./types.js";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 200;

export function pageSize(limit: number, offset: number): number {
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new Error("offset must be a non-negative integer");
  }
  if (!Number.isFinite(limit)) throw new Error("limit must be a finite number");
  return Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit)));
}

export function makePage<T>(
  results: T[],
  total: number,
  offset: number
): Page<T> {
  const next = offset + results.length;
  return {
    results,
    total,
    offset,
    ...(next < total ? { nextOffset: next } : {}),
  };
}

export function pageDetails({
  total,
  offset,
  nextOffset,
  corrected,
}: Page<unknown> & Pick<SkillSearchPage, "corrected">) {
  return {
    total,
    offset,
    ...(nextOffset !== undefined ? { next_offset: nextOffset } : {}),
    ...(corrected && { corrected }),
  };
}

export function pageHint(
  { offset, nextOffset, total }: Page<unknown>,
  flag = "offset"
) {
  return nextOffset === undefined
    ? ""
    : `\n\nShowing ${offset + 1}–${nextOffset} of ${total}. Continue with ${flag} ${nextOffset}.`;
}

function correctionNotice(corrected: Record<string, string[]> = {}): string {
  return Object.entries(corrected)
    .map(([word, others]) => {
      const list = others.map((other) => `"${other}"`).join(" or ");
      return `No skill mentions "${word}". Searched for ${list} instead.\n`;
    })
    .join("");
}

export function formatSearchPage(
  page: SkillSearchPage,
  query?: string,
  flag?: string
) {
  const skills = page.results;
  const term = query?.trim();
  let text: string;
  if (!page.total) {
    text = term
      ? `No skills matched "${term}".`
      : "No skills currently available.";
  } else if (!skills.length) {
    text = `No skills at offset ${page.offset}. Total matches: ${page.total}.`;
  } else {
    const header = term ? "Matching skills" : "Available skills";
    const lines = skills.map(
      ({ name, description, disableModelInvocation }) =>
        `- ${name}${disableModelInvocation ? " (only on request)" : ""}${description ? `: ${description}` : ""}`
    );
    text = `${header} (${skills.length}):\n${lines.join("\n")}`;
  }
  return correctionNotice(page.corrected) + text + pageHint(page, flag);
}

export function formatFileList(
  name: string,
  page: Page<SkillFileEntry>,
  flag?: string
) {
  const lines = page.results.map((entry) =>
    entry.type === "directory"
      ? `- ${entry.path}/`
      : `- ${entry.path} (${entry.bytes} bytes)`
  );
  const text = lines.length
    ? `Files in ${name} (${lines.length}):\n${lines.join("\n")}`
    : page.total
      ? `No entries at offset ${page.offset}. Total entries: ${page.total}.`
      : "No visible files or subdirectories.";
  return text + pageHint(page, flag);
}
