import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LocalSkillsServer } from "./index.js";
import fs from "fs";
import path from "path";
import os from "os";

function extractAvailableSkills(description?: string): string[] {
  if (!description) {
    return [];
  }

  const match = description.match(/Available skills:\n((?:- .+\n?)+)/);
  if (!match) {
    return [];
  }

  return match[1]
    .trim()
    .split("\n")
    .map((line) => line.replace(/^-\s+/, ""))
    .map((line) => line.split(":")[0]?.trim())
    .filter((line): line is string => Boolean(line));
}

describe("Integration Tests - MCP Protocol Flow", () => {
  let tempDir: string;
  let skillsDir: string;
  let client: Client;
  let server: LocalSkillsServer;
  let clientTransport: InMemoryTransport;
  let serverTransport: InMemoryTransport;

  beforeEach(async () => {
    // Create temporary directory for test fixtures
    // Use realpathSync to resolve any symlinks (important on macOS where /var -> /private/var)
    tempDir = fs.realpathSync(
      fs.mkdtempSync(path.join(os.tmpdir(), "integration-test-"))
    );
    skillsDir = path.join(tempDir, "skills");
    fs.mkdirSync(skillsDir, { recursive: true });

    // Create test skills
    const skill1Dir = path.join(skillsDir, "test-skill-1");
    fs.mkdirSync(skill1Dir, { recursive: true });
    fs.writeFileSync(
      path.join(skill1Dir, "SKILL.md"),
      `---
name: test-skill-1
description: First test skill for integration testing
---

# Test Skill 1

This is the content of test skill 1.
It includes instructions and guidance.`
    );

    const skill2Dir = path.join(skillsDir, "test-skill-2");
    fs.mkdirSync(skill2Dir, { recursive: true });
    fs.writeFileSync(
      path.join(skill2Dir, "SKILL.md"),
      `---
name: test-skill-2
description: Second test skill for integration testing
---

# Test Skill 2

This is the content of test skill 2.
It provides different guidance.`
    );

    // A skill whose directory name and frontmatter name deliberately disagree,
    // so the suite exercises the name round-trip rather than assuming they match.
    const skill3Dir = path.join(skillsDir, "session-start-hook");
    fs.mkdirSync(skill3Dir, { recursive: true });
    fs.writeFileSync(
      path.join(skill3Dir, "SKILL.md"),
      `---
name: startup-hook-skill
description: Third test skill whose directory and frontmatter names disagree
---

# Startup Hook Skill

This skill's directory name is not its frontmatter name.`
    );

    // Create in-memory transport pair
    [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    // Serve only the fixtures. Without this the server would resolve its
    // directories at import time and pick up the host's ~/.claude/skills,
    // making results depend on whatever the developer happens to have
    // installed — which is how the get_skill name round-trip bug stayed hidden.
    server = new LocalSkillsServer([skillsDir]);

    // Create client
    client = new Client(
      {
        name: "test-client",
        version: "1.0.0",
      },
      {
        capabilities: {},
      }
    );
  });

  afterEach(async () => {
    try {
      await client.close();
    } finally {
      await server.close();
      await fs.promises.rm(tempDir, {
        recursive: true,
        force: true,
        maxRetries: 5,
      });
    }
  });

  describe("Server-Client Connection", () => {
    it("should successfully connect client to server", async () => {
      // Connect server
      await (server as any).server.connect(serverTransport);

      // Connect client
      await client.connect(clientTransport);

      // Client should be connected and able to make requests
      expect(client).toBeDefined();

      // Verify connection by making a request
      const response = await client.listTools();
      expect(response).toBeDefined();
      expect(response.tools).toBeDefined();
    });

    it("tells the client when to search, and lists skills within the size limit", async () => {
      const small = new LocalSkillsServer([skillsDir], { menuChars: 1000 });
      for (let i = 0; i < 40; i++) {
        const dir = path.join(skillsDir, `extra-${i}`);
        fs.mkdirSync(dir);
        fs.writeFileSync(
          path.join(dir, "SKILL.md"),
          `---\nname: extra-${i}\ndescription: ${"Long text. ".repeat(40)}\n---\nBody`
        );
      }
      await (small as any).server.connect(serverTransport);
      await client.connect(clientTransport);
      try {
        expect(client.getInstructions()).toContain("call search_skills");
        const { tools } = await client.listTools();
        const { description } = tools.find(({ name }) => name === "get_skill")!;
        // The advice comes first, where a client that cuts the text keeps it.
        expect(description!.indexOf("search_skills")).toBeLessThan(200);
        expect(description).toContain("- extra-39");
        expect(description).not.toContain("Long text.");
        expect(description!.length).toBeLessThan(1300);
      } finally {
        await small.close();
      }
      expect(
        () => new LocalSkillsServer([skillsDir], { menuChars: 10 })
      ).toThrow("--menu-chars");
    });

    it("should support full MCP protocol lifecycle", async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);

      // Should be able to list tools
      const listResponse = await client.listTools();
      expect(listResponse.tools.length).toBeGreaterThan(0);

      // Should be able to call tools
      const callResponse = await client.callTool({
        name: "get_skill",
        arguments: {},
      });
      expect(callResponse).toBeDefined();
      expect(callResponse.content).toBeDefined();
    });
  });

  describe("ListTools Request", () => {
    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);
    });

    it("should list available tools", async () => {
      const response = await client.listTools();

      expect(response.tools).toBeDefined();
      expect(response.tools.length).toBeGreaterThan(0);

      const getSkillTool = response.tools.find((t) => t.name === "get_skill");
      expect(getSkillTool).toBeDefined();
      expect(getSkillTool?.name).toBe("get_skill");
      expect(getSkillTool?.description).toContain("exact directory name");
    });

    it("should include available skills in tool description", async () => {
      const response = await client.listTools();

      const getSkillTool = response.tools.find((t) => t.name === "get_skill");
      expect(getSkillTool).toBeDefined();
      expect(getSkillTool?.description).toBeDefined();
      // Should contain either test skills or available skills message
      expect(
        getSkillTool!.description!.includes("test-skill-1") ||
          getSkillTool!.description!.includes("Available skills")
      ).toBe(true);
    });

    it("should have proper input schema for get_skill tool", async () => {
      const response = await client.listTools();

      const getSkillTool = response.tools.find((t) => t.name === "get_skill");
      expect(getSkillTool?.inputSchema).toBeDefined();
      expect(getSkillTool?.inputSchema.type).toBe("object");
      expect(getSkillTool?.inputSchema.properties).toHaveProperty("skill_name");
      expect(getSkillTool?.inputSchema.required).toContain("skill_name");
    });
  });

  describe("CallTool Request - get_skill", () => {
    let availableSkills: string[];

    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);

      // Discover available skills
      const listResponse = await client.listTools();
      const getSkillTool = listResponse.tools.find(
        (t) => t.name === "get_skill"
      );
      availableSkills = extractAvailableSkills(getSkillTool?.description);
      expect(availableSkills).toHaveLength(3);
    });

    it("should retrieve a skill successfully", async () => {
      const skillToTest = availableSkills[0];

      const response = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skillToTest,
        },
      });

      expect(response.content).toBeDefined();
      expect((response.content as any[]).length).toBeGreaterThan(0);

      const textContent = (response.content as any[])[0];
      expect(textContent.type).toBe("text");
      expect(textContent.text).toContain(skillToTest);
      expect(textContent.text).toContain("# Skill:");
    });

    it("should retrieve different skills independently", async () => {
      const skill1 = availableSkills[0];
      const skill2 = availableSkills[1];

      const response1 = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skill1,
        },
      });

      const response2 = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skill2,
        },
      });

      const text1 = (response1.content as any[])[0].text;
      const text2 = (response2.content as any[])[0].text;

      expect(text1).toContain(skill1);
      expect(text1).not.toContain(skill2);

      expect(text2).toContain(skill2);
      expect(text2).not.toContain(skill1);
    });

    it("should reload the prompt after an edit", async () => {
      const skillToTest = availableSkills[0];

      // First call
      const response1 = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skillToTest,
        },
      });

      fs.appendFileSync(
        path.join(skillsDir, skillToTest, "SKILL.md"),
        "\nPrompt updated after the first call."
      );
      const response2 = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skillToTest,
        },
      });

      expect((response1.content as any[])[0].text).not.toContain(
        "Prompt updated"
      );
      expect((response2.content as any[])[0].text).toContain("Prompt updated");
    });

    it("should include source directory in skill output", async () => {
      const skillToTest = availableSkills[0];

      const response = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: skillToTest,
        },
      });

      const text = (response.content as any[])[0].text;
      // Now that the suite serves a known directory, assert the actual value.
      // The previous `/\/.*skills/` regex matched anywhere in the response and
      // was in practice satisfied by forward slashes in the shipped skills'
      // prose rather than by the source path, so it passed on Windows for the
      // wrong reason and said nothing about the Source line.
      expect(text).toContain(`**Source:** ${skillsDir}`);
    });
  });

  describe("Error Handling", () => {
    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);
    });

    it("should return error for non-existent skill", async () => {
      const response = await client.callTool({
        name: "get_skill",
        arguments: {
          skill_name: "non-existent-skill",
        },
      });

      expect(response.content).toBeDefined();
      const text = (response.content as any[])[0].text;
      expect(text).toContain("Error");
      expect(text).toContain("not found");
    });

    it("should return error for missing skill_name argument", async () => {
      const response = await client.callTool({
        name: "get_skill",
        arguments: {},
      });

      expect(response.content).toBeDefined();
      const text = (response.content as any[])[0].text;
      expect(text).toContain("Error");
      expect(text).toContain("skill_name is required");
    });

    it("should return error for unknown tool", async () => {
      const response = await client.callTool({
        name: "unknown_tool",
        arguments: {},
      });

      expect(response.content).toBeDefined();
      const text = (response.content as any[])[0].text;
      expect(text).toContain("Error");
      expect(text).toContain("Unknown tool");
    });
  });

  describe("Multiple Skill Requests", () => {
    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);
    });

    it("should handle multiple concurrent skill requests", async () => {
      const promises = [
        client.callTool({
          name: "get_skill",
          arguments: { skill_name: "test-skill-1" },
        }),
        client.callTool({
          name: "get_skill",
          arguments: { skill_name: "test-skill-2" },
        }),
        client.callTool({
          name: "get_skill",
          arguments: { skill_name: "test-skill-1" },
        }),
      ];

      const responses = await Promise.all(promises);

      expect(responses).toHaveLength(3);
      responses.forEach((response) => {
        expect(response.content).toBeDefined();
        expect((response.content as any[]).length).toBeGreaterThan(0);
      });
    });

    it("should handle sequential skill requests", async () => {
      for (let i = 0; i < 5; i++) {
        const skillName = i % 2 === 0 ? "test-skill-1" : "test-skill-2";
        const response = await client.callTool({
          name: "get_skill",
          arguments: { skill_name: skillName },
        });

        expect(response.content).toBeDefined();
        const text = (response.content as any[])[0].text;
        expect(text).toContain(skillName);
      }
    });
  });

  describe("Skill Discovery", () => {
    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);
    });

    it("should list all available skills", async () => {
      // List tools
      const response = await client.listTools();
      const tool = response.tools.find((t) => t.name === "get_skill");

      expect(extractAvailableSkills(tool?.description)).toEqual([
        "session-start-hook",
        "test-skill-1",
        "test-skill-2",
      ]);
    });

    it("should retrieve all listed skills successfully", async () => {
      // Get list of available skills
      const listResponse = await client.listTools();
      const tool = listResponse.tools.find((t) => t.name === "get_skill");
      const skills = extractAvailableSkills(tool?.description);

      expect(skills).toHaveLength(3);
      for (const skillName of skills) {
        const response = await client.callTool({
          name: "get_skill",
          arguments: { skill_name: skillName },
        });
        expect(response.isError).not.toBe(true);
        expect((response.content as any[])[0].text).toContain(
          `# Skill: ${skillName}`
        );
      }
    });

    it("reports an empty catalog when all skills have been removed", async () => {
      await fs.promises.rm(skillsDir, { recursive: true });
      await fs.promises.mkdir(skillsDir);
      const response = await client.listTools();
      const tool = response.tools.find((t) => t.name === "get_skill");
      expect(tool?.description).toContain("No skills currently available");
    });
  });

  describe("Skill Content Format", () => {
    let availableSkills: string[];

    beforeEach(async () => {
      await (server as any).server.connect(serverTransport);
      await client.connect(clientTransport);

      // Discover available skills
      const listResponse = await client.listTools();
      const getSkillTool = listResponse.tools.find(
        (t) => t.name === "get_skill"
      );
      availableSkills = extractAvailableSkills(getSkillTool?.description);
      expect(availableSkills).toHaveLength(3);
    });

    it("should include all expected sections in skill output", async () => {
      const skillToTest = availableSkills[0];

      const response = await client.callTool({
        name: "get_skill",
        arguments: { skill_name: skillToTest },
      });

      const text = (response.content as any[])[0].text;

      // Should have header
      expect(text).toContain(`# Skill: ${skillToTest}`);

      // Should have description
      expect(text).toContain("**Description:**");

      // Should have source
      expect(text).toContain("**Source:**");

      // Should have separator
      expect(text).toContain("---");
    });

    it("should return properly formatted skill content", async () => {
      const skillToTest = availableSkills[0];

      const response = await client.callTool({
        name: "get_skill",
        arguments: { skill_name: skillToTest },
      });

      const text = (response.content as any[])[0].text;

      // Should be well-structured markdown content
      expect(text.length).toBeGreaterThan(50);

      // Should have proper sections
      expect(text).toContain("# Skill:");
      expect(text).toContain("**Description:**");
      expect(text).toContain("**Source:**");
      expect(text).toContain("---");

      // Content should be separated from metadata
      const parts = text.split("---");
      expect(parts.length).toBeGreaterThanOrEqual(2);
    });
  });
});
