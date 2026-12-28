import type { Server } from "@modelcontextprotocol/server";
import { invalidParams, menuPage } from "./mcp-catalog.js";
import { isSkillName } from "./skill-name.js";
import { instructions } from "./skill-document.js";
import type { SkillLoader } from "./skill-loader.js";

/** Where Claude Code puts what the user typed. It leaves out `\$ARGUMENTS`,
 * which only mentions the placeholder. An index, such as `$ARGUMENTS[0]`, asks
 * for one word of it and stays as it is here. */
const TASK = /(?<!\\)\$ARGUMENTS\b(?!\[)/g;

function withTask(text: string, task?: string): string {
  if (!task) return text;
  const filled = text.replace(TASK, () => task);
  return filled === text ? `${text}\n\n## Task\n\n${task}` : filled;
}

/** An opt-in prompt picker for clients that let people select skills directly. */
export function registerSkillPrompts(
  server: Server,
  loader: SkillLoader
): void {
  server.setRequestHandler("prompts/list", async ({ params }) => {
    const page = await menuPage(loader, "prompts", params?.cursor);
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

  server.setRequestHandler("prompts/get", async ({ params }) => {
    if (!isSkillName(params.name))
      throw invalidParams("Expected a skill directory name");
    const args = params.arguments ?? {};
    if (Object.keys(args).some((key) => key !== "task"))
      throw invalidParams("Only the optional task argument is supported");

    const skill = await loader.loadSkill(params.name).catch(() => {
      throw invalidParams(
        `Prompt "${params.name}" is unavailable. Check the name and validate its SKILL.md.`
      );
    });
    if (!skill.content)
      throw invalidParams(`Prompt "${params.name}" has no instructions`);
    const text = withTask(instructions(skill), args.task?.trim());
    return {
      description: skill.description,
      messages: [{ role: "user", content: { type: "text", text } }],
    };
  });
}
