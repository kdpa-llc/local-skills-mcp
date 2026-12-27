import { execFileSync } from "child_process";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const projectRoot = path.dirname(fileURLToPath(import.meta.url));
const srcDir = path.join(projectRoot, "src");
const distEntry = path.join(projectRoot, "dist", "index.js");
const tscBin = path.join(
  projectRoot,
  "node_modules",
  "typescript",
  "bin",
  "tsc"
);

/** Compare each runtime module with its output. Tests run directly from src/. */
function needsBuild(): boolean {
  const configTime = Math.max(
    ...["tsconfig.json", "tsconfig.build.json"].map(
      (name) => fs.statSync(path.join(projectRoot, name)).mtimeMs
    )
  );

  const sources = fs.readdirSync(srcDir, { recursive: true, encoding: "utf8" });
  return sources.some((name) => {
    if (!name.endsWith(".ts") || /\.(test|spec|d)\.ts$/.test(name))
      return false;
    const compiled = path.join(
      projectRoot,
      "dist",
      name.replace(/\.ts$/, ".js")
    );
    const built = fs.statSync(compiled, { throwIfNoEntry: false });
    return (
      !built ||
      built.mtimeMs < configTime ||
      built.mtimeMs < fs.statSync(path.join(srcDir, name)).mtimeMs
    );
  });
}

/**
 * Build the project when `dist/` is missing or older than `src/`.
 *
 * The e2e suite spawns the compiled CLI in a subprocess, so the compiled
 * output is a test prerequisite. Building here keeps every entry point
 * (`npm test`, `test:run`, `test:e2e`, `test:coverage`) working on a fresh
 * clone instead of failing with an opaque "Server exited with code 1".
 */
export default function setup(): void {
  const distExists = fs.existsSync(distEntry);
  if (distExists && !needsBuild()) {
    return;
  }

  console.log(
    distExists
      ? "[vitest] dist/ is older than src/ — rebuilding before tests..."
      : "[vitest] dist/ not found — building before tests..."
  );

  execFileSync(process.execPath, [tscBin, "-p", "tsconfig.build.json"], {
    cwd: projectRoot,
    stdio: "inherit",
  });
}
