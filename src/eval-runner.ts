import fs from "fs";
import os from "os";
import path from "path";
import { execFile, spawn } from "child_process";

const RUNNER_DIR = path.join(
  "vendor",
  "anthropic-skills",
  "skills",
  "skill-creator"
);
const RUNNER = path.join(RUNNER_DIR, "scripts", "run_loop.py");

export interface EvaluateSkillInput {
  skill_name: string;
  skill_path?: string;
  /** Supplied by the transport when a request can be cancelled. */
  signal?: AbortSignal;
  eval_set_path?: string;
  max_iterations?: number;
  model?: string;
  num_workers?: number;
  runs_per_query?: number;
  timeout_seconds?: number;
  holdout?: number;
  trigger_threshold?: number;
  description_override?: string;
}

interface Question {
  /** How many sessions used the skill. */
  triggers: number;
}

export interface EvaluateSkillResult {
  /** Reasons to doubt the scores. The rest comes from the script. */
  warnings?: string[];
  history?: { results: Question[]; test_results: Question[] | null }[];
  [key: string]: unknown;
}

// A directory, dangling link or special file cannot serve as a runner, skill
// or input. Follow ordinary file links and keep looking for usable defaults.
function isRegularFile(file: string): boolean {
  try {
    return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  } catch {
    return false;
  }
}

/** On Windows the script cannot read the answers of Claude, and reports that no
 * skill was ever used. */
const WORKS_HERE = process.platform !== "win32";

/** An npm installation has no evaluation script. */
export function hasEvaluator(repoRoot: string): boolean {
  return WORKS_HERE && isRegularFile(path.join(repoRoot, RUNNER));
}

const PROBE_TIMEOUT = 5000;
/** Fails in Python 3.9, which macOS ships and the script cannot use. */
const IS_NEW_ENOUGH = "import sys; sys.exit(sys.version_info < (3, 10))";

/** Look for both programs at the same time, without blocking other requests. */
async function findPython(signal?: AbortSignal): Promise<string> {
  async function probe(command: string, ...args: string[]) {
    signal?.throwIfAborted();
    const ok = await new Promise<boolean>((resolve) => {
      execFile(command, args, { timeout: PROBE_TIMEOUT, signal }, (error) =>
        resolve(!error)
      );
    });
    signal?.throwIfAborted();
    return ok && command;
  }
  const [python, claude] = await Promise.all([
    probe("python3", "-c", IS_NEW_ENOUGH).then(
      (found) => found || probe("python", "-c", IS_NEW_ENOUGH)
    ),
    probe("claude", "--version"),
  ]);
  if (python && claude && WORKS_HERE) return python;
  const missing = [
    ...(WORKS_HERE ? [] : ["macOS or Linux"]),
    ...(python ? [] : ["Python 3.10 or newer (python3 or python)"]),
    ...(claude ? [] : ["Claude CLI (claude)"]),
  ];
  throw new Error(
    `Cannot run evaluate_skill. Missing requirements: ${missing.join(", ")}`
  );
}

/** Runs a command, and ends it with everything it has started as soon as its
 * input closes. That happens on request, and when this process is gone. Two
 * seconds later, it kills what ignored the first signal. */
const UNTIL_INPUT_CLOSES = `
exec 3<&0
{ read -r line <&3; trap '' TERM; kill 0; sleep 2; kill -KILL 0; } >/dev/null 2>&1 &
exec "$@" 3<&- </dev/null`;

/** The script starts a Claude session for each question. They cost money, so
 * none of them may outlive a cancelled request or a closed server. */
