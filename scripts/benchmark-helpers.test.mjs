import assert from "node:assert/strict";
import { test } from "node:test";
import { benchmarkOptions, measure } from "./benchmark-helpers.mjs";

test("local benchmark arguments control sample counts and reject invalid input", () => {
  assert.equal(benchmarkOptions("cli", []).runs, 7);
  const options = benchmarkOptions("catalog", [
    "--samples",
    "--runs",
    "12",
    "--long-descriptions",
    "--compare=path with spaces/index.js",
  ]);
  assert.equal(options.runs, 12);
  assert.equal(options.samples, true);
  assert.equal(options["long-descriptions"], true);
  assert.equal(options.compare, "path with spaces/index.js");
  for (const flag of [
    "--runs=0",
    "--runs=2.5",
    "--runs=9007199254740992",
    "--compare=",
    "--long-descriptions",
    "--bad",
  ])
    assert.throws(() => benchmarkOptions("cli", [flag]));
});

test("alternates runs, verifies warm-ups and reports the median of just the timed samples", async () => {
  const order = [];
  const options = { runs: 2, samples: true };
  const result = await measure(
    { current: "A", baseline: "B" },
    (value) => ({ lookup: async () => value }),
    (name, value) => {
      assert.equal(name, "lookup");
      order.push(value);
    },
    options
  );
  assert.deepEqual(order, ["B", "A", "A", "B", "B", "A"]);
  assert.equal(result.runs, 2);
  for (const key of ["current", "baseline"]) {
    const samples = result.samplesMs[key].lookup;
    assert.equal(samples.length, 2);
    assert.equal(
      result.medianMs[key].lookup,
      Number(((samples[0] + samples[1]) / 2).toFixed(2))
    );
  }
});

test("omits raw timings by default and refuses to time an incorrect operation", async () => {
  const measureValue = (value) =>
    measure(
      { current: value },
      (x) => ({ check: () => x }),
      (_, x) => assert.equal(x, "correct"),
      benchmarkOptions("cli", [])
    );
  const timing = await measureValue("correct");
  assert.ok(Number.isFinite(timing.medianMs.current.check));
  assert.equal(timing.samplesMs, undefined);
  await assert.rejects(measureValue("bad"), assert.AssertionError);
});
