# Developer guide

## Run a checkout

Use a current patch of Node.js 22, 24 or 26 and npm 11 to match CI. A normal
checkout includes everything needed for the server, tests and offline checks.

```bash
git clone https://github.com/kdpa-llc/local-skills-mcp.git
cd local-skills-mcp
npx --yes npm@11 ci
npm run build
node dist/bin.js --version
node dist/bin.js --only-dir ./skills --check
npm test
```

`npm ci` installs the dependencies in [package-lock.json](../package-lock.json).
The `prepare` script sets up Git hooks. Run the build explicitly before
launching the server or packing a release.

The catalog check prints the selected skills, source files, overrides and
validation findings. The command above targets only the three shipped skills. Try the
[quick start](../QUICK_START.md) for a complete skill with a reference file.

The [optional evaluator](API.md#evaluate_skill) requires a separate submodule
and provider setup. Tests use simulated responses and a local Node process
for cancellation. The CLI check and catalog benchmark work locally and
never need provider credentials.

## Edit and run

```bash
# Terminal 1
npm run watch

# Terminal 2
npm run test:watch
```

This is an ES module package. Use `.js` extensions for relative imports from
TypeScript so emitted modules resolve directly in Node. [tsconfig.build.json](../tsconfig.build.json)
emits runtime files and declarations into `dist/`. `npm run typecheck` also
checks the test sources.

Point an MCP client at your built entry point. For a controlled test, start
with one fixture directory using `--only-dir`.

```json
{
  "mcpServers": {
    "local-skills-dev": {
      "command": "node",
      "args": [
        "/absolute/path/to/local-skills-mcp/dist/bin.js",
        "--only-dir",
        "/absolute/path/to/fixtures",
        "--no-eval"
      ]
    }
  }
}
```

After a server code edit, rebuild and reconnect the client to start a new
process. After editing a skill inside a configured directory, call
`search_skills` or `get_skill` again. If your client caches tool descriptions,
use the search response to verify a description edit. Add `--watch` to test
MCP change notifications. The separate `npm run watch` command recompiles
TypeScript when source files change.

## Where to make changes

The [architecture guide](ARCHITECTURE.md) maps each module and describes the
refresh behavior. The [API reference](API.md) describes each wire response and
the library exports.

- **Add a tool.** Define its schema in [tool-definitions.ts](../src/tool-definitions.ts)
  and register its handler in [index.ts](../src/index.ts).
  Check untrusted arguments in the handler, including calls made without a prior
  `tools/list`. Return an MCP error result on failed calls. Keep the text result
  useful to clients that ignore structured output.
- **Change discovery.** Exercise clashing directory names, roots added or removed
  between calls, symlinks, and grouped skills. Disk scheduling must leave
  precedence deterministic. Keep a test for both cold and repeated requests.
- **Change parsing.** Keep metadata reads, prompt loads and validation in sync.
  Exercise LF, CRLF, the UTF-8 byte limit, and delimiters split between chunks.
- **Change a shipped skill.** Check the files in [skills](../skills) offline
  with `node dist/bin.js --only-dir ./skills --check`. The
  [eval sets](../evals) describe when the skills should trigger. Run
  `npm run skills:check` to validate the example queries and labels offline.

## Test the behavior

| Command                     | What it covers                                                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| `npm run verify`            | Build, type checks, lint, formatting, coverage, offline scripts, shipped skills and documentation |
| `npm test`                  | One Vitest run, including integration and stdio tests                                             |
| `npm run test:unit`         | All suites except integration and end-to-end                                                      |
| `npm run test:integration`  | Multiple operations sharing real filesystem fixtures                                              |
| `npm run test:e2e`          | SDK client and standalone CLI commands against the compiled entry point                           |
| `npm run test:coverage`     | V8 coverage, including HTML and JSON in `coverage/`                                               |
| `npm run test:scripts`      | Package metadata, benchmarks, CI evidence, evaluation helpers and Markdown links                  |
| `npm run verify:package`    | Build and install a temporary npm tarball, then exercise its CLI, library and guides              |
| `npm run benchmark:cli`     | Fresh executable startup for help, version and offline validation                                 |
| `npm run benchmark:catalog` | Synthetic discovery, search and prompt timings                                                    |

To work on a single case, use Vitest's file and test-name filters.

```bash
npm test -- src/skill-catalog.test.ts
npm test -- src/index.test.ts -t search_skills
```

The [global setup](../vitest.global-setup.ts) rebuilds missing or outdated
runtime output before tests. It checks compiler configuration as well as source
timestamps. Use `npm run build` explicitly if your checkout tool preserves old
timestamps or after renaming files.

Create fixtures in a fresh temporary directory. Close the transport and remove
only that directory in teardown. For subprocess and permission errors, use
controlled mocks instead of depending on credentials, user directories or
the machine's file permissions. Preserve the real SDK round trip for protocol
behavior. The [package smoke test](../scripts/README.md#smoke-packagemjs) also
checks the installed binary outside the checkout.

## Troubleshooting

- **The process waits silently.** A stdio server waits for requests. Use
  `--check` for a one-shot diagnostic and `--check --json` for scripts. Send
  any server logs to stderr. Extra stdout breaks the protocol.
- **A skill has the wrong contents.** Run `--check` with your client's
  working directory, environment and flags. Look for the winning path and
  overridden files. The lookup key is the directory name.
- **A command works only from the project root.** Use absolute paths for the
  entry point and `--dir`. Relative roots are resolved from the server process's
  working directory. The [root order](../README.md#directories-and-overrides)
  also includes configured environment variables.
- **The built server works but an install fails.** Inspect the contents with
  `npm pack --dry-run --ignore-scripts` and run the package smoke test. Runtime imports must be
  in `dependencies` and shipped files must be in the package allowlist.
- **Investigating a slow search.** Follow the
  [benchmark steps](../scripts/README.md#benchmark-catalogmjs). Keep the Node
  version and filesystem fixed. Measure a first search separately from reuse
  of metadata in the same process.

## Before opening a pull request

Run the local checks together after installing dependencies. No provider
credentials, external evaluation or package publication are involved.

```bash
npm run verify
```

TypeDoc generates `docs/api/` from the public entry point. Keep generated
documentation and coverage reports out of Git. For a package or runtime change,
also verify the packed install. See [Contributing](../CONTRIBUTING.md) for
commit conventions and [Publishing](../PUBLISHING.md) for release details.
