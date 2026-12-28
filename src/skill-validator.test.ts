import { describe, it, expect, vi } from "vitest";
import { validateSkillContent, validateSkillFile } from "./skill-validator.js";
import fs from "fs/promises";
import path from "path";
import os from "os";

const METADATA_WARNING =
  "metadata should map names to text, with quotes around numbers";

describe("validateSkillContent", () => {
  it("validates a well-formed skill", () => {
    const result = validateSkillContent(`---
name: code-reviewer
description: Reviews code for quality and security issues. Use when reviewing pull requests or auditing implementation details.
---

# Instructions

Do a thorough review.`);

    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it("reports expected errors", () => {
    const result = validateSkillContent(`---
name: INVALID_NAME
description: <bad>
extra: nope
---
`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Skill name must be kebab-case (lowercase letters, numbers, hyphens)"
    );
    expect(result.warnings).toContain(
      "Not part of the Agent Skills format, so some clients ignore or reject it: extra"
    );
    expect(result.warnings).toContain(
      "Description contains angle brackets (< or >), which some clients reject."
    );
  });

  it("accepts every field in the Agent Skills format", () => {
    const result = validateSkillContent(
      `---
name: pdf-processing
description: Extracts text from PDF files and fills in forms. Use when working with PDF documents.
license: Apache-2.0
compatibility: Requires Python 3.14 or later
metadata:
  author: example-org
  version: "1.0"
allowed-tools: Bash(git:*) Read
---

Read the form first.`,
      "pdf-processing"
    );
    expect(result).toEqual({ valid: true, errors: [], warnings: [] });
  });

  it("counts characters like other clients do, not UTF-16 units", () => {
    const check = (length: number) =>
      validateSkillContent(
        `---\nname: a\ndescription: ${"🌐".repeat(length)}\n---\nBody`
      ).errors;
    expect(check(1024)).toEqual([]);
    expect(check(1025)).toHaveLength(1);
  });

  it("warns once about client-specific fields without failing the skill", () => {
    const result = validateSkillContent(`---
name: release
description: Publishes a tagged release to the registry. Use when shipping a version.
argument-hint: "[version]"
disable-model-invocation: true
---

Tag the release.`);
    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([
      "Not part of the Agent Skills format, so some clients ignore or reject it: argument-hint, disable-model-invocation",
    ]);
  });

  it.each([
    ["license: [MIT]", "license should be a string"],
    [
      `compatibility: ${"x".repeat(501)}`,
      "compatibility should be a string of 1 to 500 characters",
    ],
    [
      'compatibility: " "',
      "compatibility should be a string of 1 to 500 characters",
    ],
    [
      "compatibility: 24",
      "compatibility should be a string of 1 to 500 characters",
    ],
    ["metadata: v1", METADATA_WARNING],
    ["metadata: [v1]", METADATA_WARNING],
    ["metadata:", METADATA_WARNING],
    ["metadata:\n  version: 1.0", METADATA_WARNING],
    [
      "allowed-tools: [Read, Grep]",
      "allowed-tools should be a string with spaces between the tools",
    ],
  ])("warns about a malformed optional field (%s)", (field, warning) => {
    const result = validateSkillContent(`---
name: release
description: Publishes a tagged release to the registry. Use when shipping a version.
${field}
---

Tag the release.`);
    expect(result).toEqual({ valid: true, errors: [], warnings: [warning] });
  });

  it.each([
    "This skill should be used when the user asks for a changelog entry.",
    "Writes changelog entries for a release. Use it for tagged versions only.",
    "Writes changelog entries. Use this skill whenever a release is due.",
    "Writes changelog entries. Use AFTER merging the release pull request.",
    "Writes changelog entries for a release. Use for tagged versions only.",
    'Writes changelog entries for a release. Trigger with "what changed".',
    "Writes changelog entries. Activates when the user mentions a release.",
  ])("recognizes other ways to say when a skill applies (%s)", (text) => {
    const result = validateSkillContent(
      `---\nname: changelog\ndescription: ${JSON.stringify(text)}\n---\n\nBody.`
    );
    expect(result.warnings).toEqual([]);
  });

  it.each([
    "Extrai texto de arquivos PDF e preenche formulários. Quando o usuário citar um PDF.",
    "変更履歴からリリースノートを作成します。リリースの準備中に使用してください。",
    "변경 내역으로 릴리스 노트를 작성합니다. 릴리스를 준비할 때 사용하세요.",
    "从变更记录生成发布说明。当用户准备发布新版本或需要总结更改时使用。",
  ])("does not ask for English words in another language (%s)", (text) => {
    const check = (description: string) =>
      validateSkillContent(
        `---\nname: notes\ndescription: ${description}\n---\n\nBody.`
      ).warnings;
    expect(check(text)).toEqual([]);
    expect(check(text.slice(0, 12))).toContain(
      "Description is short (< 50 chars). Add more detail to improve skill routing."
    );
  });

  it.each(["\n", "\r\n"])("names the line of the file with %j", (newline) => {
    const lines = ["---", "name: notes", "description: Notes", "name: x"];
    const { errors } = validateSkillContent([...lines, "---"].join(newline));
    expect(errors).toEqual([expect.stringContaining("at line 4, column 1")]);
  });

  it("points out a name that differs from the directory used as the key", () => {
    const content = `---
name: release-notes
description: Turns changes into release notes. Use when preparing a release.
---

Body.`;
    expect(validateSkillContent(content).warnings).toEqual([]);
    expect(validateSkillContent(content, "notes")).toMatchObject({
      valid: true,
      warnings: [
        'Name "release-notes" differs from its directory "notes". Tools use the directory name.',
      ],
    });
  });

  it("reports warnings for short or incomplete docs", () => {
    const result = validateSkillContent(`---
name: short-desc
description: Very short description only.
---
`);

    expect(result.valid).toBe(true);
    expect(result.warnings).toContain(
      "Description is short (< 50 chars). Add more detail to improve skill routing."
    );
    expect(result.warnings).toContain(
      'Description should include a "Use when ..." trigger phrase.'
    );
    expect(result.warnings).toContain("No content found after frontmatter.");
  });

  it("fails when SKILL.md does not contain valid frontmatter", () => {
    const result = validateSkillContent("# not frontmatter");
    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "SKILL.md must start with YAML frontmatter (---)"
    );
  });

  it("rejects description longer than 1024 characters", () => {
    const longDesc = "A".repeat(1025);
    const result = validateSkillContent(`---
name: long-desc
description: ${longDesc}
---

Content here.`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Skill description must be 1024 characters or fewer"
    );
  });

  it("loads but flags a description containing angle brackets", () => {
    const result = validateSkillContent(`---
name: angle-test
description: This has <html> tags in its description. Use when testing validation.
---

Content here.`);

    expect(result.valid).toBe(true);
    expect(result.warnings).toEqual([
      "Description contains angle brackets (< or >), which some clients reject.",
    ]);
  });

  it("rejects reserved skill names", () => {
    const result = validateSkillContent(`---
name: get_skill
description: Trying to use a reserved name. Use when testing validation.
---

Content here.`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Skill name "get_skill" is reserved');
  });

  it("rejects skill name longer than 64 characters", () => {
    const longName = "a-" + "b".repeat(63);
    const result = validateSkillContent(`---
name: ${longName}
description: A skill with a very long name. Use when testing validation of long names.
---

Content here.`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "Skill name must be 64 characters or fewer"
    );
  });

  it("rejects frontmatter without closing delimiter", () => {
    const result = validateSkillContent(`---
name: broken
description: Missing end delimiter`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "SKILL.md frontmatter must end with --- delimiter"
    );
  });

  it("rejects non-object frontmatter", () => {
    const result = validateSkillContent(`---
- just a list
---

Content.`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      "SKILL.md frontmatter must be a YAML object"
    );
  });

  it("rejects missing name and description", () => {
    const result = validateSkillContent(`---
other: value
---

Content.`);

    expect(result.valid).toBe(false);
    expect(result.errors).toContain(
      'SKILL.md frontmatter must include non-empty "name" field'
    );
    expect(result.errors).toContain(
      'SKILL.md frontmatter must include non-empty "description" field'
    );
  });
});

describe("validateSkillFile", () => {
  it("validates a real skill file", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-test-"));
    const skillPath = path.join(tmpDir, "SKILL.md");

    await fs.writeFile(
      skillPath,
      `---
name: test-skill
description: A test skill for validation testing. Use when running unit tests.
---

# Instructions

Do the thing.`
    );

    try {
      const result = await validateSkillFile(skillPath);
      expect(result.valid).toBe(true);
      expect(result.errors).toEqual([]);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("asks for a file name that works on every system", async () => {
    const warning =
      "The file should be named exactly SKILL.md. Linux does not find it otherwise.";
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-test-"));
    const file = path.join(dir, "Skill.md");
    await fs.writeFile(
      file,
      "---\nname: notes\ndescription: Writes the release notes. Use when a new version is due.\n---\nBody"
    );
    try {
      const result = await validateSkillFile(file);
      expect(result.valid).toBe(true);
      expect(result.warnings).toContain(warning);
      // Some folders can be opened by name but not listed.
      vi.spyOn(fs, "readdir").mockRejectedValueOnce(new Error("denied"));
      expect((await validateSkillFile(file)).warnings).not.toContain(warning);
      const draft = path.join(dir, "draft.md");
      await fs.rename(file, draft);
      expect((await validateSkillFile(draft)).warnings).not.toContain(warning);
    } finally {
      vi.restoreAllMocks();
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("returns error for non-existent file", async () => {
    const result = await validateSkillFile("/nonexistent/SKILL.md");
    expect(result.valid).toBe(false);
    expect(result.errors[0]).toContain("SKILL.md not found");
  });

  it("returns error for unreadable file", async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "skill-test-"));
    const skillPath = path.join(tmpDir, "SKILL.md");

    // Create a directory with the same name as the file to cause a read error
    await fs.mkdir(skillPath);

    try {
      const result = await validateSkillFile(skillPath);
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain("Failed to read SKILL.md");
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
