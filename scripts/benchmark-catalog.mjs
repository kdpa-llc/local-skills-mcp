// Local-only benchmark. Use the same Node version and filesystem for comparisons.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { benchmarkOptions, measure } from "./benchmark-helpers.mjs";
import { SkillLoader } from "../dist/skill-loader.js";

const count = 500;
const bodyKiB = 64;
const batchSize = 32;
const builds = { current: SkillLoader };
const options = benchmarkOptions("catalog");
const extra = options["long-descriptions"]
  ? " Check project context, review the requested changes and collect examples.".repeat(
      12
    )
  : "";
if (options.compare) {
  const baseline = await import(pathToFileURL(path.resolve(options.compare)));
  builds.baseline = baseline.SkillLoader;
}

const names = Array.from(
  { length: count },
  (_, i) => `skill-${String(i).padStart(4, "0")}`
);
const reports = names.filter((_, i) => i % 10 === 0);
const body = "x".repeat(bodyKiB * 1024);
const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-catalog-"));

function operations(Loader) {
  const loader = new Loader([root]);
  return {
    discover: () => loader.discoverSkills(),
    firstTen: () => new Loader([root]).searchSkills(undefined, 10),
    firstKeyword: () => new Loader([root]).searchSkills("reports", 50),
    repeatedKeyword: () => loader.searchSkills("reports", 50),
    repeatedMiss: () => loader.searchSkills("absent-keyword", 50),
    coldLoadOne: async () =>
      (await new Loader([root]).loadSkill("skill-0001")).content,
    loadOne: async () => (await loader.loadSkill("skill-0001")).content,
    coldLocateBatch: () => {
      const fresh = new Loader([root]);
      return Promise.all(
        names.slice(0, batchSize).map((name) => fresh.getSkillLocation(name))
      );
    },
  };
}

const expected = {
  discover: names,
  firstTen: names.slice(0, 10),
  firstKeyword: reports,
  repeatedKeyword: reports,
  repeatedMiss: [],
  coldLoadOne: body,
  loadOne: body,
  coldLocateBatch: names
    .slice(0, batchSize)
    .map((name) => ({ path: path.join(root, name), source: root })),
};

function verify(operation, result) {
  // A faster result only counts if it selects the right skills in the right order.
  if (
    ["firstTen", "firstKeyword", "repeatedKeyword", "repeatedMiss"].includes(
      operation
    )
  ) {
    assert.ok(
      result.every(
        (item) =>
          item.source === root &&
          item.description.startsWith("Use when preparing ")
      ),
      operation
    );
    result = result.map((item) => item.name);
  }
  assert.deepEqual(result, expected[operation], operation);
}

try {
  for (const [i, name] of names.entries()) {
    const dir = path.join(root, name);
    await fs.mkdir(dir);
    await fs.writeFile(
      path.join(dir, "SKILL.md"),
      `---\nname: ${name}\ndescription: Use when preparing ${i % 10 === 0 ? "reports" : "notes"} for project ${i}.${extra}\n---\n${body}`
    );
  }
  const timing = await measure(builds, operations, verify, options);
  console.log(
    JSON.stringify(
      {
        node: process.version,
        count,
        bodyKiB,
        batchSize,
        longDescriptions: !!extra,
        ...timing,
      },
      null,
      2
    )
  );
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
}
