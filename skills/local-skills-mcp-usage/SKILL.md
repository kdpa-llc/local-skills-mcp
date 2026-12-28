---
name: local-skills-mcp-usage
description: "Operational guide for using Local Skills MCP in day-to-day projects. Use when asked: where skills should live (~/.claude/skills, ./.claude/skills, ./skills, SKILLS_DIR); directory precedence and override rules; how to configure local-skills-mcp in Claude Code mcp.json; fastest way to create a new skill folder and make it discoverable; how to add project skills to git so the team gets them; or how Local Skills MCP hot-reloads skill edits without restarting."
---

# Using Local Skills MCP

Help the user find, configure or share a local skill. Check the client's
server command, working directory and configured skill roots first. Keep
existing client entries when changing configuration. Avoid exposing unrelated
settings, credentials or private skill contents in output.

## Find and use an existing skill

1. Call `search_skills` with a short query, for example
   `{"query":"release notes","limit":10}`. Omit the query to browse by name.
   It searches directory names, YAML titles and descriptions. If too many
   results match, set `match` to `all` for every term or `phrase` for a literal
   substring within one field.
2. Call `get_skill` with the exact directory key from the result, for example
   `{"skill_name":"release-notes"}`. Use this key even if the display title is
   different. Read the instructions before using the skill. Search leaves out
   skills that only the user may start. If the user names one, pass that name
   directly to `get_skill`.
3. If the instructions refer to a template or example, use `list_skill_files`
   with the same `skill_name`. Include `relative_path` to browse a subfolder.
   Pass a returned file path straight to `get_skill_file`, for example
   `{"skill_name":"release-notes","relative_path":"examples/short.md"}`.

Both search and file listings return 50 items by default, up to 200 per page.
If there are more matches, pass `next_offset` back as `offset` with the same
query or folder. Text-only clients can follow the continuation hint. Listings
omit dot-prefixed entries. Each text read is limited to 256 KiB. For larger
references, set `max_bytes` to a suitable page size such as 16384. Pass the
returned `next_offset` as `offset` along with `version`. If the file changes,
discard the partial text and restart from zero without a version token.

## Choose a location

| Use case                                     | Suggested parent directory                                    |
| -------------------------------------------- | ------------------------------------------------------------- |
| Personal skills across projects              | `~/.claude/skills`                                            |
| Shared skills in a repository                | `./skills` or `./.claude/skills`                              |
| A team library elsewhere                     | An absolute path supplied with `--dir`                        |
| Project conventions in `.codex` or `.agents` | `./.codex/skills` or `./.agents/skills` with `--project-dirs` |

Use a trusted parent directory containing one folder per skill. A skill folder
or its `SKILL.md` can be linked elsewhere. Check the link targets and keep
private or unrelated files outside the skill and linked source directories.

## Create and check a skill

From a project root, create `skills/release-notes/SKILL.md`. Use exactly
that filename. Put the following Markdown in the file.

```markdown
---
name: release-notes
description: Drafts release notes from merged changes. Use when preparing a release or changelog.
---

Group the supplied changes by user-visible effect. Put breaking changes first.
Include a migration step when one is known.
```

Check just this project and inspect the skill locally, without a model.

```bash
local-skills-mcp --only-dir ./skills --check
local-skills-mcp --only-dir ./skills --list
local-skills-mcp --only-dir ./skills --search "release notes"
local-skills-mcp --only-dir ./skills --show release-notes
local-skills-mcp --only-dir ./skills --files release-notes
```

Use `--show release-notes --path SKILL.md` to inspect the raw document.
For large references use `--max-bytes` and resume with `--offset` and
`--file-version` from the hint. Fix validation errors. Use `validate_skill` for one discovered skill, or load
`skill-creator` for guidance on writing the description and instructions.
For a shared skill, check `git status --short -- skills/release-notes` and
`git check-ignore -v skills/release-notes/SKILL.md` if it is missing.
Include any required examples or templates in the same change. Follow the
project's workflow for committing and sharing it.

## Configure the client

Use Node.js 22 or newer. A global installation provides the
`local-skills-mcp` command. Verify the executable from the same environment
that launches the client.

