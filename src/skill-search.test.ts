import { describe, expect, it } from "vitest";
import { rankedPage, type SkillMatchMode } from "./skill-search.js";
import { findPhrase, findTerm, searchTerms } from "./search-terms.js";

const catalog: Record<string, string> = {
  "code-review":
    "Review code changes for security and correctness. Use when checking a pull request.",
  "create-viz":
    "Create publication-quality charts with Python. Use when turning query results into a chart.",
  "deploy-checklist":
    "Verify a release before deployment. Use when you are about to ship to production.",
  docx: "Create, read and edit Word documents. Use this skill whenever the user mentions a .docx file.",
  "incident-response":
    "Run an incident workflow. Use when production is down or an alert needs a severity.",
  "product-roadmap":
    "Create or reprioritize a product roadmap. Use when a project timeline moves.",
  "project-status":
    "Generate a project status page from recent work. Use when a team asks for an update.",
  "sql-queries":
    "Write correct SQL for a data warehouse. Use when a question needs data from tables.",
  "statistical-analysis":
    "Apply descriptive statistics and find trends. Use when testing for significance.",
  "testing-strategy":
    "Design a test plan. Use when deciding which tests a change needs.",
  xlsx: "Open, edit and clean .xlsx and .csv files. Use when the main input is a table.",
};
const skills = Object.entries(catalog).map(([name, description]) => ({
  name,
  title: name,
  description,
  source: "/skills",
}));
function search(query: string, mode?: SkillMatchMode, items = skills) {
  const { results, total } = rankedPage(items, query, 0, 50, mode);
  expect(results).toHaveLength(total);
  return results.map(({ name }) => name);
}

function entries(descriptions: Record<string, string>) {
  return Object.entries(descriptions).map(([name, description]) => ({
    name,
    title: "",
    description,
    source: "",
  }));
}

describe("search relevance", () => {
  it.each([
    ["make a chart from a csv", "create-viz"],
    ["how should I test this", "testing-strategy"],
    ["reviewer", "code-review"],
    ["production is down", "incident-response"],
    ["roadmaps", "product-roadmap"],
    ["statistics", "statistical-analysis"],
    ["edit a word document", "docx"],
    ["what do I need before deploying", "deploy-checklist"],
    ["query the data warehouse", "sql-queries"],
  ])("puts the right skill first for %j", (query, name) => {
    expect(search(query)[0]).toBe(name);
  });

  it("does not return the whole catalog for a sentence", () => {
    expect(search("make a chart from a csv")).toHaveLength(2);
    expect(search("what is the weather in Paris")).toEqual([]);
  });

  it("keeps every word of a query made only of function words", () => {
    expect(searchTerms("how to").map(({ text }) => text)).toEqual([
      "how",
      "to",
    ]);
    expect(search("down")).toEqual(["incident-response"]);
  });

  it("treats a two-letter term as a word, including its plural", () => {
    const items = ["Handles PRs", "Project notes", "Open a PR"].map(
      (description, i) => ({
        name: `item-${i}`,
        title: "",
        description,
        source: "",
      })
    );
    expect(search("PR", "any", items)).toEqual(["item-2", "item-0"]);
    expect(search("pr", "all", items)).toEqual(["item-2", "item-0"]);
    // A phrase is still a literal substring.
    expect(search("pr", "phrase", items)).toEqual([
      "item-2",
      "item-0",
      "item-1",
    ]);
  });

  it("weighs a rare term above several common ones", () => {
    const items = [
      ["a", "Report on project data"],
      ["b", "Report on project data"],
      ["c", "Report on project data"],
      ["d", "Kubernetes"],
    ].map(([name, description]) => ({
      name,
      title: "",
      description,
      source: "",
    }));
    expect(search("report kubernetes", "any", items)[0]).toBe("d");
  });

  it("prefers a skill that matches more of the query", () => {
    const items = [
      ["audit-support", "Prepares evidence"],
      ["web-pages", "Check a11y with an audit"],
    ].map(([name, description]) => ({
      name,
      title: "",
      description,
      source: "",
    }));
    expect(search("a11y audit", "any", items)).toEqual([
      "web-pages",
      "audit-support",
    ]);
  });
});

