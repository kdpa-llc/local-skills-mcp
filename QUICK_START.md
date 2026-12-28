# Quick start

Use Node.js 22 or newer. The examples use an MCP client that accepts
`mcpServers` JSON. You can check discovery without a client or model.

## Install

```bash
npm install -g local-skills-mcp
local-skills-mcp --version
local-skills-mcp --check --no-default-dirs
```

With no custom roots configured, the check should show `skill-creator`,
`local-skills-mcp-guide` and `local-skills-mcp-usage`. A check reads and
validates the files, prints a report and exits.

For a local build, use a current Node 22, 24 or 26 release and npm 11.

```bash
git clone https://github.com/kdpa-llc/local-skills-mcp.git
cd local-skills-mcp
npx --yes npm@11 ci
npm run build
node dist/bin.js --only-dir ./skills --check
```

The install step sets up Git hooks. The build creates the CLI in `dist/bin.js`
and the library in `dist/index.js`.

## Add your first skill

In your project, create the following two files.

```text
skills/
└── release-notes/
    ├── SKILL.md
    └── template.md
```

Put this in `skills/release-notes/SKILL.md`.

```markdown
---
name: release-notes
description: Turns a list of changes into release notes. Use when preparing a release.
---

Read template.md for the section headings. Group changes by user impact.
Use one bullet per change and leave out empty sections.
```

Put this in `skills/release-notes/template.md`.

```markdown
## Added

## Fixed

## Migration steps
```

Try the skill locally from the project directory. These commands run without
a model or a connected MCP client.

```bash
local-skills-mcp --only-dir ./skills --check
local-skills-mcp --only-dir ./skills --search "release notes"
local-skills-mcp --only-dir ./skills --show release-notes
local-skills-mcp --only-dir ./skills --files release-notes
local-skills-mcp --only-dir ./skills --show release-notes --path template.md
```

Look for `OK  release-notes`, then the matching description and the instructions
you wrote. The last two commands should list `template.md` and print its three
headings. Use `--list` to browse or append `--json` to any one command.
`--only-dir` ignores inherited roots and bundled skills. Repeat it to include
additional folders in priority order.

## Connect your client

The README lists [where this entry goes](README.md#2-connect-an-mcp-client) in
the common clients, and the commands that add it for you. Replace
`/absolute/path/to/project/skills` with the folder containing
`release-notes`. Use a trusted folder. The example keeps the initial tool list
small.

```json
{
  "mcpServers": {
    "local-skills": {
      "command": "local-skills-mcp",
      "args": ["--only-dir", "/absolute/path/to/project/skills", "--compact"]
    }
  }
}
```

For a source checkout, set `command` to `node`. Insert the absolute path to
`dist/bin.js` as the first argument before the flags. Reload your client's
MCP configuration after changing it.

## Verify the full flow

Ask your agent to perform these steps.

1. Call `search_skills` with `{"query":"release"}`.
2. Call `get_skill` with `{"skill_name":"release-notes"}`.
3. Call `list_skill_files` with `{"skill_name":"release-notes"}`.
4. Call `get_skill_file` with `{"skill_name":"release-notes","relative_path":"template.md"}`.
5. Call `validate_skill` with `{"skill_name":"release-notes"}`.

Edit the instructions or template and repeat the relevant read. Changes
inside an already configured directory appear on the next request.

### Optional prompt menu

If your client has an MCP prompt picker, add `--prompts` to the server
arguments and reconnect. Select `release-notes`. For the optional `task`,
try “Draft notes for a release that adds CSV export and fixes sorting.”
Add `--watch` alongside `--prompts` if your client supports menu change
notifications and should pick up new skills while connected.

### Optional document picker

If your client can attach MCP resources, add `--resources` and reconnect.
Open `release-notes` to inspect the original Markdown with its YAML header.
Clients with template completion can suggest names as you type.
The `list_skill_files` response will also include a link to `template.md`.

## Troubleshooting

| Symptom                            | What to check                                                                                                                                                                                                                                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Command unavailable                | A desktop app may not see your shell's `PATH`. Set `command` to the full path of `node`, and put the full path of `dist/bin.js` first in `args`. After a global install it is `local-skills-mcp/dist/bin.js` in the folder that `npm root -g` prints. In a clone, `npm run build` creates it. |
| Terminal appears to wait           | By default the server waits for MCP messages on stdin. Use `--list` or `--check` for a one-shot command.                                                                                                                                                                                      |
| Skill missing                      | Run `--check` with the client's flags and working directory. Pass the parent folder of the skill. For `team/release-notes/SKILL.md` under a root, add `--recursive`.                                                                                                                          |
| Different copy loaded              | Read the `Overrides` lines. Later roots win. Check `SKILLS_DIR` and `--project-dirs`.                                                                                                                                                                                                         |
| Name appears without a description | Run `validate_skill` to inspect missing fields or malformed YAML. Quote strings containing `: `.                                                                                                                                                                                              |
| Reference unavailable              | Use a path returned by `list_skill_files`. For large UTF-8 files, set `max_bytes` and follow the continuation hint.                                                                                                                                                                           |

See the [directory and flag reference](README.md#directories-and-overrides)
and the [tool API](docs/API.md).
