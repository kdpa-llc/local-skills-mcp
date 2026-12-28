#!/usr/bin/env node

/** Offline checks for the repository guides. Never fetch a link target. */
import {
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import MarkdownIt from "markdown-it";

const markdown = new MarkdownIt({ html: true });
const markdownFiles = [
  "README.md",
  "CHANGELOG.md",
  "CONTRIBUTING.md",
  "SECURITY.md",
  "CODE_OF_CONDUCT.md",
  "QUICK_START.md",
  "PUBLISHING.md",
  "docs/API.md",
  "docs/ARCHITECTURE.md",
  "docs/DEVELOPER_GUIDE.md",
  "scripts/README.md",
];

function parseDocument(file) {
  const env = {};
  const tokens = markdown.parse(readFileSync(file, "utf8"), env);
  const references = env.references ?? {};
  const anchors = new Set();
  const destinations = new Map();
  const missing = [];
  let line = 1;

  for (const [index, token] of tokens.entries()) {
    if (token.map) line = token.map[0] + 1;
    if (token.type === "heading_open") {
      // The project's headings use lowercase IDs with punctuation omitted.
      // Keep the space after a leading emoji, e.g. "🎯 Usage" becomes "-usage".
      const base = tokens[index + 1].children
        .map((child) => child.content)
        .join("")
        .trim()
        .toLowerCase()
        .replace(/[^\p{L}\p{N}\p{M} _-]/gu, "")
        .replaceAll(" ", "-");
      let id = base;
      for (let suffix = 1; anchors.has(id); suffix++) id = `${base}-${suffix}`;
      anchors.add(id);
    }
    if (token.type !== "inline") continue;
    for (const child of token.children) {
      const url = child.attrGet("href") ?? child.attrGet("src");
      if (url) destinations.set(url, line);
      // Unresolved references remain plain text. Code examples stay out of this check.
      if (child.type !== "text") continue;
      for (const match of child.content.matchAll(
        /\[([^[\]]+)\]\[([^[\]]*)\]/g
      )) {
        const key = markdown.utils.normalizeReference(match[2] || match[1]);
        if (!Object.hasOwn(references, key))
          missing.push({ line, label: match[0] });
      }
    }
  }
  for (const { href } of Object.values(references)) {
    if (!destinations.has(href)) destinations.set(href, undefined);
  }
  return { anchors, destinations, missing };
}

export function verifyLinks(directory, files = markdownFiles) {
  const root = realpathSync(directory);
  const cache = new Map();
  const errors = [];
  let checked = 0;
  function inside(file) {
    const relative = path.relative(root, file);
    return (
      relative !== ".." &&
      !relative.startsWith(".." + path.sep) &&
      !path.isAbsolute(relative)
    );
  }
  // existsSync and realpath can accept the wrong case on developer machines.
  // Compare each spelling with the directory listing so Linux CI agrees.
  const folders = new Map();
  function exactPath(file) {
    if (file === root) return true;
    let dir = root;
    for (const part of path.relative(root, file).split(path.sep)) {
      if (!folders.has(dir)) folders.set(dir, new Set(readdirSync(dir)));
      if (!folders.get(dir).has(part)) return false;
      dir = path.join(dir, part);
    }
    return true;
  }

  function document(file) {
    if (!cache.has(file)) {
      if (
        !inside(file) ||
        !inside(realpathSync(file)) ||
        !exactPath(file) ||
        !statSync(file).isFile()
      )
        throw new Error("Expected a document in this repository");
      cache.set(file, parseDocument(file));
    }
    return cache.get(file);
  }

  for (const name of files) {
    const file = path.join(root, name);
    let parsed;
    try {
      parsed = document(file);
    } catch {
      errors.push(`${name} — missing or unreadable document`);
      continue;
    }
    const { destinations, missing } = parsed;
    for (const { line, label } of missing)
      errors.push(`${name}:${line} — missing reference ${label}`);

    for (const [url, line] of destinations) {
      if (/^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(url)) continue;
      checked++;
      const source = line ? `${name}:${line}` : name;
      const hash = url.indexOf("#");
      const resource = hash < 0 ? url : url.slice(0, hash);
      const fragment = hash < 0 ? "" : url.slice(hash + 1);
      try {
        const relative = decodeURIComponent(resource.split("?", 1)[0]);
        const target = relative
          ? path.resolve(path.dirname(file), relative)
          : file;
        const actual = inside(target) ? realpathSync(target) : target;
        if (!inside(actual)) {
          errors.push(`${source} — link leaves the repository: ${url}`);
        } else if (!exactPath(target)) {
          errors.push(
            `${source} — broken local link ${url} (check capitalization)`
          );
        } else if (
          fragment &&
          /\.md$/i.test(actual) &&
          !document(actual).anchors.has(decodeURIComponent(fragment))
        ) {
          errors.push(`${source} — missing heading in ${url}`);
        }
      } catch {
        errors.push(`${source} — broken local link ${url}`);
      }
    }
  }
  return { checked, errors };
}

const script = fileURLToPath(import.meta.url);
if (
  process.argv[1] &&
  existsSync(process.argv[1]) &&
  realpathSync(process.argv[1]) === script
) {
  const { checked, errors } = verifyLinks(
    path.resolve(path.dirname(script), "..")
  );
  for (const error of errors) console.error(error);
  console.log(
    `Checked ${checked} local destinations across ${markdownFiles.length} guides. Found ${errors.length} errors.`
  );
  if (errors.length) process.exitCode = 1;
}