describe("terms next to other scripts and punctuation", () => {
  it.each([
    ["PR", "GitHubのPRを作成してレビューする"],
    ["AI", "使用AI生成图片"],
    ["DB", "DB를 관리하는 스킬"],
    ["3D", "制作3D模型"],
  ])("finds %s inside %s", (query, description) => {
    const items = entries({ one: description, two: "Project main edbt a3da" });
    expect(search(query, "any", items)).toEqual(["one"]);
    expect(search(query, "all", items)).toEqual(["one"]);
  });

  it("combines a short term with one in another script", () => {
    const items = entries({ one: "设计UI组件和页面", two: "Build components" });
    expect(search("UI 组件", "all", items)).toEqual(["one"]);
  });

  it("finds a query that is only punctuation, or ends in it", () => {
    const items = entries({ one: "Modern C++ guide", two: "Civil code" });
    expect(search("++", "any", items)).toEqual(["one"]);
    expect(search("C++", "any", items)).toEqual(["one"]);
    expect(search("C++", "all", items)).toEqual(["one"]);
  });
});

describe("large and hostile input", () => {
  // Each of these took seconds or ran out of memory in an earlier version.
  it("handles a very long query", () => {
    const words = Array.from({ length: 20_000 }, (_, i) => `word${i}`);
    const query = [...words, "chart"].join(" ");
    expect(search(query)).toEqual(["create-viz"]);
    expect(search(query, "all")).toEqual([]);
  });

  it("stops retrying a phrase that never starts at a word", () => {
    const text = "a.".repeat(32_000);
    expect(findPhrase(text, ".a".repeat(16_000), false).weight).toBe(1);
    expect(findPhrase("xa b ".repeat(12_000), "a b", false)).toEqual({
      at: 1,
      weight: 0.1,
    });
    expect(findPhrase("text", "", true)).toEqual({ at: -1, weight: 0 });
  });

  it("does not look for endings on an endless word", () => {
    const [term] = searchTerms("memo");
    expect(findTerm("memo".repeat(16_000), term)?.weight).toBe(0.5);
    const endless = "memo".repeat(16_000);
    expect(searchTerms(endless)[0].bases).toEqual([endless]);
  });
});

describe("word endings", () => {
  const weight = (query: string, text: string) =>
    findTerm(text, searchTerms(query)[0])?.weight ?? 0;

  it.each([
    ["test", "tests", "testing", "tested"],
    ["review", "reviews", "reviewer", "reviewers", "reviewing"],
    ["query", "queries", "querying", "queried"],
    ["plan", "plans", "planning", "planned", "planner"],
    ["write", "writes", "writing", "writer", "writers"],
    ["process", "processes", "processing"],
    ["database", "databases"],
    ["release", "releases", "releasing", "released"],
    ["code", "codes", "coding", "coded", "coder"],
    ["rate", "rates", "rating"],
    ["add", "adds", "adding", "added"],
    ["fix", "fixes", "fixing", "fixed"],
    ["diff", "diffs", "diffing"],
    ["log", "logs", "logging"],
    ["cancel", "cancelled", "canceling"],
    ["use", "uses", "used"],
    ["cookie", "cookies"],
    ["movie", "movies"],
    ["menu", "menus"],
    ["api", "apis"],
    ["gpu", "gpus"],
    ["pr", "prs"],
    ["speed", "speeds"],
  ])("relates %s to its other forms", (...words) => {
    for (const query of words)
      for (const text of words)
        expect([query, text, weight(query, text)]).toEqual([
          query,
          text,
          query === text ? 1 : 0.8,
        ]);
  });

  it.each([
    ["notes", "not"],
    ["theme", "them"],
    ["apple", "apply"],
    ["stories", "store"],
    ["letter", "let"],
    ["news", "new"],
    ["reply", "repl"],
    ["rating", "rat"],
    ["cookies", "cooking"],
    ["adding", "ad"],
    ["dos", "do"],
    ["ses", "user's"],
    ["string", "str"],
    ["queries", "quercus"],
  ])("does not confuse %s with %s", (one, other) => {
    expect(weight(one, other)).toBe(0);
    // A longer word can still contain the shorter one.
    expect(weight(other.replace("user's", "user"), one)).toBeLessThan(0.8);
  });

  it("does not let a common word inflate the results for a rare one", () => {
    const items = entries({
      notes: "Keep meeting minutes",
      sql: "Query a database",
      ...Object.fromEntries(
        Array.from({ length: 15 }, (_, i) => [
          `other-${i}`,
          "Do not use this for hotfixes",
        ])
      ),
    });
    expect(search("database notes", "any", items)).toEqual(["notes", "sql"]);
    expect(search("release notes", "all", items)).toEqual([]);
  });

  it("leaves other languages as written", () => {
    expect(searchTerms("pâtisseries")[0].bases).toEqual(["pâtisseries"]);
    expect(weight("pâtisserie", "pâtisseries")).toBe(0.5);
  });

  it("ranks the same word above a related, longer and inner one", () => {
    const words = ["report", "reports", "reportage", "misreport", "port"];
    expect(words.map((text) => weight("report", text))).toEqual([
      1, 0.8, 0.5, 0.3, 0,
    ]);
  });
});
