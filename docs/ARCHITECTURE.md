# Architecture

Local Skills MCP runs as a Node.js process. It serves Markdown skills and
reference files from configured directories over MCP stdio. The same discovery
and validation functions power the offline CLI. The executable loads the
server and SDK only when starting a stdio session.

```mermaid
flowchart LR
    Client[MCP client] <-->|stdio| Server[LocalSkillsServer]
    CLI[CLI flags and environment] --> Server
    CLI --> Check[Catalog check]
    CLI -->|list, search, files, show| Loader
    Server -. optional .-> Watch[Menu change notifications]
    Watch --> Loader
    Server --> Loader[SkillLoader]
    Loader --> Scan[Discovery]
    Check --> Scan
    Check --> Validate[Validator]
    Server --> Validate
    Loader --> Parse[Document reader]
    Validate --> Parse
    Loader --> Search[Search and paging]
    Loader --> Files[Reference files]
    Server -. optional .-> Eval[Python evaluation runner]
    Scan --> Disk[(Local files)]
    Parse --> Disk
    Files --> Disk
```

## Components

| Source                                                        | Responsibility                                                                    |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| [bin.ts](../src/bin.ts) and [cli-main.ts](../src/cli-main.ts) | npm entry point and one-shot command dispatch                                     |
| [catalog-watch.ts](../src/catalog-watch.ts)                   | Opt-in menu polling and change notifications                                      |
| [skill-name.ts](../src/skill-name.ts)                         | Shared directory name validation                                                  |
| [index.ts](../src/index.ts)                                   | Package exports, stdio lifecycle, argument checks and MCP responses               |
| [tool-definitions.ts](../src/tool-definitions.ts)             | MCP tool descriptions, annotations, input and output schemas                      |
| [mcp-catalog.ts](../src/mcp-catalog.ts)                       | Shared metadata pages and menu cursors                                            |
| [skill-resources.ts](../src/skill-resources.ts)               | Opt-in document picker, resource links and checked reads                          |
| [native-skills.ts](../src/native-skills.ts)                   | Opt-in MCP Skills extension: listing, single entries and folders                  |
| [skill-manifest.ts](../src/skill-manifest.ts)                 | File digests and the format rules of a native skill                               |
| [stdio.ts](../src/stdio.ts)                                   | Answers pending requests before closing at the end of input                       |
| [skill-prompts.ts](../src/skill-prompts.ts)                   | Optional prompt menu, continuation cursors and user messages                      |
| [cli.ts](../src/cli.ts)                                       | Flags, environment variables, home expansion and root precedence                  |
| [skill-loader.ts](../src/skill-loader.ts)                     | Registry ownership, lookup, refresh and metadata reuse                            |
| [skill-discovery.ts](../src/skill-discovery.ts)               | Bounded filesystem work, group traversal, duplicate resolution and file revisions |
| [skill-document.ts](../src/skill-document.ts)                 | YAML delimiters, metadata-only reads and prompt loading                           |
| [skill-search.ts](../src/skill-search.ts)                     | Match modes, ranking and excerpts                                                 |
| [skill-menu.ts](../src/skill-menu.ts)                         | Fits the skill list into the `get_skill` description                              |
| [search-terms.ts](../src/search-terms.ts)                     | Query words, English endings and word matching                                    |
| [pagination.ts](../src/pagination.ts)                         | Shared limits and continuation offsets                                            |
| [skill-files.ts](../src/skill-files.ts)                       | Relative path handling, directory listings and bounded text reads                 |
| [skill-validator.ts](../src/skill-validator.ts)               | Authoring errors and warnings                                                     |
| [skill-check.ts](../src/skill-check.ts)                       | Whole-catalog diagnostics and text reporting                                      |
| [eval-runner.ts](../src/eval-runner.ts)                       | Optional evaluation prerequisites, inputs and subprocess output                   |

## Request flow

```mermaid
sequenceDiagram
    participant C as Client
    participant S as Server
    participant L as Loader
    participant D as Disk
    C->>S: tools/list
    alt Compact mode
        S-->>C: Static tool descriptions
    else Full mode
        S->>L: listSkillSummaries()
        L->>D: Scan roots and read missing or changed headers
        L-->>S: Names and descriptions
        S-->>C: Tools with current catalog
    end
    C->>S: search_skills(query, limit, offset)
    S->>L: searchSkillsPage()
    L->>D: Refresh discovery and needed headers
    L-->>S: Page of ranked results
    S-->>C: Text plus structuredContent
    C->>S: get_skill(skill_name)
    S->>L: loadSkill(name)
    L->>D: Resolve and read current SKILL.md
    L-->>S: Title, description, prompt and paths
    S-->>C: Markdown instructions
```

