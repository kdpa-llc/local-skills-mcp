import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { benchmark } from "./benchmark-shipped-skills.js";
import { optimize } from "./optimize-shipped-skills.js";
import { parseResult, summarizeRun } from "./shipped-skills.mjs";

const rows = [true, true, true, false, false].map((should_trigger, i) => ({
  query: `query ${i}`,
  should_trigger,
}));
const original =
  "\uFEFF---\r\nname: guide\r\ndescription: Before # keep this comment\r\n---\r\n\r\nPrompt body.\r\n";
const proposal = 'After: a "quoted" result 🌏';
const denyRunner = () =>
  assert.fail("offline checks must never invoke a provider");
const option = (args, name) => args[args.indexOf(name) + 1];

function fixture(t, names = ["guide"]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "shipped-skills-test-"));
  t.after(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 })
  );
  const file = (name) => path.join(root, "skills", name, "SKILL.md");
  const cases = (name) => path.join(root, "evals", name + ".json");
  fs.mkdirSync(path.join(root, "evals"));
  for (const name of names) {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), original);
    fs.writeFileSync(cases(name), JSON.stringify(rows));
  }
  return {
    root,
    file,
    cases,
    argv: ["--skills", names.join(",")],
    runner: denyRunner,
  };
}

test("check mode works without vendor files, reports balanced subsets and makes no changes", async (t) => {
  const f = fixture(t);
  for (const task of [benchmark, optimize]) {
    for (const [limit, positives, negatives] of [
      [0, 3, 2],
      [1, 1, 0],
      [2, 1, 1],
      [3, 2, 1],
      [30, 3, 2],
    ]) {
      const argv = [...f.argv, "--check", "--eval-limit", String(limit)];
      if (task === optimize) argv.push("--apply");
      const { checked } = await task({ ...f, argv });
      assert.deepEqual(checked, [
        { skill: "guide", cases: positives + negatives, positives, negatives },
      ]);
    }
  }
  assert.equal(fs.readFileSync(f.file("guide"), "utf8"), original);
  assert.deepEqual(fs.readdirSync(path.join(f.root, "evals")), ["guide.json"]);
});

test("invalid counts, fractions, paths and duplicate skill names fail before any evaluation", async (t) => {
  const f = fixture(t);
  for (const [task, flag, value] of [
    [benchmark, "--num-workers", "2x"],
    [benchmark, "--repeats", "0"],
    [benchmark, "--runs-per-query", "1.5"],
    [benchmark, "--timeout", "NaN"],
    [benchmark, "--eval-limit", "abc"],
    [benchmark, "--trigger-threshold", "1.1"],
    [optimize, "--max-iterations", "9007199254740992"],
    [optimize, "--holdout", "0.5x"],
    [optimize, "--calibration-repeats", "0"],
    [optimize, "--candidate-repeats", "1x"],
    [optimize, "--skills", "../other"],
    [benchmark, "--skills", "guide,guide"],
  ]) {
    await assert.rejects(
      task({ ...f, argv: [...f.argv, flag, value] }),
      new RegExp(flag)
    );
  }
});

test("preflight the entire selection even when the first skill is valid", async (t) => {
  const f = fixture(t, ["one", "two"]);
  const outputs = path.join(f.root, "evals", "results");
  for (const invalid of [
    "oops",
    "[]",
    "[{}]",
    '[{"query":"a","should_trigger":"false"}]',
    JSON.stringify([rows[0], rows[0]]),
  ]) {
    fs.writeFileSync(f.cases("two"), invalid);
    for (const task of [benchmark, optimize]) {
      await assert.rejects(task(f), /two\.json/);
      assert.equal(fs.existsSync(outputs), false);
    }
  }
  fs.writeFileSync(f.cases("two"), JSON.stringify(rows));
  fs.writeFileSync(f.file("two"), "---\ndescription: bad\n---extra\n");
  await assert.rejects(benchmark(f), /YAML frontmatter/);
});

