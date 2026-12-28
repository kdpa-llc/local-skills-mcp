# Publishing guide

Use the [Release workflow](.github/workflows/release.yml) for a normal
release. It runs semantic-release on pushes to `main`, `next`, `beta` and
`alpha`. A maintainer can also run it manually. Check the
[Actions history](https://github.com/kdpa-llc/local-skills-mcp/actions)
before retrying a run.

## Check the package locally

Use a current Node 22, 24 or 26 release with npm 11. From a clean checkout, run

```bash
npm ci
npm run verify
npm run --silent generate:server-json -- --stdout
npm run verify:package
```

These commands leave publication to the workflows. The manifest preview
reads the current `package.json`. A release can prepare a newer version later.
Follow the [installed package test](scripts/README.md#smoke-packagemjs) to
check the tarball in a fresh project outside this repository.

Before a release, check that the package includes the CLI, library, type
declarations, skill documents and setup guides. Review the staged files in
`skills/` because that directory ships in the package.

## Choose the release path

| Workflow                                                         | When it runs                                | What it does                                                                                                                              |
| ---------------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [Release](.github/workflows/release.yml)                         | Push to a release branch or manual dispatch | Checks the release credentials and dependencies, tests the build and runs semantic-release.                                               |
| [Publish to npm and MCP Registry](.github/workflows/publish.yml) | A stable GitHub release or manual dispatch  | Waits for npm to show the version, then lists it in the MCP Registry. A manual run can also publish a stable version that npm is missing. |

Release publishes to npm, then publishes the GitHub release. That starts
Publish, which waits up to ten minutes for npm to show the version before it
updates the MCP Registry. A mismatched release tag, conflicting metadata or
failed lookup stops the job.

Only a manual run of Publish uploads to npm, and only a stable version that is
missing there. Publish a missing prerelease through Release so it uses the
right distribution tag. Prereleases are not listed in the MCP Registry
automatically, because it would show one as the latest version.

### Version and release notes

[The release configuration](.releaserc.json) defines the commit rules,
publishing plugins and prerelease branches. Use the
[commit conventions](CONTRIBUTING.md) in changes intended for release.
Semantic-release calculates the version and prepares the changelog and package
files. Leave the version, tag and GitHub release to that workflow.

### Publisher configuration

The Release job expects a repository release credential and checks it before
checkout. It can use the npm credentials available to the job. The separate
Publish job requests an OIDC identity and has no npm token step. For trusted
publishing, check the owner, repository and **workflow that actually runs the
npm publish step** in the npm package settings. The workflow files alone do
not establish the account's configuration.

The MCP Registry login needs no secret. It uses the same OIDC identity, which
covers only names under this repository's owner. Keep `mcpName` in
`package.json` under `io.github.kdpa-llc/`. The registry also compares it with
the `mcpName` inside the published npm version, so a new name needs a new
release.

Consult the [npm trusted publishing guide](https://docs.npmjs.com/trusted-publishers)
and the [MCP Registry publishing guide](https://modelcontextprotocol.io/registry/github-actions)
for the external service setup. Keep credentials out of manifests, logs and
issues.

## Verify the release

1. Check the workflow summary and the [GitHub release](https://github.com/kdpa-llc/local-skills-mcp/releases).
2. Compare the exact release version on [npm](https://www.npmjs.com/package/local-skills-mcp)
   with the one used for the tag. For a prerelease, check the intended channel.
3. Look up the `mcpName` from the released `package.json` in the registry.
   The name in this checkout is `io.github.kdpa-llc/local-skills-mcp`. Check
   the registry package identifier, version and stdio transport. Version 0.2.1
   is still listed under the older name, `io.github.rkdpa/local-skills-mcp`.

## Recover a registry update

If npm succeeded but the registry step failed, first check that the registry
entry is missing. Retry the failed Publish job for the same release. A retry
accepts an identical version that is already listed.

For a manual recovery, check out the exact release and compare its package
metadata to the published version. From that checkout, run the following local
checks.

```bash
npm run --silent generate:server-json -- --stdout
npm run generate:server-json
```

The second command writes `server.json` at the repository root. Both workflows
use this same generator. Check the server name, description, version and
npm identifier. A maintainer with registry access can then use the MCP
publisher from that directory to publish just the missing registry entry.
Confirm the version in the registry before retrying. The generated file is
ignored by Git.

If a job failed before publishing, inspect the first failed step. For an
authentication failure, verify the appropriate account settings and workflow
permissions. For a build or package failure, reproduce it with `npm run verify`
and the installed package test before requesting a retry.
