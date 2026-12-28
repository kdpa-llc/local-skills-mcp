import { spawn } from "node:child_process";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { evaluateSkill, hasEvaluator } from "./eval-runner.js";

const RUNNER_DIR = "vendor/anthropic-skills/skills/skill-creator";
const posix = process.platform !== "win32";

let root: string;
const at = (file: string) => path.join(root, file);

function write(file: string, text = "", mode = 0o644) {
  fs.mkdirSync(path.dirname(at(file)), { recursive: true });
  fs.writeFileSync(at(file), text, { mode });
}

/** Stand-ins for Python and Claude. What Python does is up to each test. */
function install(...commands: string[]) {
  for (const command of commands)
    write(
      `bin/${command}`,
      `#!/bin/sh\ncase "$1" in --version) ;; -c) exit "$OLD" ;; *) eval "$RUN" ;; esac\n`,
      0o755
    );
}

const QUESTIONS = '[{"query":"Explain this","should_trigger":true}]';

function evaluate(run: string, input = {}, signal?: AbortSignal) {
  vi.stubEnv("RUN", run);
  return evaluateSkill({ skill_name: "guide", signal, ...input }, root);
}

const isRunning = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

/** Python starts a process of its own, as it does for each Claude session. */
const START_SESSION = `sleep 60 & echo $! > "$OUT.part"; mv "$OUT.part" "$OUT"; wait`;

async function sessionStarted() {
  await vi.waitFor(() => expect(fs.existsSync(at("out"))).toBe(true), 10_000);
  const session = Number(fs.readFileSync(at("out"), "utf8"));
  expect(isRunning(session)).toBe(true);
  return session;
}

beforeEach(() => {
  root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), "eval-runner-"))
  );
  write(`${RUNNER_DIR}/scripts/run_loop.py`);
  write("skills/guide/SKILL.md");
  write("evals/guide.json", QUESTIONS);
  install("python3", "claude");
  vi.stubEnv("OLD", "0");
  vi.stubEnv("PATH", `${at("bin")}:/usr/bin:/bin`);
  vi.stubEnv("TMPDIR", root);
  vi.stubEnv("OUT", at("out"));
  for (const name of Object.keys(process.env))
    if (name.startsWith("EVALUATE_SKILL_")) vi.stubEnv(name, undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
});

describe("evaluation input", () => {
  it.each([
    ["max_iterations", 0],
    ["num_workers", 1.5],
    ["runs_per_query", -1],
    ["timeout_seconds", 0.3],
    ["holdout", -0.1],
    ["trigger_threshold", 1.01],
    ["trigger_threshold", Number.NaN],
  ])("rejects %s %s", async (field, value) => {
    await expect(evaluate("", { [field]: value })).rejects.toThrow(field);
  });

  it("names a wrong environment variable", async () => {
    vi.stubEnv("EVALUATE_SKILL_NUM_WORKERS", "3workers");
    await expect(evaluate("")).rejects.toThrow("EVALUATE_SKILL_NUM_WORKERS");
  });

  it.each([
    [{ skill_path: "skills/other" }, "does not contain SKILL.md"],
    [{ skill_name: "other", skill_path: "skills/guide" }, "No eval set found"],
    [{ eval_set_path: "/missing.json" }, "eval_set_path does not exist"],
    [{ eval_set_path: "evals" }, "not a regular file"],
  ])("starts nothing for %j", async (input, message) => {
    await expect(evaluate(`echo ran > "$OUT"`, input)).rejects.toThrow(message);
    expect(fs.existsSync(at("out"))).toBe(false);
  });

  it.each([
    ["no list", "is not valid JSON"],
    ["{}", "needs a list with at least one question"],
    ["[]", "needs a list with at least one question"],
    [`${QUESTIONS.slice(0, -1)},{"query":"Do it"}]`, "Question 2"],
    [QUESTIONS.replace("true", '"true"'), "Question 1"],
    [QUESTIONS.replace("Explain this", " "), "Question 1"],
    ["[null]", "Question 1"],
  ])("starts nothing for the questions %s", async (questions, message) => {
    write("evals/guide.json", questions);
    await expect(evaluate(`echo ran > "$OUT"`)).rejects.toThrow(message);
    expect(fs.existsSync(at("out"))).toBe(false);
  });

  it("needs the script and, for its Python code, macOS or Linux", async () => {
    expect(hasEvaluator(root)).toBe(posix);
    if (!posix)
      await expect(evaluate("")).rejects.toThrow(
        "requirements: macOS or Linux"
      );
    fs.rmSync(at(`${RUNNER_DIR}/scripts/run_loop.py`));
    expect(hasEvaluator(root)).toBe(false);
    await expect(evaluate("")).rejects.toThrow("Anthropic run_loop.py script");
  });
});

