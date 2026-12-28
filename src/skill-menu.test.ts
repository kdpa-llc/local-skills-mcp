import { describe, expect, it } from "vitest";
import {
  DEFAULT_MENU_CHARS,
  menuDescription,
  menuSize,
  skillMenu,
} from "./skill-menu.js";

function catalog(count: number, description: string) {
  return Array.from({ length: count }, (_, i) => ({
    name: `skill-${String(i).padStart(4, "0")}`,
    title: "",
    description,
    source: "",
  }));
}

describe("skill menu", () => {
  it("keeps full descriptions while they fit", () => {
    expect(skillMenu(catalog(2, "Writes notes."), 1000)).toBe(
      "Available skills:\n- skill-0000: Writes notes.\n- skill-0001: Writes notes."
    );
  });

  it("uses the available space evenly and keeps every skill", () => {
    const skills = catalog(150, "word ".repeat(100).trim());
    skills[0].description = "Short.";
    const menu = skillMenu(skills, DEFAULT_MENU_CHARS);
    const [header, ...lines] = menu.split("\n");
    expect(header).toBe("Available skills, with shortened descriptions:");
    expect(lines).toHaveLength(150);
    expect(lines[0]).toBe("- skill-0000: Short.");
    expect(menu.length).toBeLessThanOrEqual(DEFAULT_MENU_CHARS);
    // One more character per skill would not fit.
    expect(menu.length).toBeGreaterThan(DEFAULT_MENU_CHARS - 151);
    expect(new Set(lines.slice(1).map((line) => line.length)).size).toBe(1);
  });

  it("stays below the length at which Claude Code cuts a description", () => {
    const menu = skillMenu(catalog(600, "x".repeat(1024)), DEFAULT_MENU_CHARS);
    expect(menu.length).toBeLessThan(16_384 - 200);
  });

  it("falls back to names, then says how many skills are missing", () => {
    const names = skillMenu(catalog(50, "x".repeat(200)), 1000);
    expect(names.split("\n")).toHaveLength(51);
    expect(names).toMatch(
      /^Available skills, by name only:\n- skill-0000\n[^]*- skill-0049$/
    );
    const partial = skillMenu(catalog(500, "x".repeat(200)), 1000);
    expect(partial).toMatch(
      /^First 71 of 500 skills, by name only\. Use search_skills to find the others\.\n- skill-0000\n[^]*- skill-0070$/
    );
  });

  it.each([1000, 1007, 1500, 4000, 16_000])(
    "never exceeds %i characters, heading included",
    (limit) => {
      for (const count of [1, 9, 40, 90, 120, 600])
        for (const length of [0, 5, 60, 1024]) {
          const menu = skillMenu(catalog(count, "x".repeat(length)), limit);
          expect(menu.length).toBeLessThanOrEqual(limit);
          expect(menu).toContain("- skill-0000");
        }
    }
  );

  it.each([1000, 4096, 16_000])(
    "counts the advice above the list towards %i characters",
    (limit) => {
      const description = menuDescription(catalog(2000, ""), limit);
      expect(description).toMatch(/^Load the full .* search_skills .*\n\n/);
      expect(description.length).toBeLessThanOrEqual(limit);
      // No room for one more name.
      expect(description.length).toBeGreaterThan(limit - 14);
    }
  );

  it("rejects a size that leaves no room for a menu", () => {
    expect(menuSize()).toBe(DEFAULT_MENU_CHARS);
    expect(menuSize(1000)).toBe(1000);
    for (const value of [999, 1000.5, NaN, Infinity])
      expect(() => menuSize(value)).toThrow("--menu-chars");
  });
});