test("benchmark preserves run settings, computes medians and removes case files on success", async (t) => {
  const f = fixture(t);
  fs.writeFileSync(
    path.join(f.root, "overrides.json"),
    JSON.stringify({ guide: proposal })
  );
  const argv = [
    ...f.argv,
    "--description-overrides",
    "overrides.json",
    "--num-workers",
    "3",
    "--label",
    "sample",
    "--repeats",
    "2",
    "--eval-limit",
    "2",
  ];
  let calls = 0;
  let temporary;
  const { output, outputPath } = await benchmark({
    ...f,
    argv,
    runner({ moduleName, args }) {
      temporary = option(args, "--eval-set");
      assert.equal(moduleName, "scripts.run_eval");
      assert.equal(option(args, "--num-workers"), "1");
      assert.equal(option(args, "--timeout"), "45");
      assert.equal(option(args, "--description"), proposal);
      assert.deepEqual(JSON.parse(fs.readFileSync(temporary)), [
        rows[0],
        rows[3],
      ]);
      calls++;
      return JSON.stringify({
        summary: { passed: calls, total: 2 },
        results: [rows[0], rows[3]].map((row, i) => ({
          ...row,
          pass: i < calls,
        })),
      });
    },
  });
  assert.equal(calls, 2);
  assert.equal(output.label, "sample");
  assert.equal(output.settings.num_workers_skills, 3);
  assert.equal(output.skills[0].summary.median_passed, 1.5);
  assert.equal(output.skills[0].summary.median_score, 0.75);
  assert.equal(
    JSON.parse(fs.readFileSync(outputPath)).skills[0].raw_runs.length,
    2
  );
  assert.equal(fs.existsSync(path.dirname(temporary)), false);
  assert.deepEqual(fs.readdirSync(path.dirname(outputPath)), [
    path.basename(outputPath),
  ]);
});

test("a failure waits for running siblings, skips later batches and cleans up", async (t) => {
  const f = fixture(t, ["one", "two", "three"]);
  const seen = [];
  let siblingFinished = false;
  const promise = benchmark({
    ...f,
    argv: [...f.argv, "--num-workers", "2"],
    async runner({ args }) {
      const file = option(args, "--eval-set");
      seen.push(file);
      if (seen.length === 1) throw new Error("expected failure");
      await new Promise((resolve) => setImmediate(resolve));
      siblingFinished = fs.existsSync(file);
      return JSON.stringify({
        results: rows.map((row, i) => ({ ...row, pass: i === 0 })),
      });
    },
  });
  await assert.rejects(promise, /expected failure[^]*finished runs are in/);
  assert.equal(seen.length, 2);
  assert.equal(siblingFinished, true);
  assert.deepEqual(finishedRuns(f.root), [["two", "run_eval repeat 1/1"]]);
  for (const file of seen)
    assert.equal(fs.existsSync(path.dirname(file)), false);
});

test("rejects incomplete results and parses a JSON object surrounded by log lines", () => {
  assert.throws(() => parseResult('[{"wrong":true}]', "test"), /no JSON/);
  assert.throws(() => parseResult("no results", "test"), /no JSON/);
  const results = rows.map((row) => ({ ...row, pass: true }));
  assert.throws(() => summarizeRun({}, rows), /complete result/);
  assert.throws(
    () => summarizeRun({ results: results.slice(0, 3) }, rows),
    /complete result/
  );
  assert.throws(
    () => summarizeRun({ results: [...results.slice(0, 4), results[0]] }, rows),
    /queries/
  );
  assert.throws(
    () => summarizeRun({ results, summary: { passed: 4, total: 2 } }, rows),
    /counts/
  );
  assert.deepEqual(parseResult('status\n{\n"ok": true\n}\n42', "test"), {
    ok: true,
  });
});

/** What a job that failed has kept: the skill and the label of each run. */
function finishedRuns(root) {
  const results = path.join(root, "evals", "results");
  const [file, ...others] = fs.readdirSync(results);
  assert.deepEqual(others, []);
  assert.match(file, /^[\w-]+\.json\.partial$/);
  const lines = fs.readFileSync(path.join(results, file), "utf8");
  return lines
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .map(({ skill, label }) => [skill, label]);
}

function optimizerFixture(t, names) {
  const f = fixture(t, names);
  const argv = [
    ...f.argv,
    "--holdout",
    "0",
    "--max-iterations",
    "2",
    "--calibration-repeats",
    "1",
    "--candidate-repeats",
    "1",
  ];
  function runner({ moduleName, args }) {
    assert.equal(option(args, "--timeout"), "90");
    if (moduleName === "scripts.run_loop") {
      assert.equal(option(args, "--holdout"), "0");
      assert.equal(option(args, "--max-iterations"), "2");
      assert.equal(option(args, "--report"), "none");
      return JSON.stringify({ best_description: proposal, best_score: 0.8 });
    }
    const candidate = option(args, "--description") === proposal;
    return JSON.stringify({
      results: rows.map((row, index) => ({
        ...row,
        pass: index === 0 ? !candidate : index === 3 ? candidate : true,
      })),
    });
  }
  return { ...f, argv, runner };
}

test("tie-breaks on false positives and edits only the winning scalar with --apply", async (t) => {
  const f = optimizerFixture(t);
  const file = f.file("guide");
  const dry = await optimize(f);
  assert.equal(dry.output.skills[0].winner, "candidate");
  assert.equal(dry.output.skills[0].applied, false);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  const applied = await optimize({ ...f, argv: [...f.argv, "--apply"] });
  assert.equal(applied.output.skills[0].applied, true);
  assert.equal(
    fs.readFileSync(file, "utf8"),
    original.replace("Before", JSON.stringify(proposal))
  );

  const block =
    "---\nname: guide\ndescription: >- # comment\n  Before\n---\nOriginal body.\n";
  fs.writeFileSync(file, block);
  await optimize({ ...f, argv: [...f.argv, "--apply"] });
  assert.equal(
    fs.readFileSync(file, "utf8"),
    block.replace(
      ">- # comment\n  Before",
      JSON.stringify(proposal) + " # comment"
    )
  );
});

