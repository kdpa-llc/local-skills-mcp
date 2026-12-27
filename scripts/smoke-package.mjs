import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

// Only the installed artifact supplies the server and its runtime SDK dependency.
const packageRoot = path.resolve(
  process.argv[2] || "node_modules/local-skills-mcp"
);
const require = createRequire(path.join(packageRoot, "package.json"));
const repositoryRoot = fileURLToPath(new URL("../", import.meta.url));
const relativePackage = path.relative(repositoryRoot, packageRoot);
assert.ok(
  relativePackage.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativePackage),
  "Install the tarball outside the checkout so development dependencies cannot mask missing runtime dependencies"
);
const installModules = await fs.realpath(path.dirname(packageRoot));
const packageMetadata = require("./package.json");
for (const specifier of [
  "@modelcontextprotocol/sdk/client/index.js",
  "@modelcontextprotocol/sdk/client/stdio.js",
  "@modelcontextprotocol/sdk/server/index.js",
  "yaml",
]) {
  const resolved = await fs.realpath(require.resolve(specifier));
  assert.ok(
    resolved.startsWith(installModules + path.sep),
    `Runtime dependency resolved outside the clean installation: ${specifier}`
  );
}
const { Client } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/index.js"))
);
const { getDefaultEnvironment, StdioClientTransport } = await import(
  pathToFileURL(require.resolve("@modelcontextprotocol/sdk/client/stdio.js"))
);
const fixture = await fs.mkdtemp(
  path.join(path.dirname(installModules), "skills-package-smoke-")
);
const fixtureSkills = path.join(fixture, "skills");
const packageSkills = path.join(packageRoot, "skills");
const launcher = path.join(
  installModules,
  ".bin",
  process.platform === "win32" ? "local-skills-mcp.cmd" : "local-skills-mcp"
);
const makeSkill = async (name, content) => {
  const dir = path.join(fixtureSkills, name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, "SKILL.md"),
    `---\nname: ${name}\ndescription: Use this fixture to verify packed runtime behavior.\n---\n${content}`
  );
};
const client = new Client(
  { name: "packed-server-smoke", version: "1.0.0" },
  { capabilities: {} }
);
const transport = new StdioClientTransport({
  command: launcher,
  args: [
    "--no-default-dirs",
    "--dir",
    fixtureSkills,
    "--prompts",
    "--resources",
  ],
  cwd: fixture,
  // The SDK supplies its documented safe environment defaults. No host-root
  // replacement or global homedir patch is needed with explicit directories.
  stderr: "pipe",
});
const text = (result) => {
  assert.notEqual(result.isError, true);
  assert.equal(result.content[0]?.type, "text");
  return result.content[0].text;
};

// A stale dist directory can silently ship removed modules and tests. Match
// the actual install against the runtime sources in this checkout.
async function checkRuntimeModules() {
  const sources = await fs.readdir(path.join(repositoryRoot, "src"), {
    recursive: true,
  });
  const expected = sources
    .filter(
      (file) => file.endsWith(".ts") && !/\.(?:test|spec|d)\.ts$/.test(file)
    )
    .flatMap((file) => [
      file.replace(/\.ts$/, ".js"),
      file.replace(/\.ts$/, ".d.ts"),
    ]);
  const output = await fs.readdir(path.join(packageRoot, "dist"), {
    recursive: true,
  });
  const installed = output.filter((file) => /\.(?:js|ts)$/.test(file));
  assert.deepEqual(
    installed.sort(),
    expected.sort(),
    "Unexpected or missing runtime modules in the installed package"
  );
  return installed.length;
}

