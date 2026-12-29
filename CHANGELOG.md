# Changelog

All notable changes to this project will be documented in this file. See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## [1.4.0](https://github.com/kdpa-llc/local-skills-mcp/compare/v1.3.1...v1.4.0) (2026-12-29)

### Features

* explain why no skills were found ([751f09f](https://github.com/kdpa-llc/local-skills-mcp/commit/751f09f268e08f8a64c0c9649d19f95392dadf01))
* fill in the task and the skill's folder like Claude Code ([bb3e899](https://github.com/kdpa-llc/local-skills-mcp/commit/bb3e8999a3631ee5f2b79c16010e110ff96e6f89))
* find a skill by the name in its header ([99040e3](https://github.com/kdpa-llc/local-skills-mcp/commit/99040e330fb2217caad1870367f8d13efaeeacd5))
* find skills despite typos, accents and word forms ([f541113](https://github.com/kdpa-llc/local-skills-mcp/commit/f5411133a63b6f28ee304dce8e269d86189e66c4))
* keep search answers short and say what each skill does ([4726cbe](https://github.com/kdpa-llc/local-skills-mcp/commit/4726cbe48d1eaafb6b8a58cf5e7d707dd16e0723))
* load skills without a name, a description or quotes ([0728d29](https://github.com/kdpa-llc/local-skills-mcp/commit/0728d294c017daa96b0ff5a1baf864ce54406805))
* name the closest skills after a wrong name ([ea149b6](https://github.com/kdpa-llc/local-skills-mcp/commit/ea149b6b730af5e625ec7d8cc3ce134370598371))
* rank the topic of a request above its other words ([7cb09b0](https://github.com/kdpa-llc/local-skills-mcp/commit/7cb09b080aec9aabe704e211f0171206412cea6b))
* tell the agent what a skill needs to run ([a4a31b2](https://github.com/kdpa-llc/local-skills-mcp/commit/a4a31b2081ef3a33fb5282a3461c72e50e0fe62e))

### Bug Fixes

* answer the last request without a line break ([e1f7cb8](https://github.com/kdpa-llc/local-skills-mcp/commit/e1f7cb8bd97b10b15632df69baa7ed2d39b2f2f5))
* ask for UTF-8 when a skill file has another encoding ([955f04c](https://github.com/kdpa-llc/local-skills-mcp/commit/955f04c22e0803e8adbf6064b98c6ae2d6655cff))
* check an evaluation before it costs money ([36e921e](https://github.com/kdpa-llc/local-skills-mcp/commit/36e921edc667dcb8c6100a647c69aa446acb2932))
* count only the skills that an agent can find ([bc40606](https://github.com/kdpa-llc/local-skills-mcp/commit/bc406066e54a935693920ffd8df95dfd8dc28306))
* count the whole tool description towards --menu-chars ([9a06af5](https://github.com/kdpa-llc/local-skills-mcp/commit/9a06af576fc13a9aa79738803d29f86c24cf88c3))
* give the real reason when a skill file cannot be read ([3f2cbfb](https://github.com/kdpa-llc/local-skills-mcp/commit/3f2cbfbd4a53d83a2494fd265a706c87e5e8a851))
* keep a folder name from adding a row to the check report ([0a6df91](https://github.com/kdpa-llc/local-skills-mcp/commit/0a6df912e0e8d7579aac5917970cc551f725f521))
* keep a skill from changing other lines in the terminal ([9e2566a](https://github.com/kdpa-llc/local-skills-mcp/commit/9e2566a41f99745f9b8f01df77730c6b30979ee7))
* keep a skill marked with 1 out of the agent's lists ([859006e](https://github.com/kdpa-llc/local-skills-mcp/commit/859006e972850d0e88cf4edcf03d78ef3b3d211f))
* leave out native skills that the official client refuses ([61bffb6](https://github.com/kdpa-llc/local-skills-mcp/commit/61bffb683b38cee2b2e8effb4987213c426edbfc))
* list evaluate_skill only where it can run ([c29d590](https://github.com/kdpa-llc/local-skills-mcp/commit/c29d59097e521195ee70c5ef14db1d56d7519a99))
* log a transport error only once ([ac60204](https://github.com/kdpa-llc/local-skills-mcp/commit/ac602044a6565701ce00ad27925c24785b3ece46))
* name the real problem with a wrong number ([82fcc57](https://github.com/kdpa-llc/local-skills-mcp/commit/82fcc5771f8e4e0aec4758d605bcba1951b7e59c))
* pick the same copy of a skill in every language ([91c127a](https://github.com/kdpa-llc/local-skills-mcp/commit/91c127a36d6e42fa8ee71341ecb19bb76ea61f1a))
* print one line for a folder that cannot be read ([66d5308](https://github.com/kdpa-llc/local-skills-mcp/commit/66d530897da13da7bef16e75d88b52c5a85faf83))
* report broken links to skills ([97347d9](https://github.com/kdpa-llc/local-skills-mcp/commit/97347d953e99ffc41e139d597b913e1382b88abd))
* report skills that break elsewhere and drop false warnings ([a8b426e](https://github.com/kdpa-llc/local-skills-mcp/commit/a8b426e210416507fa0a02f52c3411d10af73d95))
* stop paid model runs when an evaluation ends early ([f929f4d](https://github.com/kdpa-llc/local-skills-mcp/commit/f929f4d937ccd633c868193d61d88bfdfb8f7092))

### Documentation

* correct descriptions that no longer match the server ([7f7d981](https://github.com/kdpa-llc/local-skills-mcp/commit/7f7d98112da70dfd5565128ff194897ea1bdc8f1))
* explain how to use skills from ~/.agents/skills ([d83cd19](https://github.com/kdpa-llc/local-skills-mcp/commit/d83cd1943232446045e095e49ec1397b771ec758))
* show how to add the server to each client ([8ad67a8](https://github.com/kdpa-llc/local-skills-mcp/commit/8ad67a874610904567c885a32fa3d0494c024be3))
* start native skills without npx ([477a311](https://github.com/kdpa-llc/local-skills-mcp/commit/477a3115142196aff22d24298c2503d4bca79f3d))

### Code Refactoring

* keep the script that ends an evaluation in one file ([727c25e](https://github.com/kdpa-llc/local-skills-mcp/commit/727c25e8bb45cea48ee195a0763d522b941b6d21))
* shorten the handling of options and arguments ([7bfb2e2](https://github.com/kdpa-llc/local-skills-mcp/commit/7bfb2e2caa6c8ce2527dc938bbf9f937b044d371))

## <small>1.3.1 (2026-12-28)</small>

- fix: list new versions in the MCP Registry (#132) ([18cc101](https://github.com/kdpa-llc/local-skills-mcp/commit/18cc101)), closes [#132](https://github.com/kdpa-llc/local-skills-mcp/issues/132)

## 1.3.0 (2026-12-28)

- feat: use skills as / commands in Claude Code with --native-skills (#127) ([ffd70fb](https://github.com/kdpa-llc/local-skills-mcp/commit/ffd70fb)), closes [#127](https://github.com/kdpa-llc/local-skills-mcp/issues/127)

## 1.2.0 (2026-12-28)

- feat: better search, offline browsing, live menus and a menu that fits (#126) ([91cb406](https://github.com/kdpa-llc/local-skills-mcp/commit/91cb406)), closes [#126](https://github.com/kdpa-llc/local-skills-mcp/issues/126)
- chore(deps): clear all 73 dependency alerts and update five GitHub Actions (#125) ([f77c453](https://github.com/kdpa-llc/local-skills-mcp/commit/f77c453)), closes [#125](https://github.com/kdpa-llc/local-skills-mcp/issues/125)

## 1.1.0 (2026-12-02)

- test: cover remaining search_skills, CLI path, and symlink discovery branches ([f2252c4](https://github.com/kdpa-llc/local-skills-mcp/commit/f2252c4))
- fix: read skill files from an opened file handle and expand test coverage ([b7707a9](https://github.com/kdpa-llc/local-skills-mcp/commit/b7707a9))
- feat: add multi-root CLI flags, symlink/recursive discovery, and lazy skill tools ([754a297](https://github.com/kdpa-llc/local-skills-mcp/commit/754a297))
- chore(license): name KDPA LLC as the copyright holder (#118) ([6f8c912](https://github.com/kdpa-llc/local-skills-mcp/commit/6f8c912)), closes [#118](https://github.com/kdpa-llc/local-skills-mcp/issues/118)

## <small>1.0.9 (2026-11-03)</small>

- fix(deps): patch unbundled brace expansion and Actions Undici (#116) ([36e1d4a](https://github.com/kdpa-llc/local-skills-mcp/commit/36e1d4a)), closes [#116](https://github.com/kdpa-llc/local-skills-mcp/issues/116)

## <small>1.0.8 (2026-11-02)</small>

- fix(deps): update SDK and vulnerable transitive packages (#117) ([5d40713](https://github.com/kdpa-llc/local-skills-mcp/commit/5d40713)), closes [#117](https://github.com/kdpa-llc/local-skills-mcp/issues/117)

## <small>1.0.7 (2026-10-04)</small>

- fix(ci): bind coverage source reads to file descriptors ([52b4d6e](https://github.com/kdpa-llc/local-skills-mcp/commit/52b4d6e))
- fix(deps): patch markdown-it linkification ([d4b1f85](https://github.com/kdpa-llc/local-skills-mcp/commit/d4b1f85))
- fix(deps): patch URI host and IP address advisories ([e9e6d43](https://github.com/kdpa-llc/local-skills-mcp/commit/e9e6d43))
- fix(deps): patch URI parsing and address classification ([fab96ea](https://github.com/kdpa-llc/local-skills-mcp/commit/fab96ea))
- fix(deps): patch vulnerable undici development dependency ([108a70a](https://github.com/kdpa-llc/local-skills-mcp/commit/108a70a))
- test(ci): make coverage fixtures portable and remove diagnostics ([58af80a](https://github.com/kdpa-llc/local-skills-mcp/commit/58af80a))
- ci: retain bounded helper failure diagnostics ([da556ff](https://github.com/kdpa-llc/local-skills-mcp/commit/da556ff))
- ci: retain source-bound coverage evidence ([2bed2d4](https://github.com/kdpa-llc/local-skills-mcp/commit/2bed2d4))

## <small>1.0.6 (2026-09-23)</small>

- docs: correct contributor clone path (#112) ([7593b77](https://github.com/kdpa-llc/local-skills-mcp/commit/7593b77)), closes [#112](https://github.com/kdpa-llc/local-skills-mcp/issues/112)

## <small>1.0.5 (2026-09-23)</small>

- docs: fix source setup and align proxy guidance (#111) ([20b6258](https://github.com/kdpa-llc/local-skills-mcp/commit/20b6258)), closes [#111](https://github.com/kdpa-llc/local-skills-mcp/issues/111)

## <small>1.0.4 (2026-09-23)</small>

- fix(deps): refresh vulnerable transitive dependencies (#110) ([d404d8f](https://github.com/kdpa-llc/local-skills-mcp/commit/d404d8f)), closes [#110](https://github.com/kdpa-llc/local-skills-mcp/issues/110)
- test: verify packed runtime and handler boundaries (#113) ([6034896](https://github.com/kdpa-llc/local-skills-mcp/commit/6034896)), closes [#113](https://github.com/kdpa-llc/local-skills-mcp/issues/113)

## <small>1.0.3 (2026-08-25)</small>

- docs: add CLAUDE.md and make npm test one-shot, closing #14 (#109) ([3b6ef7e](https://github.com/kdpa-llc/local-skills-mcp/commit/3b6ef7e)), closes [#14](https://github.com/kdpa-llc/local-skills-mcp/issues/14) [#109](https://github.com/kdpa-llc/local-skills-mcp/issues/109)

## <small>1.0.2 (2026-08-24)</small>

- fix: remove SIGINT listener on close, and collapse the duplicated changelog (#108) ([ab657dc](https://github.com/kdpa-llc/local-skills-mcp/commit/ab657dc)), closes [#108](https://github.com/kdpa-llc/local-skills-mcp/issues/108)

## <small>1.0.1 (2026-08-24)</small>

- fix(deps): regenerate the lockfile so npm ci works on Node 22 (#107) ([31bd1c1](https://github.com/kdpa-llc/local-skills-mcp/commit/31bd1c1)), closes [#107](https://github.com/kdpa-llc/local-skills-mcp/issues/107)

## 1.0.0 (2026-08-20)

- feat!: signal the Node.js 22 requirement and make "!" mark a breaking change ([599a0fd](https://github.com/kdpa-llc/local-skills-mcp/commit/599a0fd)), closes [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98)
- feat!: signal the Node.js 22 requirement and make "!" mark a breaking change (#106) ([f10dc86](https://github.com/kdpa-llc/local-skills-mcp/commit/f10dc86)), closes [#106](https://github.com/kdpa-llc/local-skills-mcp/issues/106) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98)

### BREAKING CHANGE

- Node.js 18 and 20 are not supported. The minimum runtime is
  Node.js 22. This shipped in 0.5.0 but was released as a minor version by
  mistake; 1.0.0 states it correctly.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_015oP5dZ2WxDSSSpMoRtbASi

- signal the Node.js 22 requirement and make "!" mark a breaking change (#106)

## 0.5.0 (2026-08-20)

- fix: align evaluate_skill with anthropics run loop ([83f1357](https://github.com/kdpa-llc/local-skills-mcp/commit/83f1357))
- fix: correct anthropics skills submodule url ([0c5cb51](https://github.com/kdpa-llc/local-skills-mcp/commit/0c5cb51))
- fix: cross-platform test paths and insecure temp file usage ([12de1a8](https://github.com/kdpa-llc/local-skills-mcp/commit/12de1a8))
- fix: exclude vendored submodule from prettier ([bbf3823](https://github.com/kdpa-llc/local-skills-mcp/commit/bbf3823)), closes [#95](https://github.com/kdpa-llc/local-skills-mcp/issues/95)
- fix: re-add @semantic-release/git plugin and sync version to 0.4.4 ([5abe4ea](https://github.com/kdpa-llc/local-skills-mcp/commit/5abe4ea))
- fix: re-pin anthropic-skills submodule to an existing commit ([9d5ce79](https://github.com/kdpa-llc/local-skills-mcp/commit/9d5ce79)), closes [#95](https://github.com/kdpa-llc/local-skills-mcp/issues/95)
- fix: re-pin dead anthropic-skills submodule, unblocking clones and Dependabot (#96) ([39d37f6](https://github.com/kdpa-llc/local-skills-mcp/commit/39d37f6)), closes [#96](https://github.com/kdpa-llc/local-skills-mcp/issues/96)
- fix: reject skill-name path traversal and resolve skills lazily ([9bfd144](https://github.com/kdpa-llc/local-skills-mcp/commit/9bfd144))
- fix: reliable eval mechanism and sharper skill descriptions ([c7e1c6f](https://github.com/kdpa-llc/local-skills-mcp/commit/c7e1c6f))
- fix: restore curated eval sets and separate them from run artifacts ([5ba769f](https://github.com/kdpa-llc/local-skills-mcp/commit/5ba769f)), closes [#94](https://github.com/kdpa-llc/local-skills-mcp/issues/94)
- fix: return the skill name that round-trips and confine lookups to the registry ([64fd43e](https://github.com/kdpa-llc/local-skills-mcp/commit/64fd43e))
- fix: skill_name traversal, get_skill name round-trip, and repo health (#95) ([ad21e60](https://github.com/kdpa-llc/local-skills-mcp/commit/ad21e60)), closes [#95](https://github.com/kdpa-llc/local-skills-mcp/issues/95)
- fix: support claude oauth auth for evaluate_skill ([da03639](https://github.com/kdpa-llc/local-skills-mcp/commit/da03639))
- fix: update prettier formatting for CI compatibility ([3798aaf](https://github.com/kdpa-llc/local-skills-mcp/commit/3798aaf))
- fix: use path.join in test assertions for Windows compatibility ([97e319e](https://github.com/kdpa-llc/local-skills-mcp/commit/97e319e))
- fix: use RELEASE_TOKEN to bypass repository rulesets ([f0a6ab9](https://github.com/kdpa-llc/local-skills-mcp/commit/f0a6ab9))
- fix: use RELEASE_TOKEN to bypass repository rulesets (#57) ([c6f9d41](https://github.com/kdpa-llc/local-skills-mcp/commit/c6f9d41)), closes [#57](https://github.com/kdpa-llc/local-skills-mcp/issues/57)
- fix(deps-dev): upgrade eslint to 10, lint-staged to 17, commitlint to 21 ([a225665](https://github.com/kdpa-llc/local-skills-mcp/commit/a225665))
- fix(deps-dev): upgrade vitest to 4.x and fix the test isolation it exposed ([5876c65](https://github.com/kdpa-llc/local-skills-mcp/commit/5876c65)), closes [#95](https://github.com/kdpa-llc/local-skills-mcp/issues/95)
- fix(deps): bring dependencies to latest, clearing all production advisories (#97) ([8e1c24f](https://github.com/kdpa-llc/local-skills-mcp/commit/8e1c24f)), closes [#97](https://github.com/kdpa-llc/local-skills-mcp/issues/97)
- fix(deps): bump @modelcontextprotocol/sdk to 1.30.0 and yaml to 2.9.0 ([573540d](https://github.com/kdpa-llc/local-skills-mcp/commit/573540d))
- fix(deps): pin conventionalcommits preset to a writer-8 compatible major ([f1a4eee](https://github.com/kdpa-llc/local-skills-mcp/commit/f1a4eee))
- fix(deps): pin conventionalcommits preset to a writer-8 compatible major (#105) ([120b00f](https://github.com/kdpa-llc/local-skills-mcp/commit/120b00f)), closes [#105](https://github.com/kdpa-llc/local-skills-mcp/issues/105)
- ci: allow the release workflow to be triggered manually ([c1cf0df](https://github.com/kdpa-llc/local-skills-mcp/commit/c1cf0df))
- ci: allow the release workflow to be triggered manually (#104) ([b208604](https://github.com/kdpa-llc/local-skills-mcp/commit/b208604)), closes [#104](https://github.com/kdpa-llc/local-skills-mcp/issues/104)
- ci: fail the release with a readable error when RELEASE_TOKEN is bad ([d7232a3](https://github.com/kdpa-llc/local-skills-mcp/commit/d7232a3))
- ci: let production dependency bumps trigger a release ([8b1d63a](https://github.com/kdpa-llc/local-skills-mcp/commit/8b1d63a))
- ci: run CI, CodeQL and dependency review on every pull request ([ea91535](https://github.com/kdpa-llc/local-skills-mcp/commit/ea91535)), closes [#97](https://github.com/kdpa-llc/local-skills-mcp/issues/97) [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98)
- ci: set npm registry in release workflow so publishing can authenticate (#103) ([b57d60d](https://github.com/kdpa-llc/local-skills-mcp/commit/b57d60d)), closes [#103](https://github.com/kdpa-llc/local-skills-mcp/issues/103) [#99](https://github.com/kdpa-llc/local-skills-mcp/issues/99)
- ci: set the npm registry in the release workflow ([3c6ccd9](https://github.com/kdpa-llc/local-skills-mcp/commit/3c6ccd9))
- ci(deps): bump actions/checkout from 5 to 6 ([42ca7ac](https://github.com/kdpa-llc/local-skills-mcp/commit/42ca7ac))
- ci(deps): bump actions/first-interaction from 1 to 3 ([3659f5b](https://github.com/kdpa-llc/local-skills-mcp/commit/3659f5b))
- ci(deps): bump actions/github-script from 7 to 8 ([a805d4a](https://github.com/kdpa-llc/local-skills-mcp/commit/a805d4a))
- ci(deps): bump actions/labeler from 5 to 6 ([7c3f8fa](https://github.com/kdpa-llc/local-skills-mcp/commit/7c3f8fa))
- ci(deps): bump actions/stale from 9 to 10 ([88d3cf4](https://github.com/kdpa-llc/local-skills-mcp/commit/88d3cf4))
- docs: add MCP Tool Aggregator as complementary project ([900ec1a](https://github.com/kdpa-llc/local-skills-mcp/commit/900ec1a))
- docs: backfill changelog entries for 0.4.3 and 0.4.4 ([34bca80](https://github.com/kdpa-llc/local-skills-mcp/commit/34bca80))
- docs: correct false claims in the bundled skills ([71d1465](https://github.com/kdpa-llc/local-skills-mcp/commit/71d1465))
- docs: correct false security claims and a stale diagram in ARCHITECTURE ([78dc08f](https://github.com/kdpa-llc/local-skills-mcp/commit/78dc08f))
- docs: document the Skill identity split and injectable skills directories ([8556000](https://github.com/kdpa-llc/local-skills-mcp/commit/8556000))
- docs: drop phantom cache from the dev guide and unswap the skill scripts ([9d13955](https://github.com/kdpa-llc/local-skills-mcp/commit/9d13955)), closes [#100](https://github.com/kdpa-llc/local-skills-mcp/issues/100) [#101](https://github.com/kdpa-llc/local-skills-mcp/issues/101)
- docs: fix nonexistent function and false caching claims in bundled skills (#101) ([160e2d3](https://github.com/kdpa-llc/local-skills-mcp/commit/160e2d3)), closes [#101](https://github.com/kdpa-llc/local-skills-mcp/issues/101)
- docs: improve bundled skills using eval-driven pass ([fa48d15](https://github.com/kdpa-llc/local-skills-mcp/commit/fa48d15))
- docs: polish README for improved clarity and organization (#69) ([6f1ac28](https://github.com/kdpa-llc/local-skills-mcp/commit/6f1ac28)), closes [#69](https://github.com/kdpa-llc/local-skills-mcp/issues/69)
- docs: remove phantom cache from dev guide, fix README tool count and script names (#102) ([689c77e](https://github.com/kdpa-llc/local-skills-mcp/commit/689c77e)), closes [#102](https://github.com/kdpa-llc/local-skills-mcp/issues/102) [#100](https://github.com/kdpa-llc/local-skills-mcp/issues/100) [#101](https://github.com/kdpa-llc/local-skills-mcp/issues/101) [#101](https://github.com/kdpa-llc/local-skills-mcp/issues/101)
- docs: update Complementary Projects to refer to MCP Compression Proxy ([3eef465](https://github.com/kdpa-llc/local-skills-mcp/commit/3eef465))
- feat!: require Node.js 22+ and test on Node 22/24 (#98) ([9ca547d](https://github.com/kdpa-llc/local-skills-mcp/commit/9ca547d)), closes [#98](https://github.com/kdpa-llc/local-skills-mcp/issues/98)
- chore: gitignore evals/ and remove tracked benchmark results ([950f77a](https://github.com/kdpa-llc/local-skills-mcp/commit/950f77a))
- chore: gitignore evals/ and remove tracked benchmark results (#94) ([d7538ce](https://github.com/kdpa-llc/local-skills-mcp/commit/d7538ce)), closes [#94](https://github.com/kdpa-llc/local-skills-mcp/issues/94)
- chore(deps-dev): bump @semantic-release/exec from 6.0.3 to 7.1.0 ([dac57c4](https://github.com/kdpa-llc/local-skills-mcp/commit/dac57c4))
- chore(deps-dev): bump the development-dependencies group across 1 directory with 10 updates (#79) ([692d161](https://github.com/kdpa-llc/local-skills-mcp/commit/692d161)), closes [#79](https://github.com/kdpa-llc/local-skills-mcp/issues/79)
- chore(deps-dev): bump the development-dependencies group with 4 updates (#71) ([69522ca](https://github.com/kdpa-llc/local-skills-mcp/commit/69522ca)), closes [#71](https://github.com/kdpa-llc/local-skills-mcp/issues/71)
- chore(deps-dev): bump the development-dependencies group with 9 updates ([868d838](https://github.com/kdpa-llc/local-skills-mcp/commit/868d838))
- chore(deps-dev): refresh in-range dev dependencies ([c2bfa06](https://github.com/kdpa-llc/local-skills-mcp/commit/c2bfa06))
- chore(deps): bump @modelcontextprotocol/sdk ([c92fcf0](https://github.com/kdpa-llc/local-skills-mcp/commit/c92fcf0))
- chore(deps): bump the production-dependencies group with 2 updates (#75) ([a7560f5](https://github.com/kdpa-llc/local-skills-mcp/commit/a7560f5)), closes [#75](https://github.com/kdpa-llc/local-skills-mcp/issues/75)
- test: add coverage for eval-runner, skill-validator, and index handlers ([dbda456](https://github.com/kdpa-llc/local-skills-mcp/commit/dbda456))
- test: add skill eval sets and benchmark snapshot ([0084c8c](https://github.com/kdpa-llc/local-skills-mcp/commit/0084c8c))
- test: assert the real source path instead of a POSIX-shaped regex ([738bc2e](https://github.com/kdpa-llc/local-skills-mcp/commit/738bc2e))
- test: build dist automatically and install the documented test UI ([ff75213](https://github.com/kdpa-llc/local-skills-mcp/commit/ff75213))
- style: format tracked files with prettier and enforce it in CI ([4268563](https://github.com/kdpa-llc/local-skills-mcp/commit/4268563))
- feat: add automated shipped-skill optimization workflow ([ce8c17b](https://github.com/kdpa-llc/local-skills-mcp/commit/ce8c17b))
- feat: add repeatable shipped-skill benchmark and retune descriptions ([d6b324a](https://github.com/kdpa-llc/local-skills-mcp/commit/d6b324a))
- feat: add skill validation and evaluation tools ([80caee1](https://github.com/kdpa-llc/local-skills-mcp/commit/80caee1))
- feat: tune evaluate_skill controls and refresh shipped skill descriptions ([5fdc918](https://github.com/kdpa-llc/local-skills-mcp/commit/5fdc918))

## <small>0.4.4 (2025-11-11)</small>

- fix: add @semantic-release/git plugin and sync version to 0.4.3 ([4b5ef0c](https://github.com/kdpa-llc/local-skills-mcp/commit/4b5ef0c))

## <small>0.4.3 (2025-11-11)</small>

- fix: revert release workflow to direct commits instead of PR creation ([3390139](https://github.com/kdpa-llc/local-skills-mcp/commit/3390139))

## <small>0.4.2 (2025-11-11)</small>

- docs: add npm downloads and types badges to README ([110c285](https://github.com/kdpa-llc/local-skills-mcp/commit/110c285))
- docs: improve README with collapsible FAQ and enhanced support links ([8daffb5](https://github.com/kdpa-llc/local-skills-mcp/commit/8daffb5))
- docs: update README with hot reload support and interactive skill creation examples ([6300cfc](https://github.com/kdpa-llc/local-skills-mcp/commit/6300cfc))
- refactor: remove skill-refresh-helper from built-in skills ([c003f38](https://github.com/kdpa-llc/local-skills-mcp/commit/c003f38))

## 0.4.0 (2025-11-10)

- feat: add skill descriptions to ListTools output ([2451bcb](https://github.com/kdpa-llc/local-skills-mcp/commit/2451bcb)), closes [#50](https://github.com/kdpa-llc/local-skills-mcp/issues/50)

## 0.3.0 (2025-11-10)

- feat: automate version syncing with generated server.json ([ad12154](https://github.com/kdpa-llc/local-skills-mcp/commit/ad12154))

## <small>0.2.2 (2025-11-10)</small>

- fix: trigger 0.2.2 release ([cce30a5](https://github.com/kdpa-llc/local-skills-mcp/commit/cce30a5))
- chore: bump version to 0.2.2 ([1e26933](https://github.com/kdpa-llc/local-skills-mcp/commit/1e26933))

## <small>0.2.1 (2025-11-09)</small>

- fix: resolve symlink issue in entry point detection for npm global installs (#49) ([629ea38](https://github.com/kdpa-llc/local-skills-mcp/commit/629ea38)), closes [#49](https://github.com/kdpa-llc/local-skills-mcp/issues/49) [#48](https://github.com/kdpa-llc/local-skills-mcp/issues/48)

## 0.2.0 (2025-11-08)

- feat: add code quality tools (ESLint, Prettier, Husky) (#16) ([870a240](https://github.com/kdpa-llc/local-skills-mcp/commit/870a240)), closes [#16](https://github.com/kdpa-llc/local-skills-mcp/issues/16) [#16](https://github.com/kdpa-llc/local-skills-mcp/issues/16)
- feat: add GitHub Actions CI/CD workflows (#15) ([bc95dbf](https://github.com/kdpa-llc/local-skills-mcp/commit/bc95dbf)), closes [#15](https://github.com/kdpa-llc/local-skills-mcp/issues/15) [#15](https://github.com/kdpa-llc/local-skills-mcp/issues/15)
- feat: configure Dependabot for automated dependency management (#18) ([44a4eb0](https://github.com/kdpa-llc/local-skills-mcp/commit/44a4eb0)), closes [#18](https://github.com/kdpa-llc/local-skills-mcp/issues/18) [#18](https://github.com/kdpa-llc/local-skills-mcp/issues/18)
- feat: implement semantic-release for automated versioning (#19) ([af79614](https://github.com/kdpa-llc/local-skills-mcp/commit/af79614)), closes [#19](https://github.com/kdpa-llc/local-skills-mcp/issues/19) [#19](https://github.com/kdpa-llc/local-skills-mcp/issues/19)
- feat: Include package built-in skills as default base (#7) ([b18f61f](https://github.com/kdpa-llc/local-skills-mcp/commit/b18f61f)), closes [#7](https://github.com/kdpa-llc/local-skills-mcp/issues/7) [#7](https://github.com/kdpa-llc/local-skills-mcp/issues/7)
- feat: npm publishing with OIDC trusted publishers and initial v0.1.0 release (#46) ([b660431](https://github.com/kdpa-llc/local-skills-mcp/commit/b660431)), closes [#46](https://github.com/kdpa-llc/local-skills-mcp/issues/46)
- Add comprehensive API documentation (#23) ([6434598](https://github.com/kdpa-llc/local-skills-mcp/commit/6434598)), closes [#23](https://github.com/kdpa-llc/local-skills-mcp/issues/23) [Hi#level](https://github.com/Hi/issues/level) [#23](https://github.com/kdpa-llc/local-skills-mcp/issues/23)
- Add comprehensive test suite achieving 95%+ coverage with unit, integration, and E2E tests (#29) ([5971d31](https://github.com/kdpa-llc/local-skills-mcp/commit/5971d31)), closes [#29](https://github.com/kdpa-llc/local-skills-mcp/issues/29)
- Add GitHub Sponsors funding option ([d86f368](https://github.com/kdpa-llc/local-skills-mcp/commit/d86f368))
- Add project documentation for Claude Code ([4c5683d](https://github.com/kdpa-llc/local-skills-mcp/commit/4c5683d))
- Add repository-specific example skills and comprehensive usage guide ([e3ca56d](https://github.com/kdpa-llc/local-skills-mcp/commit/e3ca56d)), closes [hi#quality](https://github.com/hi/issues/quality)
- Claude/enable full hot reload 011 c us6 eneh bty xhds km xyqv (#45) ([0cc9740](https://github.com/kdpa-llc/local-skills-mcp/commit/0cc9740)), closes [#45](https://github.com/kdpa-llc/local-skills-mcp/issues/45)
- Configure branch protection and repository settings (#21) ([d9919bc](https://github.com/kdpa-llc/local-skills-mcp/commit/d9919bc)), closes [#21](https://github.com/kdpa-llc/local-skills-mcp/issues/21) [#21](https://github.com/kdpa-llc/local-skills-mcp/issues/21)
- Enhance contributor experience with automation (#22) ([b3ac1ad](https://github.com/kdpa-llc/local-skills-mcp/commit/b3ac1ad)), closes [#22](https://github.com/kdpa-llc/local-skills-mcp/issues/22) [#22](https://github.com/kdpa-llc/local-skills-mcp/issues/22)
- Enhance README with badges, ToC, demo section, and comprehensive FAQ ([3986194](https://github.com/kdpa-llc/local-skills-mcp/commit/3986194))
- Fix repository references and optimize npm packaging ([3944ca4](https://github.com/kdpa-llc/local-skills-mcp/commit/3944ca4))
- Fix version numbers in SECURITY.md ([06a14e3](https://github.com/kdpa-llc/local-skills-mcp/commit/06a14e3))
- Streamline and fix README documentation ([43cce88](https://github.com/kdpa-llc/local-skills-mcp/commit/43cce88))
- Streamline and refine README (#4) ([cb04ece](https://github.com/kdpa-llc/local-skills-mcp/commit/cb04ece)), closes [#4](https://github.com/kdpa-llc/local-skills-mcp/issues/4)
- Update repository URLs from moscaverd to kdpa-llc organization ([da739be](https://github.com/kdpa-llc/local-skills-mcp/commit/da739be))
- fix: resolve linting errors and sync fork with upstream (#41) ([dc6965c](https://github.com/kdpa-llc/local-skills-mcp/commit/dc6965c)), closes [#41](https://github.com/kdpa-llc/local-skills-mcp/issues/41)
- fix: resolve test file handle leaks and improve cross-platform compatibility ([ccc2408](https://github.com/kdpa-llc/local-skills-mcp/commit/ccc2408))
- ci(deps): bump actions/checkout from 4 to 5 ([a0fa14f](https://github.com/kdpa-llc/local-skills-mcp/commit/a0fa14f))
- ci(deps): bump actions/setup-node from 4 to 6 ([75eac33](https://github.com/kdpa-llc/local-skills-mcp/commit/75eac33))
- ci(deps): bump codecov/codecov-action from 4 to 5 ([d8a95e3](https://github.com/kdpa-llc/local-skills-mcp/commit/d8a95e3))
- ci(deps): bump github/codeql-action from 3 to 4 ([2b2820e](https://github.com/kdpa-llc/local-skills-mcp/commit/2b2820e))
- chore: exclude CLAUDE.md from git and npm, add .tmp/ for temporary files ([7c2f06d](https://github.com/kdpa-llc/local-skills-mcp/commit/7c2f06d))
- chore(deps-dev): bump @types/node from 22.18.13 to 24.10.0 ([af8bc4f](https://github.com/kdpa-llc/local-skills-mcp/commit/af8bc4f))
- chore(deps-dev): bump the development-dependencies group with 2 updates (#37) ([6ce77d2](https://github.com/kdpa-llc/local-skills-mcp/commit/6ce77d2)), closes [#37](https://github.com/kdpa-llc/local-skills-mcp/issues/37)
- docs: replace hardcoded values with dynamic references (#20) ([45a8d80](https://github.com/kdpa-llc/local-skills-mcp/commit/45a8d80)), closes [#20](https://github.com/kdpa-llc/local-skills-mcp/issues/20) [#20](https://github.com/kdpa-llc/local-skills-mcp/issues/20)

## Earlier history

Entries below predate semantic-release taking over this file. They are kept
verbatim; the `[Unreleased]` block that used to sit here described the
built-in skills feature, which shipped in 0.2.0 and is covered above.

## [0.1.0] - 2025-11-01

### 🎉 First Public Release

This is the initial public release of Local Skills MCP - a proof of concept for enabling any LLM or AI agent to utilize expert skills via the Model Context Protocol.

### Features

#### Universal LLM/Agent Support

- Works with any MCP-compatible client (Claude Code, Claude Desktop, Cline, Continue.dev, custom agents)
- Portable skills that work across multiple AI systems
- LLM-agnostic design (Claude, GPT, Gemini, local models, etc.)

#### Efficient Context Management

- Lazy loading: only skill names and descriptions initially visible (~50 tokens per skill)
- Full content loads on-demand, preserving 95%+ of context window
- Progressive disclosure pattern optimized for context efficiency

#### Powerful Skill Management

- Standard SKILL.md format with YAML frontmatter
- Automatic aggregation from multiple directories (~/.claude/skills, ./.claude/skills, ./skills, custom)
- Dynamic discovery: tool description updates in real-time with available skills
- Zero configuration: works out-of-the-box with standard locations
- Ultra-simple API: single `get_skill` tool with built-in discovery

#### Open Source Best Practices

- Comprehensive contribution guidelines (CONTRIBUTING.md)
- Code of Conduct (Contributor Covenant v2.0)
- Security policy and vulnerability reporting (SECURITY.md)
- Complete documentation and examples
- GitHub issue and PR templates
- MIT License

### Technical Implementation

- TypeScript with Node.js 18+
- Model Context Protocol SDK integration
- Version centralized in package.json (single source of truth)
- Intelligent caching and lazy loading
- Multi-directory skill aggregation with override support

---

## Pre-Release Development History

The following versions were internal development iterations before the public release:

### [Internal 2.2.0] - 2025-11-01

- Simplified to single tool (removed list_skills)
- Generic, utilization-focused tool descriptions
- Dynamic skill list in get_skill description

### [Internal 2.1.0] - 2025-11-01

- Enhanced tool descriptions following Claude Skills best practices
- Added comprehensive documentation on skill description patterns
- Improved trigger keyword matching

### [Internal 2.0.0] - 2025-10-30

- Changed to official Claude Skills format (SKILL.md)
- Added multi-directory skill aggregation
- Removed custom skill.json format

### [Internal 1.0.0] - 2025-10-29

- Initial prototype with custom format
- Four MCP tools with parameter interpolation

---

<!-- Version Links -->

[0.1.0]: https://github.com/kdpa-llc/local-skills-mcp/releases/tag/v0.1.0
[unreleased]: https://github.com/kdpa-llc/local-skills-mcp/compare/v0.1.0...HEAD

<!-- Reference Links -->

[repo]: https://github.com/kdpa-llc/local-skills-mcp
[issues]: https://github.com/kdpa-llc/local-skills-mcp/issues
[pulls]: https://github.com/kdpa-llc/local-skills-mcp/pulls
[releases]: https://github.com/kdpa-llc/local-skills-mcp/releases
[contributing]: CONTRIBUTING.md
[security]: SECURITY.md
