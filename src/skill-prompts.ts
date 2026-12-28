import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  ErrorCode,
  GetPromptRequestSchema,
  ListPromptsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js";
import { menuPage } from "./mcp-catalog.js";
import { isSkillName } from "./skill-name.js";
import type { SkillLoader } from "./skill-loader.js";

/** An opt-in prompt picker for clients that let people select skills directly. */
export function registerSkillPrompts(
  server: Server,
  loader: SkillLoader
): void {
  server.setRequestHandler(ListPromptsRequestSchema, async ({ params }) => {
    const page = await menuPage(loader, "prompt", params?.cursor);
    return {
      // Broken metadata remains discoverable through search and validation.
      prompts: page.results
        .filter((entry) => entry.description)
        .map(({ name, description }) => ({
          name,
          description,
          arguments: [
            {
              name: "task",
              description: "Optional task to perform with this skill",
              required: false,
            },
          ],
        })),
      ...page.continuation,
    };
  });

  server.setRequestHandler(GetPromptRequestSchema, async ({ params }) => {
    if (!isSkillName(params.name))
      throw new McpError(
        ErrorCode.InvalidParams,
        "Expected a skill directory name"
      );
    const args = params.arguments ?? {};
    if (Object.keys(args).some((key) => key !== "task"))
      throw new McpError(
        ErrorCode.InvalidParams,
        "Only the optional task argument is supported"
      );

    const skill = await loader.loadSkill(params.name).catch(() => {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Prompt "${params.name}" is unavailable. Check the name and validate its SKILL.md.`
      );
    });
    if (!skill.content)
      throw new McpError(
        ErrorCode.InvalidParams,
        `Prompt "${params.name}" has no instructions`
      );
    const task = args.task?.trim();
    const text = task
      ? `${skill.content}\n\n## Task\n\n${task}`
      : skill.content;
    return {
      description: skill.description,
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  });
}
