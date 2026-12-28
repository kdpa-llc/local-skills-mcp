import type { Tool } from "@modelcontextprotocol/server";
import { MAX_FILE_BYTES, MIN_PAGE_BYTES } from "./skill-files.js";
import { DEFAULT_LIMIT, MAX_LIMIT } from "./pagination.js";

const localRead = { readOnlyHint: true, openWorldHint: false };
const skillName = {
  type: "string",
  description: "Exact directory name returned by search_skills",
};

const pageProperties = {
  limit: {
    type: "integer",
    minimum: 1,
    description: `Maximum results to return (default ${DEFAULT_LIMIT}, capped at ${MAX_LIMIT})`,
  },
  offset: {
    type: "integer",
    minimum: 0,
    description: "Number of results to skip (default 0)",
  },
};

const corrected = {
  type: "object",
  description:
    "Words that no skill mentions, with the words searched for instead",
  additionalProperties: { type: "array", items: { type: "string" } },
};

function pageSchema(
  key: "skills" | "files",
  items: Record<string, unknown>,
  extra?: Record<string, unknown>
): Tool["outputSchema"] {
  return {
    type: "object",
    properties: {
      [key]: { type: "array", items },
      total: { type: "integer", minimum: 0 },
      offset: { type: "integer", minimum: 0 },
      next_offset: { type: "integer", minimum: 1 },
      ...extra,
    },
    required: [key, "total", "offset"],
  };
}

const evaluation: Tool = {
  name: "evaluate_skill",
  annotations: { readOnlyHint: false, openWorldHint: true },
  description:
    "Run the optional skill-creator evaluation using an authenticated Claude CLI, Python and an eval set in a configured source checkout. Can send data to the provider and incur usage charges.",
  inputSchema: {
    type: "object",
    properties: {
      skill_name: skillName,
      eval_set_path: {
        type: "string",
        description:
          "Optional path to eval set JSON. If omitted, common default locations are checked.",
      },
      max_iterations: {
        type: "integer",
        minimum: 1,
        description: "Optional max optimization iterations",
      },
      num_workers: {
        type: "integer",
        minimum: 1,
        description:
          "Optional evaluator parallel workers (defaults to 1 for stable trigger measurements)",
      },
      runs_per_query: {
        type: "integer",
        minimum: 1,
        description:
          "Optional repeats per query (defaults to 1; increase for variance analysis)",
      },
      timeout_seconds: {
        type: "integer",
        minimum: 1,
        description: "Optional timeout per query in seconds (defaults to 120)",
      },
      holdout: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description:
          "Optional holdout fraction for run_loop test split (defaults to 0.4, use 0 to disable holdout)",
      },
      trigger_threshold: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description:
          "Optional trigger-rate threshold for pass/fail decisions (defaults to 0.5)",
      },
      description_override: {
        type: "string",
        description:
          "Optional starting description override for what-if optimization without editing SKILL.md first",
      },
      model: {
        type: "string",
        description:
          'Optional model passed to Claude CLI (defaults to "sonnet")',
      },
    },
    required: ["skill_name"],
  },
};

/** Only the prompt loader has a description that depends on the catalog. */
export function describeTools(
  getSkillDescription: string,
  canEvaluate: boolean
): Tool[] {
  const tools: Tool[] = [
    {
      name: "get_skill",
      description: getSkillDescription,
      annotations: localRead,
      inputSchema: {
        type: "object",
        properties: { skill_name: skillName },
        required: ["skill_name"],
      },
    },
    {
      name: "search_skills",
      description:
        "Find skills by name, title or description. Omit query to browse alphabetically. Pass the next offset with the same query and match mode to continue. " +
        "Skills that only the user may start are left out. If the user names a skill that is missing here, pass that exact name to get_skill.",
      annotations: localRead,
      inputSchema: {
        type: "object",
        properties: {
          query: {
            type: "string",
            description:
              "Keywords to match against names, titles and full descriptions",
          },
          match: {
            type: "string",
            enum: ["any", "all", "phrase"],
            description:
              "Match any term (default), every term across fields, or the full phrase in one field.",
          },
          ...pageProperties,
        },
      },
      outputSchema: pageSchema(
        "skills",
        {
          type: "object",
          properties: {
            name: { type: "string" },
            description: { type: "string" },
          },
          required: ["name", "description"],
        },
        { corrected }
      ),
    },
    {
      name: "list_skill_files",
      description:
        "List visible files and subdirectories in one skill folder without loading their contents. Pass a returned path to get_skill_file or browse a subdirectory.",
      annotations: localRead,
      inputSchema: {
        type: "object",
        properties: {
          skill_name: skillName,
          relative_path: {
            type: "string",
            description: "Subdirectory to browse. Omit for the skill root.",
          },
          ...pageProperties,
        },
        required: ["skill_name"],
      },
      outputSchema: pageSchema("files", {
        type: "object",
        properties: {
          path: { type: "string" },
          type: { type: "string", enum: ["file", "directory"] },
          bytes: { type: "integer", minimum: 0 },
        },
        required: ["path", "type"],
      }),
    },
    {
      name: "get_skill_file",
      description:
        "Read UTF-8 text found via list_skill_files. By default, read the whole file up to 256 KiB. For larger files, set max_bytes and continue with next_offset and version. The first text block contains the file text.",
      annotations: localRead,
      inputSchema: {
        type: "object",
        properties: {
          skill_name: skillName,
          relative_path: {
            type: "string",
            description:
              'Path relative to the skill root, such as "templates/report.md"',
          },
          offset: {
            type: "integer",
            minimum: 0,
            description:
              "Byte offset on a UTF-8 character boundary. Use next_offset from the last page.",
          },
          max_bytes: {
            type: "integer",
            minimum: MIN_PAGE_BYTES,
            maximum: MAX_FILE_BYTES,
            description:
              "Read one page up to this many bytes. A page may be shorter to preserve a complete character.",
          },
          version: {
            type: "string",
            description:
              "Pass the last page's version to detect edits between reads.",
          },
        },
        required: ["skill_name", "relative_path"],
      },
      outputSchema: {
        type: "object",
        properties: {
          path: { type: "string" },
          bytes: { type: "integer", minimum: 0 },
          offset: { type: "integer", minimum: 0 },
          total_bytes: { type: "integer", minimum: 0 },
          next_offset: { type: "integer", minimum: 1 },
          version: { type: "string" },
        },
        required: ["path", "bytes", "offset", "total_bytes"],
      },
    },
    {
      name: "validate_skill",
      description:
        "Check SKILL.md frontmatter and report authoring errors and warnings.",
      annotations: localRead,
      inputSchema: {
        type: "object",
        properties: { skill_name: skillName },
        required: ["skill_name"],
      },
      outputSchema: {
        type: "object",
        properties: {
          valid: { type: "boolean" },
          errors: { type: "array", items: { type: "string" } },
          warnings: { type: "array", items: { type: "string" } },
        },
        required: ["valid", "errors", "warnings"],
      },
    },
  ];
  if (canEvaluate) tools.push(evaluation);
  return tools;
}
