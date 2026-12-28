import fs from "node:fs";
import type { Writable } from "node:stream";
import {
  CLI_USAGE,
  parseCliOptions,
  resolveDirectories,
  VERSION,
} from "./cli.js";
import { formatFileList, formatSearchPage, pageDetails } from "./pagination.js";
import { requireSkillName } from "./skill-name.js";

/** Keep raw file text free of an extra newline. A short-lived reader such as
 * head can close its pipe before all of the selected bytes have been written. */
function writeText(stream: Writable, text: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    function cleanup() {
      stream.off("error", failed);
      stream.off("close", closed);
    }
    function failed(error: NodeJS.ErrnoException) {
      cleanup();
      if (error.code === "EPIPE") resolve(false);
      else reject(error);
    }
    function closed() {
      failed(
        stream.errored ??
          new Error("File output stream closed before writing finished")
      );
    }
    if (!stream.writable) return closed();
    stream.once("error", failed);
    stream.once("close", closed);
    try {
      stream.write(text, (error) => {
        // Usually an error event follows the callback. Keep its listener until
        // the next turn, but also settle streams that only invoke the callback.
        if (error) {
          setImmediate(failed, error);
          return;
        }
        cleanup();
        resolve(true);
      });
    } catch (error) {
      cleanup();
      throw error;
    }
  });
}

/** Keep the MCP SDK off the startup path for offline commands. */
export async function runCli(
  argv = process.argv.slice(2),
  fileOutput: Writable = process.stdout
): Promise<void> {
  let parsed = false;
  try {
    const options = parseCliOptions(argv);
    parsed = true;
    if (options.help) {
      console.log(CLI_USAGE);
      return;
    }
    if (options.version) {
      console.log(VERSION);
      return;
    }

    const { directories, optionalRoots } = resolveDirectories(options);
    if (options.check) {
      const { checkSkills, formatCheck } = await import("./skill-check.js");
      const report = await checkSkills(directories, options, optionalRoots);
      console.log(
        options.json ? JSON.stringify(report, null, 2) : formatCheck(report)
      );
      process.exitCode = report.valid ? 0 : 1;
    } else if (
      options.list ||
      options.search ||
      options.show ||
      options.files
    ) {
      for (const dir of directories)
        if (!optionalRoots.includes(dir) && !fs.existsSync(dir))
          console.error(`Directory not found: ${dir}`);
      const { SkillLoader, readReference } = await import("./skill-loader.js");
      const loader = new SkillLoader(directories, options);
      if (options.files) {
        const name = requireSkillName(options.files);
        const page = await loader.listSkillFiles(
          name,
          options.relativePath,
          options.limit,
          options.offset
        );
        console.log(
          options.json
            ? JSON.stringify(
                { files: page.results, ...pageDetails(page) },
                null,
                2
              )
            : formatFileList(name, page, "--offset")
        );
      } else if (options.show && options.relativePath) {
        const { content, details } = await readReference(
          loader,
          requireSkillName(options.show),
          options.relativePath,
          {
            offset: options.offset,
            maxBytes: options.maxBytes,
            version: options.fileVersion,
          }
        );
        if (options.json) {
          console.log(JSON.stringify({ ...details, content }, null, 2));
        } else {
          const written = await writeText(fileOutput, content);
          if (written && details.next_offset !== undefined)
            console.error(
              `Continue with --offset ${details.next_offset} --file-version ${details.version}`
            );
        }
      } else if (options.show) {
        const skill = await loader.loadSkill(requireSkillName(options.show));
        console.log(
          options.json ? JSON.stringify(skill, null, 2) : skill.content
        );
      } else {
        const page = await loader.searchSkillsPage(
          options.search,
          options.limit,
          options.offset,
          options.match
        );
        console.log(
          options.json
            ? JSON.stringify(
                { skills: page.results, ...pageDetails(page) },
                null,
                2
              )
            : formatSearchPage(page, options.search, "--offset")
        );
        if (options.list && !page.total)
          console.error("Run --check instead of --list to find out why.");
      }
    } else {
      const { LocalSkillsServer } = await import("./index.js");
      await new LocalSkillsServer(directories, options).run();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    if (!parsed) console.error("Run local-skills-mcp --help for usage.");
    process.exitCode = 1;
  }
}
