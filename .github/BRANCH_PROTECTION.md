# Branch protection

These rules protect `main`. They are settings on GitHub, so editing this page
does not change them. A maintainer can compare it with the current settings.

```bash
gh api repos/kdpa-llc/local-skills-mcp/branches/main/protection
```

## Rules

- A change needs a pull request with one approval.
- The checks below must pass. The branch may be behind `main`.
- Nobody can force-push to `main` or delete it.
- Administrators can merge without the approval and the checks.

## Required checks

All of them are jobs in the [CI workflow](workflows/ci.yml).

| Check                                           | What it covers                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `Test on Node 22 - …` and `Test on Node 24 - …` | Build, lint, format, types and tests on Ubuntu, macOS and Windows        |
| `Build`                                         | The shipped skills, the documentation, and the result of every other job |

`Build` fails if any other job fails, including the ones for Node 26 and for the
installed package. GitHub counts a required check as passed when it is skipped,
so `Build` also has to run after a failure.

## Merging without the checks

A push to `main` starts a [release](../PUBLISHING.md). It runs the same checks
again and publishes nothing if one of them fails.
