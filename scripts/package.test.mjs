import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyzeCommits } from "@semantic-release/commit-analyzer";
import { generateNotes } from "@semantic-release/release-notes-generator";
import { getFileInfo } from "prettier";

const generator = fileURLToPath(
  new URL("./generate-server-json.js", import.meta.url)
);
const readPackage = (name) =>
  JSON.parse(fs.readFileSync(new URL("../" + name, import.meta.url), "utf8"));

function packageFixture(t, filename) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "skills-manifest-"));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  );
  const script = path.join(root, "scripts", filename);
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(new URL(filename, import.meta.url), script);
  return { root, script, source: path.join(root, "package.json") };
}

test("the manifest and lockfile use the package's executable, identity and release version", () => {
  const pkg = readPackage("package.json");
  const lock = readPackage("package-lock.json").packages[""];
  assert.equal(lock.name, pkg.name);
  assert.equal(lock.version, pkg.version);
  assert.deepEqual(lock.bin, pkg.bin);
  assert.equal(typeof pkg.bin[pkg.name], "string");
  const json = execFileSync(process.execPath, [generator, "--stdout"], {
    encoding: "utf8",
  });
  const manifest = JSON.parse(json);
  assert.equal(manifest.name, pkg.mcpName);
  assert.equal(manifest.version, pkg.version);
  assert.equal(manifest.description, pkg.description);
  assert.deepEqual(manifest.packages, [
    {
      registryType: "npm",
      identifier: pkg.name,
      version: pkg.version,
      transport: { type: "stdio" },
    },
  ]);
});

test("the MCP Registry accepts the package's name and description", () => {
  const pkg = readPackage("package.json");
  // The Publish workflow may only use names under the repository's owner.
  const owner = pkg.repository.url.match(/github\.com\/([^/]+)\//)[1];
  assert.ok(pkg.mcpName.startsWith(`io.github.${owner}/`), pkg.mcpName);
  assert.ok(pkg.description.length <= 100, "The registry's limit is 100");
});

test("manifest previews leave existing files intact and release writes use the prepared version", (t) => {
  const { root, script, source } = packageFixture(t, "generate-server-json.js");
  const output = path.join(root, "server.json");
  const metadata = {
    ...readPackage("package.json"),
    version: "1.2.3-beta.4",
    mcpName: "io.github.example/skills",
  };
  fs.writeFileSync(source, JSON.stringify(metadata));
  fs.writeFileSync(output, "prior");
  const run = (...flags) =>
    execFileSync(process.execPath, [script, ...flags], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      cwd: path.dirname(script),
    });
  const preview = run("--stdout");
  assert.equal(JSON.parse(preview).version, metadata.version);
  assert.equal(JSON.parse(preview).name, metadata.mcpName);
  assert.equal(fs.readFileSync(output, "utf8"), "prior");
  run();
  assert.equal(fs.readFileSync(output, "utf8"), preview);
  assert.throws(() => run("--unknown"), /Usage/);
  fs.writeFileSync(source, JSON.stringify({ ...metadata, mcpName: " " }));
  assert.throws(() => run(), /Missing mcpName/);
  assert.equal(fs.readFileSync(output, "utf8"), preview);
});

test("the release commit passes the formatting check", async () => {
  // Nothing formats the notes that semantic-release adds to this file.
  const { ignored } = await getFileInfo("CHANGELOG.md", {
    ignorePath: fileURLToPath(new URL("../.prettierignore", import.meta.url)),
  });
  assert.ok(ignored);
});

test("a release follows from the commits, and its notes leave out internal work", async () => {
  const { plugins } = readPackage(".releaserc.json");
  const options = (name) => plugins.find(([plugin]) => plugin === name)[1];
  const context = (...messages) => ({
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    commits: messages.map((message, i) => ({ message, hash: String(i) })),
    logger: { log() {} },
    options: { repositoryUrl: "https://github.com/example/skills" },
    lastRelease: { gitTag: "v1.0.0", version: "1.0.0" },
    nextRelease: { gitTag: "v1.1.0", version: "1.1.0" },
  });
  for (const [message, type] of [
    ["feat: find skills", "minor"],
    ["fix(deps): keep links", "patch"],
    ["docs: explain", "patch"],
    ["feat!: drop Node 20", "major"],
    ["fix: keep links\n\nBREAKING CHANGE: a new format", "major"],
    ["chore: tidy up", null],
    ["ci: pin", null],
  ])
    assert.equal(
      await analyzeCommits(
        options("@semantic-release/commit-analyzer"),
        context(message)
      ),
      type,
      message
    );
  const notes = await generateNotes(
    options("@semantic-release/release-notes-generator"),
    context("chore: tidy up", "fix: keep links", "ci: pin", "feat: find skills")
  );
  assert.deepEqual(notes.match(/^(###|\*) .+?(?= \(|$)/gm), [
    "### Features",
    "* find skills",
    "### Bug Fixes",
    "* keep links",
  ]);
});
