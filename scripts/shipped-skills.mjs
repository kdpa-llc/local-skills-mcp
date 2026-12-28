import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import YAML from "yaml";
import { checkReportPath, saveResults } from "./evaluation-output.mjs";

const runnerPath = fileURLToPath(
  new URL("../vendor/anthropic-skills/skills/skill-creator", import.meta.url)
);
const shipped = [
  "local-skills-mcp-guide",
  "local-skills-mcp-usage",
  "skill-creator",
];

function readOptions(mode, argv) {
  const optimize = mode === "optimize";
  const string = { type: "string" };
  const { values } = parseArgs({
    args: argv,
    options: {
      check: { type: "boolean" },
      skills: string,
      model: string,
      output: string,
      "num-workers": string,
      "runs-per-query": string,
      timeout: string,
      "trigger-threshold": string,
      "eval-limit": string,
      ...(optimize
        ? {
            apply: { type: "boolean" },
            holdout: string,
            "max-iterations": string,
            "calibration-repeats": string,
            "candidate-repeats": string,
          }
        : {
            repeats: string,
            "description-overrides": string,
            label: string,
          }),
    },
  });
  const count = (flag, fallback, min = 1) => {
    const value = values[flag] ?? String(fallback);
    if (
      !/^\d+$/.test(value) ||
      !Number.isSafeInteger(Number(value)) ||
      Number(value) < min
    )
      throw new Error(`--${flag} must be an integer >= ${min}`);
    return Number(value);
  };
  const fraction = (flag, fallback) => {
    const value = values[flag] ?? String(fallback);
    const n = Number(value);
    if (!value.trim() || !Number.isFinite(n) || n < 0 || n > 1)
      throw new Error(`--${flag} must be between 0 and 1`);
    return n;
  };
  const skills =
    values.skills?.split(",").map((part) => part.trim()) ?? shipped;
  if (
    skills.some(
      (name) =>
        !name || name === "." || name === ".." || /[\\/:\p{Cc}]/u.test(name)
    )
  )
    throw new Error("--skills requires comma-separated skill directory names");
  if (skills.length !== new Set(skills).size)
    throw new Error("--skills contains a duplicate skill name");

  return {
    ...values,
    skills,
    model: values.model ?? "sonnet",
    numWorkers: count("num-workers", 1),
    runsPerQuery: count("runs-per-query", 3),
    timeoutSeconds: count("timeout", optimize ? 90 : 45),
    triggerThreshold: fraction("trigger-threshold", 0.5),
    evalLimit: count("eval-limit", 0, 0),
    ...(optimize
      ? {
          apply: values.apply ?? false,
          holdout: fraction("holdout", 0.4),
          maxIterations: count("max-iterations", 3),
          calibrationRepeats: count("calibration-repeats", 3),
          candidateRepeats: count("candidate-repeats", 3),
        }
      : {
          repeats: count("repeats", 1),
          descriptionOverridesPath: values["description-overrides"],
        }),
  };
}

function readJson(file) {
  const text = fs.readFileSync(file, "utf8");
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error(`Invalid JSON in ${file}`);
  }
}

function selectCases(file, limit) {
  const cases = readJson(file);
  if (!Array.isArray(cases) || !cases.length)
    throw new Error(
      `${file} must contain a non-empty array of evaluation cases`
    );
  const queries = new Set();
  for (const [i, entry] of cases.entries()) {
    if (
      typeof entry?.query !== "string" ||
      !entry.query.trim() ||
      typeof entry.should_trigger !== "boolean"
    )
      throw new Error(
        `${file} case ${i + 1} needs a non-empty query and boolean should_trigger`
      );
    const query = entry.query.trim();
    if (queries.has(query))
      throw new Error(`${file} case ${i + 1} duplicates an earlier query`);
    queries.add(query);
  }
  if (!limit || cases.length <= limit) return cases;
  const yes = cases.filter((entry) => entry.should_trigger);
  const no = cases.filter((entry) => !entry.should_trigger);
  // Prefer an even split. Fill any shortfall from the other class.
  const positiveCount = Math.max(Math.ceil(limit / 2), limit - no.length);
  const selected = yes.slice(0, positiveCount);
  return [...selected, ...no.slice(0, limit - selected.length)];
}

export function checkDescription(description, source) {
  if (
    typeof description !== "string" ||
    !description.trim() ||
    description.length > 1024 ||
    /[<>]/.test(description)
  )
    throw new Error(
      `${source} needs a non-empty description of up to 1024 characters without angle brackets`
    );
  return description;
}

// Keep the scalar range so --apply can leave comments, line endings, and the
// complete prompt byte-for-byte intact instead of serializing the whole file.
function readDescription(file, original = fs.readFileSync(file, "utf8")) {
  const header = /^(\uFEFF?---\r?\n)([\s\S]*?\r?\n)---(?:\r?\n|$)/.exec(
    original
  );
  if (!header || Buffer.byteLength(header[0]) > 65536)
    throw new Error(`${file} needs YAML frontmatter of at most 64 KiB`);
  const doc = YAML.parseDocument(header[2]);
  if (doc.errors.length || !YAML.isMap(doc.contents))
    throw new Error(`Invalid YAML frontmatter in ${file}`);
  const node = doc.get("description", true);
  const description = checkDescription(node?.value, file);
  const [from, to] = node.range.map((index) => index + header[1].length);
  return { description, original, from, to };
}