function runScript(
  command: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
  signal?: AbortSignal
): Promise<{ output: string; problems: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      "/bin/sh",
      ["-c", UNTIL_INPUT_CLOSES, "sh", ...command],
      {
        ...options,
        // Start a process group, which "kill 0" ends.
        detached: true,
      }
    );
    const stop = () => child.stdin.destroy();
    signal?.addEventListener("abort", stop, { once: true });
    child.once("exit", stop);

    // Decode only after joining chunks. A multibyte character may straddle
    // two data events in descriptions or diagnostic messages.
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => stdout.push(data));
    child.stderr.on("data", (data: Buffer) => stderr.push(data));
    child.once("error", (error) =>
      reject(new Error(`Failed to start run_loop.py: ${error.message}`))
    );
    child.once("close", (code, endedBy) => {
      const output = Buffer.concat(stdout).toString("utf8").trim();
      const problems = Buffer.concat(stderr).toString("utf8").trim();
      if (signal?.aborted) return reject(new Error("Evaluation cancelled."));
      if (code === 0) return resolve({ output, problems });
      const end = endedBy
        ? `was ended by ${endedBy}`
        : `exited with code ${code}`;
      const details = problems || output || "No output.";
      reject(new Error(`run_loop.py ${end}. ${details}`));
    });
  });
}

/** The result can stand between progress logs, on one line or on several. */
function parseResult(text: string): EvaluateSkillResult {
  const candidates = [
    text,
    text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1),
    ...text.split("\n").reverse(),
  ];
  for (const candidate of candidates) {
    try {
      const result: unknown = JSON.parse(candidate);
      if (result && typeof result === "object" && !Array.isArray(result))
        return result as EvaluateSkillResult;
      // Never take an object out of an array or a string.
      if (candidate === text) break;
    } catch {
      // A log line can contain anything.
    }
  }
  throw new Error("The evaluation ended without a JSON result.");
}

/** For the script, a session that failed is one that did not use the skill. So
 * without a working login, a skill gets a low score instead of an error. */
function warningsFor({ history }: EvaluateSkillResult, problems: string) {
  const used = history?.some(({ results, test_results }) =>
    [...results, ...(test_results ?? [])].some(({ triggers }) => triggers)
  );
  return [
    ...(used === false
      ? [
          "No session used the skill. Sessions that fail count like that too, so check that `claude -p hello` works.",
        ]
      : []),
    ...new Set(problems.split("\n").filter(Boolean)),
  ];
}

/** Each question starts at least one paid session, so find mistakes first. */
function checkQuestions(file: string) {
  let questions: unknown;
  try {
    questions = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`${file} is not valid JSON: ${(error as Error).message}`, {
      cause: error,
    });
  }
  if (!Array.isArray(questions) || !questions.length)
    throw new Error(`${file} needs a list with at least one question`);
  for (const [i, question] of questions.entries()) {
    const { query, should_trigger } = (question ?? {}) as Record<
      string,
      unknown
    >;
    if (
      typeof query !== "string" ||
      !query.trim() ||
      typeof should_trigger !== "boolean"
    )
      throw new Error(
        `Question ${i + 1} in ${file} needs a "query" with text and a "should_trigger" of true or false`
      );
  }
}

function resolveSkillPath(input: EvaluateSkillInput, repoRoot: string): string {
  const requested = input.skill_path ?? path.join("skills", input.skill_name);
  const resolved = path.isAbsolute(requested)
    ? requested
    : path.resolve(repoRoot, requested);

  const skillDir =
    path.basename(resolved) === "SKILL.md" ? path.dirname(resolved) : resolved;
  const skillFilePath = path.join(skillDir, "SKILL.md");

  if (!isRegularFile(skillFilePath)) {
    throw new Error(
      `Cannot run evaluate_skill. Skill path does not contain SKILL.md: ${skillDir}`
    );
  }

  return skillDir;
}

function resolveEvalSetPath(
  input: EvaluateSkillInput,
  repoRoot: string,
  skillDir: string
): string {
  if (input.eval_set_path) {
    const explicitPath = path.isAbsolute(input.eval_set_path)
      ? input.eval_set_path
      : path.resolve(repoRoot, input.eval_set_path);

    if (!isRegularFile(explicitPath)) {
      throw new Error(
        `Cannot run evaluate_skill. eval_set_path does not exist or is not a regular file: ${explicitPath}`
      );
    }

    return explicitPath;
  }

  const candidatePaths = [
    path.join(skillDir, "eval-set.json"),
    path.join(skillDir, "eval_set.json"),
    path.join(skillDir, "evals.json"),
    path.join(skillDir, "evals", "eval-set.json"),
    path.join(skillDir, "evals", "eval_set.json"),
    path.join(repoRoot, "evals", `${input.skill_name}.json`),
  ];

  const found = candidatePaths.find(isRegularFile);
  if (found) {
    return found;
  }

  throw new Error(
    `Cannot run evaluate_skill. No eval set found. Provide eval_set_path. Checked: ${candidatePaths.join(", ")}`
  );
}

