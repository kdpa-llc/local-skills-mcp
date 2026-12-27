import { describe, expect, it } from "vitest";
import { rankedPage, type SkillMatchMode } from "./skill-search.js";
import { findTerm, searchTerms, stem } from "./search-terms.js";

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

describe("word endings", () => {
  it.each([
    ["test", "tests", "testing", "tested", "tester"],
    ["query", "queries", "querying"],
    ["plan", "plans", "planning", "planned", "planner"],
    ["write", "writes", "writing", "writer"],
    ["process", "processes", "processing"],
    ["database", "databases"],
    ["release", "releases", "releasing", "released"],
    ["code", "codes", "coding", "coded"],
    ["pr", "prs"],
    ["speed", "speeds"],
  ])("groups %s with its other forms", (...words) => {
    expect(new Set(words.map(stem)).size).toBe(1);
  });

  it.each([
    ["string", "str"],
    ["status", "statu"],
    ["analysis", "analys"],
    ["class", "clas"],
    ["user", "us"],
    ["need", "ne"],
  ])("does not cut %s down to %s", (word, cut) => {
    expect(stem(word)).not.toBe(cut);
  });

  it("leaves an endless word alone instead of backtracking through it", () => {
    const endless = "memo".repeat(16_000);
    expect(stem(endless)).toBe(endless);
    expect(findTerm(endless, searchTerms("memo")[0])?.weight).toBe(0.5);
  });

  it("always returns a prefix and leaves other scripts alone", () => {
    const words = Object.values(catalog)
      .join(" ")
      .toLowerCase()
      .match(/[a-z]+/g)!;
    for (const word of words) expect(word.startsWith(stem(word))).toBe(true);
    expect(stem("pâtisseries")).toBe("pâtisseries");
  });

  it("ranks the same word above a related, longer and inner one", () => {
    const [term] = searchTerms("report");
    const weights = ["report", "reports", "reportage", "misreport", "port"].map(
      (text) => findTerm(text, term)?.weight ?? 0
    );
    expect(weights).toEqual([1, 0.8, 0.5, 0.3, 0]);
    // A shared stem alone is not enough when it is short.
    expect(findTerm("quercus", searchTerms("queries")[0])).toBeUndefined();
  });
});