describe.runIf(posix)("an evaluation", () => {
  it("runs the script in a project folder of its own", async () => {
    write("custom.json", QUESTIONS);
    const result = await evaluate(
      `{ printf '%s\\n' "$PYTHONPATH"; pwd; ls -a; printf '%s\\n' "$@"; } > "$OUT"
       echo '{"best_description":"best","scores":{"baseline":0.5}}'`,
      {
        eval_set_path: "custom.json",
        max_iterations: 2,
        holdout: 0.25,
        trigger_threshold: 0.7,
        description_override: "Use when $HOME; `asked`",
      }
    );
    expect(result).toEqual({
      best_description: "best",
      scores: { baseline: 0.5 },
    });
    const [pythonPath, project, ...rest] = fs
      .readFileSync(at("out"), "utf8")
      .trim()
      .split("\n");
    expect(pythonPath).toBe(at(RUNNER_DIR));
    expect(path.basename(project)).toMatch(/^evaluate-skill-/);
    expect(fs.existsSync(project)).toBe(false);
    expect(rest).toEqual([
      ".",
      "..",
      ".claude",
      "-m",
      "scripts.run_loop",
      "--skill-path",
      at("skills/guide"),
      "--eval-set",
      at("custom.json"),
      "--model",
      "sonnet",
      "--report",
      "none",
      "--trigger-threshold",
      "0.7",
      "--holdout",
      "0.25",
      "--num-workers",
      "1",
      "--runs-per-query",
      "1",
      "--timeout",
      "120",
      "--description",
      "Use when $HOME; `asked`",
      "--max-iterations",
      "2",
    ]);
  });

  it("takes defaults from the environment", async () => {
    vi.stubEnv("EVALUATE_SKILL_NUM_WORKERS", " 3 ");
    vi.stubEnv("EVALUATE_SKILL_HOLDOUT", "");
    vi.stubEnv("EVALUATE_SKILL_MODEL", "opus");
    vi.stubEnv("PYTHONPATH", "/elsewhere");
    await evaluate(`echo "$PYTHONPATH" "$@" > "$OUT"; echo {}`, {
      runs_per_query: 4,
    });
    expect(fs.readFileSync(at("out"), "utf8")).toMatch(
      /:\/elsewhere .*--model opus .*--holdout 0.4 --num-workers 3 --runs-per-query 4 /
    );
  });

  it.each([
    ["between logs", `echo 'log {x}'; echo '{"a":1}'; echo '{bad}'; echo 42`],
    ["on several lines", `echo log; echo '{'; echo '"a": 1}'; echo done`],
    ["alone", `printf '{"a":1}'`],
  ])("finds the result %s", async (_, run) => {
    await expect(evaluate(run)).resolves.toEqual({ a: 1 });
  });

  it("joins the bytes of a character that arrive one by one", async () => {
    const run = `printf '{"a":"\\360\\237'; sleep 0.1; printf '\\214\\217"}'`;
    await expect(evaluate(run)).resolves.toEqual({ a: "🌏" });
  });

  it.each([
    [":", "without a JSON result"],
    [`echo 'no result'`, "without a JSON result"],
    [`echo '{no result}'`, "without a JSON result"],
    [`echo '[{"scores":{}}]'`, "without a JSON result"],
    ["echo null", "without a JSON result"],
    [`echo '"{}"'`, "without a JSON result"],
    ["echo out; echo problem >&2; exit 2", /code 2\. problem$/],
    ["echo out; exit 2", /code 2\. out$/],
    ["exit 1", /code 1\. No output\.$/],
    ["kill -KILL $$", /ended by SIGKILL\. No output\.$/],
  ])("rejects %j", async (run, message) => {
    await expect(evaluate(run)).rejects.toThrow(message);
  });

  it("gives the script no input and does not wait for what it leaves behind", async () => {
    await expect(evaluate("sleep 60 & cat; echo {}")).resolves.toEqual({});
  });

  it("says when sessions may have failed", async () => {
    const answers = (first: number, second: number | null) =>
      `echo '${JSON.stringify({
        history: [
          {
            results: [{ triggers: first }],
            test_results: second === null ? null : [{ triggers: second }],
          },
        ],
      })}'`;
    const { warnings } = await evaluate(
      `for i in 1 2 3; do echo 'query failed: disk full' >&2; done; ${answers(0, 0)}`
    );
    expect(warnings).toEqual([
      expect.stringContaining("No session used the skill"),
      "query failed: disk full",
    ]);
    expect((await evaluate(answers(0, null))).warnings).toHaveLength(1);
    for (const run of [answers(1, null), answers(0, 1)])
      expect(await evaluate(run)).not.toHaveProperty("warnings");
  });

  it("looks for the evaluation set in several places", async () => {
    const run = `echo "$5" > "$OUT"; echo {}`;
    const used = async (input = {}) => {
      await evaluate(`shift; ${run}`, input);
      return path.relative(root, fs.readFileSync(at("out"), "utf8").trim());
    };
    expect(await used()).toBe("evals/guide.json");
    write("skills/guide/evals/eval-set.json", QUESTIONS);
    expect(await used()).toBe("skills/guide/evals/eval-set.json");
    // A folder or a broken link cannot be the set. A link to a file can.
    fs.mkdirSync(at("skills/guide/eval-set.json"));
    fs.symlinkSync("missing.json", at("skills/guide/eval_set.json"));
    fs.symlinkSync("evals/eval-set.json", at("skills/guide/evals.json"));
    expect(await used()).toBe("skills/guide/evals.json");
    expect(await used({ skill_path: "skills/guide/SKILL.md" })).toBe(
      "skills/guide/evals.json"
    );
  });

  it("needs Python and Claude", async () => {
    fs.rmSync(at("bin"), { recursive: true });
    // Leave out /bin, which has a real Python on Linux.
    vi.stubEnv("PATH", at("bin"));
    await expect(evaluate("echo {}")).rejects.toThrow(
      "Missing requirements: Python 3.10 or newer (python3 or python), Claude CLI (claude)"
    );
    install("python");
    await expect(evaluate("echo {}")).rejects.toThrow(
      /requirements: Claude CLI \(claude\)$/
    );
    install("claude");
    await expect(evaluate("echo {}")).resolves.toEqual({});
    install("python3");
    vi.stubEnv("OLD", "1");
    await expect(evaluate("echo {}")).rejects.toThrow(
      /requirements: Python 3.10 or newer \(python3 or python\)$/
    );
  });

  it("reports a script that cannot start", async () => {
    // A process cannot start in a folder that is gone.
    vi.spyOn(fs, "mkdirSync").mockImplementationOnce((folder) => {
      fs.rmdirSync(path.dirname(String(folder)));
      return undefined;
    });
    await expect(evaluate("echo {}")).rejects.toThrow(
      "Failed to start run_loop.py: spawn /bin/sh ENOENT"
    );
  });

  it("does not start when it was cancelled before", async () => {
    const run = `echo ran > "$OUT"`;
    const cancelled = AbortSignal.abort();
    await expect(evaluate(run, {}, cancelled)).rejects.toThrow("aborted");
    const controller = new AbortController();
    const pending = evaluate(run, {}, controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow("aborted");
    expect(fs.existsSync(at("out"))).toBe(false);
  });

  it("ends every session when it is cancelled", async () => {
    const controller = new AbortController();
    const pending = evaluate(START_SESSION, {}, controller.signal);
    const session = await sessionStarted();
    controller.abort();
    await expect(pending).rejects.toThrow("Evaluation cancelled.");
    await vi.waitFor(() => expect(isRunning(session)).toBe(false));
  });

  it("kills a session that ignores the request to stop", async () => {
    const controller = new AbortController();
    const pending = evaluate(
      `(trap "" TERM; exec sleep 60) & echo $! > "$OUT.part"; mv "$OUT.part" "$OUT"; wait`,
      {},
      controller.signal
    );
    const session = await sessionStarted();
    controller.abort();
    await expect(pending).rejects.toThrow("Evaluation cancelled.");
    await vi.waitFor(() => expect(isRunning(session)).toBe(false), 4000);
  });

  it.each(["SIGTERM", "SIGKILL"] as const)(
    "ends every session when the server gets %s",
    async (signal) => {
      const module = new URL("../dist/eval-runner.js", import.meta.url);
      const server = spawn(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `import { evaluateSkill } from ${JSON.stringify(module.href)};
           await evaluateSkill({ skill_name: "guide" }, ${JSON.stringify(root)});`,
        ],
        { env: { ...process.env, RUN: START_SESSION }, stdio: "inherit" }
      );
      const session = await sessionStarted();
      server.kill(signal);
      expect(await once(server, "exit")).toEqual([null, signal]);
      await vi.waitFor(() => expect(isRunning(session)).toBe(false));
    }
  );
});