```bash
npm install -g local-skills-mcp
local-skills-mcp --version
local-skills-mcp --help
```

Some clients have a command that adds a server.

```bash
claude mcp add --scope user local-skills -- local-skills-mcp --compact
codex mcp add local-skills -- local-skills-mcp --compact
copilot mcp add local-skills -- local-skills-mcp --compact
gemini mcp add --scope user local-skills local-skills-mcp -- --compact
```

For clients accepting `mcpServers` JSON, including a Claude Code project
`.mcp.json`, merge the entry into the existing configuration. This example
uses an explicit team path alongside the bundled skills. Replace the path
with the user's actual directory.

```json
{
  "mcpServers": {
    "local-skills": {
      "command": "local-skills-mcp",
      "args": [
        "--no-default-dirs",
        "--dir",
        "/absolute/path/to/team-skills",
        "--compact"
      ]
    }
  }
}
```

For a source checkout, run `npx --yes npm@11 ci` and `npm run build` in the
checkout. Set the command to `node` and add the absolute path to `dist/bin.js`
as the first argument. Relative skill paths use the server's working directory.
If the client cannot find the command, set it to the absolute path of `node`
and pass the absolute path to `dist/bin.js` as the first argument. `npm root -g`
prints the folder that holds an installed package.

By default the tool description lists the skills and shortens the text of a
large catalog. `--compact` leaves the list out. In both cases, use
`search_skills` to find a skill by keyword. Search, reading and validation
work without a provider.

With `--prompts` or `LOCAL_SKILLS_PROMPTS=1` a user can choose a skill from
an MCP client's prompt menu. They can supply a `task`. It replaces `$ARGUMENTS`
in the instructions or goes at the end. The client decides when to send that
message to the model.
With `--resources` a user can attach the raw skill Markdown in a resource
picker or follow a link from `list_skill_files` to a supporting file.
With `--native-skills`, Claude Code 2.1.331 or later loads the skills as its own
commands, named `/<server>:<skill>`. Combine it with `--compact` and `--only-dir`
so that no skill is listed twice. If a skill is missing there, run
`--check --native-skills` for the reason. The command uses the `name` in the
header, so two skills cannot share one.
Add `--watch` for clients that support menu change notifications. The default
interval is five seconds. A compact server without either picker needs no polling.

## Diagnose missing or unexpected skills

Use `--check` with the same working directory, flags and directory environment
as the client. Add `--json` for a machine-readable report. Compare the winning
paths and overrides. Warnings are advisory. An empty catalog, a discovery error
or an invalid active skill produces a nonzero exit status.

Later roots override earlier copies of the same directory name. The order
from lowest to highest priority is as follows.

1. Bundled skills unless `--no-builtins` is set.
2. Existing `~/.claude/skills`, `./.claude/skills` and `./skills` unless
   `--no-default-dirs` is set.
3. `SKILLS_DIRS` paths followed by each `--dir` argument. Separate environment
   paths with a colon on macOS/Linux or a semicolon on Windows.
4. The legacy `SKILLS_DIR` path.
5. With `--project-dirs`, the working directory's `.claude/skills`,
   `.codex/skills`, `.agents/skills` and `skills`. This step is skipped when
   the working directory is the home directory.

A directory repeated later keeps its last position. To restrict discovery to
specific roots, use `--only-dir` for each folder. This ignores inherited
directories, defaults and built-ins. Omit `--project-dirs` and `--dir`
when using this mode.

- **Grouped skills.** Add `--recursive` for nested groups. Each skill ends
  the traversal at its own folder. Use `--max-depth 2` to allow two levels of
  groups. Use `--include-hidden .system` to allow that hidden group. Both
  options enable recursion.
- **Edits.** Call `get_skill` again to read the current prompt. Search
  refreshes the catalog and reuses unchanged metadata. A client can cache
  tool descriptions, so use a fresh search to verify a description change.
- **New directories.** A new skill inside an existing root is discoverable
  on the next scan. For a new default root absent at startup, restart the
  server, enable `--watch` or add an explicit `--dir`. Reconnect after changing
  server flags or the executable.
- **Old versions.** Check `--help` on the actual executable. If an option or
  tool is missing, compare that version with the checkout the user expects.