With `--prompts` a client can also call `prompts/list`, which pages through
every skill, including those only a person may start. `prompts/get` loads the
current skill and fills in the optional task. Both operations respect root
precedence.

With `--resources`, `resources/list` returns the same pages as an unfiltered
search. Resource URIs
carry the logical skill name and percent-encoded path segments. These are
validated before resolution so a URL parser cannot remove a traversal segment.
`resources/read` uses the same checked file handle as `get_skill_file` and
rejects files too large for one page. `list_skill_files` can return supporting
file links without opening them. Template completion uses `discoverSkills`
to suggest matching directory names without loading the documents. Flat scans
skip unrelated names before probing for a manifest. Recursive scans filter
after discovery so a group name cannot hide a matching child.

With `--native-skills`, `skills/list` scans the catalog, sorts it by root
priority and builds the entries of one page. Building an entry walks the whole
skill folder with the same link checks as `list_skill_files`, skips a link that
leads back to a folder above it, and hashes each file. A digest is kept with the
file's revision, so a second listing only reads files that changed. If a file
changes in the meantime, the entry is built again after a short wait.
`resources/read` then returns exact bytes, because the client compares them
with the digest.

`serveStdio` from the MCP SDK picks the protocol for each connection. A client of
the 2026-07-28 protocol starts without a handshake and subscribes to list
changes. Older clients initialize as before. If a client tries the new protocol
and falls back, the server object is replaced, because a closed one cannot
reopen. When the input ends, the SDK drops requests that are still running.
`StdioTransport` first waits up to ten seconds for their answers, so a script
can write its requests and close the pipe.

Clients may skip listing and call tools directly. The loader resolves a cold
name through discovery. Validation and evaluation resolve locations without
parsing first, so a malformed document can still receive useful diagnostics.

## Discovery and precedence

