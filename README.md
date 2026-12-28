<div align="center">

# 🎯 Local Skills MCP

**Find local skills, load instructions on demand, and browse their reference files from any MCP client.**

[![npm version][npm-version-badge]][npm-package]
[![npm downloads][npm-downloads-badge]][npm-package]
[![npm types][npm-types-badge]][npm-package]
[![License: MIT][license-badge]][license]
[![Node][node-badge]][nodejs]
[![MCP][mcp-badge]][mcp-protocol]

[![Release][release-badge]][release-workflow]
[![codecov][codecov-badge]][codecov]
[![CodeQL][codeql-badge]][codeql-workflow]

[![GitHub Stars][stars-badge]][stargazers]
[![GitHub Forks][forks-badge]][network]
[![GitHub Issues][issues-badge]][repo-issues]
[![GitHub Last Commit][commit-badge]][commits]
[![PRs Welcome][prs-badge]][contributing]

[Quick Start](#-quick-start) •
[Features](#-features) •
[Usage](#-usage) •
[FAQ](#-faq) •
[Contributing](#-contributing)

</div>

---

## 📑 Table of Contents

- [What is Local Skills MCP?](#what-is-local-skills-mcp)
- [✨ Features](#-features)
- [🚀 Quick Start](#-quick-start)
- [📝 SKILL.md Format](#-skillmd-format)
- [🎯 Usage](#-usage)
- [❓ FAQ](#-faq)
- [🤝 Contributing](#-contributing)

---

## What is Local Skills MCP?

Local Skills MCP is a [Model Context Protocol][mcp-protocol] server for folders of
`SKILL.md` files. Keep shared instructions in one place and use them from
multiple agents. A project can override a shared skill by using the same folder
name. The server communicates over standard input and output.

## ✨ Features

- Search directory names, titles and complete descriptions, including Unicode keywords.
- Browse results in pages. A large catalog is shortened to fit the tool list, and `--compact` leaves it out.
- Inspect skills from your terminal and read large UTF-8 references in pages.
- Use `--native-skills` to call skills as `/` commands in Claude Code, without copying them to its folders.
- Use `--prompts` for a prompt menu or `--resources` to attach Markdown and reference files.
- Combine personal, team and project skills. Follow symlinked skills and optionally scan groups.
- Check the active catalog offline, including validation errors and which copies won an override.

## 🚀 Quick Start

### 1. Install and check

Use Node.js 22 or newer. This checks only the bundled skills in a shell with no custom skills variables.

```bash
npm install -g local-skills-mcp
local-skills-mcp --version
local-skills-mcp --no-default-dirs --check
```

For a source checkout, use the same npm major as CI and build explicitly.

```bash
git clone https://github.com/kdpa-llc/local-skills-mcp.git
cd local-skills-mcp
npx --yes npm@11 ci
npm run build
node dist/bin.js --only-dir ./skills --check
```

### 2. Connect an MCP client

Some clients have a command for it:

```bash
claude mcp add --scope user local-skills -- local-skills-mcp --compact   # Claude Code
codex mcp add local-skills -- local-skills-mcp --compact                 # Codex
copilot mcp add local-skills -- local-skills-mcp --compact               # GitHub Copilot
gemini mcp add --scope user local-skills local-skills-mcp -- --compact   # Gemini CLI
```

For others, add this entry to the client's configuration:

```json
{
  "mcpServers": {
    "local-skills": {
      "command": "local-skills-mcp",
      "args": ["--compact"]
    }
  }
}
```

| Client                | Where to add it                                                                      |
| --------------------- | ------------------------------------------------------------------------------------ |
| Claude Desktop        | Settings > Developer > Edit Config                                                   |
| Cursor and Grok Build | `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project                             |
| Cline                 | MCP Servers > Configure > Configure MCP Servers                                      |
| VS Code               | Run `MCP: Add Server`, choose Command (stdio) and enter `local-skills-mcp --compact` |

`--compact` keeps tool descriptions short. For a source build, set `command` to
`node` and put the absolute path to `dist/bin.js` first in `args`. Use an
absolute `--dir` if your client starts the server outside your project. See the
[setup walkthrough](QUICK_START.md).

### 3. Try a skill

Ask your agent to search for `skill-creator` and load it. The bundled skills
also include `local-skills-mcp-usage` for setup and `local-skills-mcp-guide`
for repository internals.

## 📝 SKILL.md Format

Create `./skills/commit-helper/SKILL.md` in your project.

```markdown
---
name: commit-helper
description: Drafts a commit message from staged changes. Use when writing a Git commit.
---

Read the staged diff. Summarize the user-visible change in one line.
Mention any migration steps in the body.
```

All skill tools use the **directory name**. The `name` in the header can be
different, such as a title. The tools accept it too, as long as no directory has
that name.

Skills written for Claude Code work without changes. If `name` or `description`
is missing, the server uses the directory name and the first line of the
instructions. It also reads a value that lacks the quotes YAML requires, such as
`Use when: a build fails`. Other clients refuse such a skill, so check your
skills before you share them:

```bash
local-skills-mcp --only-dir ./skills --check
```

The check expects a lowercase name with digits and single hyphens (up to 64
characters) and a description of up to 1024 characters. The other
[Agent Skills fields](https://agentskills.io/specification) are optional. Any
other key gives a warning, because some clients ignore or reject it. Headers
can use LF or CRLF and an optional UTF-8 BOM. The header limit is 64 KiB.

## 🎯 Usage

### Browse from the terminal

Use these offline commands to see which skills are available, find one and
inspect its instructions. Each command prints its result and exits.

```bash
local-skills-mcp --only-dir ./skills --list --limit 10
local-skills-mcp --only-dir ./skills --search "commit message" --json
local-skills-mcp --only-dir ./skills --show commit-helper
```

Search matches any term by default and lists the best match first. It skips
words such as "how" and "the". Other forms of a word count too, so "deployment"
finds a skill that deploys, and "docs" finds one about documentation. If no
skill mentions a word, search looks for a likely typing mistake: "kuberntes"
finds Kubernetes, and the output says which word was used. Add `--match all` to
require every term across the name, title and description. Use `--match phrase`
to find the complete phrase within one field. The MCP tool accepts the same
`match` values.

`--list` and `--search` accept `--limit` and `--offset`. Pass `--json` to see
each match's source directory. `--show` prints just the instructions, as an
agent gets them, or the whole skill including its path and source with `--json`.
Only run `--show` where you want the prompt contents to appear. After a wrong
name, it suggests the closest ones. The server always requires the exact name to
load a skill.

### Browse reference files

Use `--files` to see the contents of one folder. Add `--path` to list a
subdirectory or read a file relative to the skill.

```bash
local-skills-mcp --only-dir ./skills --files commit-helper
local-skills-mcp --only-dir ./skills --show commit-helper --path SKILL.md
```

File reads preserve the original text and line endings, dropping a leading
UTF-8 BOM. A whole file must fit in 256 KiB. For larger files, start with
`--max-bytes 16384`. Follow the `--offset` and `--file-version` hint on stderr
to read the next page. With `--json`, use `next_offset` and `version` instead.
See [file reads and pagination](docs/API.md#get_skill_file).

### MCP tools

| Tool               | When to call it                                                                             |
| ------------------ | ------------------------------------------------------------------------------------------- |
| `search_skills`    | Find a skill by `query` or omit it to browse alphabetically.                                |
| `get_skill`        | Load the current prompt by its exact `skill_name`.                                          |
| `list_skill_files` | List one folder without reading file contents. Pass `relative_path` to open a subdirectory. |
| `get_skill_file`   | Read a UTF-8 reference. Set `max_bytes` to page through large files.                        |
| `validate_skill`   | Check a single file, even if its YAML is malformed.                                         |
| `evaluate_skill`   | Run the optional external evaluation loop. Listed only in a source checkout that has it.    |

Both lists accept `limit` (default 50, maximum 200) and zero-based `offset`.
Repeat the same call with the returned `next_offset` until that field is absent.
Text clients get a continuation hint. Results reflect the current files on each
request.

For a reference larger than 256 KiB, set `max_bytes` on `get_skill_file`.
Pass each returned `next_offset` as `offset` along with `version` to detect
edits. [See the file API](docs/API.md#get_skill_file).

### Use skills as commands in Claude Code

Claude Code 2.1.331 or later can load skills from an MCP server as if they were
its own. Add `--native-skills` and point the server at your shared folders.

```bash
claude mcp add --scope user team -- local-skills-mcp --native-skills --compact --watch --only-dir /path/to/team-skills
```

Type `/team:release-notes` to run a skill, or let Claude pick one that fits. The
part before the colon is the name you gave the server. `--compact` avoids
listing every skill a second time in the tool description. `--watch` announces
new skills and changes to a `SKILL.md` while a session is open.

- Claude Code already loads `~/.claude/skills` and the project's
  `.claude/skills`. `--only-dir` leaves them out, so they do not show up twice.
- To use the skills that your other agents share, set `--only-dir` to
  `~/.agents/skills`.
- Use the installed program, not `npx`. If a server takes over three seconds to
  start, Claude Code connects without the skills.
- Claude Code keeps the first 100 skills of each server. Directories with the
  highest priority come first. `search_skills` still finds the rest.
- The command uses the `name` in the header, even if the folder is called
  something else.
- A skill must follow the [Agent Skills format](https://agentskills.io/specification).
  `--check --native-skills` shows which skills are left out and why.

See [native skills](docs/API.md#native-skills) for the details.

### Choose a prompt by hand

For clients with a prompt menu, add `--prompts` to the server arguments and
reconnect. Choose a skill by its directory name and optionally supply a
`task`. The server returns the current instructions and task in a user
message. The task goes where the skill has `$ARGUMENTS`, or at the end. This
mode works alongside `--compact`. See the
[prompt API](docs/API.md#mcp-prompts).

### Keep a skill for direct requests

Add `disable-model-invocation: true` to the YAML header of a skill that an agent
should not start by itself, such as a deployment. Agents no longer see it in the
skill list, search results or resource menu. Ask for it by name, or choose it
from the prompt menu. `--list` still shows it. See
[how each tool treats it](docs/API.md#skills-only-a-person-may-start).

### Attach a document

Use `--resources` for clients with a resource picker. Select a skill to open
its Markdown, including YAML frontmatter. Clients that support template
completion can suggest skill names as you type. `list_skill_files` also returns
links to visible supporting files up to 256 KiB. The server uses the current
winning copy when the client opens a link. See [MCP resources](docs/API.md#mcp-resources).

### Refresh client menus

For clients that cache their menus, add `--watch` to receive MCP list change
notifications. The server checks for visible changes every five seconds.
`--compact` makes the tool list static. In that mode, watching runs only if
the prompt or resource picker is enabled. Watching is off by default.

### Directories and overrides

To use a fixed set of roots, pass `--only-dir` once per folder. This excludes
the built-ins, automatic locations, `SKILLS_DIRS`, `SKILLS_DIR` and inherited
project roots. Use it separately from `--dir` and `--project-dirs`.

When two skills have the same directory name, the last discovered copy wins.
The server considers roots in this order, from lowest to highest priority.

1. Skills bundled with the package
2. Existing `~/.claude/skills`, `./.claude/skills` and `./skills`
3. `SKILLS_DIRS` entries, then repeated `--dir` arguments in order
4. The legacy `SKILLS_DIR` path
5. With `--project-dirs`, the project's `.claude/skills`, `.codex/skills`, `.agents/skills` and `skills`, unless the working directory is home

Several agents share the skills in
[`~/.agents/skills`](https://agentskills.io/client-implementation/adding-skills-support).
The server does not scan that folder by default, because these agents would then
see the same skills twice. Add `--dir ~/.agents/skills` to include it. The server
expands the `~` itself.

`--check` shows the effective files and any copies they override. It also points
out broken links, and a folder that is a skill itself or needs `--recursive`. Add
`--json` for a machine-readable report. The check exits with status 1 for invalid
active skills, discovery errors or an empty catalog. Warnings are advisory.

| CLI flag                  | Environment variable           | Effect                                                                                                |
| ------------------------- | ------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `--only-dir <path>`       |                                | Use only the specified roots. Repeat to layer folders.                                                |
| `--dir <path>`            | `SKILLS_DIRS`                  | Add roots. Repeat the flag or separate environment entries with `:` on macOS/Linux or `;` on Windows. |
| `--no-default-dirs`       | `LOCAL_SKILLS_NO_DEFAULTS=1`   | Skip the standard home and working-directory locations.                                               |
| `--no-builtins`           | `LOCAL_SKILLS_NO_BUILTINS=1`   | Omit package skills.                                                                                  |
| `--project-dirs`          | `LOCAL_SKILLS_PROJECT_DIRS=1`  | Give the four project roots highest priority.                                                         |
| `--recursive`             | `LOCAL_SKILLS_RECURSIVE=1`     | Traverse groups up to eight levels deep. Stop at each skill.                                          |
| `--max-depth <n>`         |                                | Enable recursion with a chosen depth. Zero scans direct children only.                                |
| `--include-hidden <name>` |                                | Enable recursion and allow one hidden folder name, e.g. `.system`. Repeat as needed.                  |
| `--resources`             | `LOCAL_SKILLS_RESOURCES=1`     | Offer raw skill documents and links to supporting files.                                              |
| `--native-skills`         | `LOCAL_SKILLS_NATIVE_SKILLS=1` | Let Claude Code and similar clients load skills as their own. Turns on `--resources`.                 |
| `--watch`                 | `LOCAL_SKILLS_WATCH=1`         | Notify clients about tool, prompt or resource menu changes.                                           |
| `--watch-interval <ms>`   |                                | Enable watching and set the delay between scans (minimum 250 ms).                                     |
| `--prompts`               | `LOCAL_SKILLS_PROMPTS=1`       | Offer skills through the MCP prompt menu.                                                             |
| `--compact`               | `LOCAL_SKILLS_COMPACT=1`       | Let the client request the catalog through `search_skills`.                                           |
| `--menu-chars <n>`        |                                | Set the size limit for the tool description that lists the skills (default 16000, minimum 1000).      |
| `--no-eval`               | `LOCAL_SKILLS_NO_EVAL=1`       | Hide the evaluator and reject direct calls to it.                                                     |

### Example for a team

```json
{
  "mcpServers": {
    "local-skills": {
      "command": "local-skills-mcp",
      "args": [
        "--no-default-dirs",
        "--dir",
        "/path/to/team-skills",
        "--project-dirs",
        "--recursive",
        "--compact"
      ]
    }
  }
}
```

Only configure trusted roots and symlink targets. A linked skill can live
outside its configured root. With file-level links, the real directory containing
`SKILL.md` is also an allowed source for linked references. Keep unrelated
private files outside those directories.

## ❓ FAQ

**When do edits appear?** The next `get_skill` reads the current file. Search
and non-compact tool listings rescan the configured directories and reuse
metadata only for unchanged files. For a new default root that did not exist
when the server started, use `--watch`, explicitly configure the path with `--dir`,
or restart the server.

**How do I troubleshoot the wrong skill?** Run `--check` with the same
working directory, flags and environment as your client. Look for `Overrides`
and confirm the directory name you passed to `get_skill`.

**What works offline?** Discovery, search, reading, checks and validation use
the local filesystem. The optional evaluator uses Python, the skill-creator
submodule, an authenticated Claude CLI and an eval set. The npm package omits
the submodule, so the server does not offer the evaluator there. It does not
work on Windows either. Evaluation can send data to a provider. See the
[evaluation setup](docs/API.md#evaluate_skill) before using it.

**Where can I get help?** See the [quick start](QUICK_START.md), [security
policy][security] or [open an issue][repo-issues].

## 🤝 Contributing

Contributions welcome! See [CONTRIBUTING.md][contributing] for detailed guidelines.

**Quick start:**

1. Fork and clone the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Make changes and add tests
4. Commit (`git commit -m 'feat: add a skill discovery option'`)
5. Push (`git push origin feature/amazing-feature`)
6. Open a Pull Request

This project follows a [Code of Conduct][code-of-conduct].

## 🔗 Complementary Projects

**Optimize your MCP setup with these complementary tools:**

### [MCP Compression Proxy][mcp-tool-aggregator]

**Discover and access tools from multiple MCP servers**

While Local Skills MCP provides reusable prompt instructions, [MCP Compression Proxy][mcp-tool-aggregator] connects multiple MCP servers through one gateway. Its CLI loads selected tool schemas on demand; its native MCP mode shortens descriptions while keeping input schemas visible.

**Use them together:**

- **Local Skills MCP** - Local instructions and references loaded on demand
- **MCP Compression Proxy** - Progressive tool discovery and description compression

Context savings depend on your tool schemas, client mode, and task. Measure the complete tool definitions used by your own setup.

[Learn more about MCP Compression Proxy →][mcp-tool-aggregator]

## 💖 Support This Project

If you find Local Skills MCP useful, please consider supporting its development!

<div align="center">

[![GitHub Sponsors][sponsor-github-badge]][sponsor-github]
[![Buy Me A Coffee][sponsor-coffee-badge]][sponsor-coffee]
[![PayPal][sponsor-paypal-badge]][sponsor-paypal]

</div>

**Ways to support:**

- ⭐ [Star this repository][stargazers]
- 💰 Sponsor via the badges above
- 🐛 [Report bugs and suggest features][repo-issues]
- 📝 [Contribute code or documentation][contributing]

## 📄 License

MIT License - see [LICENSE][license-file] file. **Copyright © 2025 KDPA LLC**

## 🙏 Acknowledgments

Built with [Model Context Protocol SDK][mcp-sdk] • Inspired by [Claude Skills][claude-skills]

---

<div align="center">

**[⬆ Back to Top](#-local-skills-mcp)**

Made with ❤️ by KDPA

</div>

<!-- Reference Links -->
<!-- Badges - Top of README -->

[npm-version-badge]: https://img.shields.io/npm/v/local-skills-mcp.svg
[npm-package]: https://www.npmjs.com/package/local-skills-mcp
[npm-downloads-badge]: https://img.shields.io/npm/dm/local-skills-mcp
[npm-types-badge]: https://img.shields.io/npm/types/local-skills-mcp
[license-badge]: https://img.shields.io/badge/License-MIT-yellow.svg
[license]: https://opensource.org/licenses/MIT
[node-badge]: https://img.shields.io/badge/node-%3E%3D22.0.0-brightgreen.svg
[nodejs]: https://nodejs.org/
[mcp-badge]: https://img.shields.io/badge/MCP-Compatible-purple.svg
[mcp-protocol]: https://modelcontextprotocol.io/

<!-- CI/CD Badges -->

[release-badge]: https://github.com/kdpa-llc/local-skills-mcp/actions/workflows/release.yml/badge.svg
[release-workflow]: https://github.com/kdpa-llc/local-skills-mcp/actions/workflows/release.yml
[codecov-badge]: https://codecov.io/gh/kdpa-llc/local-skills-mcp/branch/main/graph/badge.svg
[codecov]: https://codecov.io/gh/kdpa-llc/local-skills-mcp
[codeql-badge]: https://github.com/kdpa-llc/local-skills-mcp/actions/workflows/codeql.yml/badge.svg
[codeql-workflow]: https://github.com/kdpa-llc/local-skills-mcp/actions/workflows/codeql.yml

<!-- GitHub Badges -->

[stars-badge]: https://img.shields.io/github/stars/kdpa-llc/local-skills-mcp?style=social
[stargazers]: https://github.com/kdpa-llc/local-skills-mcp/stargazers
[forks-badge]: https://img.shields.io/github/forks/kdpa-llc/local-skills-mcp?style=social
[network]: https://github.com/kdpa-llc/local-skills-mcp/network/members
[issues-badge]: https://img.shields.io/github/issues/kdpa-llc/local-skills-mcp
[repo-issues]: https://github.com/kdpa-llc/local-skills-mcp/issues
[commit-badge]: https://img.shields.io/github/last-commit/kdpa-llc/local-skills-mcp
[commits]: https://github.com/kdpa-llc/local-skills-mcp/commits/main
[prs-badge]: https://img.shields.io/badge/PRs-welcome-brightgreen.svg

<!-- Repository Links -->

[repo]: https://github.com/kdpa-llc/local-skills-mcp
[pulls]: https://github.com/kdpa-llc/local-skills-mcp/pulls

<!-- Documentation Links -->

[contributing]: https://github.com/kdpa-llc/local-skills-mcp/blob/main/CONTRIBUTING.md
[security]: https://github.com/kdpa-llc/local-skills-mcp/blob/main/SECURITY.md
[changelog]: CHANGELOG.md
[code-of-conduct]: https://github.com/kdpa-llc/local-skills-mcp/blob/main/CODE_OF_CONDUCT.md
[license-file]: LICENSE

<!-- Sponsorship Links -->

[sponsor-github-badge]: https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?logo=github
[sponsor-github]: https://github.com/sponsors/moscaverd
[sponsor-coffee-badge]: https://img.shields.io/badge/Buy%20Me%20A%20Coffee-support-yellow?logo=buy-me-a-coffee
[sponsor-coffee]: https://buymeacoffee.com/moscaverd
[sponsor-paypal-badge]: https://img.shields.io/badge/PayPal-donate-blue?logo=paypal
[sponsor-paypal]: https://paypal.me/moscaverd

<!-- External Links -->

[mcp-sdk]: https://github.com/modelcontextprotocol/typescript-sdk
[claude-skills]: https://docs.claude.com/en/docs/claude-code/skills
[mcp-tool-aggregator]: https://github.com/kdpa-llc/mcp-compression-proxy