test("protects against overwriting a concurrent edit and cleans up the temporary file", async (t) => {
  const f = optimizerFixture(t);
  const file = f.file("guide");
  let temporary;
  await assert.rejects(
    optimize({
      ...f,
      argv: [...f.argv, "--apply"],
      runner(request) {
        if (request.moduleName === "scripts.run_loop")
          fs.appendFileSync(file, "new edit");
        temporary = option(request.args, "--eval-set");
        return f.runner(request);
      },
    }),
    /changed during evaluation/
  );
  assert.equal(fs.readFileSync(file, "utf8"), original + "new edit");
  assert.equal(fs.existsSync(temporary), false);
});

test("a later source edit leaves every other skill untouched", async (t) => {
  const f = optimizerFixture(t, ["first", "second"]);
  await assert.rejects(
    optimize({
      ...f,
      argv: [...f.argv, "--apply"],
      runner(request) {
        if (
          request.moduleName === "scripts.run_loop" &&
          option(request.args, "--skill-path").endsWith("second")
        )
          fs.appendFileSync(f.file("second"), "another edit");
        return f.runner(request);
      },
    }),
    /changed during evaluation/
  );
  assert.equal(fs.readFileSync(f.file("first"), "utf8"), original);
  assert.equal(
    fs.readFileSync(f.file("second"), "utf8"),
    original + "another edit"
  );
  assert.deepEqual(finishedRuns(f.root), [
    ...["baseline run_eval", "run_loop optimization", "candidate run_eval"].map(
      (label) => ["first", label]
    ),
    ...["baseline run_eval", "run_loop optimization", "candidate run_eval"].map(
      (label) => ["second", label]
    ),
  ]);
});

test("does not measure or apply a candidate that is invalid or not new", async (t) => {
  const f = optimizerFixture(t);
  for (const [best_description, reason] of [
    ["notes -> release notes", /without angle brackets/],
    ["Before", undefined],
    [undefined, undefined],
  ]) {
    const { output } = await optimize({
      ...f,
      argv: [...f.argv, "--apply"],
      runner(request) {
        if (request.moduleName === "scripts.run_loop")
          return JSON.stringify({ best_description });
        assert.equal(option(request.args, "--description"), "Before");
        return f.runner(request);
      },
    });
    const [{ winner, applied, candidate, rejected }] = output.skills;
    assert.deepEqual(
      [winner, applied, candidate],
      ["baseline", false, undefined]
    );
    if (reason) assert.match(rejected, reason);
    else assert.equal(rejected, undefined);
  }
  assert.equal(fs.readFileSync(f.file("guide"), "utf8"), original);
});

for (const failAt of ["second skill", "report"]) {
  test(`rolls back prior edits when publishing the ${failAt} fails`, async (t) => {
    const f = optimizerFixture(t, ["first", "second"]);
    const output = path.join(f.root, "report.json");
    fs.writeFileSync(output, "previous report");
    const target = fs.realpathSync(
      failAt === "report" ? output : f.file("second")
    );
    const rename = fs.renameSync;
    let attempted = false;
    t.mock.method(fs, "renameSync", (from, to) => {
      if (fs.realpathSync(to) === target && path.basename(from) === "next") {
        attempted = true;
        throw new Error("simulated publish failure");
      }
      rename(from, to);
    });
    await assert.rejects(
      optimize({ ...f, argv: [...f.argv, "--apply", "--output", output] }),
      /simulated publish failure/
    );
    assert.equal(attempted, true);
    for (const name of ["first", "second"]) {
      assert.equal(fs.readFileSync(f.file(name), "utf8"), original);
      assert.deepEqual(fs.readdirSync(path.dirname(f.file(name))), [
        "SKILL.md",
      ]);
    }
    assert.equal(fs.readFileSync(output, "utf8"), "previous report");
    assert.equal(
      fs.readdirSync(f.root).some((name) => name.startsWith(".local-skills-")),
      false
    );
  });
}