// Type-check the shipped examples as consumers, with no ambient @types/node
// or checkout dependencies available to the examples themselves.
async function checkTypeScriptExamples() {
  const api = await fs.readFile(path.join(packageRoot, "docs/API.md"), "utf8");
  const examples = Array.from(
    api.matchAll(/^`{3}typescript\r?\n([\s\S]*?)\r?\n`{3}$/gm),
    (match) => match[1]
  );
  assert.ok(
    examples.length > 0,
    "Expected TypeScript examples in the API guide"
  );
  for (const [index, example] of examples.entries()) {
    await fs.writeFile(path.join(fixture, `example-${index}.mts`), example);
  }
  await fs.writeFile(
    path.join(fixture, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        noEmit: true,
        strict: true,
        target: "ES2022",
        module: "NodeNext",
        types: [],
      },
      include: ["*.mts"],
    })
  );
  const compiler = createRequire(import.meta.url).resolve("typescript/bin/tsc");
  execFileSync(process.execPath, [compiler, "-p", fixture], {
    cwd: fixture,
    stdio: "inherit",
    timeout: 60000,
  });
  return examples.length;
}

// Exercise the packaged guide, including its actual JSON configuration and
// example MCP requests. Only run our installed executable, never shell snippets.
async function checkQuickStart() {
  const guide = await fs.readFile(
    path.join(packageRoot, "QUICK_START.md"),
    "utf8"
  );
  const examples = Array.from(
    guide.matchAll(/^`{3}markdown\r?\n([\s\S]*?)\r?\n`{3}$/gm),
    (match) => match[1]
  );
  assert.equal(examples.length, 2);
  const project = path.join(fixture, "project");
  const skills = path.join(project, "skills");
  const skill = path.join(skills, "release-notes");
  await fs.mkdir(skill, { recursive: true });
  await fs.writeFile(path.join(skill, "SKILL.md"), examples[0]);
  await fs.writeFile(path.join(skill, "template.md"), examples[1]);

  const entry = path.join(
    packageRoot,
    packageMetadata.bin[packageMetadata.name]
  );
  const env = {
    ...getDefaultEnvironment(),
    SKILLS_DIRS: fixtureSkills,
    SKILLS_DIR: path.join(fixture, "unexpected-root"),
    LOCAL_SKILLS_PROJECT_DIRS: "1",
  };
  const run = (...args) =>
    execFileSync(process.execPath, [entry, "--only-dir", "./skills", ...args], {
      encoding: "utf8",
      cwd: project,
      env,
      timeout: 15000,
    }).trim();
  assert.equal(run("--version"), packageMetadata.version);
  assert.match(run("--help"), /--only-dir/);
  assert.match(run("--check"), /OK {2}release-notes/);
  const list = JSON.parse(run("--list", "--json"));
  assert.equal(list.total, 1);
  assert.equal(list.skills[0].name, "release-notes");
  assert.match(
    run("--search", "release notes", "--match=phrase"),
    /release-notes/
  );
  assert.equal(
    JSON.parse(run("--search", "release absent", "--match=all", "--json"))
      .total,
    0
  );
  assert.match(run("--show", "release-notes"), /Read template\.md/);
  assert.equal(
    JSON.parse(run("--show=release-notes", "--json")).content,
    run("--show=release-notes")
  );

  const files = JSON.parse(run("--files", "release-notes", "--json"));
  assert.deepEqual(files.files.map((item) => item.path).sort(), [
    "SKILL.md",
    "template.md",
  ]);
  const read = ["--show", "release-notes", "--path", "template.md"];
  assert.equal(run(...read), examples[1]);
  const first = JSON.parse(run(...read, "--max-bytes=8", "--json"));
  assert.equal(first.next_offset, 8);
  const last = JSON.parse(
    run(
      ...read,
      "--offset",
      String(first.next_offset),
      "--file-version",
      first.version,
      "--json"
    )
  );
  assert.equal(first.content + last.content, examples[1]);
  assert.equal(last.next_offset, undefined);

  const config = JSON.parse(
    guide.match(/^`{3}json\r?\n([\s\S]+?)\r?\n`{3}$/m)[1]
  ).mcpServers["local-skills"];
  assert.equal(config.command, packageMetadata.name);
  const args = config.args.map((arg) =>
    arg === "/absolute/path/to/project/skills" ? skills : arg
  );
  assert.ok(args.includes(skills));
  assert.ok(args.includes("--no-eval"));
  const calls = Array.from(
    guide.matchAll(/Call `(\w+)` with `(.+?)`/g),
    (match) => ({ name: match[1], arguments: JSON.parse(match[2]) })
  );
  assert.deepEqual(
    calls.map(({ name }) => name),
    [
      "search_skills",
      "get_skill",
      "list_skill_files",
      "get_skill_file",
      "validate_skill",
    ]
  );
  const quickClient = new Client({ name: "quick-start", version: "1.0.0" });
  try {
    await quickClient.connect(
      new StdioClientTransport({
        command: launcher,
        args,
        cwd: project,
        env,
        stderr: "pipe",
      })
    );
    const results = [];
    for (const call of calls)
      results.push(text(await quickClient.callTool(call)));
    assert.match(results[0], /release-notes/);
    assert.match(results[1], /Read template\.md/);
    assert.match(results[2], /template\.md/);
    assert.equal(results[3], examples[1]);
    assert.equal(JSON.parse(results[4]).valid, true);
  } finally {
    await quickClient.close();
  }
}

