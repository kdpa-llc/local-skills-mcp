---
name: local-skills-mcp-guide
description: "Repository implementation guide for the local-skills-mcp codebase. Use when asked: how src/index.ts and src/skill-loader.ts work together; where MCP tool handlers are defined and registered; how getAllSkillsDirectories priority and override behavior works; how local-skills-mcp discovers skills and merges metadata across directories; where validate_skill and evaluate_skill are implemented in this repository; or how integration tests are structured in this local-skills-mcp project."
---

# Working on the Local Skills MCP repository

Use this guide for implementation questions about `kdpa-llc/local-skills-mcp`.
For client setup and where to put skills, use `local-skills-mcp-usage`. For
writing or improving a skill, use `skill-creator`.

Start with the version in the user's checkout. Check the relevant module and
its tests before describing behavior. Installed versions can differ from the
checkout. Cite the file and function behind each answer.

## Follow a request

1. `src/bin.ts` starts the npm executable. `src/cli-main.ts` runs `--list`,
   `--search`, `--show`, `--files` or `--check` locally, loading the server only for
   a stdio session. `src/index.ts` exports the library and retains direct CLI
   support. `src/cli.ts` parses flags and resolves directories.
2. `LocalSkillsServer` in `src/index.ts` registers the MCP list and call
   handlers. It checks arguments and formats responses. See
   `src/tool-definitions.ts` for tool schemas and annotations. A client can
   call a tool before listing tools. With `--prompts`, `src/skill-prompts.ts`
   registers `prompts/list` and `prompts/get` on the same server.
   With `--resources`, `src/skill-resources.ts` exposes Markdown documents
   and bounded reads of visible references using logical URIs. Name completion
   uses discovery without reading the Markdown. With `--native-skills`,
   `src/native-skills.ts` answers the MCP Skills extension, and
   `src/skill-manifest.ts` hashes the files and applies the format rules.
3. `SkillLoader` in `src/skill-loader.ts` manages the registry and resolves
   directory names. Its public methods load prompts, search, return locations
   and browse supporting files. `src/types.ts` describes the data structures.
4. `src/skill-discovery.ts` probes siblings concurrently, then applies results
   in traversal order. `src/skill-document.ts` parses YAML for the loader and
   validator. `src/skill-search.ts` scores matching metadata, using the word rules in
   `src/search-terms.ts`. `src/pagination.ts`
   defines page limits and continuation offsets.

## Explain discovery and overrides

`getAllSkillsDirectories` delegates to `resolveDirectories` in `src/cli.ts`.
With `--only-dir` the configured roots are exactly the repeated flag values.
Otherwise the order below goes from lowest to highest priority.

1. Bundled `skills/` unless `--no-builtins` is set.
2. Existing `~/.claude/skills`, `./.claude/skills` and `./skills` unless
   `--no-default-dirs` is set.
3. Entries in `SKILLS_DIRS` and then repeated `--dir` values.
4. Legacy `SKILLS_DIR`.
5. With `--project-dirs`, the working directory's `.claude/skills`,
   `.codex/skills`, `.agents/skills` and `skills` unless working from home.

The last occurrence of a repeated path wins. A directory containing a regular
`SKILL.md` is a leaf. Its directory name is the lookup key. Later matches
replace the entire skill, including metadata and references. A different YAML
`name` is a display title. It also finds the skill if no directory has that
name. Use `--check --json` to inspect winning paths, overridden copies and
authoring errors.

Recursion is opt-in. `--recursive` scans up to eight group levels by default.
`--max-depth` and `--include-hidden .system` also enable recursion. The latter
allows one hidden folder name and is repeatable. The scan tracks the shallowest
visit to each real group path per root so symlink cycles terminate.

## Explain refresh and search

- Concurrent requests can share a scan. A complete registry replaces the old
  one in a single step. Later roots can override an already known skill.
- Search and full tool listings reuse parsed metadata while the path, source
  and file revision remain unchanged. Failed reads can be retried. Header reads
  stop after the first line of the instructions. A header can have 64 KiB.
- `get_skill` always reads the current prompt. Flat lookups recheck the
  priority roots from last to first and batch simultaneous names. They index
  directory entries by root revision and probe only the chosen manifests.
  Recursive lookups rescan to account for new groups and ancestor skills.
- Compact `tools/list` skips discovery. Otherwise `get_skill` includes the
  names and descriptions. Unfiltered searches read headers for the requested
  page. Keyword searches rank complete metadata and return short excerpts.
- `src/skill-files.ts` resolves supporting files against the real skill
  directory and, for linked manifests, its source directory. `list_skill_files`
  inspects one directory. `get_skill_file` reads up to 256 KiB of UTF-8 text
  per request. Pass `max_bytes` to enable paging, use the returned `next_offset`
  as `offset` and repeat `version`. Configure trusted roots and symlink targets.
- `--watch` makes `src/catalog-watch.ts` compare the visible menus after client
  initialization. It notifies only the changed menus, ignores body-only edits
  and stops on disconnect. With `--compact` only an enabled prompt or resource
  picker can trigger polling.

## Validation and evaluation

`validate_skill` calls `src/skill-validator.ts` directly on the resolved file.
It can report malformed YAML even when prompt loading fails. Authoring rules
are stricter than loading. `src/skill-check.ts` checks all active skills and
reports overrides and discovery errors.

`evaluate_skill` delegates to `src/eval-runner.ts`. It uses a separate Python
runner from the source checkout's `vendor/anthropic-skills` submodule and an
authenticated Claude CLI. Evaluations may send information to an external
provider and incur charges. Use mocked tests for implementation work. The
server lists the tool only on macOS and Linux, and only if that runner is
present. With `--no-eval` it hides the tool and rejects direct evaluation calls.

## Verify a change

Use Node.js 22, 24 or 26 and npm 11. From the checkout, install dependencies once
and build before running the compiled entry point.

```bash
npx --yes npm@11 ci
npm run build
node dist/bin.js --only-dir ./skills --check
npm run typecheck
npm test
```

Choose the smallest test that reproduces the behavior. `src/index.test.ts`
covers handlers. `src/skill-catalog.test.ts` covers refresh and search.
`src/integration.test.ts` exercises multiple operations with real files.
`src/e2e.test.ts` launches the compiled server with the MCP SDK and tests
standalone CLI modes. `scripts/smoke-package.mjs` checks an installed tarball.
Use `npm run benchmark:catalog` for a synthetic, local performance comparison.

Consult `docs/API.md` for wire examples, `docs/ARCHITECTURE.md` for request
flow and `docs/DEVELOPER_GUIDE.md` for build and test commands.
