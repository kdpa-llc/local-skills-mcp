# API reference

Local Skills MCP exposes tools over stdio and an ESM library with TypeScript
declarations. The [quick start](../QUICK_START.md) includes a working skill,
client configuration and five example tool calls.

## MCP tools

The server accepts `tools/list` and `tools/call`. All tools can be called
before `tools/list`.

Every call that takes `skill_name` expects a directory name, as returned by
`search_skills`. The `name` in the YAML header also works if no directory has
that name. If several skills share it, the server takes the one from the
directory with the highest priority, and then the first in alphabetical order.

`search_skills`, `list_skill_files`, `get_skill_file` and `validate_skill` advertise an
`outputSchema` and return both text and `structuredContent`. Local operations
carry the MCP annotations `readOnlyHint: true` and `openWorldHint: false`.
The optional evaluator advertises external access.

A tool failure returns `isError: true` with a readable `Error: …` text block.
An empty search and a successful validation that finds authoring errors are
normal results. In the latter case, inspect `valid` in the JSON result.

### search_skills

All arguments are optional. Omit `query` or send a blank string to browse
alphabetically.

```json
{
  "method": "tools/call",
  "params": {
    "name": "search_skills",
    "arguments": { "query": "release", "limit": 1, "offset": 0 }
  }
}
```

An exact directory name ranks first, even if the query has spaces where the name
has hyphens. The search also considers parts of the name, the YAML title, and
all of the description. It ignores case, repeated whitespace and accents on
Latin letters, so "resume" finds "Résumé". When names differ only by spacing or
case, a copied key ranks first. A match on any search term can produce a result.
Ties use alphabetical order. Prompt bodies and reference files are outside the
search.

A whole word counts most, then another form of the same word, and then part of
a longer word. Other forms are common English endings, such as "tests" for
"testing" or "deployment" for "deploy", and well-known short forms, such as
"docs" for "documentation", "PR" for "pull request" or "nextjs" for "Next.js".
A phrase with a short form counts as one term, so "pull request" does not find
every request.

A term that few skills mention counts more than a term most of them share. It
counts once for each skill, and almost as much in a description as in a name. A
skill that matches more of the query usually ranks above one that matches a
single term, unless that term is much rarer. A name or YAML title counts double
if the query has all of its words, in any form, so "run database migrations"
finds `database-migration` before a checklist that mentions such migrations.

Words that say what to do, such as "create", "fix" or "review", count less than
the topic, and words such as "guide", "skill" or "find" count even less. So
"review dockerfiles" finds a skill about Dockerfiles before a general `review`
skill. These words count in full if the query has no topic that a skill
mentions.

Small words such as "how", "the", "without" or "don't" are skipped unless the
query has no other words. A term of one or two Latin letters such as "PR" has to
be a word of its own. "C++", "C#" and "F#" are words too, so "C" does not find
them.

All of these word lists, endings and short forms are English. Other languages
match as written. In text without spaces, a change of script ends a word, so
`PostgreSQL実行計画` is two terms. One or two Hiragana after another term are
skipped.

If no skill mentions a term, the search tries similar ones. They count less than
the same hit on a term as typed:

- A likely typing mistake: a word of five or more letters that starts with the
  same letter and has one letter missing, extra or swapped with the next one.
  From seven letters on, one letter can also be different. This works in Latin,
  Greek, Cyrillic and similar alphabets, but not in Chinese, Japanese, Korean or
  Thai. A corrected word can complete a phrase, so "pull requets" finds a skill
  that mentions PRs.
- With `match: "any"`, each word of a phrase such as "pull request", and each
  pair of neighboring characters in a run of 3 to 40 Han characters. A query
  gets at most 40 of these.

After a typing mistake, the text starts with one line for each word, such as
`No skill mentions "kuberntes". Searched for "kubernetes" instead.` The
structured result and `--json` then have a `corrected` object, such as
`{"kuberntes":["kubernetes"]}`. Both show words in lower case and without Latin
accents. Queries of more than 20 terms and `match: "phrase"` search only for
what was typed.

