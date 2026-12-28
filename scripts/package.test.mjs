import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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

function publicationFixture(t, version = "2.0.1") {
  const { script, source } = packageFixture(t, "check-npm-version.mjs");
  const pkg = { ...readPackage("package.json"), version };
  fs.writeFileSync(source, JSON.stringify(pkg));
  const registry = {
    name: pkg.name,
    versions: { "2.0.10": { ...pkg, version: "2.0.10" } },
  };
  const check = (input, tag = "") =>
    spawnSync(process.execPath, [script], {
      encoding: "utf8",
      input: typeof input === "string" ? input : JSON.stringify(input),
      env: { ...process.env, RELEASE_TAG: tag },
    });
  return { pkg, registry, check };
}

test("only a missing exact npm version needs publishing, including on manual retries", (t) => {
  const { pkg, registry, check } = publicationFixture(t);
  for (const tag of ["", pkg.version, "v" + pkg.version]) {
    const missing = check(registry, tag);
    assert.equal(missing.status, 0, missing.stderr);
    assert.equal(missing.stdout, "publish=true\n");
    const published = check(
      { ...registry, versions: { ...registry.versions, [pkg.version]: pkg } },
      tag
    );
    assert.equal(published.status, 0, published.stderr);
    assert.equal(published.stdout, "publish=false\n");
  }
});

test("a prerelease can proceed to the registry only after npm has that version", (t) => {
  const { pkg, registry, check } = publicationFixture(t, "2.0.1-beta.2");
  const missing = check(registry);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /prerelease/);
  assert.equal(missing.stdout, "");
  registry.versions[pkg.version] = pkg;
  const published = check(registry, "v" + pkg.version);
  assert.equal(published.status, 0, published.stderr);
  assert.equal(published.stdout, "publish=false\n");
});

test("registry errors and conflicting release metadata never authorize a publish", (t) => {
  const { pkg, registry, check } = publicationFixture(t);
  function rejected(result) {
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
  }
  rejected(check(registry, "v2.0.2"));
  for (const input of [
    "",
    "not JSON",
    { error: "Unavailable" },
    { ...registry, name: "other" },
    { ...registry, versions: [] },
    { ...registry, versions: {} },
    { ...registry, versions: { "2.0.0": null } },
  ])
    rejected(check(input));
  for (const field of ["name", "version", "mcpName", "description"]) {
    registry.versions[pkg.version] = { ...pkg, [field]: "changed" };
    rejected(check(registry));
  }
});
