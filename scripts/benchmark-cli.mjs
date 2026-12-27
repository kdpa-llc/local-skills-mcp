// End-to-end process startup, including Node, imports and output on a pipe.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { benchmarkOptions, measure } from "./benchmark-helpers.mjs";

const builds = {
  current: fileURLToPath(new URL("../dist/bin.js", import.meta.url)),
};
const options = benchmarkOptions("cli");
if (options.compare) builds.baseline = path.resolve(options.compare);

const root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-cli-"));
const env = {
  HOME: root,
  USERPROFILE: root,
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
};
function operations(entry) {
  const run = (...flags) =>
    execFileSync(process.execPath, [entry, ...flags], {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 15000,
      windowsHide: true,
    });
  return {
    version: () => run("--version"),
    help: () => run("--help"),
    check: () =>
      run(
        "--no-default-dirs",
        "--no-builtins",
        "--dir",
        root,
        "--check",
        "--json"
      ),
  };
}

try {
  const folder = path.join(root, "fixture");
  await fs.mkdir(folder);
  await fs.writeFile(
    path.join(folder, "SKILL.md"),
    [
      "---",
      "name: fixture",
      "description: Use when verifying local command startup with a single skill.",
      "---",
      "Example instructions.",
    ].join("\n")
  );
  const timing = await measure(
    builds,
    operations,
    (operation, output) => {
      if (operation === "version")
        assert.match(output.trim(), /^\d+\.\d+\.\d+/);
      else if (operation === "help")
        assert.match(output, /Usage: local-skills-mcp/);
      else {
        const report = JSON.parse(output);
        assert.equal(report.valid, true);
        assert.deepEqual(
          report.skills.map((item) => item.name),
          ["fixture"]
        );
      }
    },
    options
  );
  console.log(JSON.stringify({ node: process.version, ...timing }, null, 2));
} finally {
  await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
}