To narrow results, set `match` and keep it the same on subsequent pages.

| `match`  | Meaning                                                                             |
| -------- | ----------------------------------------------------------------------------------- |
| `any`    | Default. Include a hit on the query or any of its terms.                            |
| `all`    | Require every term except small words. Different fields can supply different terms. |
| `phrase` | Require the complete query as a literal substring of one field. Punctuation counts. |

For example, `{"query":"release notes","match":"all"}` can find a folder
named `release` with `notes` in its description. Use `"match":"phrase"`
to require the words together. Both options require a nonblank query.
In the terminal, use `--search "release notes" --match all`.

The response includes a text list and `structuredContent`. An example page
from a two-match catalog follows.

```json
{
  "skills": [
    {
      "name": "release-notes",
      "description": "Turns changes into release notes. Use when preparing a release."
    }
  ],
  "total": 2,
  "offset": 0,
  "next_offset": 1
}
```

Descriptions in results are on one line and have up to 240 characters. A longer
one keeps its start and the part that matches. A match that is much weaker than
the best one gets up to 100 characters, so the answer stays short with hundreds
of skills.

Entries with unreadable or invalid metadata can still match by directory name.
They have an empty description and can be inspected with `validate_skill`.

### Pagination

`search_skills` and `list_skill_files` share these paging options.

| Field         | Meaning                                                         |
| ------------- | --------------------------------------------------------------- |
| `limit`       | Positive integer. Defaults to 50 and is capped at 200 per call. |
| `offset`      | Number of results to skip. Starts at 0.                         |
| `total`       | Number of matches before taking a page.                         |
| `next_offset` | Offset for the next page. Absent on the last page.              |

Pass the returned `next_offset` as `offset` with the same query or folder.
A text-only client can use the continuation hint. An offset past the end
returns an empty list and the current total. Each page reflects a new scan.
If files change while paging, restart at 0 for a fresh traversal.

### Skills only a person may start