The configured root list is fixed for the lifetime of a server. The CLI adds
existing standard locations, explicit paths and optional project roots in
[priority order](../README.md#directories-and-overrides). It keeps the last
occurrence of a repeated path. `--only-dir` bypasses all other sources of
roots. Explicit paths can be created after startup. Watching also keeps
missing default roots in the list so a new standard folder can appear.

A scan checks the direct children of each root for a regular `SKILL.md`.
The directory name is the lookup key. If no directory matches, a lookup compares
composed Unicode, because Finder stores accents apart from their letters, and
then the `name` in each header.
Names that cannot round-trip through MCP are excluded and reported by `--check`.
With recursion enabled, directories without a skill can hold groups.
A discovered skill is a leaf, so templates inside it cannot become extra skills.

Within a directory, up to eight probes run concurrently. Results are applied
in sorted traversal order. Later matches replace earlier ones, regardless of
I/O completion order. The CLI checker records displaced paths while validating
only the active copy of each skill.

Directory links are supported. For each root, a scan records the shallowest
depth at which each real group directory has been visited. A cycle cannot
consume more work indefinitely. A shorter route to the same directory can
still reach a skill hidden by the depth limit on a longer route.

## Refresh and metadata reuse

A loader maintains one completed registry and at most one full scan in flight.
Concurrent callers can await the same scan. The new map replaces the previous
map only after traversal completes. A search holds its own reference while
reading metadata so another refresh cannot clear its results.

Each winning entry stores its location, a revision derived from device, inode,
size, modification time and change time, and optionally a promise for parsed
metadata. Reuse requires the same path, root and revision. A failed metadata
read is retried on the next request. Prompt bodies and reference contents
are never cached. Native skills also keep their parsed header and digests.
Filesystems that preserve all revision fields across an edit can produce a stale
description. A direct load always reads the file afresh.

| Operation                           | Work performed                                                                                                                                                                                                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Compact `tools/list`                | No discovery or file reads                                                                                                                                                                                                                                          |
| Default `tools/list`                | Scan and load missing or changed headers for all entries                                                                                                                                                                                                            |
| Unfiltered search, `resources/list` | Scan and load missing or changed headers to leave out skills only a person may start                                                                                                                                                                                |
| Prompt menu, `--list`               | Scan, sort and page the names before loading headers                                                                                                                                                                                                                |
| `skills/list`, `skills/get`         | Scan, load missing or changed headers, walk the skills on the page and hash new or changed files                                                                                                                                                                    |
| Keyword search                      | Scan and score complete metadata, then return short excerpts                                                                                                                                                                                                        |
| Direct flat lookup                  | Probe exact names in priority order, starting with the last root. On a miss, scan everything and load the headers to compare their names. Then suggest close names. If there are none, list what an agent may use, or the best search results if that list is long. |
| Direct recursive lookup             | Rescan so new groups and ancestor manifests take effect immediately                                                                                                                                                                                                 |
| `get_skill`                         | Read the current prompt from its resolved location                                                                                                                                                                                                                  |
| `list_skill_files`                  | Check links in one directory and look up ordinary file sizes for the requested page                                                                                                                                                                                 |
| `get_skill_file`                    | Read a bounded UTF-8 file through a checked file handle                                                                                                                                                                                                             |

Direct requests in the same turn share a set of names. A pending full scan
takes priority. Otherwise the loader indexes each flat root by its directory
revision and checks the requested manifests again. A rename, added directory
or removed link invalidates the index. Linked entries are checked for cycles
on each lookup. A targeted lookup never replaces a complete catalog.

Keyword searches fold case, normalize Unicode and remove accents from Latin
letters once per cached summary. A weak map lets that derived text expire with
the summary. The scorer looks for the part of each term that its English
endings share, and for its short form, compares the word around each hit with
the term and skips the rest of that word. It remembers the weight of each word
until the search ends. It then weighs the terms by how many skills mention them.
If no skill mentions one of them, the scorer runs once more with similar words
from the catalog in its place. If one of these words completes a phrase, the
whole search starts again. With `all`, one more run first counts every term.
The scorer does not retain query strings or results. `all` and `phrase` filter
the same ranked results before paging.

The header reader decodes UTF-8 in 4 KiB chunks. It stops after the first line
of the instructions, which describes a skill without a `description`. It accepts
CRLF and an optional BOM. A limit of 64 KiB bounds header parsing. Prompt loads
and checks read the whole document. Up to 256 KiB, they reuse the size from the
open file handle. Larger documents use Node's chunked file reader.

Run `npm run benchmark:catalog` to measure discovery, first-page browsing,
fresh and repeated keyword search, single loads and batched lookups. See the
[benchmark guide](../scripts/README.md#benchmark-catalogmjs) for comparisons.
Timings vary with storage, available I/O workers and machine load.

## Menu refresh

The server advertises `listChanged` per enabled dynamic menu when watching.
Polling starts after `notifications/initialized`. Each pass lists the metadata
once and compares the tool description lines, prompt pages and resource pages.
There is no notification for a body-only edit. A failed notification leaves
that menu's last successful snapshot in place for a retry.

The default delay between completed scans is five seconds. Polling checks
links and new directories without allocating a watcher per file. It does
incur filesystem work for the whole catalog, so it is opt-in. A compact server
with both pickers disabled has no dynamic menus. The timer cannot keep the process
alive, and transport closure and explicit shutdown both stop it.

## Filesystem and process boundaries

- Configure trusted roots. A skill directory symlink can point outside a root.
  A symlinked `SKILL.md` can also establish a second directory for linked support
  files. Treat both locations as part of the skill.
- The file tools start with a registered skill, normalize separators and check
  both lexical and real paths. Listings omit dot-prefixed entries and links
  outside the allowed directories. An explicitly named dotfile can still be read.
- Reads check the opened descriptor and recheck the target identity. They limit
  each page to 256 KiB, seek directly to a byte offset and check the file
  revision again after reading. A streaming UTF-8 decoder keeps an incomplete
  final character out of a partial page. Its bytes are read again on the next
  page. The opaque token derives from the descriptor's revision fields.
  These checks assume trusted local directories.
  They do not isolate concurrent hostile filesystem writers.
- Directory listing, searching, reading and validation use local files. The
  evaluator starts subprocesses with the server's privileges and inherited
  environment. It can consume provider resources. The tool list includes it only
  on macOS and Linux, and only if its Python runner is present. `--no-eval`
  omits it from the tool list and rejects direct invocation. The server verifies
  the runner and inputs first, then checks Python and the CLI concurrently. Each
  probe has a five-second timeout. Cancellation ends the probes and the runner
  with everything it has started. So does the end of the connection or the server.
- The stdio server reserves stdout for MCP frames. Startup and transport
  diagnostics go to stderr. One-shot CLI commands print results to stdout
  without starting the transport.

## Failure handling

A missing root is tolerated by the server. The checker reports a missing
explicit path and allows absent implicit project roots. A missing `name` or
`description` and a value without its quotes do not stop a skill from loading.
Any other mistake in the header leaves a bare directory name in discovery.
Loading surfaces the error, and validation returns structured feedback. Tool execution failures set
`isError` while preserving readable text. Consult the [API reference](API.md)
for response examples and [developer guide](DEVELOPER_GUIDE.md) for tests.
