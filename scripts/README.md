# Scripts

This directory contains utility scripts for the project.

## generate-server-json.js

Generate the registry manifest from `package.json`. The release and publish
workflows use the same generator for the npm identifier, MCP name, description
and version.

```bash
# Preview JSON only. Leaves any existing file intact.
npm run --silent generate:server-json -- --stdout
# Write server.json at the repository root.
npm run generate:server-json
```

`server.json` is ignored by Git. Test the generator in a temporary project
with `node --test scripts/package.test.mjs`.

## check-npm-version.mjs

The [Publish workflow](../.github/workflows/publish.yml) pipes the public
npm package metadata into this script. It compares the release tag, package
identity and manifest fields with the exact version in the checkout. Only a
manual run uploads a missing version to npm. Invalid metadata stops the job.
A missing prerelease belongs to the Release workflow.

Run `node --test scripts/package.test.mjs` for offline fixtures covering
manual retries, prereleases and failed lookups. See the
[publishing guide](../PUBLISHING.md#recover-a-registry-update) for recovery.

## verify-links.js

Run `npm run verify:links` to check the guides offline. The checker parses
Markdown links, images and reference definitions. It resolves paths relative
to the source document and checks Markdown fragments against heading IDs,
including repeated headings and links to another guide. Inline and fenced code
examples are ignored. External URLs are skipped. Run the fixture tests with
`node --test scripts/verify-links.test.mjs`.

## benchmark-catalog.mjs

`npm run benchmark:catalog` builds the project and prints JSON timings. It
creates 500 temporary skills with 64 KiB prompts, measures eight operations
and removes the fixture. Each operation discards one warm-up sample and
reports the median of seven runs. `firstTen` and `firstKeyword` create
fresh loaders. `repeatedKeyword` and `repeatedMiss` reuse the loader and its metadata.
Add `--long-descriptions` to exercise longer metadata near the authoring limit.
`coldLoadOne` and `loadOne` measure the first and subsequent direct loads.
`coldLocateBatch` requests 32 distinct locations concurrently on a new loader.

To compare two revisions, first save a build of the baseline inside the
checkout, then make your changes. Keep the entire compiled module tree so
relative imports keep working. Choose a new output directory per baseline.

```bash
npm run build
mkdir -p .tmp
cp -R dist .tmp/baseline
# Make your changes, then compare both builds on the same files.
npm run benchmark:catalog -- --compare .tmp/baseline/skill-loader.js
npm run benchmark:catalog -- --long-descriptions --compare .tmp/baseline/skill-loader.js
```

Both loaders run in the same process with the same dependencies. The
benchmark alternates their order and verifies returned keys, ranking,
paths and prompt contents outside the measured interval. Keep other
disk-intensive tasks idle and compare repeated runs before drawing conclusions.
This benchmark uses local files only.

Both benchmarks accept `--runs N` to change the number of measured rounds.
Add `--samples` to include `samplesMs` arrays in run order alongside `medianMs`.
For example, `npm run --silent benchmark:catalog -- --runs 21 --samples`
prints JSON suitable for inspecting variation between runs.

## benchmark-cli.mjs

`npm run benchmark:cli` measures fresh Node processes for `--version`,
`--help` and a JSON catalog check on a single temporary skill. It uses
the same median and warm-up policy as the catalog benchmark. The process
environment excludes inherited skill directories. Each response is checked
before measuring the next run.

To compare a previous CLI, preserve its `package.json` beside the copied
`dist` directory. Both versions must support the three commands.

```bash
npm run build
mkdir -p .tmp/before-cli
cp package.json .tmp/before-cli/
cp -R dist .tmp/before-cli/dist
# Make your changes, then compare the two entry points.
npm run benchmark:cli -- --compare .tmp/before-cli/dist/bin.js
```

For an older build where `index.js` was the executable, supply its path
instead. Compare trusted local builds only. Benchmarks load or run that code.

## smoke-package.mjs

Run the same installed package check as CI with npm 11.

```bash
npm run verify:package
# Reuse a previously populated npm cache without network access.
npm run verify:package -- --offline
```

`verify-package.mjs` packs a fresh build and installs it outside the checkout
without development dependencies or lifecycle scripts. It runs the smoke test
and cleans up the temporary archive and installation, including on failure.
For an existing installation, run
`node scripts/smoke-package.mjs /path/to/node_modules/local-skills-mcp`.

The script checks the installed runtime modules and declarations against the
checkout, then compiles the TypeScript examples from the installed API guide
without ambient project types. It checks where dependencies resolve, imports
the library and runs the installed executable. It creates a project from the
quick start's Markdown, applies the documented client configuration and tests
all five MCP calls. It also exercises offline browsing, isolation, pagination,
UTF-8 reads, template completion, prompt and resource pickers, and validation.
The CI package job runs this check on Node 22, 24 and 26.

## Check evaluation inputs offline

```bash
npm run skills:check
npm run skills:check -- --skills skill-creator --eval-limit 4
npm run test:scripts
```

`skills:check` prints a JSON summary of the selected examples and how many
should trigger each skill. This mode needs no provider, submodule, API key or
build. It creates no temporary files and writes no reports. Adding `--check`
to either evaluation command below selects the same offline mode, even if
`--apply` is present. `test:scripts` uses simulated runner responses.

## benchmark-shipped-skills.js / optimize-shipped-skills.js

Measure and tune how reliably the bundled skills in `skills/` trigger.
These scripts use the [external evaluator](../docs/API.md#evaluate_skill).
Even a dry run can send data to a provider and incur charges.

Each script name matches the file it runs: `skills:benchmark-shipped` runs
`benchmark-shipped-skills.js`, and the `skills:optimize-shipped*` pair runs
`optimize-shipped-skills.js`, with `--apply` only on the non-dry-run form.

**Usage:**

```bash
npm run skills:benchmark-shipped      # Measure trigger rates as they stand
npm run skills:optimize-shipped:dry-run  # Propose better descriptions, change nothing
npm run skills:optimize-shipped       # Same, but write the winners to SKILL.md
```

Both commands validate the whole selection before launching Python. Each
query must be a unique, non-empty string with a boolean `should_trigger`.
The optional `--eval-limit` selects a balanced subset, with zero selecting
the full set. Temporary case files are removed when the job completes or
fails. Results must have one row per selected query, its original boolean
`should_trigger` label and a boolean `pass`. Incomplete runs cannot win.
The optimizer does not measure a candidate that is invalid or not new.

If a job fails or is stopped, `<report>.partial` keeps each finished run as a
line of JSON. If no session used a skill, a message asks you to check the
Claude CLI, because failed sessions count as sessions without the skill.

`--output` must be separate from the inputs. The optimizer checks every
winning replacement against its original before editing, then stages the
changes and report. If a rename fails, it attempts to restore earlier edits.
If a concurrent change prevents restoration, the error lists where the
originals were retained. An interruption of the process itself can still
leave a partially applied batch.

| Options                                                                                                       | Applies to                                                      |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `--skills a,b`, `--model`, `--eval-limit`, `--runs-per-query`, `--timeout`, `--trigger-threshold`, `--output` | Both commands                                                   |
| `--num-workers`                                                                                               | Parallel skills in a benchmark, Python workers for optimization |
| `--description-overrides`, `--repeats`, `--label`                                                             | Benchmark                                                       |
| `--max-iterations`, `--holdout`, `--calibration-repeats`, `--candidate-repeats`, `--apply`                    | Optimization                                                    |

Supply overrides as a JSON object keyed by directory name. Use `--check`
with those options to verify them before a provider run.

### Evaluation files

| Path                 | Contents                     | Tracked in git |
| -------------------- | ---------------------------- | -------------- |
| `evals/<skill>.json` | Curated eval set (input)     | Yes            |
| `evals/results/`     | Benchmark artifacts (output) | No             |

Each `evals/<skill>.json` is a hand-maintained list of `{ query, should_trigger }`
cases, named after the skill directory it covers. Both scripts use
`evals/<skill_name>.json`. The MCP tool also checks
[skill-local paths](../docs/API.md#evaluate_skill). Run artifacts land in
`evals/results/`, which is gitignored — keep generated output out of the inputs.
