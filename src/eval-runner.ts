import fs from "fs";
import path from "path";
import {
  execFile,
  spawn,
  spawnSync,
  type ChildProcessWithoutNullStreams,
} from "child_process";

const NEW_RUN_LOOP_CWD = path.join(
  "vendor",
  "anthropic-skills",
  "skills",
  "skill-creator"
);
const NEW_RUN_LOOP_PATH = path.join(NEW_RUN_LOOP_CWD, "scripts", "run_loop.py");
const LEGACY_RUN_LOOP_PATH = path.join(
  "vendor",
  "anthropic-skills",
  "run_loop.py"
);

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

export interface EvaluateSkillResult {
  best_description?: string;
  scores?: Record<string, number>;
  iteration_history?: unknown[];
  [key: string]: unknown;
}

type RunLoopInvocation = "module" | "script";

interface PrerequisiteCheck {
  ok: boolean;
  pythonCommand?: string;
  runLoopPath: string;
  runLoopCwd: string;
  runLoopInvocation: RunLoopInvocation;
  missing: string[];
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

function findRunLoop(repoRoot: string): {
  runLoopPath: string;
  runLoopCwd: string;
  runLoopInvocation: RunLoopInvocation;
} | null {
  const newPath = path.join(repoRoot, NEW_RUN_LOOP_PATH);
  if (isRegularFile(newPath)) {
    return {
      runLoopPath: newPath,
      runLoopCwd: path.join(repoRoot, NEW_RUN_LOOP_CWD),
      runLoopInvocation: "module",
    };
  }

  const legacyPath = path.join(repoRoot, LEGACY_RUN_LOOP_PATH);
  if (isRegularFile(legacyPath)) {
    return {
      runLoopPath: legacyPath,
      runLoopCwd: repoRoot,
      runLoopInvocation: "script",
    };
  }

  return null;
}

/** An npm installation has no evaluation script, so the tool cannot work there. */
export function hasEvaluator(repoRoot: string): boolean {
  return findRunLoop(repoRoot) !== null;
}

const PROBE_TIMEOUT = 5000;
const PYTHON_COMMANDS = ["python3", "python"];

type RunLoop = NonNullable<ReturnType<typeof findRunLoop>>;

function runnerRequirement(repoRoot: string) {
  return `Anthropic run_loop.py script at ${path.join(repoRoot, NEW_RUN_LOOP_PATH)} or ${path.join(repoRoot, LEGACY_RUN_LOOP_PATH)}`;
}

function prerequisiteReport(
  repoRoot: string,
  runLoop: RunLoop | null,
  pythonCommand: string | undefined,
  hasClaude: boolean,
  hasSdk: boolean
): PrerequisiteCheck {
  const missing: string[] = [];
  if (!pythonCommand) missing.push("Python (python3 or python)");
  if (!hasClaude) missing.push("Claude CLI (claude)");
  if (!runLoop) missing.push(runnerRequirement(repoRoot));

  if (runLoop?.runLoopInvocation === "script") {
    if (!process.env.ANTHROPIC_API_KEY)
      missing.push("ANTHROPIC_API_KEY environment variable");
    if (pythonCommand && !hasSdk)
      missing.push(
        'Python package "anthropic" (install with: pip install anthropic)'
      );
  }
  return {
    ok: missing.length === 0,
    pythonCommand,
    runLoopPath: runLoop?.runLoopPath ?? path.join(repoRoot, NEW_RUN_LOOP_PATH),
    runLoopCwd: runLoop?.runLoopCwd ?? path.join(repoRoot, NEW_RUN_LOOP_CWD),
    runLoopInvocation: runLoop?.runLoopInvocation ?? "module",
    missing,
  };
}

/** Synchronous diagnostics for existing direct callers. The MCP server never calls this. */
export function checkEvaluatePrerequisites(
  repoRoot: string
): PrerequisiteCheck {
  const runLoop = findRunLoop(repoRoot);
  const probe = (cmd: string, args = ["--version"]) =>
    spawnSync(cmd, args, { stdio: "ignore", timeout: PROBE_TIMEOUT }).status ===
    0;
  const python = PYTHON_COMMANDS.find((cmd) => probe(cmd));
  const claude = probe("claude");
  const sdk =
    !python ||
    runLoop?.runLoopInvocation !== "script" ||
    probe(python, ["-c", "import anthropic"]);
  return prerequisiteReport(repoRoot, runLoop, python, claude, sdk);
}

/** Probe independent tools concurrently without blocking unrelated MCP requests. */
async function probeRequirements(
  repoRoot: string,
  runLoop: RunLoop,
  signal?: AbortSignal
) {
  async function probe(command: string, args = ["--version"]) {
    signal?.throwIfAborted();
    const ok = await new Promise<boolean>((resolve) => {
      execFile(
        command,
        args,
        { timeout: PROBE_TIMEOUT, windowsHide: true, signal },
        (error) => resolve(!error)
      );
    });
    signal?.throwIfAborted();
    return ok;
  }
  async function findPython() {
    for (const command of PYTHON_COMMANDS) {
      if (await probe(command)) return command;
    }
  }
  const [python, claude] = await Promise.all([findPython(), probe("claude")]);
  const sdk =
    !python ||
    runLoop.runLoopInvocation !== "script" ||
    (await probe(python, ["-c", "import anthropic"]));
  return prerequisiteReport(repoRoot, runLoop, python, claude, sdk);
}

function parseJsonFromOutput(output: string): EvaluateSkillResult {
  const trimmed = output.trim();
  if (!trimmed)
    throw new Error("Evaluation completed but produced no JSON output.");

  // Only accept object results. Never unwrap an array or a JSON string
  // merely because it happens to contain a pair of braces.
  try {
    const whole: unknown = JSON.parse(trimmed);
    if (whole && typeof whole === "object" && !Array.isArray(whole))
      return whole as EvaluateSkillResult;
  } catch {
    // The runner can interleave a pretty-printed result with progress logs.
    const first = trimmed.indexOf("{");
    const last = trimmed.lastIndexOf("}");
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(
          trimmed.slice(first, last + 1)
        ) as EvaluateSkillResult;
      } catch {
        for (const line of trimmed.split("\n").reverse()) {
          if (!line.trimStart().startsWith("{")) continue;
          try {
            return JSON.parse(line) as EvaluateSkillResult;
          } catch {
            continue;
          }
        }
      }
    }
  }

  throw new Error(
    "Evaluation completed but no JSON results were found in output."
  );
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

  // A packaged installation has no vendored runner. Never start a command
  // when the checkout, selected skill or evaluation input is missing.
  const runLoop = findRunLoop(repoRoot);
  if (!runLoop)
    throw new Error(
      `Cannot run evaluate_skill. Missing requirements: ${runnerRequirement(repoRoot)}`
    );
  const skillDir = resolveSkillPath(input, repoRoot);
  const evalSetPath = resolveEvalSetPath(input, repoRoot, skillDir);
  const prerequisites = await probeRequirements(
    repoRoot,
    runLoop,
    input.signal
  );
  input.signal?.throwIfAborted();
  if (!prerequisites.ok || !prerequisites.pythonCommand) {
    throw new Error(
      `Cannot run evaluate_skill. Missing requirements: ${prerequisites.missing.join(", ")}`
    );
  }
  const pythonCommand = prerequisites.pythonCommand;

  const model = input.model ?? process.env.EVALUATE_SKILL_MODEL ?? "sonnet";

  let args: string[];
  if (prerequisites.runLoopInvocation === "module") {
    args = [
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

    if (input.description_override) {
      args.push("--description", input.description_override);
    }
    if (typeof input.max_iterations === "number") {
      args.push("--max-iterations", String(input.max_iterations));
    }
  } else {
    // Backward compatibility for older run_loop.py layout.
    args = [prerequisites.runLoopPath, "--skill-name", input.skill_name];

    if (input.eval_set_path) {
      args.push("--eval-set-path", input.eval_set_path);
    }
    if (typeof input.max_iterations === "number") {
      args.push("--max-iterations", String(input.max_iterations));
    }
    if (input.model) {
      args.push("--model", input.model);
    }
  }

  const output = await new Promise<string>((resolve, reject) => {
    const child: ChildProcessWithoutNullStreams = spawn(pythonCommand, args, {
      cwd: prerequisites.runLoopCwd,
      env: process.env,
      signal: input.signal,
    });

    // Decode only after joining chunks. A multibyte character may straddle
    // two data events in descriptions or diagnostic messages.
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (data: Buffer) => stdout.push(Buffer.from(data)));
    child.stderr.on("data", (data: Buffer) => stderr.push(Buffer.from(data)));

    child.on("error", (error: Error) => {
      if (error.name === "AbortError")
        reject(new Error("Evaluation cancelled."));
      else reject(new Error(`Failed to start run_loop.py: ${error.message}`));
    });

    child.on("close", (code: number | null) => {
      const text = Buffer.concat(stdout).toString("utf8");
      if (code !== 0) {
        const details =
          Buffer.concat(stderr).toString("utf8").trim() ||
          text.trim() ||
          "No output.";
        reject(new Error(`run_loop.py exited with code ${code}. ${details}`));
        return;
      }
      resolve(text);
    });
  });

  return parseJsonFromOutput(output);
}