Set `disable-model-invocation: true` in the YAML header of a skill that an
agent should not choose for itself, such as a deployment. Claude Code uses the
[same field](https://code.claude.com/docs/en/skills#control-who-invokes-a-skill).

```yaml
---
name: deploy
description: Deploys the current branch to production.
disable-model-invocation: true
---
```

| Where                                               | What happens                                                    |
| --------------------------------------------------- | --------------------------------------------------------------- |
| `get_skill` list, `search_skills`, `resources/list` | The skill is left out                                           |
| `get_skill` with the exact name                     | Loads, with a line that tells the agent to act only on request  |
| Suggestions for a missing name                      | Offered only if the requested name is almost the same           |
| `--native-skills`                                   | Listed with the field, which Claude Code applies itself         |
| Name completion for resources                       | Suggested, because a person types the name                      |
| `prompts/list` and `prompts/get`                    | Available, because a person chooses the prompt                  |
| `--list` and `--search`                             | Shown with "(only on request)". JSON has a field for it instead |

A skill stays out of the lists even if the rest of its header is broken. This
keeps an agent from picking the skill by accident. It is not access
control. An agent that knows the name can still read the files.

### get_skill

```json
{ "skill_name": "release-notes" }
```

Returns a Markdown text block with the directory name, optional display title,
description, source root, actual skill folder path, and prompt body. The title
appears when it differs from the directory name. A skill that states its
[`compatibility`](https://agentskills.io/specification#compatibility-field), such
as the programs it needs, gets a line for that too. The server reads the file
anew on every call. Where the instructions have `${CLAUDE_SKILL_DIR}`, it puts
the skill's folder path, as Claude Code does.

```markdown
# Skill: release-notes

**Description:** Turns changes into release notes. Use when preparing a release.
**Source:** /project/skills
**Path:** /project/skills/release-notes

---

Read template.md for the section headings.
```

Missing keys can return up to three close skill names. The server checks case,
spaces, hyphens, underscores and simple typing mistakes. Without a close name,
the answer lists all skills. If there are more than 25, it lists the five best
search results for the key, or the first 25 names if nothing matches. The server
never loads a suggested skill automatically. Retry with the exact name.

In default mode, the tool description includes the current names and up to
1024 characters of each skill's description. If all of that is longer than 16000
characters, every skill's description is cut to the same shorter length. If that
is not enough, the list shows only names, and then only the names that fit with a
count of the rest.

The default suits Claude Code, which cuts a tool description at 16,384
characters when it finds the tool through tool search. That is its usual
setting. It cuts at 4,096 characters when tool search is off or the server is
always loaded. Use `--menu-chars 4096` there, or `--compact`, or raise the cut
with `CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH`. See
[Scale with MCP tool search](https://code.claude.com/docs/en/mcp#scale-with-mcp-tool-search).

With `--compact` the description is short and static. In that mode use
`search_skills` for discovery. In both modes the server sends short
instructions on connection that tell the client when to search.

### list_skill_files

```json
{ "skill_name": "release-notes", "relative_path": "examples", "limit": 20 }
```

Omit `relative_path` to browse the skill root. The tool lists one directory at
a time, skips dot-prefixed entries and unusable links, and reads file metadata
only. Results include a text list and `structuredContent` such as the following.

```json
{
  "files": [
    { "type": "directory", "path": "examples/archived" },
    { "type": "file", "path": "examples/report.md", "bytes": 412 }
  ],
  "total": 2,
  "offset": 0
}
```

All returned paths are relative to the skill root. Pass a directory path
back to `list_skill_files` or a file path to `get_skill_file`. A listing can
include files that are binary or too large for a text read.

The terminal equivalent is `--files release-notes --path examples --limit 20`.
Omit `--path` for the root. Add `--json` for the same list and offsets.

### get_skill_file

```json
{ "skill_name": "release-notes", "relative_path": "examples/report.md" }
```

Read `content[0].text` for the file text. By default the file must fit in
262144 bytes (256 KiB). Larger files return an error with a paging hint.
The server rejects directories, special files, NUL bytes and invalid UTF-8.

To read a page, supply `max_bytes` (4 to 262144) or `offset` (default 0).
The server seeks to that byte position and reads up to the budget, stopping
before a partial UTF-8 character. For example, to start with 16 KiB, send

```json
{
  "skill_name": "release-notes",
  "relative_path": "examples/report.md",
  "max_bytes": 16384
}
```

`structuredContent` holds `path`, `bytes`, `offset` and `total_bytes`. Paged
reads also include `version` and, if more text is available, `next_offset`.
The second text block gives the same continuation hint to text-only clients.
Append only the first text block to reconstruct the file.

Use the same request with `offset` set to `next_offset` and pass the previous
`version` unchanged. A version mismatch means the file changed. Discard the
partial result and restart at zero with no token. The token compares file
identity and timestamps. It is not a hash of the file contents. Each request
validates the bytes it reads. Offsets count original file bytes, including
a leading UTF-8 BOM that is omitted from the returned text. An offset at EOF
returns empty text. An offset past EOF or inside a character fails.

The CLI uses the same reader. For example, with the quick-start project,
run the following command to get the first eight bytes.

```bash
local-skills-mcp --only-dir ./skills --show release-notes --path template.md --max-bytes 8 --json
```

The JSON object adds `content` to the fields above. Pass `next_offset` as
`--offset` and `version` as `--file-version`. Without `--json`, stdout holds only
file text, with no added newline. Any continuation hint goes to stderr.
`--offset` counts bytes when reading files and entries when listing them.

Both file tools accept forward or backward slashes. They reject absolute paths,
drive prefixes, NUL bytes and any `..` path segment. They resolve links and
require the target to be inside the actual skill directory or the source
directory of a linked `SKILL.md`. This supports dotfile managers that link
individual files. Only configure roots and links you trust. Hiding dot-prefixed
entries from a listing is a display convention. Explicit reads can still name
such files.

### validate_skill

```json
{ "skill_name": "release-notes" }
```

The response text is a JSON document. `structuredContent` contains the same fields.

```json
{
  "valid": true,
  "errors": [],
  "warnings": ["Description should include a \"Use when ...\" trigger phrase."]
}
```

Validation inspects the file even when the loader cannot parse it. A YAML object
must be enclosed by `---` lines. An optional UTF-8 BOM, LF or CRLF line endings
and a final delimiter at EOF are supported. The header, including delimiters,
can occupy up to 64 KiB.

Errors cover a missing `name` or `description`, a `name` that is not kebab-case
or is over 64 characters, a reserved tool name, a `description` over 1024
characters, a value that YAML only accepts in quotes, and a file that is not
valid UTF-8.

Everything else is a warning and leaves `valid` as `true`. Warnings cover

- a file that is not named exactly `SKILL.md`, which only some systems find
- a `name` that differs from the directory name
- a `description` under 50 characters or with angle brackets. Chinese, Japanese
  and Korean characters count twice.
- an English `description` without a phrase that says when to use the skill
- a `license`, `compatibility`, `metadata` or `allowed-tools` value of the wrong
  type or length
- a `disable-model-invocation` value other than `true` or `false`
- keys outside the [Agent Skills format](https://agentskills.io/specification),
  such as `argument-hint`, which some clients ignore or reject
- an empty body
- spaces after the first `---`

Loading is more tolerant, so that skills written for Claude Code work here too.

- Without a `name`, the server uses the directory name.
- Without a `description`, it uses the first line of the instructions.
- A value that needs quotes is read as plain text, such as `Use when: asked` or
  `[file] [format]`.
- Free-form titles and all other keys are fine.

### evaluate_skill

This optional tool starts an external evaluation. It requires macOS or Linux, a
source checkout with the skill-creator submodule, Python 3.10 or newer, an
authenticated Claude CLI and an evaluation set. The npm tarball does not ship
the Python runner, so `tools/list` leaves the tool out there. Use
`git submodule update --init vendor/anthropic-skills` in a source checkout to
obtain it.

Evaluation can send prompts and skill data to a provider and incur usage
charges. To remove the tool and reject even direct calls, start the server
with `--no-eval` or `LOCAL_SKILLS_NO_EVAL=1`. The server checks the runner, the
skill and the questions before starting any subprocesses. Each evaluation runs
in an empty temporary project. If the request is cancelled, the client closes the
connection or the server stops, the evaluation ends with every Claude session it
has started. Requests already sent to a provider cannot be recalled.

| Argument               | Type and default                                                       |
| ---------------------- | ---------------------------------------------------------------------- |
| `skill_name`           | Required directory name                                                |
| `eval_set_path`        | Optional path. Relative paths resolve against the server package root. |
| `max_iterations`       | Optional positive integer for the optimization loop                    |
| `num_workers`          | Positive integer, 1                                                    |
| `runs_per_query`       | Positive integer, 1                                                    |
| `timeout_seconds`      | Positive integer per query, 120                                        |
| `holdout`              | Fraction from 0 to 1, 0.4. Use 0 to disable the split.                 |
| `trigger_threshold`    | Fraction from 0 to 1, 0.5                                              |
| `description_override` | Optional starting description for this run                             |
| `model`                | Model passed to the Claude CLI, `sonnet`                               |

When `eval_set_path` is absent the runner checks these paths in order.

```text
<skill-dir>/eval-set.json
<skill-dir>/eval_set.json
<skill-dir>/evals.json
<skill-dir>/evals/eval-set.json
<skill-dir>/evals/eval_set.json
<package-root>/evals/<skill_name>.json
```

The file is a list of questions that should or should not lead to the skill.

```json
[
  { "query": "Write the release notes for 2.1", "should_trigger": true },
  { "query": "Translate this page", "should_trigger": false }
]
```

The answer is the JSON result of the runner. The runner counts a session that
fails as one that did not use the skill. If no session used it, the answer starts
with `warnings`, because a Claude CLI that is signed out gives the same scores.

## MCP prompts

Enable `--prompts`, `LOCAL_SKILLS_PROMPTS=1` or the server option
`prompts: true` for a client that offers a prompt menu. By default only
the tools capability is advertised. No prompt body is loaded during listing.

- `prompts/list` returns up to 50 entries with names, short descriptions and
  one optional string argument, `task`. Pass `nextCursor` back as `cursor`
  until it is absent. Unreadable or malformed headers are skipped. They are
  still discoverable with `search_skills`.
- `prompts/get` accepts the same names as `get_skill`, resolves the current
  winning copy and returns one text message with role `user`. A nonblank task
  replaces every `$ARGUMENTS` in the instructions, as in Claude Code. If there is
  none, the task is appended under a `## Task` heading. The server adds no file
  contents, and the skill's folder path only where the instructions have
  `${CLAUDE_SKILL_DIR}`.

```json
{
  "method": "prompts/get",
  "params": {
    "name": "release-notes",
    "arguments": { "task": "Summarize the changes since the last release." }
  }
}
```

A missing or empty prompt, an invalid cursor or an unsupported argument returns
an MCP invalid-parameters error. Only select skills from trusted sources.
A client may submit the returned text to its model.

## MCP resources

Enable `--resources`, `LOCAL_SKILLS_RESOURCES=1` or `resources: true` for
clients that let users attach local documents. This option is independent of
`--prompts`. The default server exposes neither picker.

- `resources/list` returns up to 50 skill documents per page. Return the
  opaque `nextCursor` as `cursor` until it is absent. A malformed document
  can still be opened for inspection. Its listing omits the description.
- `resources/templates/list` offers `skill://local/{skill_name}/SKILL.md`.
  Use the URI returned by the server or encode each path segment separately.
  A URI identifies the current winning skill, so later overrides take effect
  without updating the link.
- `completion/complete` accepts a `ref/resource` for that URI template and
  the argument `skill_name`. The server matches a case-insensitive prefix,
  returning up to 100 unescaped keys, `total` and `hasMore`. An empty prefix
  matches all keys. The server reads directory entries and file metadata
  without opening the documents.
- `resources/read` returns the UTF-8 document with frontmatter, without a
  server-generated header or absolute source paths. Markdown is served as
  `text/markdown` and other UTF-8 files as `text/plain`.
- `list_skill_files` retains its normal text and structured listing. Additional
  `resource_link` blocks point to visible files no larger than 256 KiB. The
  server checks that a file is text when it is opened. Resources reject
  dot-prefixed supporting paths, absolute paths, traversal and encoded path
  separators. Use `get_skill_file` in pages for larger references.

For example, a client can read the template linked from the quick-start skill.

```json
{
  "method": "resources/read",
  "params": { "uri": "skill://local/release-notes/template.md" }
}
```

Only enable sharing for trusted directories and symlink targets. The selected
document can contain local paths or private instructions of its own. A client
may send attached text to its model.

## Native skills

Enable `--native-skills`, `LOCAL_SKILLS_NATIVE_SKILLS=1` or `nativeSkills: true`
for clients that support the
[MCP Skills extension](https://github.com/modelcontextprotocol/ext-skills), such
as [Claude Code](https://code.claude.com/docs/en/mcp#use-skills-from-mcp-servers).
Such a client adds the skills to its own and decides when to load one. This
option also enables [MCP resources](#mcp-resources). All tools keep working.

The server declares `io.modelcontextprotocol/skills` with `directoryRead`.

- `skills/list` returns pages of up to 50 catalog entries. Each skill has its
  `uri`, its unchanged `frontmatter` and a `resources` list with the address,
  size and SHA-256 digest of every visible file. Skills from the directory
  with the highest priority come first. The address has the `name` from the
  header, because clients require that, even if the directory name differs.
- `skills/get` returns the same details for the `uri` of one `SKILL.md`.
- `resources/directory/read` lists up to 200 entries of one folder. The
  address of a skill's own folder is `skill://local/<name>`.
- `resources/read` returns the exact bytes of any visible file, so a client can
  check the digest. Files that are not UTF-8 text arrive as a base64 `blob`. The
  limit of 256 KiB does not apply. A file is refused if the reply would exceed
  10 MiB, because many clients drop the connection then. That is about 7.8 MiB
  for a binary file.

A page can hold fewer skills than expected, because the server leaves out a
skill that a client would refuse:

- its `name` is not in kebab-case, or another skill already has it, in its
  header or as its folder
- its header is invalid, or `compatibility` or `metadata` has a wrong type or
  length
- its header uses YAML that the official MCP client cannot read, such as an
  anchor, or a bracketed list or a quoted text over several lines
- its `SKILL.md` is not valid UTF-8
- it has more than 512 files, more than 1,024 files, folders and links, or more
  than 16 MiB in total
- one of its files cannot be read, even after two more attempts

The server writes the reason to stderr once, and `skills/get` returns it. The
other tools still offer the skill. `--check --native-skills` adds the same
reason to its warnings.

A client refuses a file that changed after it was listed. Claude Code then asks
the user to call the skill again. Add `--watch` to announce every edit of a
`SKILL.md` ahead of time.

## Menu change notifications

`--watch` or `LOCAL_SKILLS_WATCH=1` enables polling after the MCP handshake.
The default interval is 5000 ms. `--watch-interval 1000` enables it with a
one-second delay between scans. Accepted intervals range from 250 through
2147483647 ms. The server uses one scan for all enabled menus, reuses unchanged
metadata and waits for each pass to finish before scheduling the next.

- With a full tool listing, the server advertises `tools.listChanged` and sends
  `notifications/tools/list_changed` when the embedded catalog changes.
- With `--prompts`, it advertises `prompts.listChanged` and sends
  `notifications/prompts/list_changed` when visible prompt pages change.
- With `--resources`, `resources.listChanged` enables
  `notifications/resources/list_changed` for changes to the document list.
  With `--native-skills`, any edit of a `SKILL.md` counts as a change.
  Resource subscriptions and per-file update notifications are not offered.
- A compact server without either picker has no dynamic menu and runs no timer.
  Editing only the instructions leaves menus unchanged. Loading a skill
  always reads the current instructions, even with watching disabled.

## TypeScript API

### SkillLoader

```typescript
import { SkillLoader } from "local-skills-mcp";
import type { Skill, SkillSearchPage } from "local-skills-mcp";

const loader = new SkillLoader(["/team/skills", "/project/skills"], {
  recursive: true,
  maxDepth: 3,
  includeHiddenDirs: [".system"],
});

const page: SkillSearchPage = await loader.searchSkillsPage("release", 10);
for (const item of page.results) {
  console.log(item.name, item.description, item.source);
}
if (page.nextOffset !== undefined) {
  const next = await loader.searchSkillsPage("release", 10, page.nextOffset);
  console.log(next.results);
}

const skill: Skill = await loader.loadSkill("release-notes");
console.log(skill.title, skill.content);
```

| Method                                                 | Result                                                                                      |
| ------------------------------------------------------ | ------------------------------------------------------------------------------------------- |
| `discoverSkills(prefix?)`                              | Sorted directory keys, optionally restricted to a case-insensitive prefix                   |
| `loadSkill(name)`                                      | `Skill` with `name`, `title`, `description`, `content`, `path`, `source`, `compatibility?`  |
| `getSkillMetadata(name)`                               | `name` from the header, `description` and `source`, without the body                        |
| `getSkillLocation(name)`                               | Discovered `path` and `source`, without parsing the file                                    |
| `listSkillSummaries()`                                 | Sorted `SkillSummary[]` with directory name, title, full single-line description and source |
| `listSkillDescriptions()`                              | One line per skill with up to 1024 characters of its description                            |
| `searchSkills(query?, limit?, offset?, match?)`        | Array of `{ name, description, source }` results                                            |
| `searchSkillsPage(query?, limit?, offset?, match?)`    | `{ results, total, offset, nextOffset?, corrected? }`                                       |
| `listSkillFiles(name, relativePath?, limit?, offset?)` | A page of `SkillFileEntry` items                                                            |
| `readSkillFile(name, relativePath)`                    | `{ path, content, bytes }`                                                                  |
| `readSkillFilePage(name, relativePath, options?)`      | A `SkillFilePage` with byte counts and a version token                                      |
| `getSkillsPaths()`                                     | Synchronous copy of configured roots                                                        |

The optional `match` parameter takes a `SkillMatchMode` (`"any"`, `"all"` or
`"phrase"`). Skills, metadata, summaries and search results have
`disableModelInvocation: true` when only a person may start the skill. The
methods include those skills. Pass `true` as the fifth argument of
`searchSkillsPage` to leave them out. All methods other than `getSkillsPaths` return promises. Lookup and read failures
throw errors. Discovery tolerates missing roots. For detailed diagnostics, use
`checkSkills`.

The TypeScript file API uses camelCase for the same byte offsets as the MCP
tool. This example reads pages in order and stops if an edit is detected.

```typescript
import { SkillLoader, type SkillFileReadOptions } from "local-skills-mcp";

const loader = new SkillLoader(["./skills"]);
const options: SkillFileReadOptions = { maxBytes: 16384 };
const chunks: string[] = [];
while (true) {
  const page = await loader.readSkillFilePage(
    "release-notes",
    "template.md",
    options
  );
  chunks.push(page.content);
  if (page.nextOffset === undefined) break;
  options.offset = page.nextOffset;
  options.version = page.version;
}
const template = chunks.join("");
```

### LocalSkillsServer

```typescript
import { LocalSkillsServer } from "local-skills-mcp";

const server = new LocalSkillsServer(["/project/skills"], {
  compact: true,
  noEval: true,
});
await server.run();
```

Omit the first argument to use the default directories. Pass `[]` for an empty
catalog. Options include all loader settings plus `compact`, `menuChars`,
`prompts`, `resources`, `nativeSkills`, `noEval`, `watch` and `watchIntervalMs`.
The server uses stdout for MCP and stderr for diagnostics. Call `await server.close()`
to release the transport, any watch timer and the signal listener.

### Directory resolution and checks

```typescript
import {
  checkSkills,
  parseCliOptions,
  resolveDirectories,
} from "local-skills-mcp";

const options = parseCliOptions(["--dir", "./shared", "--project-dirs"]);
const { directories, optionalRoots } = resolveDirectories(options);
const report = await checkSkills(directories, options, optionalRoots);
console.log(report.valid, report.errors, report.skills);
```

Set `onlyDirs: ["./skills"]` to restrict resolution to specific folders. An
empty `onlyDirs` array selects no roots. The CLI equivalent is the repeatable
`--only-dir` flag.

The [root priority rules](../README.md#directories-and-overrides) apply to
both the CLI and the library. Use `getAllSkillsDirectories(options)` if you
only need the list of roots. Both directory helpers accept `cwd`, `homedir`
and `env` overrides for reproducible integrations. Passing an explicit list
to the loader or server bypasses default discovery.

`checkSkills` validates the active file for each name and lists overridden
directories in `shadowed`. Its optional third argument lists roots whose
absence is expected. The CLI uses this for implicit `--project-dirs` candidates.
A missing explicit root, empty catalog or invalid active file makes
`report.valid` false. `report.warnings` points out a root that is a skill itself
or that has skills in subfolders only.

### Validate a single file

```typescript
import {
  validateSkillContent,
  validateSkillFile,
  type SkillValidationResult,
} from "local-skills-mcp";

const draft =
  "---\nname: release-notes\ndescription: Draft release notes.\n---\nWrite a summary.";
const feedback: SkillValidationResult = validateSkillContent(draft);
console.log(feedback.warnings);
const saved = await validateSkillFile("./skills/release-notes/SKILL.md");
console.log(saved.valid, saved.errors);
```

Both return the same findings as `validate_skill`. File validation also checks
that the whole file is UTF-8 and has the right name.