test("refuses to overwrite input files or aliases before running any jobs", async (t) => {
  const f = fixture(t);
  const alias = path.join(f.root, "alias.json");
  fs.linkSync(f.cases("guide"), alias);
  const collisions = [f.file("guide"), f.cases("guide"), alias, f.root];
  if (process.platform !== "win32") {
    const link = path.join(f.root, "link.json");
    fs.symlinkSync(f.cases("guide"), link);
    collisions.push(link);
  }
  for (const task of [benchmark, optimize]) {
    for (const output of collisions) {
      await assert.rejects(
        task({ ...f, argv: [...f.argv, "--output", output] }),
        /--output/
      );
    }
  }
  assert.equal(fs.readFileSync(f.file("guide"), "utf8"), original);
  assert.deepEqual(JSON.parse(fs.readFileSync(f.cases("guide"))), rows);
});

test("rejects an incomplete candidate before applying a winning description", async (t) => {
  const f = optimizerFixture(t);
  await assert.rejects(
    optimize({
      ...f,
      argv: [...f.argv, "--apply"],
      runner(request) {
        const result = JSON.parse(f.runner(request));
        if (option(request.args, "--description") === proposal)
          result.results.pop();
        return JSON.stringify(result);
      },
    }),
    /complete result/
  );
  assert.equal(fs.readFileSync(f.file("guide"), "utf8"), original);
});

test("rejects a replacement that would exceed the header size limit", async (t) => {
  const f = optimizerFixture(t);
  const start = "---\nname: guide\ndescription: Before\n# ";
  const end = "\n---\n";
  const source =
    start +
    "a".repeat(65536 - start.length - end.length) +
    end +
    "Instructions";
  fs.writeFileSync(f.file("guide"), source);
  await assert.rejects(
    optimize({ ...f, argv: [...f.argv, "--apply"] }),
    /64 KiB/
  );
  assert.equal(fs.readFileSync(f.file("guide"), "utf8"), source);
});

test(
  "runs Python in an empty project and passes on what it reports",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = fixture(t);
    const results = rows.map((row) => ({ ...row, triggers: 0, pass: true }));
    fs.writeFileSync(
      path.join(f.root, "result.json"),
      JSON.stringify({ results })
    );
    fs.mkdirSync(path.join(f.root, "bin"));
    // The process that stays behind must not delay the result.
    fs.writeFileSync(
      path.join(f.root, "bin", "python3"),
      `#!/bin/sh
{ echo "$PYTHONPATH"; ls -A; printf '%s\\n' "$@"; } > "$ROOT/started"
echo "query failed: disk full" >&2
sleep 60 &
cat && cat "$ROOT/result.json"
`,
      { mode: 0o755 }
    );
    const { PATH } = process.env;
    t.after(() => {
      process.env.PATH = PATH;
      delete process.env.ROOT;
    });
    process.env.PATH = `${path.join(f.root, "bin")}:/usr/bin:/bin`;
    process.env.ROOT = f.root;
    const error = t.mock.method(console, "error", () => {});
    const argv = [...f.argv, "--runs-per-query", "2"];
    await benchmark({ root: f.root, argv });

    const [pythonPath, ...rest] = fs
      .readFileSync(path.join(f.root, "started"), "utf8")
      .trim()
      .split("\n");
    assert.match(pythonPath, /skills\/skill-creator$/);
    assert.deepEqual(rest.slice(0, 3), [".claude", "-m", "scripts.run_eval"]);
    assert.equal(option(rest, "--runs-per-query"), "2");
    const messages = error.mock.calls.map((call) => call.arguments[0]);
    assert.equal(messages.length, 2);
    assert.match(messages[0], /repeat 1\/1 \(guide\): query failed: disk full/);
    assert.match(
      messages[1],
      /repeat 1\/1 \(guide\): no session used the skill/i
    );
  }
);

test(
  "Ctrl-C ends every session that the evaluation has started",
  { skip: process.platform === "win32" },
  async (t) => {
    const f = fixture(t);
    const python = path.join(f.root, "bin", "python3");
    const started = path.join(f.root, "started");
    fs.mkdirSync(path.dirname(python));
    fs.writeFileSync(
      python,
      `#!/bin/sh\nsleep 60 & echo $! > "${started}.part"\nmv "${started}.part" "${started}"\nwait\n`,
      { mode: 0o755 }
    );
    const script = new URL("./benchmark-shipped-skills.js", import.meta.url);
    const child = spawn(
      process.execPath,
      [fileURLToPath(script), "--skills", "guide"],
      {
        cwd: f.root,
        env: { PATH: `${path.dirname(python)}:/usr/bin:/bin`, TMPDIR: f.root },
        stdio: "inherit",
      }
    );
    const until = async (check) => {
      for (let tries = 0; !check(); tries++) {
        assert.ok(tries < 500, "waited too long");
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };
    await until(() => fs.existsSync(started) || child.exitCode !== null);
    const session = Number(fs.readFileSync(started, "utf8"));
    const isRunning = () => {
      try {
        return process.kill(session, 0);
      } catch {
        return false;
      }
    };
    assert.equal(isRunning(), true);
    child.kill("SIGINT");
    await once(child, "exit");
    await until(() => !isRunning());
  }
);
