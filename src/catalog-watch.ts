import { DEFAULT_LIMIT } from "./pagination.js";
import type { SkillLoader } from "./skill-loader.js";
import { DEFAULT_MENU_CHARS, menuDescription } from "./skill-menu.js";
import {
  offeredToAgents,
  searchResult,
  type SkillSummary,
} from "./skill-search.js";

export const DEFAULT_WATCH_INTERVAL_MS = 5000;

/** Avoid both a tight loop and Node's fallback to 1 ms on timer overflow. */
export function watchInterval(ms = DEFAULT_WATCH_INTERVAL_MS) {
  if (!Number.isSafeInteger(ms) || ms < 250 || ms > 2147483647)
    throw new Error(
      "--watch-interval must be an integer from 250 to 2147483647 milliseconds"
    );
  return ms;
}

interface MenuNotifications {
  tools?: () => Promise<void>;
  prompts?: () => Promise<void>;
  resources?: () => Promise<void>;
}

// A malformed entry can shift valid prompts to the next page. Compare each
// visible page rather than the backing files or the unabridged descriptions.
function visiblePages(skills: SkillSummary[], includeMalformed: boolean) {
  const pages = [];
  // Even an empty catalog has a first page with zero visible prompts.
  for (
    let start = 0;
    start < Math.max(1, skills.length);
    start += DEFAULT_LIMIT
  ) {
    pages.push(
      skills
        .slice(start, start + DEFAULT_LIMIT)
        .filter((skill) => includeMalformed || skill.description)
        .map((skill) => [skill.name, searchResult(skill).description])
    );
  }
  return JSON.stringify(pages);
}

/** Use the loader's snapshot and metadata cache, including for symlink targets
 * and configured roots which do not exist yet. Never run overlapping scans. */
export function watchCatalog(
  loader: Pick<SkillLoader, "listSkillSummaries">,
  interval: number,
  notify: MenuNotifications,
  menuChars = DEFAULT_MENU_CHARS,
  nativeSkills?: () => Promise<unknown>
): () => void {
  const previous: Partial<Record<keyof MenuNotifications, string>> = {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;

  async function update(menu: keyof MenuNotifications, snapshot: string) {
    if (stopped) return;
    if (previous[menu] !== undefined && previous[menu] !== snapshot) {
      try {
        await notify[menu]?.();
      } catch (error) {
        // Keep the previous snapshot so a failed send is retried independently.
        if (!stopped) console.error(`[MCP] Failed to refresh ${menu}`, error);
        return;
      }
    }
    previous[menu] = snapshot;
  }

  async function poll() {
    try {
      // Started together, both use the same scan. A client refuses a native
      // skill that differs from its listing, so report every changed SKILL.md.
      const [skills, native] = await Promise.all([
        loader.listSkillSummaries(),
        nativeSkills?.(),
      ]);
      if (notify.tools)
        await update("tools", menuDescription(skills, menuChars));
      if (notify.prompts) await update("prompts", visiblePages(skills, false));
      if (notify.resources)
        await update(
          "resources",
          native
            ? JSON.stringify(native)
            : visiblePages(skills.filter(offeredToAgents), true)
        );
    } catch (error) {
      if (!stopped) console.error("[MCP] Catalog refresh failed", error);
    } finally {
      if (!stopped)
        timer = setTimeout(() => {
          void poll();
        }, interval).unref();
    }
  }

  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
