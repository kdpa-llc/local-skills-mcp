import fs from "node:fs";
import path from "node:path";

/** Reject directories, redirected reports, and attempts to overwrite inputs. */
export function checkReportPath(file, inputs) {
  const target = fs.lstatSync(file, { throwIfNoEntry: false, bigint: true });
  if (!target) return;
  const conflicts =
    !target.isFile() ||
    path.basename(file).toLowerCase() === "skill.md" ||
    inputs.some((input) => {
      const source = fs.statSync(input, { bigint: true });
      return target.dev === source.dev && target.ino === source.ino;
    });
  if (conflicts)
    throw new Error(
      "--output must be a regular report file separate from all inputs"
    );
}

function ensureUnchanged(edit) {
  if (
    fs.realpathSync(edit.file) !== edit.target ||
    fs.readFileSync(edit.file, "utf8") !== edit.original
  )
    throw new Error(
      `${edit.file} changed during evaluation. Refusing to overwrite it.`
    );
}

/**
 * Prepare each replacement on the destination filesystem. Publish the report
 * last and restore prior versions if a later rename fails. A process crash is
 * outside this best-effort rollback, but no individual file is truncated.
 */
export function saveResults(outputPath, inputs, report, edits) {
  checkReportPath(outputPath, inputs);
  for (const edit of edits) ensureUnchanged(edit);
  const targets = new Set(edits.map((edit) => edit.target));
  if (targets.size !== edits.length)
    throw new Error("Multiple selected skills resolve to the same file");

  const staged = [];
  const replaced = [];
  function stage(target, text, original) {
    const dir = fs.mkdtempSync(
      path.join(path.dirname(target), ".local-skills-")
    );
    const next = path.join(dir, "next");
    const backup = path.join(dir, "original");
    const entry = { target, next, dir, backup, text };
    staged.push(entry);
    const mode = fs.statSync(target, { throwIfNoEntry: false })?.mode ?? 0o600;
    fs.writeFileSync(next, text, { mode });
    if (original !== undefined) fs.writeFileSync(backup, original, { mode });
    return entry;
  }

  try {
    const artifact = stage(outputPath, JSON.stringify(report, null, 2));
    const replacements = edits.map((edit) =>
      stage(edit.target, edit.text, edit.original)
    );
    for (const [index, entry] of replacements.entries()) {
      ensureUnchanged(edits[index]);
      fs.renameSync(entry.next, entry.target);
      replaced.push(entry);
    }
    checkReportPath(outputPath, inputs);
    fs.renameSync(artifact.next, outputPath);
  } catch (error) {
    const retained = [];
    for (const entry of replaced.reverse()) {
      try {
        // Do not discard an intervening edit while rolling back.
        if (fs.readFileSync(entry.target, "utf8") !== entry.text)
          throw new Error("Changed during rollback", { cause: error });
        fs.renameSync(entry.backup, entry.target);
      } catch {
        entry.keepBackup = true;
        retained.push(entry.backup);
      }
    }
    if (retained.length)
      throw new Error(
        `Could not restore all files. Originals saved at ${retained.join(", ")}`,
        { cause: error }
      );
    throw error;
  } finally {
    for (const entry of staged) {
      if (!entry.keepBackup)
        fs.rmSync(entry.dir, { recursive: true, force: true, maxRetries: 3 });
    }
  }
}
