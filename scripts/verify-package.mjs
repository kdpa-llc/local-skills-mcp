// Exercise the exact artifact npm produces, outside the checkout and without
// invoking installation hooks. Use npm's own executable on every platform.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: { offline: { type: "boolean" } } });
const npm = process.env.npm_execpath;
assert.ok(npm, "Run this check with npm run verify:package");
const root = fileURLToPath(new URL("../", import.meta.url));
const temp = await fs.mkdtemp(path.join(os.tmpdir(), "local-skills-package-"));

try {
  const packed = execFileSync(
    process.execPath,
    [npm, "pack", "--json", "--ignore-scripts", "--pack-destination", temp],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }
  );
  // npm 12 names each package in an object. Before, it was a list.
  const [artifact] = Object.values(JSON.parse(packed));
  assert.equal(artifact.name, "local-skills-mcp");
  assert.equal(path.basename(artifact.filename), artifact.filename);
  const archive = path.join(temp, artifact.filename);
  const installed = path.join(temp, "consumer");
  await fs.mkdir(installed);
  console.log(
    `Testing ${artifact.filename} (${artifact.entryCount} files, ${artifact.unpackedSize} unpacked bytes)`
  );
  execFileSync(
    process.execPath,
    [
      npm,
      "install",
      "--prefix",
      installed,
      "--omit=dev",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
      ...(values.offline ? ["--offline"] : []),
      archive,
    ],
    { cwd: installed, stdio: "inherit" }
  );
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL("./smoke-package.mjs", import.meta.url)),
      path.join(installed, "node_modules", artifact.name),
    ],
    { cwd: installed, stdio: "inherit" }
  );
} finally {
  await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 });
}
