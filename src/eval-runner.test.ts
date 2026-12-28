import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { EventEmitter } from "events";
import path from "path";
import os from "node:os";
import files from "node:fs/promises";

vi.mock("fs", () => ({
  default: {
    statSync: vi.fn(),
  },
}));

vi.mock("child_process", () => ({
  execFile: vi.fn(),
  spawnSync: vi.fn(),
  spawn: vi.fn(),
}));

import fs from "fs";
import { execFile, spawnSync, spawn } from "child_process";
import {
  checkEvaluatePrerequisites,
  evaluateSkill,
  hasEvaluator,
} from "./eval-runner.js";

/** Normalize path separators to forward slashes for cross-platform matching */
function norm(p: string): string {
  return p.replace(/\\/g, "/");
}

const regular = vi.fn<(target: fs.PathLike) => boolean>();

function mockCommands(
  available: (command: string, args: readonly string[]) => boolean = () => true
) {
  vi.mocked(execFile).mockImplementation(
    (command, args, _options, callback) => {
      callback?.(
        available(command, args ?? []) ? null : new Error("unavailable"),
        "",
        ""
      );
      return new EventEmitter() as any;
    }
  );
}

function useSkillFixture() {
  regular.mockImplementation((target) => {
    const value = norm(String(target));
    return (
      value.endsWith(
        "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
      ) ||
      value.endsWith("/skills/skill-a/SKILL.md") ||
      value.endsWith("/repo/evals/skill-a.json")
    );
  });
}

function mockRunner() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  vi.mocked(spawn).mockReturnValueOnce(child as any);
  return child;
}

// Let the synchronous probe callbacks and their promise continuations settle
// before writing simulated output to the child streams.
async function runnerStarted() {
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(spawn).toHaveBeenCalledOnce();
  expect(spawnSync).not.toHaveBeenCalled();
}

