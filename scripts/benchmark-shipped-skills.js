#!/usr/bin/env node

import { cli, median, runJob, summarizeRun } from "./shipped-skills.mjs";

export function benchmark(options) {
  return runJob("benchmark", runBenchmark, options);
}

async function runBenchmark({ args, skills, invoke }) {
  async function measure(skill) {
    const raw = [];
    const runs = [];
    for (let i = 0; i < args.repeats; i++) {
      const run = await invoke(skill, {
        label: `run_eval repeat ${i + 1}/${args.repeats}`,
      });
      raw.push(run);
      runs.push(summarizeRun(run, skill.cases));
    }
    const summary = {
      median_passed: median(runs, "passed"),
      median_total: median(runs, "total"),
      median_failed: median(runs, "failed"),
      median_false_positives: median(runs, "falsePositives"),
      median_false_negatives: median(runs, "falseNegatives"),
      median_score: median(runs, "score"),
      runs,
    };
    console.log(
      `[${skill.name}] median_passed=${summary.median_passed}/${summary.median_total} median_false_pos=${summary.median_false_positives} median_false_neg=${summary.median_false_negatives} median_score=${summary.median_score.toFixed(3)}`
    );
    return {
      skill: skill.name,
      description: skill.description,
      eval_set_size: skill.cases.length,
      summary,
      raw_runs: raw,
    };
  }

  const reports = [];
  for (let i = 0; i < skills.length; i += args.numWorkers) {
    const batch = skills.slice(i, i + args.numWorkers);
    // Do not remove shared temporary files while a sibling is still running.
    const results = await Promise.allSettled(batch.map(measure));
    for (const result of results) {
      if (result.status === "rejected") throw result.reason;
      reports.push(result.value);
    }
  }

  return {
    label: args.label || undefined,
    settings: {
      num_workers_skills: args.numWorkers,
      repeats: args.repeats,
      description_overrides_path: args.descriptionOverridesPath || undefined,
      local_skills_mcp_path: args.localSkillsMcpPath || undefined,
    },
    skills: reports,
  };
}

cli(import.meta.url, benchmark);