const numericDefaults = {
  num_workers: 1,
  runs_per_query: 1,
  timeout_seconds: 120,
  holdout: 0.4,
  trigger_threshold: 0.5,
};

function requireCount(field: string, value: number) {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(`${field} must be a positive integer`);
  }
}

function numericOption(
  input: EvaluateSkillInput,
  field: keyof typeof numericDefaults
): number {
  const envKey = "EVALUATE_SKILL_" + field.toUpperCase();
  const env = process.env[envKey]?.trim();
  const value = input[field] ?? (env ? Number(env) : numericDefaults[field]);
  const label = input[field] === undefined ? envKey : field;
  if (field === "holdout" || field === "trigger_threshold") {
    if (!Number.isFinite(value) || value < 0 || value > 1) {
      throw new Error(`${label} must be between 0 and 1`);
    }
  } else {
    requireCount(label, value);
  }
  return value;
}

export async function evaluateSkill(
  input: EvaluateSkillInput,
  repoRoot: string
): Promise<EvaluateSkillResult> {
  input.signal?.throwIfAborted();
  if (input.max_iterations !== undefined)
    requireCount("max_iterations", input.max_iterations);
  const numWorkers = numericOption(input, "num_workers");
  const runsPerQuery = numericOption(input, "runs_per_query");
  const timeoutSeconds = numericOption(input, "timeout_seconds");
  const holdout = numericOption(input, "holdout");
  const triggerThreshold = numericOption(input, "trigger_threshold");

  // Never start a command when the script, the skill or the evaluation input
  // is missing.
  const script = path.join(repoRoot, RUNNER);
  if (!isRegularFile(script))
    throw new Error(
      `Cannot run evaluate_skill. Missing requirements: Anthropic run_loop.py script at ${script}`
    );
  const skillDir = resolveSkillPath(input, repoRoot);
  const evalSetPath = resolveEvalSetPath(input, repoRoot, skillDir);
  checkQuestions(evalSetPath);
  const python = await findPython(input.signal);
  const model = input.model ?? process.env.EVALUATE_SKILL_MODEL ?? "sonnet";
  const command = [
    python,
    "-m",
    "scripts.run_loop",
    "--skill-path",
    skillDir,
    "--eval-set",
    evalSetPath,
    "--model",
    model,
    "--report",
    "none",
    "--trigger-threshold",
    String(triggerThreshold),
    "--holdout",
    String(holdout),
    "--num-workers",
    String(numWorkers),
    "--runs-per-query",
    String(runsPerQuery),
    "--timeout",
    String(timeoutSeconds),
  ];
  if (input.description_override)
    command.push("--description", input.description_override);
  if (input.max_iterations !== undefined)
    command.push("--max-iterations", String(input.max_iterations));

  // For each question, the script writes a command file to the nearest .claude
  // folder, often the one in the home folder. Give it a folder of its own.
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "evaluate-skill-"));
  try {
    fs.mkdirSync(path.join(project, ".claude"));
    const PYTHONPATH = [
      path.join(repoRoot, RUNNER_DIR),
      ...(process.env.PYTHONPATH ? [process.env.PYTHONPATH] : []),
    ].join(path.delimiter);
    const env = { ...process.env, PYTHONPATH };
    const { output, problems } = await runScript(
      command,
      { cwd: project, env },
      input.signal
    );
    const result = parseResult(output);
    const warnings = warningsFor(result, problems);
    return { ...(warnings.length && { warnings }), ...result };
  } finally {
    fs.rmSync(project, { recursive: true, force: true, maxRetries: 3 });
  }
}