function replacement(skill, description) {
  const { file, original, from, to, target } = skill;
  checkDescription(description, "The candidate");
  const scalar = original.slice(from, to);
  const comment = /^[>|][+\d-]*([ \t]+#[^\r\n]*)/.exec(scalar)?.[1] ?? "";
  const ending = scalar.match(/(?:\r?\n)+$/)?.[0] ?? "";
  const text =
    original.slice(0, from) +
    JSON.stringify(description) +
    comment +
    ending +
    original.slice(to);
  if (readDescription(file, text).description !== description)
    throw new Error(`Failed to update the description in ${file}`);
  return { file, target, original, text };
}

function prepareSkills(root, args) {
  const overrides = args.descriptionOverridesPath
    ? readJson(path.resolve(root, args.descriptionOverridesPath))
    : {};
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides))
    throw new Error(
      "--description-overrides requires a JSON object keyed by skill name"
    );
  return args.skills.map((name) => {
    const dir = path.join(root, "skills", name);
    const file = path.join(dir, "SKILL.md");
    const metadata = readDescription(file);
    const evalFile = path.join(root, "evals", name + ".json");
    const cases = selectCases(evalFile, args.evalLimit);
    const description = Object.hasOwn(overrides, name)
      ? checkDescription(overrides[name], `Override for ${name}`)
      : metadata.description;
    return {
      name,
      dir,
      file,
      target: fs.realpathSync(file),
      evalFile,
      cases,
      ...metadata,
      description,
    };
  });
}

export function parseResult(stdout, context) {
  const text = stdout.trim();
  // Accept a pretty-printed object or the last JSON object in a log stream.
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  const candidates = [
    text,
    text.slice(start, end + 1),
    ...text.split("\n").reverse(),
  ];
  for (const candidate of candidates) {
    try {
      const result = JSON.parse(candidate);
      if (result && typeof result === "object" && !Array.isArray(result))
        return result;
      if (candidate === text) break;
    } catch {
      // A progress line may contain arbitrary text.
    }
  }
  throw new Error(`${context} produced no JSON result object`);
}

// Runs a command, and ends it with everything it has started as soon as its
// input closes. Ctrl-C closes it too, so that no paid session goes on. Two
// seconds later, it kills what ignored the first signal.
const untilInputCloses = `
exec 3<&0
{ read -r line <&3; trap '' TERM; kill 0; sleep 2; kill -KILL 0; } >/dev/null 2>&1 &
exec "$@" 3<&- </dev/null`;

function runPython({ cwd, moduleName, args, context }) {
  return new Promise((resolve, reject) => {
    const command = ["python3", "-m", moduleName, ...args];
    const child = spawn("/bin/sh", ["-c", untilInputCloses, "sh", ...command], {
      cwd,
      env: { ...process.env, PYTHONPATH: runnerPath },
      detached: true,
    });
    child.once("exit", () => child.stdin.destroy());
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (text) => {
      stdout += text;
    });
    child.stderr.setEncoding("utf8").on("data", (text) => {
      stderr += text;
    });
    child.on("error", (error) =>
      reject(new Error(`${context}: ${error.message}`))
    );
    child.on("close", (code) => {
      if (code !== 0) {
        reject(
          new Error(
            `${context} exited with code ${code}. ${stderr.trim() || stdout.trim() || "No output."}`
          )
        );
        return;
      }
      if (stderr.trim()) console.error(`${context}: ${stderr.trim()}`);
      resolve(stdout);
    });
  });
}

export function summarizeRun(run, cases) {
  const results = run.results;
  if (
    !Array.isArray(results) ||
    results.length !== cases.length ||
    results.some(
      (entry) =>
        typeof entry?.pass !== "boolean" ||
        typeof entry.should_trigger !== "boolean"
    )
  )
    throw new Error(
      "Expected one complete result for each selected case from run_eval"
    );
  const total = results.length;
  const passed = results.filter((entry) => entry.pass).length;
  const expected = new Map(cases.map((row) => [row.query, row.should_trigger]));
  for (const entry of results) {
    if (expected.get(entry.query) !== entry.should_trigger)
      throw new Error(
        "run_eval results do not match the selected queries and labels"
      );
    expected.delete(entry.query);
  }
  if (
    (run.summary?.passed !== undefined && run.summary.passed !== passed) ||
    (run.summary?.total !== undefined && run.summary.total !== total)
  )
    throw new Error("Inconsistent passed or total counts from run_eval");
  const missed = results.filter((entry) => entry.pass === false);
  return {
    passed,
    total,
    failed: total - passed,
    falsePositives: missed.filter((entry) => entry.should_trigger === false)
      .length,
    falseNegatives: missed.filter((entry) => entry.should_trigger === true)
      .length,
    score: passed / total,
  };
}