describe("eval-runner", () => {
  afterEach(() => vi.unstubAllEnvs());

  beforeEach(() => {
    // resetAllMocks, not restoreAllMocks: as of Vitest 4 the latter only
    // restores vi.spyOn spies, so unconsumed mockReturnValueOnce queues from
    // an earlier test leaked into the next one and shifted its expectations.
    vi.resetAllMocks();
    for (const option of [
      "NUM_WORKERS",
      "RUNS_PER_QUERY",
      "TIMEOUT_SECONDS",
      "HOLDOUT",
      "TRIGGER_THRESHOLD",
      "MODEL",
    ])
      vi.stubEnv("EVALUATE_SKILL_" + option, undefined);
    // Re-apply mocks after reset
    vi.mocked(fs.statSync).mockImplementation(
      (target) => ({ isFile: () => regular(target) }) as fs.Stats
    );
    mockCommands();
    regular.mockReturnValue(false);
    vi.mocked(spawnSync).mockReturnValue({ status: 1 } as any);
    vi.mocked(spawn).mockReturnValue(new EventEmitter() as any);
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");
  });

  it.each([
    ["vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py", true],
    ["vendor/anthropic-skills/run_loop.py", true],
    ["vendor/anthropic-skills/README.md", false],
  ])("needs an evaluation script (%s: %s)", (file, expected) => {
    regular.mockImplementation((target) => norm(String(target)).endsWith(file));
    expect(hasEvaluator("/repo")).toBe(expected);
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it.each([
    ["max_iterations", 0],
    ["num_workers", 1.5],
    ["runs_per_query", -1],
    ["timeout_seconds", 0.3],
    ["holdout", -0.1],
    ["trigger_threshold", 1.01],
    ["trigger_threshold", Number.NaN],
  ])(
    "rejects invalid %s before any prerequisite probes or evaluation",
    async (field, value) => {
      await expect(
        evaluateSkill({ skill_name: "fixture", [field]: value }, "/repo")
      ).rejects.toThrow(field);
      expect(execFile).not.toHaveBeenCalled();
      expect(spawnSync).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
    }
  );

  it("identifies invalid environment defaults and allows explicit overrides", async () => {
    vi.stubEnv("EVALUATE_SKILL_NUM_WORKERS", "3workers");
    await expect(
      evaluateSkill({ skill_name: "fixture" }, "/repo")
    ).rejects.toThrow("EVALUATE_SKILL_NUM_WORKERS");
    expect(execFile).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
    await expect(
      evaluateSkill({ skill_name: "fixture", num_workers: 2 }, "/repo")
    ).rejects.toThrow("Missing requirements");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("decodes split UTF-8 output and ignores JSON numbers in noisy logs", async () => {
    regular.mockReturnValue(true);
    const proc = mockRunner();
    const promise = evaluateSkill({ skill_name: "my-SKILL.md" }, "/repo");
    await runnerStarted();
    const chunks = Buffer.from(
      'progress {pending}\n{"best_description":"Guide 🌏"}\n{bad}\n42'
    );
    const split = chunks.indexOf("🌏") + 2;
    proc.stdout.emit("data", chunks.subarray(0, split));
    proc.stdout.emit("data", chunks.subarray(split));
    proc.emit("close", 0);
    await expect(promise).resolves.toEqual({ best_description: "Guide 🌏" });
    expect(vi.mocked(spawn).mock.calls[0][1]).toContain(
      path.resolve("/repo", "skills", "my-SKILL.md")
    );
  });

  it("rejects cancelled requests before any process is launched", async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      evaluateSkill(
        {
          skill_name: "guide",
          signal: controller.signal,
        },
        "/repo"
      )
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(execFile).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("skips directories and broken defaults before using a regular evaluation input", async () => {
    const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
    vi.mocked(fs.statSync).mockImplementation(actual.statSync);
    const root = await files.mkdtemp(path.join(os.tmpdir(), "eval-inputs-"));
    const runner = path.join(
      root,
      "vendor",
      "anthropic-skills",
      "skills",
      "skill-creator",
      "scripts",
      "run_loop.py"
    );
    const folder = path.join(root, "skills", "sample");
    const request = { skill_name: "sample" };
    try {
      await files.mkdir(runner, { recursive: true });
      await expect(evaluateSkill(request, root)).rejects.toThrow(
        "Missing requirements"
      );
      await files.rmdir(runner);
      await files.writeFile(runner, "# fixture");
      const skill = path.join(folder, "SKILL.md");
      await files.mkdir(skill, { recursive: true });
      await expect(evaluateSkill(request, root)).rejects.toThrow(
        "does not contain SKILL.md"
      );
      await files.rmdir(skill);
      await files.writeFile(skill, "example");
      const bad = path.join(folder, "eval-set.json");
      await files.mkdir(bad);
      await expect(
        evaluateSkill({ ...request, eval_set_path: bad }, root)
      ).rejects.toThrow("regular file");
      await expect(evaluateSkill(request, root)).rejects.toThrow(
        "No eval set found"
      );
      expect(execFile).not.toHaveBeenCalled();
      expect(spawn).not.toHaveBeenCalled();
      const good = path.join(folder, "eval_set.json");
      if (process.platform === "win32") {
        await files.writeFile(good, "[]");
      } else {
        const target = path.join(root, "tests.json");
        await files.writeFile(target, "[]");
        await files.symlink(target, good);
      }
      const child = mockRunner();
      const pending = evaluateSkill(request, root);
      await runnerStarted();
      expect(vi.mocked(spawn).mock.calls[0][1]).toContain(good);
      child.stdout.emit("data", "{}");
      child.emit("close", 0);
      await expect(pending).resolves.toEqual({});
    } finally {
      await files.rm(root, { recursive: true, force: true, maxRetries: 3 });
    }
  });

  it("skips a failed file probe and checks the next candidate", async () => {
    regular.mockReturnValue(true);
    vi.mocked(fs.statSync).mockImplementationOnce(() => {
      throw new Error("unavailable");
    });
    const child = mockRunner();
    const pending = evaluateSkill({ skill_name: "fixture" }, "/repo");
    await runnerStarted();
    expect(vi.mocked(spawn).mock.calls[0][1][0]).toBe(
      path.join("/repo", "vendor", "anthropic-skills", "run_loop.py")
    );
    child.stdout.emit("data", "{}");
    child.emit("close", 0);
    await expect(pending).resolves.toEqual({});
  });

  it("does not probe any commands when the package has no runner", async () => {
    await expect(
      evaluateSkill({ skill_name: "fixture" }, "/repo")
    ).rejects.toThrow("run_loop.py");
    expect(execFile).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
    expect(spawn).not.toHaveBeenCalled();
  });

  it("checks the two commands concurrently and stops when cancelled during setup", async () => {
    const { execFile: standIn } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process"
      );
    useSkillFixture();
    const controller = new AbortController();
    const closed: Promise<void>[] = [];
    vi.mocked(execFile).mockImplementation((_cmd, _args, opts, callback) => {
      const child = standIn(
        process.execPath,
        ["-e", "setTimeout(()=>{},5000)"],
        opts,
        callback
      );
      closed.push(
        new Promise<void>((resolve) => child.once("close", () => resolve()))
      );
      return child;
    });
    const pending = evaluateSkill(
      { skill_name: "skill-a", signal: controller.signal },
      "/repo"
    );
    expect(closed).toHaveLength(2);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    await Promise.all(closed);
    expect(spawn).not.toHaveBeenCalled();
    expect(spawnSync).not.toHaveBeenCalled();
  });

  it("falls back to python and returns all missing tools if neither interpreter is available", async () => {
    useSkillFixture();
    mockCommands(() => false);
    await expect(
      evaluateSkill({ skill_name: "skill-a" }, "/repo")
    ).rejects.toThrow("Python (python3 or python), Claude CLI (claude)");
    expect(execFile).toHaveBeenCalledTimes(3);
    expect(spawn).not.toHaveBeenCalled();

    mockCommands((command) => command !== "python3");
    const child = mockRunner();
    const pending = evaluateSkill({ skill_name: "skill-a" }, "/repo");
    await runnerStarted();
    expect(vi.mocked(spawn).mock.calls[0][0]).toBe("python");
    child.stdout.emit("data", "{}");
    child.emit("close", 0);
    await expect(pending).resolves.toEqual({});
  });

  it("checks the legacy runner's SDK before launching", async () => {
    regular.mockImplementation(
      (target) => !norm(String(target)).endsWith("/scripts/run_loop.py")
    );
    mockCommands((_, args) => args[0] !== "-c");
    await expect(
      evaluateSkill({ skill_name: "fixture" }, "/repo")
    ).rejects.toThrow('Python package "anthropic"');
    expect(spawn).not.toHaveBeenCalled();
  });

  it("cancels a running child using the request signal", async () => {
    const { spawn: spawnStandIn } =
      await vi.importActual<typeof import("node:child_process")>(
        "node:child_process"
      );
    regular.mockReturnValue(true);

    const controller = new AbortController();
    let closed: Promise<void> | undefined;
    vi.mocked(spawn).mockImplementationOnce((_cmd, _args, options) => {
      const child = spawnStandIn(
        process.execPath,
        ["-e", "setTimeout(() => {}, 5000)"],
        {
          signal: options?.signal,
        }
      );
      closed = new Promise<void>((resolve) =>
        child.once("close", () => resolve())
      );
      return child;
    });
    const pending = evaluateSkill(
      { skill_name: "guide", signal: controller.signal },
      "/repo"
    );
    await runnerStarted();
    expect(closed).toBeDefined();
    controller.abort();
    await expect(pending).rejects.toThrow("Evaluation cancelled");
    await closed;
    expect(execFile).toHaveBeenCalledWith(
      "claude",
      ["--version"],
      expect.objectContaining({ timeout: 5000, signal: controller.signal }),
      expect.any(Function)
    );
  });

  it.each(['[{"scores":{}}]', "null", "42", '"{}"'])(
    "requires the evaluation result to be an object, rejecting %s",
    async (text) => {
      regular.mockReturnValue(true);

      const proc = mockRunner();
      const pending = evaluateSkill(
        { skill_name: "fixture", eval_set_path: "evals/fixture.json" },
        "/repo"
      );
      await runnerStarted();
      proc.stdout.emit("data", text);
      proc.emit("close", 0);
      await expect(pending).rejects.toThrow("no JSON results");
      expect(vi.mocked(spawn).mock.calls[0][1]).toContain(
        path.resolve("/repo", "evals/fixture.json")
      );
    }
  );

  it("reports missing dependencies", () => {
    vi.mocked(spawnSync).mockReturnValue({ status: 1 } as any);
    regular.mockReturnValue(false);
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);

    const result = checkEvaluatePrerequisites("/repo");
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("Python (python3 or python)");
    expect(result.missing).toContain("Claude CLI (claude)");
    expect(result.missing.join(" ")).toContain("run_loop.py");
  });

  it("detects the current Anthropic skill-creator run_loop layout", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);

    vi.mocked(spawnSync)
      .mockReturnValueOnce({ status: 0 } as any)
      .mockReturnValueOnce({ status: 0 } as any)
      .mockReturnValueOnce({ status: 0 } as any);

    regular.mockImplementation((target: any) =>
      norm(String(target)).endsWith(
        "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
      )
    );

    const result = checkEvaluatePrerequisites("/repo");

    expect(result.ok).toBe(true);
    expect(result.runLoopInvocation).toBe("module");
    expect(result.runLoopPath).toBe(
      path.join(
        "/repo",
        "vendor",
        "anthropic-skills",
        "skills",
        "skill-creator",
        "scripts",
        "run_loop.py"
      )
    );
    expect(result.runLoopCwd).toBe(
      path.join(
        "/repo",
        "vendor",
        "anthropic-skills",
        "skills",
        "skill-creator"
      )
    );
  });

  it("requires API-key style auth in legacy run_loop layout", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", undefined);

    vi.mocked(spawnSync)
      .mockReturnValueOnce({ status: 0 } as any)
      .mockReturnValueOnce({ status: 0 } as any)
      .mockReturnValueOnce({ status: 0 } as any);

    regular.mockImplementation((target: any) =>
      norm(String(target)).endsWith("vendor/anthropic-skills/run_loop.py")
    );

    const result = checkEvaluatePrerequisites("/repo");
    expect(result.ok).toBe(false);
    expect(result.missing).toContain("ANTHROPIC_API_KEY environment variable");
  });

  it("runs scripts.run_loop and parses multiline JSON output", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: path.join("/repo", "skills", "skill-a"),
        eval_set_path: path.join("/repo", "evals", "skill-a.json"),
        max_iterations: 2,
        holdout: 0.25,
        trigger_threshold: 0.7,
        description_override: "override description",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit(
      "data",
      `{
  "best_description": "best",
  "scores": {
    "baseline": 0.5
  },
  "iteration_history": []
}\n`
    );
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({
      best_description: "best",
      scores: { baseline: 0.5 },
      iteration_history: [],
    });

    expect(spawn).toHaveBeenCalledWith(
      "python3",
      [
        "-m",
        "scripts.run_loop",
        "--skill-path",
        path.join("/repo", "skills", "skill-a"),
        "--eval-set",
        path.join("/repo", "evals", "skill-a.json"),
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
        "override description",
        "--max-iterations",
        "2",
      ],
      {
        cwd: path.join(
          "/repo",
          "vendor",
          "anthropic-skills",
          "skills",
          "skill-creator"
        ),
        env: process.env,
      }
    );
  });

  it("rejects when child process emits error event", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.emit("error", new Error("spawn ENOENT"));

    await expect(promise).rejects.toThrow("Failed to start run_loop.py");
  });

  it("rejects when child process exits with non-zero code", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stderr.emit("data", "Something went wrong");
    proc.emit("close", 1);

    await expect(promise).rejects.toThrow("run_loop.py exited with code 1");
  });

  it("uses stdout when stderr is empty on non-zero exit", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", "stdout error details");
    proc.emit("close", 2);

    await expect(promise).rejects.toThrow("stdout error details");
  });

  it("shows 'No output' when both stdout and stderr are empty on failure", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.emit("close", 1);

    await expect(promise).rejects.toThrow("No output.");
  });

  it("requires an eval set when no default eval file exists", async () => {
    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return (
        value.endsWith(
          "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
        ) || value.endsWith("/skills/skill-a/SKILL.md")
      );
    });

    await expect(
      evaluateSkill(
        {
          skill_name: "skill-a",
          skill_path: "/repo/skills/skill-a",
        },
        "/repo"
      )
    ).rejects.toThrow("Provide eval_set_path");
    expect(execFile).not.toHaveBeenCalled();
  });

  it("rejects when prerequisites are not met", async () => {
    regular.mockReturnValue(false);

    await expect(
      evaluateSkill(
        { skill_name: "skill-a", eval_set_path: "/repo/evals/skill-a.json" },
        "/repo"
      )
    ).rejects.toThrow("Missing requirements");
  });

  it("rejects when skill SKILL.md does not exist", async () => {
    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return value.endsWith(
        "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
      );
    });

    await expect(
      evaluateSkill(
        { skill_name: "missing-skill", eval_set_path: "/repo/evals/x.json" },
        "/repo"
      )
    ).rejects.toThrow("does not contain SKILL.md");
  });

  it("rejects when explicit eval_set_path does not exist", async () => {
    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return (
        value.endsWith(
          "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
        ) || value.endsWith("/skills/skill-a/SKILL.md")
      );
    });

    await expect(
      evaluateSkill(
        {
          skill_name: "skill-a",
          skill_path: "/repo/skills/skill-a",
          eval_set_path: "/nonexistent/eval.json",
        },
        "/repo"
      )
    ).rejects.toThrow("eval_set_path does not exist");
  });

  it("parses JSON embedded in non-JSON output", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit(
      "data",
      'Some log output\n{"best_description": "desc"}\nMore log output\n'
    );
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({ best_description: "desc" });
  });

  it("parses JSON from last line when embedded parse fails", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", 'log line 1\nlog line 2\n{"scores":{"a":1}}\n');
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({ scores: { a: 1 } });
  });

  it("rejects when output contains no valid JSON", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", "not json at all\njust text\n");
    proc.emit("close", 0);

    await expect(promise).rejects.toThrow("no JSON results were found");
  });

  it("rejects when output is empty", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.emit("close", 0);

    await expect(promise).rejects.toThrow("produced no JSON output");
  });

  it("uses legacy script invocation path", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");

    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return (
        value.endsWith("vendor/anthropic-skills/run_loop.py") ||
        value.endsWith("/skills/skill-a/SKILL.md") ||
        value.endsWith("/repo/evals/skill-a.json")
      );
    });

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
        eval_set_path: "/repo/evals/skill-a.json",
        max_iterations: 3,
        model: "opus",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", '{"best_description": "legacy"}\n');
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({ best_description: "legacy" });

    expect(spawn).toHaveBeenCalledWith(
      "python3",
      expect.arrayContaining([
        "--skill-name",
        "skill-a",
        "--max-iterations",
        "3",
        "--model",
        "opus",
      ]),
      expect.objectContaining({ cwd: "/repo" })
    );
  });

  it("preserves legacy defaults without forwarding unset arguments", async () => {
    regular.mockImplementation(
      (file) => !norm(String(file)).endsWith("/scripts/run_loop.py")
    );
    const child = mockRunner();
    const pending = evaluateSkill({ skill_name: "skill-a" }, "/repo");
    await runnerStarted();
    expect(vi.mocked(spawn).mock.calls[0][1]).toEqual([
      path.join("/repo", "vendor", "anthropic-skills", "run_loop.py"),
      "--skill-name",
      "skill-a",
    ]);
    child.stdout.emit("data", "{}");
    child.emit("close", 0);
    await expect(pending).resolves.toEqual({});
  });

  it("uses default skill path when skill_path not provided", async () => {
    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return (
        value.endsWith(
          "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
        ) ||
        value.endsWith("skills/my-skill/SKILL.md") ||
        value.endsWith("/repo/evals/my-skill.json")
      );
    });

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "my-skill",
        eval_set_path: "/repo/evals/my-skill.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", '{"best_description": "found"}\n');
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({ best_description: "found" });
  });

  it("detects missing anthropic package in legacy layout", () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "test-key");

    vi.mocked(spawnSync)
      .mockReturnValueOnce({ status: 0 } as any) // python3 --version
      .mockReturnValueOnce({ status: 0 } as any) // claude --version
      .mockReturnValueOnce({ status: 1 } as any); // python3 -c "import anthropic"

    regular.mockImplementation((target: any) =>
      norm(String(target)).endsWith("vendor/anthropic-skills/run_loop.py")
    );

    const result = checkEvaluatePrerequisites("/repo");
    expect(result.ok).toBe(false);
    expect(result.missing).toContain(
      'Python package "anthropic" (install with: pip install anthropic)'
    );
  });

  it("handles SKILL.md suffix in skill_path", async () => {
    useSkillFixture();

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a/SKILL.md",
        eval_set_path: "/repo/evals/skill-a.json",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", '{"best_description": "from-skillmd"}\n');
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({
      best_description: "from-skillmd",
    });
  });

  it("finds eval set in default candidate paths", async () => {
    regular.mockImplementation((target: any) => {
      const value = norm(String(target));
      return (
        value.endsWith(
          "vendor/anthropic-skills/skills/skill-creator/scripts/run_loop.py"
        ) ||
        value.endsWith("/skills/skill-a/SKILL.md") ||
        value.endsWith("/skills/skill-a/eval-set.json")
      );
    });

    const proc = mockRunner();

    const promise = evaluateSkill(
      {
        skill_name: "skill-a",
        skill_path: "/repo/skills/skill-a",
      },
      "/repo"
    );
    await runnerStarted();

    proc.stdout.emit("data", '{"scores":{}}\n');
    proc.emit("close", 0);

    await expect(promise).resolves.toEqual({ scores: {} });
  });
});
