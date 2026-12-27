import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchCatalog } from "./catalog-watch.js";
import type { SkillSummary } from "./skill-search.js";

describe("catalog notifications", () => {
  const skill = (description: string): SkillSummary => ({
    name: "example",
    description,
    source: "root",
    title: "title",
  });
  const advance = (ms = 1000) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("compares the actual menus and coalesces changes within an interval", async () => {
    const prefix = "word ".repeat(80);
    const entry = skill(prefix + "original");
    const source = { listSkillSummaries: vi.fn(async () => [entry]) };
    const tools = vi.fn(async () => {});
    const prompts = vi.fn(async () => {});
    const stop = watchCatalog(source, 1000, { tools, prompts });
    await advance(0);
    expect(vi.getTimerCount()).toBe(1);
    entry.source = "override";
    entry.title = "new title";
    await advance();
    expect(tools).not.toHaveBeenCalled();
    expect(prompts).not.toHaveBeenCalled();

    // A change beyond the 240-character prompt excerpt is visible only in tools.
    entry.description = prefix + "new ending";
    await advance();
    expect(tools).toHaveBeenCalledOnce();
    expect(prompts).not.toHaveBeenCalled();
    entry.description = "first edit";
    await advance(100);
    entry.description = "second edit";
    await advance(900);
    expect(tools).toHaveBeenCalledTimes(2);
    expect(prompts).toHaveBeenCalledOnce();
    await advance(2000);
    expect(prompts).toHaveBeenCalledOnce();
    stop();
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("compares the shortened tool menu that a large catalog shows", async () => {
    const entries = Array.from({ length: 20 }, () => skill("word ".repeat(40)));
    const source = { listSkillSummaries: vi.fn(async () => entries) };
    const tools = vi.fn(async () => {});
    const stop = watchCatalog(source, 1000, { tools }, 1500);
    await advance(0);
    entries[0].description += "hidden ending";
    await advance();
    expect(tools).not.toHaveBeenCalled();
    entries[0].description = "Visible " + entries[0].description;
    await advance();
    expect(tools).toHaveBeenCalledOnce();
    stop();
  });

  it("handles page changes, a failed scan and a failed notification independently", async () => {
    const entries = Array.from({ length: 50 }, (_, i) => skill("desc " + i));
    const listSkillSummaries = vi.fn(async () => entries);
    const tools = vi
      .fn(async () => {})
      .mockRejectedValueOnce(new Error("busy"));
    const prompts = vi.fn(async () => {});
    const stop = watchCatalog({ listSkillSummaries }, 1000, { tools, prompts });
    await advance(0);
    listSkillSummaries.mockRejectedValueOnce(new Error("scan failed"));
    entries.unshift(skill(""));
    await advance();
    expect(console.error).toHaveBeenCalledOnce();
    expect(tools).not.toHaveBeenCalled();
    await advance();
    expect(console.error).toHaveBeenCalledTimes(2);
    expect(tools).toHaveBeenCalledOnce();
    expect(prompts).toHaveBeenCalledOnce();
    await advance();
    expect(tools).toHaveBeenCalledTimes(2);
    expect(prompts).toHaveBeenCalledOnce();
    stop();
  });

  it("keeps an empty picker stable when the first entry has invalid metadata", async () => {
    const entries: SkillSummary[] = [];
    const prompts = vi.fn(async () => {});
    const resources = vi.fn(async () => {});
    const stop = watchCatalog(
      { listSkillSummaries: async () => entries },
      1000,
      { prompts, resources }
    );
    await advance(0);
    entries.push(skill(""));
    await advance();
    expect(resources).toHaveBeenCalledOnce();
    expect(prompts).not.toHaveBeenCalled();
    stop();
  });

  it("does not overlap scans or send after closing mid-scan", async () => {
    let finish: (skills: SkillSummary[]) => void = () => {};
    const pending = new Promise<SkillSummary[]>((resolve) => {
      finish = resolve;
    });
    const listSkillSummaries = vi
      .fn(async () => pending)
      .mockResolvedValueOnce([]);
    const prompts = vi.fn(async () => {});
    const stop = watchCatalog({ listSkillSummaries }, 1000, { prompts });
    await advance(5000);
    expect(listSkillSummaries).toHaveBeenCalledTimes(2);
    stop();
    finish([skill("late")]);
    await advance(5000);
    expect(prompts).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("drops an in-flight notification failure after shutdown without scheduling another scan", async () => {
    const entries = [skill("before")];
    let fail: (error: Error) => void = () => {};
    const sending = new Promise<void>((_resolve, reject) => {
      fail = reject;
    });
    const tools = vi.fn(() => sending);
    const prompts = vi.fn(async () => {});
    const stop = watchCatalog(
      { listSkillSummaries: async () => entries },
      1000,
      { tools, prompts }
    );
    await advance(0);
    entries[0].description = "after";
    await advance();
    expect(tools).toHaveBeenCalledOnce();
    stop();
    fail(new Error("transport already closed"));
    await advance();
    expect(prompts).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("reports every edited file to clients that hold native skills", async () => {
    const native = [{ name: "example", revision: "1" }];
    const resources = vi.fn(async () => {});
    const stop = watchCatalog(
      { listSkillSummaries: async () => [skill("same")] },
      1000,
      { resources },
      undefined,
      async () => native
    );
    await advance(1000);
    expect(resources).not.toHaveBeenCalled();
    native[0].revision = "2";
    await advance(2000);
    expect(resources).toHaveBeenCalledOnce();
    stop();
  });

  it("ignores a failed pending scan after shutdown", async () => {
    const stop = watchCatalog(
      {
        listSkillSummaries: async () => {
          throw new Error("late");
        },
      },
      1000,
      { tools: vi.fn() }
    );
    stop();
    await advance();
    expect(console.error).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });
});