let timeout;
try {
  const runtimeFiles = await checkRuntimeModules();
  const typeCheckedExamples = await checkTypeScriptExamples();
  await makeSkill("cold-fixture", "Cold package fixture content");
  const checks = async () => {
    await checkQuickStart();
    for (const file of [
      packageMetadata.types,
      "QUICK_START.md",
      "docs/API.md",
    ]) {
      await fs.access(path.join(packageRoot, file));
    }
    const installed = await import(pathToFileURL(require.resolve("./")));
    assert.equal(typeof installed.LocalSkillsServer, "function");
    assert.equal(typeof installed.SkillLoader, "function");
    const loader = new installed.SkillLoader([fixtureSkills]);
    assert.deepEqual(await loader.discoverSkills(), ["cold-fixture"]);
    assert.equal((await loader.listSkillSummaries())[0].name, "cold-fixture");
    const examplePath = path.join(fixtureSkills, "cold-fixture", "example.md");
    await fs.writeFile(examplePath, "Fixture reference");
    await client.connect(transport);
    assert.equal(client.getServerVersion().version, packageMetadata.version);
    assert.match(
      text(
        await client.callTool({
          name: "get_skill",
          arguments: { skill_name: "cold-fixture" },
        })
      ),
      /Cold package fixture content/
    );
    await makeSkill("new-fixture", "Discovered after cold request");
    assert.match(
      text(
        await client.callTool({
          name: "get_skill",
          arguments: { skill_name: "new-fixture" },
        })
      ),
      /Discovered after cold request/
    );

    const { resourceTemplates } = await client.listResourceTemplates();
    const { completion } = await client.complete({
      ref: { type: "ref/resource", uri: resourceTemplates[0].uriTemplate },
      argument: { name: "skill_name", value: "cold-" },
    });
    assert.deepEqual(completion.values, ["cold-fixture"]);
    const { resources } = await client.listResources();
    const source = resources.find((item) => item.name === "cold-fixture");
    assert.equal(source.uri, "skill://local/cold-fixture/SKILL.md");
    const raw = await client.readResource({ uri: source.uri });
    assert.match(raw.contents[0].text, /---\nname: cold-fixture/);
    const { prompts } = await client.listPrompts();
    assert.ok(prompts.some((prompt) => prompt.name === "cold-fixture"));
    const selected = await client.getPrompt({
      name: "cold-fixture",
      arguments: { task: "Test the installed package" },
    });
    assert.equal(
      selected.messages[0].content.text,
      "Cold package fixture content\n\n## Task\n\nTest the installed package"
    );
    const { tools } = await client.listTools();
    for (const name of [
      "get_skill",
      "get_skill_file",
      "list_skill_files",
      "validate_skill",
      "evaluate_skill",
    ]) {
      const tool = tools.find((item) => item.name === name);
      assert.ok(tool, `Required tool is missing: ${name}`);
      assert.ok(tool.inputSchema.required.includes("skill_name"));
    }
    assert.match(
      tools.find((tool) => tool.name === "get_skill").description,
      /cold-fixture: Use this fixture/
    );

    assert.ok(
      tools.find((tool) => tool.name === "search_skills").inputSchema.properties
        .offset
    );
    const page = await client.callTool({
      name: "search_skills",
      arguments: { query: "fixture", limit: 1 },
    });
    const precise = await client.callTool({
      name: "search_skills",
      arguments: { query: "cold runtime", match: "all" },
    });
    assert.equal(precise.structuredContent.total, 1);
    assert.equal(precise.structuredContent.skills[0].name, "cold-fixture");
    assert.equal(page.structuredContent.next_offset, 1);
    assert.equal(page.structuredContent.skills[0].name, "cold-fixture");
    const files = await client.callTool({
      name: "list_skill_files",
      arguments: { skill_name: "cold-fixture" },
    });
    const example = files.structuredContent.files.find(
      (item) => item.path === "example.md"
    );
    assert.equal(example.bytes, 17);
    const link = files.content.find(
      (item) => item.type === "resource_link" && item.name === example.path
    );
    const attachment = await client.readResource({ uri: link.uri });
    assert.equal(attachment.contents[0].text, "Fixture reference");
    assert.equal(
      text(
        await client.callTool({
          name: "get_skill_file",
          arguments: {
            skill_name: "cold-fixture",
            relative_path: example.path,
          },
        })
      ),
      "Fixture reference"
    );

    const partial = (options) =>
      client.callTool({
        name: "get_skill_file",
        arguments: {
          skill_name: "cold-fixture",
          relative_path: example.path,
          ...options,
        },
      });
    const first = await partial({ max_bytes: 7 });
    const { next_offset, version } = first.structuredContent;
    assert.equal(next_offset, 7);
    assert.equal(
      (await loader.readSkillFilePage("cold-fixture", example.path)).version,
      version
    );
    const rest = await partial({ offset: next_offset, version });
    assert.equal(text(first) + text(rest), "Fixture reference");
    assert.equal(rest.structuredContent.next_offset, undefined);

    const entries = await fs.readdir(packageSkills, { withFileTypes: true });
    const builtin = entries.find((entry) => entry.isDirectory());
    assert.ok(builtin, "The installed tarball must contain bundled skills");
    const builtinText = text(
      await client.callTool({
        name: "get_skill",
        arguments: { skill_name: builtin.name },
      })
    );
    assert.ok(!builtinText.startsWith("Error:"), "A bundled skill must load");
    assert.match(builtinText, /# Skill:/);

    const validation = text(
      await client.callTool({
        name: "validate_skill",
        arguments: { skill_name: "cold-fixture" },
      })
    );
    assert.equal(JSON.parse(validation).valid, true);
    // Evaluation is called only with a rejected name: never invoke a provider.
    for (const name of [
      "get_skill",
      "get_skill_file",
      "list_skill_files",
      "validate_skill",
      "evaluate_skill",
    ]) {
      const invalid = await client.callTool({
        name,
        arguments: { skill_name: "../outside" },
      });
      assert.equal(invalid.isError, true);
      assert.equal(invalid.content[0]?.type, "text");
      assert.match(invalid.content[0].text, /^Error: Invalid skill_name/);
    }
  };
  await Promise.race([
    checks(),
    new Promise((_, reject) => {
      timeout = setTimeout(
        () => reject(new Error("Packaged server smoke timed out")),
        30000
      );
    }),
  ]);
  console.log(
    JSON.stringify({
      node: process.version,
      packageVersion: packageMetadata.version,
      coverage:
        "installed package exports and npm executable over fixture-only MCP stdio",
      runtimeFiles,
      typeCheckedExamples,
      quickStart: true,
      offlineCli: true,
      offlineReferences: true,
      resourceCompletion: true,
      pagedReferences: true,
      promptPicker: true,
      resourcePicker: true,
      paginatedSearch: true,
      skillFiles: true,
      coldLoad: true,
      newlyAdded: true,
      requiredTools: true,
      builtinLoad: true,
      validation: true,
      traversalRejected: true,
    })
  );
} finally {
  clearTimeout(timeout);
  try {
    await client.close();
  } finally {
    await fs.rm(fixture, { recursive: true, force: true });
  }
}
