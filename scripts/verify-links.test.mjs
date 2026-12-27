import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { verifyLinks } from "./verify-links.js";

function fixture(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "links-"));
  t.after(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));
  const write = (name, body) =>
    writeFileSync(path.join(root, name), body, "utf8");
  mkdirSync(path.join(root, "docs"));
  return { root, write };
}

test("resolves relative files, reference definitions, Unicode and repeated headings", (t) => {
  const { root, write } = fixture(t);
  write(
    "Guide index.md",
    [
      "# 🎯 Start here",
      "## Using `get_skill_file`",
      "## Using `get_skill_file`",
      "### Café",
    ].join("\n\n")
  );
  write(
    "docs/API.md",
    [
      "# Local use",
      "[Contents](#local-use)",
      "[Set up](../Guide%20index.md#-start-here)",
      "[Text][lookup]",
      "[Repeated](../Guide%20index.md#using-get_skill_file-1)",
      "[Unicode](<../Guide index.md?raw=1#caf%C3%A9>)",
      "[Source](https://example.invalid/missing/#not-a-local-link)",
      "[lookup]: ../Guide%20index.md#using-get_skill_file",
    ].join("\r\n\r\n")
  );
  assert.deepEqual(verifyLinks(root, ["docs/API.md"]), {
    checked: 5,
    errors: [],
  });
});

test("reports the source of a missing anchor, file, image and reference", (t) => {
  const { root, write } = fixture(t);
  write(
    "README.md",
    [
      "# A",
      "[Lost](#elsewhere)",
      "[Link](docs/missing.md)",
      "![Photo](gone.png)",
      "[Unknown][missing]",
      "[unused]: gone.md",
    ].join("\n\n")
  );
  const { checked, errors } = verifyLinks(root, ["README.md", "not-here.md"]);
  assert.equal(checked, 4);
  assert.equal(errors.length, 6);
  for (const part of [
    "README.md:3 — missing heading",
    "docs/missing.md",
    "gone.png",
    "[Unknown][missing]",
    "gone.md",
    "not-here.md",
  ])
    assert.ok(
      errors.some((error) => error.includes(part)),
      errors.join("\n")
    );
});

test("does not count headings or links inside examples", (t) => {
  const { root, write } = fixture(t);
  write(
    "README.md",
    [
      "```md",
      "## Sample",
      "[Missing](missing.md)",
      "[Label][unused]",
      "```",
      "",
      "`[inline](missing.md)` and `[text][id]`",
      "",
      "| Column |",
      "| --- |",
      "| [check](#sample) |",
    ].join("\n")
  );
  const result = verifyLinks(root, ["README.md"]);
  assert.equal(result.checked, 1);
  assert.match(result.errors[0], /missing heading in #sample/);
});

test("rejects wrong file or folder case and checks the full fragment", (t) => {
  const { root, write } = fixture(t);
  write("docs/Entry.md", "# A");
  write(
    "README.md",
    "[File](docs/entry.md) [Folder](Docs/Entry.md) [Heading](docs/Entry.md#a#extra)"
  );
  const { errors } = verifyLinks(root, ["README.md"]);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /docs\/entry\.md/);
  assert.match(errors[1], /Docs\/Entry\.md/);
  assert.match(errors[2], /missing heading in docs\/Entry\.md#a#extra/);
});

test("rejects links escaping the checkout", (t) => {
  const { root, write } = fixture(t);
  write("README.md", "[Escape](../outside.md#private)");
  assert.match(
    verifyLinks(root, ["README.md"]).errors[0],
    /leaves the repository/
  );
});

test(
  "rejects symlinked documents outside the checkout",
  { skip: process.platform === "win32" },
  (t) => {
    const { root, write } = fixture(t);
    const external = fixture(t);
    external.write("other.md", "## private");
    symlinkSync(
      path.join(external.root, "other.md"),
      path.join(root, "alias.md")
    );
    write("README.md", "[Private](alias.md#private)");
    const { errors } = verifyLinks(root, ["README.md", "alias.md"]);
    assert.match(errors[0], /leaves the repository/);
    assert.match(errors[1], /unreadable document/);
  }
);
