import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { watchCatalog } from "./catalog-watch.js";
import { runCli } from "./cli-main.js";
import { LocalSkillsServer } from "./index.js";
import { parseSkillDocument, skillMetadata } from "./skill-document.js";
import { SkillLoader } from "./skill-loader.js";
import { validateSkillContent } from "./skill-validator.js";

const MARK = "disable-model-invocation: true\n";

describe("skills that only a person may start", () => {
  let root: string;
  let client: Client;
  let server: LocalSkillsServer;

  async function add(name: string, description: string, extra = "") {
    await fs.mkdir(path.join(root, name), { recursive: true });
    await fs.writeFile(
      path.join(root, name, "SKILL.md"),
      `---\nname: ${name}\ndescription: ${description}\n${extra}---\nBody of ${name}`
    );
  }

  async function call(name: string, args: Record<string, unknown> = {}) {
    const result = await client.callTool({ name, arguments: args });
    return {
      text: (result.content as { text: string }[])[0].text,
      data: result.structuredContent as {
        skills: { name: string }[];
        total: number;
        next_offset?: number;
      },
    };
  }

  const menu = async () =>
    (await client.listTools()).tools.find(({ name }) => name === "get_skill")
      ?.description;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "skills-on-request-"));
    await add("changelog", "Writes release notes");
    await add("deploy", "Ships a release to production", MARK);
    await add("review", "Reviews a release");
    server = new LocalSkillsServer([root], { prompts: true, resources: true });
    client = new Client({ name: "agent", version: "1" });
    const [remote, local] = InMemoryTransport.createLinkedPair();
    await (server as any).server.connect(local);
    await client.connect(remote);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await client.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true, maxRetries: 3 });
  });

  it("leaves them out of the skill list, search and resource menu", async () => {
    expect(await menu()).toMatch(
      /Available skills:\n- changelog: .*\n- review: .*$/
    );
    for (const args of [
      {},
      { query: "release" },
      { query: "release", match: "all" },
      { query: "a release", match: "phrase" },
      { query: "deploy" },
    ]) {
      const { text, data } = await call("search_skills", args);
      expect(text + JSON.stringify(data)).not.toMatch(
        /- deploy|"name":"deploy"/
      );
      expect(data.total).toBe(data.skills.length);
    }
    const { resources } = await client.listResources();
    expect(resources.map(({ name }) => name)).toEqual(["changelog", "review"]);
  });

  it("does not leave a gap in a page or a count", async () => {
    const first = (await call("search_skills", { limit: 1 })).data;
    expect(first).toMatchObject({
      skills: [{ name: "changelog" }],
      total: 2,
      next_offset: 1,
    });
    const next = (await call("search_skills", { limit: 1, offset: 1 })).data;
    expect(next).toMatchObject({ skills: [{ name: "review" }], total: 2 });
    expect(next.next_offset).toBeUndefined();
  });

  it("loads one by its exact name and says who may start it", async () => {
    const { text } = await call("get_skill", { skill_name: "deploy" });
    expect(text).toContain(
      "**Invocation:** Only on request. If the user did not ask for this skill, do not follow it."
    );
    expect(text).toContain("Body of deploy");
    expect(
      (await call("get_skill", { skill_name: "review" })).text
    ).not.toContain("Invocation");
  });

  it("tells the agent what to do with a name that search cannot find", async () => {
    const { tools } = await client.listTools();
    expect(
      tools.find(({ name }) => name === "search_skills")?.description
    ).toContain("pass that exact name to get_skill");
  });

  it("does not count or name them when a skill is missing", async () => {
    expect((await call("get_skill", { skill_name: "absent" })).text).toBe(
      'Error: Skill "absent" not found. Available skills: changelog, review'
    );
    // A person who names the skill can still make a typing mistake.
    expect((await call("get_skill", { skill_name: "Deploy" })).text).toContain(
      'Did you mean "deploy"?'
    );
  });

  it("explains an empty list when every skill is marked", async () => {
    await add("changelog", "Writes release notes", MARK);
    await add("review", "Reviews a release", MARK);
    expect(await menu()).toContain(
      "Only the user may start the installed skills."
    );
    expect(await menu()).not.toContain("Check configured directories");
    expect((await call("get_skill", { skill_name: "absent" })).text).toBe(
      'Error: Skill "absent" not found. Use the exact name of a skill.'
    );
  });

  const twice = "name: deploy\nname: deploy\n";
  it.each([
    ["no description", `name: deploy\n${MARK}`],
    ["no name", `description: Ships it\n${MARK}`],
    ["a stray colon", `description: Ships. Use when: asked\n${MARK}`],
    ["nothing else", "disable-model-invocation:\n  true\n", ""],
    ["a missing quote", `name: deploy\n${MARK.replace("true", '"true')}`],
    [
      "two fields on a line",
      "disable-model-invocation: true, user-invocable: true\n",
    ],
    ["the field in a broken one", `description: Use when: asked\n  ${MARK}`],
    ["a field twice", twice + MARK],
    ["a field twice and quotes", `${twice}"disable-model-invocation": "yes"\n`],
    [
      "a field twice and a number",
      `${twice}disable-model-invocation: 1\n`.replace(/^/gm, "  "),
    ],
  ])(
    "hides one whose header has %s",
    async (_problem, header, body = "Body") => {
      await fs.writeFile(
        path.join(root, "deploy", "SKILL.md"),
        `---\n${header}\n---\n${body}`
      );
      expect(await menu()).not.toContain("- deploy");
      const { data } = await call("search_skills", { query: "deploy" });
      expect(data.total).toBe(0);
      const { resources } = await client.listResources();
      expect(resources).toHaveLength(2);
    }
  );

  it("still lists a broken skill that is not marked", async () => {
    await fs.writeFile(
      path.join(root, "deploy", "SKILL.md"),
      `---\n${twice}# ${MARK}---\n${MARK}`
    );
    expect(await menu()).toMatch(/^- deploy$/m);
  });

  it("shows them to people in the prompt menu", async () => {
    const { prompts } = await client.listPrompts();
    expect(prompts.map(({ name }) => name)).toEqual([
      "changelog",
      "deploy",
      "review",
    ]);
    const prompt = await client.getPrompt({ name: "deploy" });
    expect(prompt.messages[0].content).toEqual({
      type: "text",
      text: "Body of deploy",
    });
  });

  it("labels them in the terminal", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runCli(["--only-dir", root, "--list"]);
    await runCli(["--only-dir", root, "--search", "production"]);
    await runCli(["--only-dir", root, "--search", "production", "--json"]);
    const [list, search, json] = log.mock.calls.map(([text]) => String(text));
    expect(list).toContain("- changelog: Writes release notes\n");
    expect(list).toContain("- deploy (only on request): Ships a release");
    expect(search).toContain("- deploy (only on request): Ships a release");
    expect(JSON.parse(json).skills[0]).toMatchObject({
      name: "deploy",
      disableModelInvocation: true,
    });
  });

  it("follows an edit to the mark", async () => {
    await add("deploy", "Ships a release to production");
    expect(await menu()).toContain("- deploy:");
    await add("deploy", "Ships a release to production", MARK);
    expect(await menu()).not.toContain("- deploy:");
  });

  it("reports the mark through the library", async () => {
    const loader = new SkillLoader([root]);
    const marked = { disableModelInvocation: true };
    expect(await loader.loadSkill("deploy")).toMatchObject(marked);
    expect(await loader.getSkillMetadata("deploy")).toMatchObject(marked);
    expect((await loader.listSkillSummaries())[1]).toMatchObject(marked);
    expect((await loader.searchSkills("production"))[0]).toMatchObject(marked);
    expect(await loader.loadSkill("review")).not.toHaveProperty(
      "disableModelInvocation"
    );
  });

  it("refreshes only the menus that a marked skill appears in", async () => {
    vi.useFakeTimers();
    try {
      const skill = { name: "deploy", title: "deploy", source: root };
      let description = "before";
      const tools = vi.fn(async () => {});
      const resources = vi.fn(async () => {});
      const prompts = vi.fn(async () => {});
      const stop = watchCatalog(
        {
          listSkillSummaries: async () => [
            { ...skill, description, disableModelInvocation: true },
          ],
        },
        1000,
        { tools, resources, prompts }
      );
      await vi.advanceTimersByTimeAsync(0);
      description = "after";
      await vi.advanceTimersByTimeAsync(1000);
      expect(prompts).toHaveBeenCalledOnce();
      expect(tools).not.toHaveBeenCalled();
      expect(resources).not.toHaveBeenCalled();
      stop();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("announces the change between no skills and only marked ones", async () => {
  vi.useFakeTimers();
  try {
    const catalog = [
      { name: "deploy", title: "", description: "Ships it", source: "" },
    ].map((skill) => ({ ...skill, disableModelInvocation: true }));
    let skills: typeof catalog = [];
    const tools = vi.fn(async () => {});
    const stop = watchCatalog(
      { listSkillSummaries: async () => skills },
      1000,
      {
        tools,
      }
    );
    await vi.advanceTimersByTimeAsync(0);
    skills = catalog;
    await vi.advanceTimersByTimeAsync(1000);
    expect(tools).toHaveBeenCalledOnce();
    stop();
  } finally {
    vi.useRealTimers();
  }
});

describe("disable-model-invocation values", () => {
  const document = (value: string) =>
    `---\nname: deploy\ndescription: Ships it\ndisable-model-invocation: ${value}\n---\nBody`;
  const marked = (value: string) =>
    skillMetadata(parseSkillDocument(document(value)), "deploy")
      .disableModelInvocation === true;

  it.each(["true", "True", '"true"', "yes", "on", "1", '"1"'])(
    "%s hides it",
    (value) => {
      expect(marked(value)).toBe(true);
    }
  );

  it.each(["false", "no", '""', "null", "0", "10", "[true, false]"])(
    "%s does not",
    (value) => {
      expect(marked(value)).toBe(false);
    }
  );

  it("asks for true or false when checking the skill", () => {
    const warning = "disable-model-invocation should be true or false";
    expect(validateSkillContent(document("yes")).warnings).toContain(warning);
    expect(validateSkillContent(document("true")).warnings).not.toContain(
      warning
    );
  });
});
