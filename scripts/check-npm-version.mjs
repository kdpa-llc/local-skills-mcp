// Read public registry metadata on stdin. Emit only a fixed GitHub Actions
// output, so neither a tag nor a registry value can become a workflow command.
import { readFileSync } from "node:fs";
import { json } from "node:stream/consumers";

const pkg = JSON.parse(
  readFileSync(new URL("../package.json", import.meta.url), "utf8")
);
const tag = process.env.RELEASE_TAG;
if (tag && tag !== pkg.version && tag !== `v${pkg.version}`)
  throw new Error("The release tag does not match package.json");

const registry = await json(process.stdin);
const versions = registry?.versions;
if (
  registry?.name !== pkg.name ||
  !versions ||
  typeof versions !== "object" ||
  Array.isArray(versions) ||
  !Object.keys(versions).length ||
  Object.entries(versions).some(
    ([version, entry]) => entry?.name !== pkg.name || entry.version !== version
  )
)
  throw new Error("Expected the public npm package and its version history");

if (Object.hasOwn(versions, pkg.version)) {
  const published = versions[pkg.version];
  for (const key of ["mcpName", "description"]) {
    if (published[key] !== pkg[key])
      throw new Error(`The published ${key} differs from package.json`);
  }
  console.log("publish=false");
} else {
  // npm needs an explicit distribution tag for a new prerelease. Release
  // owns that choice for next, beta and alpha.
  if (pkg.version.includes("-"))
    throw new Error("Publish the prerelease with the Release workflow first");
  console.log("publish=true");
}
