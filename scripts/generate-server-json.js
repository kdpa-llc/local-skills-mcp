#!/usr/bin/env node

import { readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
if (args.length > 1 || (args.length && args[0] !== "--stdout"))
  throw new Error("Usage: node scripts/generate-server-json.js [--stdout]");

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);
for (const key of ["name", "mcpName", "description", "version"]) {
  if (typeof pkg[key] !== "string" || !pkg[key].trim())
    throw new Error(`Missing ${key} in package.json`);
}

const manifest = {
  $schema:
    "https://static.modelcontextprotocol.io/schemas/2025-10-17/server.schema.json",
  name: pkg.mcpName,
  description: pkg.description,
  version: pkg.version,
  packages: [
    {
      registryType: "npm",
      identifier: pkg.name,
      version: pkg.version,
      transport: { type: "stdio" },
    },
  ],
};

const json = JSON.stringify(manifest, null, 2) + "\n";
if (args.includes("--stdout")) {
  process.stdout.write(json);
} else {
  writeFileSync(new URL("../server.json", import.meta.url), json, "utf8");
  console.log(`Generated server.json for ${pkg.name}@${pkg.version}`);
}
