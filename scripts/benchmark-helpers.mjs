import { parseArgs } from "node:util";

export function benchmarkOptions(kind, args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      compare: { type: "string" },
      runs: { type: "string", default: "7" },
      samples: { type: "boolean", default: false },
      ...(kind === "catalog" && {
        "long-descriptions": { type: "boolean", default: false },
      }),
    },
  });
  if (values.compare !== undefined && !values.compare.trim())
    throw new Error("--compare requires a local build path");
  const runs = Number(values.runs);
  if (!/^[1-9]\d*$/.test(values.runs) || !Number.isSafeInteger(runs))
    throw new Error("--runs requires a positive integer");
  return { ...values, runs };
}

function median(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

// Compare builds on the same fixture, excluding result checks from the timing.
export async function measure(builds, operations, verify, { runs, samples }) {
  const variants = Object.entries(builds).map(([name, build]) => ({
    name,
    run: operations(build),
  }));
  const medianMs = Object.fromEntries(variants.map(({ name }) => [name, {}]));
  const samplesMs = Object.fromEntries(variants.map(({ name }) => [name, {}]));
  for (const operation of Object.keys(variants[0].run)) {
    for (const { name } of variants) samplesMs[name][operation] = [];
    for (let i = 0; i <= runs; i++) {
      // Alternate the starting build to balance cache and system load effects.
      for (const { name, run } of variants.reverse()) {
        const start = performance.now();
        const result = await run[operation]();
        const elapsed = performance.now() - start;
        verify(operation, result);
        if (i > 0) samplesMs[name][operation].push(elapsed); // discard warm-up
      }
    }
    for (const { name } of variants) {
      medianMs[name][operation] = Number(
        median(samplesMs[name][operation]).toFixed(2)
      );
    }
  }
  return { runs, medianMs, ...(samples && { samplesMs }) };
}