export function median(runs, key) {
  const sorted = runs.map((run) => run[key]).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Validate all inputs before creating temporary files or invoking a provider. */
export async function runJob(
  mode,
  work,
  {
    root = process.cwd(),
    argv = process.argv.slice(2),
    runner = runPython,
  } = {}
) {
  const args = readOptions(mode, argv);
  const skills = prepareSkills(root, args);
  const inputs = skills.flatMap((skill) => [skill.file, skill.evalFile]);
  if (args.descriptionOverridesPath)
    inputs.push(path.resolve(root, args.descriptionOverridesPath));
  if (args.output) checkReportPath(path.resolve(root, args.output), inputs);
  if (args.check) {
    return {
      checked: skills.map(({ name, cases }) => ({
        skill: name,
        cases: cases.length,
        positives: cases.filter((row) => row.should_trigger).length,
        negatives: cases.filter((row) => !row.should_trigger).length,
      })),
    };
  }

  const startedAt = new Date().toISOString();
  const prefix =
    mode === "benchmark" ? "shipped-skill-benchmark" : "final-skill-benchmark";
  const outputPath = path.resolve(
    root,
    args.output ||
      path.join(
        "evals",
        "results",
        `${prefix}-${startedAt.replace(/[:.]/g, "-")}.json`
      )
  );
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  // The runs cost money. Keep the finished ones until the report is saved.
  const partialPath = `${outputPath}.partial`;
  const temporary = fs.mkdtempSync(
    path.join(os.tmpdir(), "local-skills-evals-")
  );
  try {
    // The runner writes a command file for each question to the nearest .claude
    // folder. Without this one, that can be the one in the home folder.
    const cwd = path.join(temporary, "project");
    fs.mkdirSync(path.join(cwd, ".claude"), { recursive: true });
    for (const [i, skill] of skills.entries()) {
      skill.evalPath = path.join(temporary, `${i}.json`);
      fs.writeFileSync(skill.evalPath, JSON.stringify(skill.cases), {
        mode: 0o600,
      });
    }

    async function invoke(
      skill,
      { description = skill.description, loop = false, label }
    ) {
      const context = `${label} (${skill.name})`;
      const stdout = await runner({
        cwd,
        context,
        moduleName: loop ? "scripts.run_loop" : "scripts.run_eval",
        args: [
          "--eval-set",
          skill.evalPath,
          "--skill-path",
          skill.dir,
          "--description",
          description,
          // In benchmark mode the outer loop parallelizes skills.
          "--num-workers",
          mode === "benchmark" ? "1" : String(args.numWorkers),
          "--runs-per-query",
          String(args.runsPerQuery),
          "--timeout",
          String(args.timeoutSeconds),
          "--trigger-threshold",
          String(args.triggerThreshold),
          "--model",
          args.model,
          ...(loop
            ? [
                "--max-iterations",
                String(args.maxIterations),
                "--holdout",
                String(args.holdout),
                "--report",
                "none",
              ]
            : []),
        ],
      });
      const result = parseResult(stdout, context);
      const run = { skill: skill.name, label, ...result };
      fs.appendFileSync(partialPath, JSON.stringify(run) + "\n");
      if (
        Array.isArray(result.results) &&
        result.results.every((entry) => entry?.triggers === 0)
      )
        console.error(
          `${context}: No session used the skill. Sessions that fail count like that too, so check that \`claude -p hello\` works.`
        );
      return result;
    }

    const result = await work({ args, skills, invoke });
    const output = {
      startedAt,
      endedAt: new Date().toISOString(),
      ...result,
      settings: {
        model: args.model,
        runs_per_query: args.runsPerQuery,
        timeout_seconds: args.timeoutSeconds,
        trigger_threshold: args.triggerThreshold,
        eval_limit: args.evalLimit,
        skills: args.skills,
        ...result.settings,
      },
    };
    const edits = output.skills.flatMap((report, i) =>
      report.applied
        ? [replacement(skills[i], report.candidate_description)]
        : []
    );
    saveResults(outputPath, inputs, output, edits);
    fs.rmSync(partialPath, { force: true });
    return { outputPath, output };
  } catch (error) {
    if (!fs.existsSync(partialPath)) throw error;
    throw new Error(
      `${error.message}\nThe finished runs are in ${partialPath}`,
      { cause: error }
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function cli(url, task) {
  if (
    !process.argv[1] ||
    !fs.existsSync(process.argv[1]) ||
    fs.realpathSync(process.argv[1]) !== fileURLToPath(url)
  )
    return;
  task()
    .then(({ checked, outputPath }) => {
      if (checked) console.log(JSON.stringify({ checked }, null, 2));
      else console.log(`Saved benchmark artifact: ${outputPath}`);
    })
    .catch((error) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exitCode = 1;
    });
}
