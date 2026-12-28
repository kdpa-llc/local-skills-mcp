#!/usr/bin/env node

import {
  checkDescription,
  cli,
  median,
  runJob,
  summarizeRun,
} from "./shipped-skills.mjs";

export function optimize(options) {
  return runJob("optimize", runOptimization, options);
}

async function runOptimization({ args, skills, invoke }) {
  async function measure(skill, description, repeats, label) {
    const runs = [];
    for (let i = 0; i < repeats; i++) {
      const run = await invoke(skill, { description, label });
      runs.push(summarizeRun(run, skill.cases));
    }
    return {
      runs,
      median_passed: median(runs, "passed"),
      median_false_positives: median(runs, "falsePositives"),
    };
  }

  const reports = [];
  for (const skill of skills) {
    const baseline = await measure(
      skill,
      skill.description,
      args.calibrationRepeats,
      "baseline run_eval"
    );
    const loop = await invoke(skill, {
      loop: true,
      label: "run_loop optimization",
    });
    const proposal = loop.best_description ?? skill.description;
    let rejected;
    try {
      checkDescription(proposal, "The candidate");
    } catch (error) {
      rejected = error.message;
    }
    // Do not pay for a candidate that cannot win.
    const candidate =
      rejected || proposal === skill.description
        ? undefined
        : await measure(
            skill,
            proposal,
            args.candidateRepeats,
            "candidate run_eval"
          );
    const improved =
      candidate !== undefined &&
      (candidate.median_passed > baseline.median_passed ||
        (candidate.median_passed === baseline.median_passed &&
          candidate.median_false_positives < baseline.median_false_positives));
    const report = {
      skill: skill.name,
      baseline_description: skill.description,
      candidate_description: proposal,
      rejected,
      baseline,
      candidate,
      loop_result: {
        best_score: loop.best_score,
        best_train_score: loop.best_train_score,
        best_test_score: loop.best_test_score,
        iterations_run: loop.iterations_run,
        exit_reason: loop.exit_reason,
      },
      winner: improved ? "candidate" : "baseline",
      applied: args.apply && improved,
      eval_set_size: skill.cases.length,
    };
    reports.push(report);
    console.log(
      `[${skill.name}] baseline=${baseline.median_passed} candidate=${candidate?.median_passed ?? rejected ?? "unchanged"} winner=${report.winner}`
    );
  }

  return {
    settings: {
      apply: args.apply,
      num_workers: args.numWorkers,
      holdout: args.holdout,
      max_iterations: args.maxIterations,
      calibration_repeats: args.calibrationRepeats,
      candidate_repeats: args.candidateRepeats,
    },
    skills: reports,
  };
}

cli(import.meta.url, optimize);
