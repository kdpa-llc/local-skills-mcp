import { describe, expect, it } from "vitest";
import { rankedPage, type SkillMatchMode } from "./skill-search.js";
import { findPhrase, findTerm, limitOf, searchTerms } from "./search-terms.js";
import { formatSearchPage } from "./pagination.js";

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

  it.each([
    "is there a way to deploy if it's not too late",
    "we’re about to deploy, but I can’t get it to work",
    "let's deploy without the others, they don't need it",
  ])("looks only for what %j is about", (query) => {
    const items = entries({
      "deploy-app": "Rolls out a release",
      "notion-pages": "Edits the user's notes. Can't delete them.",
      "office-tools": "Has a button for letters",
      "tls-setup": "Renews a certificate of a CA",
      "waypoint-map": "Shows the distance between points. Don't use it at sea.",
    });
    expect(search(query, "any", items)).toEqual(["deploy-app"]);
  });

  it("treats a two-letter term as a word, including its plural", () => {
    const items = ["Handles PRs", "Start a project", "Open a PR"].map(
      (description, i) => ({
        name: `item-${i}`,
        title: "",
        description,
        source: "",
      })
    );
    expect(search("PR", "any", items)).toEqual(["item-2", "item-0"]);
    expect(search("pr", "all", items)).toEqual(["item-2", "item-0"]);
    expect(search("a pr", "any", items)).toEqual(["item-2", "item-0"]);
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

  it("ranks a rare word in a description above a common one in a name", () => {
    const items = entries({
      "security-audit": "Looks for security holes in a login",
      "security-course": "Explains the rules",
      "nginx-setup": "Adds headers and redirects",
      ...Object.fromEntries(
        Array.from({ length: 9 }, (_, i) => [`chart-${i}`, "Draw a chart"])
      ),
    });
    expect(search("security headers", "any", items)[0]).toBe("nginx-setup");
    expect(search("security", "any", items)).toEqual([
      "security-audit",
      "security-course",
    ]);
  });

  it("takes the words of a name for the name", () => {
    const items = entries({
      "code-review": "Checks a change",
      guide: "How to do a code review, with a code review template",
      "code-review-code": "A code review of code",
    });
    for (const query of ["code review", "Code_Review", "code - review"])
      expect(search(query, "any", items)[0]).toBe("code-review");
    expect(search("code review", "phrase", items)).toEqual([
      "code-review-code",
      "guide",
    ]);
  });

  it.each([
    ["run database migrations", "database-migration"],
    ["migrate our database", "database-migration"],
    ["feature flags", "feature-flag"],
    ["kubernetes deployment", "k8s-deploy"],
    ["fix the build", "build"],
    ["check code reviews", "review-tool"],
  ])("puts the skill first that %j names in full", (query, name) => {
    const items = entries({
      "a-checklist":
        "Covers database migrations, the build, code reviews, feature flags and the Kubernetes deployment.",
      "database-migration": "Writes schema changes",
      "database-backup": "Runs every night",
      "feature-flag": "Adds and removes toggles",
      "k8s-deploy": "Rolls out services",
      build: "Finds the first error",
    });
    items.push({
      name: "review-tool",
      title: "code-review",
      description: "Checks a change",
      source: "",
    });
    expect(search(query, "any", items)[0]).toBe(name);
  });

  it.each([
    ["debug go data races", "go-profiling"],
    ["review architecture decisions", "adr-template"],
    ["review dockerfiles", "docker-build"],
    ["reviewing dockerfiles", "docker-build"],
    ["reviews of dockerfiles", "docker-build"],
    ["edit a draft rfc", "rfc-proposal"],
    ["debug a crash", "debug"],
    ["review the code", "review"],
    ["stripe refunds", "stripe"],
    ["improve stripe", "stripe"],
    ["dockerfile best practices", "docker-build"],
    ["find a skill for invoices", "stripe"],
    ["a guide to refunds", "support-mail"],
    // It still decides between two skills about the same thing.
    ["a guide to dockerfiles", "docker-guide"],
    ["take a look at our decisions", "adr-template"],
  ])("tells what %j is about from its other words", (query, name) => {
    const items = entries({
      "react-best-practices": "Lists what to take care of in a component",
      "skill-creator": "Writes a skill and finds its mistakes",
      "style-guide": "Looks at the names in a change",
      debug: "Finds the cause of a crash in Go, Python or Node.js",
      review: "Checks a change to the code or the architecture",
      edit: "Fixes the tone and grammar of a draft",
      stripe: "Charges a card and sends an invoice",
      "go-profiling": "Finds data races and slow functions",
      "adr-template": "Records decisions about the architecture",
      "docker-build": "Writes a small image from a Dockerfile",
      "docker-guide": "Explains a Dockerfile",
      "rfc-proposal": "Turns an idea into a draft",
      "support-mail": "Improves answers about refunds and late parcels",
    });
    expect(search(query, "any", items)[0]).toBe(name);
  });

  it("limits every form of a word that says little, but no worker", () => {
    const limits = (words: string) => words.split(" ").map(limitOf);
    expect(limits("review reviews reviewed testing")).toEqual(
      Array(4).fill(0.6)
    );
    expect(limits("guide guides looking tries")).toEqual(Array(4).fill(0.2));
    expect(limits("looker workers settings dockerfile")).toEqual(
      Array(4).fill(1)
    );
  });

  it.each([
    ["optimize postgres", "query-tuning"],
    ["testing react", "jest-rtl"],
    ["design api", "openapi-spec"],
    // No word says what this is about, and only one skill deploys.
    ["check deploy", "release-gate"],
    // No skill knows what this is about.
    ["plan haikus", "plan"],
  ])("puts the skill first that does %j", (query, name) => {
    const items = entries({
      postgres: "Manages PostgreSQL roles and backups",
      react: "Builds React components and hooks",
      api: "Calls external REST APIs with retries",
      "query-tuning": "Optimize slow PostgreSQL queries and indexes",
      "jest-rtl": "Writes unit tests for React components",
      "openapi-spec": "Schema design for REST APIs and OpenAPI",
      "release-gate": "Verifies a release before deploy to prod",
      plan: "Splits up the work",
      "a-plan-template": "Fills a page",
      ...Object.fromEntries(
        Array.from({ length: 20 }, (_, i) =>
          i < 5 ? [`check-${i}`, "Check a file"] : [`other-${i}`, "Helps"]
        )
      ),
    });
    expect(search(query, "any", items)[0]).toBe(name);
  });

  it.each([
    // "ML" is "machine learning", so nothing asks for "ops".
    ["ml learning", ["deep-learning-ml", "machine-learning-ops"]],
    // "PR" is the whole name, before and after another hit on "pull".
    ["pull pr", ["pull-request", "a-pull-guide"]],
    ["pr pull", ["pull-request", "a-pull-guide"]],
    ["csv to json files", ["csv-to-json", "a-toolbox"]],
    ["rest openapi", ["spec-tool", "a-guide"]],
  ])("compares %j with each word of a name", (query, names) => {
    const items = entries({
      "deep-learning-ml": "Trains a network",
      "machine-learning-ops": "Runs a model",
      "pull-request": "Writes a summary",
      "a-pull-guide": "How to pull a branch and open a PR",
      "csv-to-json": "Streams records",
      "a-toolbox": "Covers csv to json and yaml files",
      "a-guide": "Covers REST OpenAPI definitions",
      "file-search": "Lists files",
    });
    items.push({
      name: "spec-tool",
      title: "REST / OpenAPI",
      description: "Lints a schema",
      source: "",
    });
    expect(search(query, "any", items).slice(0, 2)).toEqual(names);
  });

  it.each(["api call", "api peer"])(
    "does not take one word of a name for all of it in %j",
    (query) => {
      const items = entries({
        "http-client": "Makes API calls to a peer",
        "on-call": "Plans who answers a pager",
        "peer-to-peer": "Opens a connection",
        ...Object.fromEntries(
          Array.from({ length: 5 }, (_, i) => [`api-${i}`, "Adds a page"])
        ),
      });
      expect(search(query, "any", items)[0]).toBe("http-client");
    }
  );

  it("ranks a complete word in a name above the start of a longer one", () => {
    const items = entries({
      "login-form": "Asks for a password",
      "error-log": "Finds the cause of a crash",
      "team-guide": "Has a section on logins",
    });
    expect(search("log", "any", items)).toEqual([
      "error-log",
      "login-form",
      "team-guide",
    ]);
    const russian = entries({ "логин-форма": "Вход", "ошибка-лог": "Сбой" });
    expect(search("лог", "any", russian)[0]).toBe("ошибка-лог");
    expect(findPhrase("日本語 log", "日本語 log", false).weight).toBe(1);
  });

  it.each([
    // "Java" only starts "JavaScript", but "reports" is another form.
    ["java", "any", ["spring-boot", "javascript-tests"]],
    ["java", "phrase", ["spring-boot", "javascript-tests"]],
    ["report", "any", ["reports-page", "status-mail"]],
    ["deploy che", "any", ["deploy-checklist", "checks-deploy"]],
    ["mongo", "any", ["mongodb-backup", "a-mongodb-cluster"]],
    [
      "go",
      "phrase",
      ["golang-services", "a-mongodb-cluster", "mongodb-backup"],
    ],
    ["read the log", "any", ["crash-finder", "login"]],
  ] as const)(
    "tells %j from the start of a longer word",
    (query, mode, names) => {
      const items = entries({
        "javascript-tests": "Runs a browser",
        "spring-boot": "Builds Java services",
        "reports-page": "Prints a table",
        "status-mail": "Sends a report",
        "checks-deploy": "Looks at a server",
        "deploy-checklist": "Covers each step",
        "a-mongodb-cluster": "Adds a node",
        "mongodb-backup": "Runs at night",
        "golang-services": "Splits a monolith",
        login: "Reads a password",
        "crash-finder": "Reads a log",
      });
      expect(search(query, mode, items)).toEqual(names);
    }
  );

  it("takes the better hit of the name and the title", () => {
    const items = entries({ "a-server": "Pipelines for a GraphQL server" });
    items.push({
      name: "supergraphql",
      title: "GraphQL",
      description: "Builds pipelines",
      source: "",
    });
    expect(search("graphql pipelines", "any", items)[0]).toBe("supergraphql");
    items.push({ ...items[1], name: "z-tool" });
    expect(search("graphql", "any", items)[0]).toBe("supergraphql");
    const half = [
      { ...items[1], name: "a-tool", title: "My GraphQL" },
      { ...items[1], name: "my-graphql", title: "" },
    ];
    expect(search("graphql pipelines", "any", half)[0]).toBe("my-graphql");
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

  it("finds a query that is only punctuation, or starts or ends with it", () => {
    const items = entries({ one: "Modern C++ guide", two: "Civil code" });
    expect(search("++", "any", items)).toEqual(["one"]);
    expect(search("C++", "any", items)).toEqual(["one"]);
    expect(search("C++", "all", items)).toEqual(["one"]);
    const names = entries({ "my-watch": "", "watch-mode": "" });
    expect(search("--watch", "any", names)[0]).toBe("watch-mode");
    expect(search("---", "any", names)).toEqual([]);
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
    expect(findPhrase("xab cde ".repeat(12_000), "ab cde", false)).toEqual({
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
    ["ui", "uis"],
    ["id", "ids"],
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
    ["ios", "io"],
    ["ses", "user's"],
    ["string", "str"],
    ["queries", "quercus"],
    ["docs", "document"],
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

  it.each([
    ["authenticate", "authentication"],
    ["migrate", "migrations"],
    ["configured", "configuration"],
    ["install", "installation"],
    ["compress", "compression"],
    ["notify", "notifications"],
    ["generate", "generator"],
    ["connecting", "connectors"],
    ["deploy", "deployment"],
    ["managing", "management"],
    ["accessible", "accessibility"],
    ["analyzing", "analysis"],
  ])("relates %s to the noun %s", (word, noun) => {
    expect(weight(word, noun)).toBe(0.8);
    expect(weight(noun, word)).toBe(0.8);
  });

  it.each([
    ["station", "state"],
    ["version", "verse"],
    ["mission", "miss"],
    ["questions", "quest"],
    ["reaction", "react"],
    ["author", "auth"],
    ["production", "product"],
    ["expression", "express"],
    ["conversation", "conversion"],
    ["documentation", "documents"],
    ["requirement", "requires"],
    ["integration", "integrity"],
    ["presentation", "presenting"],
    ["organization", "organized"],
    ["foundation", "founder"],
    ["information", "informed"],
    ["authentication", "authentic"],
    ["subscription", "subscripts"],
    ["suspension", "suspense"],
    ["remotion", "remote"],
  ])("does not take %s for a form of %s", (noun, other) => {
    expect(weight(noun, other)).toBe(0);
    expect(weight(other, noun)).toBeLessThan(0.8);
  });

  it.each([
    ["k8s", "kubernetes"],
    ["a11y", "accessibility"],
    ["a11y", "accessible"],
    ["dev", "development"],
    ["dev", "developing"],
    ["i18n", "internationalization"],
    ["doc", "document"],
    ["docs", "documentation"],
    ["i18n", "internationalisation"],
    ["l10n", "localised"],
    ["auth", "authentication"],
    ["auth", "authorization"],
    ["auth", "authenticate"],
    ["auth", "authorized"],
    ["config", "configuration"],
    ["configs", "configuring"],
    ["repos", "repository"],
    ["db", "databases"],
    ["js", "javascript"],
    ["postgres", "postgresql"],
    ["apps", "application"],
    ["deps", "dependencies"],
    ["libs", "library"],
    ["evals", "evaluating"],
    ["viz", "visualization"],
    ["pr", "pull request"],
    ["prs", "pull-requests"],
    ["e2e", "end-to-end"],
    ["ui", "user interfaces"],
    ["uis", "user interface"],
  ])("relates %s to %s", (short, long) => {
    expect(weight(short, long)).toBe(0.8);
    expect(weight(long, short)).toBe(0.8);
  });

  it("finds Next.js for nextjs, and not every next step", () => {
    const items = entries({
      dot: "Build pages with Next.js",
      joined: "Deploy a nextjs site",
      other: "List the next steps",
    });
    expect(search("nextjs", "all", items)).toEqual(["joined", "dot"]);
    expect(search("next.js", "any", items)[0]).toBe("dot");
    expect(search("next", "any", items)).toEqual(["dot", "other", "joined"]);
  });

  it("does not confuse words that could have the same short form", () => {
    expect(weight("authentication", "authorization")).toBe(0);
    expect(weight("a11y", "automatically")).toBe(0);
    // n8n is a product.
    expect(weight("n8n", "navigation")).toBe(0);
  });
});

describe("phrases with a short form", () => {
  const items = entries({
    create: "Open a PR with a clear description",
    guide: "Merge pull-requests from others",
    planning: "Open the list of requests and pull the next one",
    tests: "Write end to end checks",
  });

  it("counts one as a single word", () => {
    const words = searchTerms("open a pull request, end-to-end");
    expect(words.map(({ text }) => text)).toEqual([
      "open",
      "pull request",
      "end-to-end",
    ]);
    expect(search("pull request", "any", items)).toEqual(["create", "guide"]);
    expect(search("open pull request", "all", items)).toEqual(["create"]);
    expect(search("PRs", "any", items)).toEqual(["create", "guide"]);
    expect(search("e2e", "any", items)).toEqual(["tests"]);
  });

  it("still finds each of its words alone", () => {
    expect(search("request", "any", items)).toEqual(["guide", "planning"]);
    expect(search("pull", "any", items)).toEqual(["guide", "planning"]);
    expect(searchTerms("pull requested").map(({ text }) => text)).toEqual([
      "pull",
      "requested",
    ]);
  });

  it("looks for its words when no skill mentions it", () => {
    const { results, corrected } = rankedPage(items, "user interface", 0, 9);
    expect({ results, corrected }).toEqual({
      results: [],
      corrected: undefined,
    });
    const list = entries({
      design: "Design clear interfaces",
      design2: "Design logos",
    });
    expect(search("user interface", "any", list)).toEqual(["design"]);
    expect(search("user interface", "all", list)).toEqual([]);
  });
});

describe("words with symbols", () => {
  const items = entries({
    cpp: "Write modern C++17 code with smart pointers",
    csharp: "Build C# services and web APIs",
    fsharp: "Functional F# parsers and pipelines",
    c: "Write portable ANSI C code for embedded targets",
    pr: "Review open PR diffs, such as PR#12",
    other: "Ignore gcc++, c+++, ref#99 and c## examples",
  });

  it.each([
    ["c++", ["cpp"]],
    ["C++17", ["cpp"]],
    ["c#", ["csharp"]],
    ["f#", ["fsharp"]],
    ["f", []],
    ["pr", ["pr"]],
    ["PR#12", ["pr"]],
  ])("finds only the skills for %s", (query, names) => {
    expect(search(query, "any", items)).toEqual(names);
    expect(search(query, "all", items)).toEqual(names);
  });

  it("does not find C++ or C# for C", () => {
    expect(search("c", "any", items)).toEqual(["c", "other"]);
    expect(search("c++ code", "all", items)).toEqual(["cpp"]);
    expect(search("c++ code", "any", items)).toEqual(["cpp", "c"]);
  });

  it("finds them next to another script", () => {
    const joined = entries({ one: "C++の設計とC#のテスト", two: "C言語" });
    for (const query of ["c++", "c#", "C++の設計"])
      expect(search(query, "all", joined)).toEqual(["one"]);
    expect(search("c", "any", joined)).toEqual(["two"]);
  });
});

describe("accents", () => {
  it("ignores them on Latin letters, in the query and in the skill", () => {
    const items = entries({
      accents: "Déploiement en production et vérification",
      plain: "deploiement automatique des services",
      spanish: "Revisión de código",
    });
    for (const query of ["deploiement", "déploiement", "DE\u0301PLOIEMENT"])
      expect(search(query, "any", items)).toEqual(["accents", "plain"]);
    expect(search("deploiement en production", "phrase", items)).toEqual([
      "accents",
    ]);
    expect(search("revision de codigo", "all", items)).toEqual(["spanish"]);
    // The skill still reads as its author wrote it.
    expect(rankedPage(items, "codigo", 0, 1).results[0].description).toBe(
      "Revisión de código"
    );
  });

  it("keeps the marks of other scripts, which make another letter", () => {
    const items = entries({
      japanese: "がっこうのパソコン設定",
      hindi: "किताबें",
      korean: "한글 문서 작성",
    });
    for (const query of ["か", "ハ", "कु", "하"])
      expect(search(query, "any", items)).toEqual([]);
    expect(search("が", "any", items)).toEqual(["japanese"]);
    expect(search("パ", "any", items)).toEqual(["japanese"]);
    // As in any language, a word can be typed in part.
    expect(search("कि", "any", items)).toEqual(["hindi"]);
    expect(search("한", "any", items)).toEqual(["korean"]);
  });

  it("shows what a skill does and the part that matches", () => {
    const filler = "word ".repeat(80);
    const items = entries({
      billing: `Answers questions. ${filler}Covers refunds. ${filler}`,
    });
    const [{ description }] = rankedPage(items, "refunds", 0, 1).results;
    expect(description).toMatch(
      /^Answers questions\. .*\.\.\..* Covers refunds\. .*\.\.\.$/
    );
    expect(description).toHaveLength(240);
  });

  it("keeps the text of a weak match short", () => {
    const filler = "word ".repeat(80);
    const items = entries({
      "database-migration": `Plans the migration of a database. ${filler}`,
      minutes: `Takes notes. ${filler}Use it in a review meeting.`,
    });
    const query = "review the database migration";
    const [best, weak] = rankedPage(items, query, 0, 5).results;
    expect(best.name).toBe("database-migration");
    expect(best.description).toHaveLength(240);
    expect(weak.description).toBe(`${items[1].description.slice(0, 97)}...`);
    // The best match can be on an earlier page.
    expect(rankedPage(items, query, 1, 1).results).toEqual([weak]);
  });

  it("shows where the other skills mention the name of one", () => {
    const start = "Handles invoices, taxes and late payments. ".repeat(4);
    const items = entries({
      stripe: "Manages customers",
      billing: `${start}Explains Stripe refunds.`,
    });
    expect(rankedPage(items, "stripe", 0, 5).results[1].description).toBe(
      items[1].description
    );
  });

  it("still cuts a long description at the right place", () => {
    const items = entries({
      doc: `${"e\u0301".repeat(160)} TARGET ${"x".repeat(300)}`,
    });
    const [{ description }] = rankedPage(items, "target", 0, 5).results;
    expect(description).toContain("e\u0301 TARGET x");
    expect(description.length).toBeLessThanOrEqual(240);
  });
});

describe("text without spaces", () => {
  const texts = (query: string) => searchTerms(query).map(({ text }) => text);

  it.each([
    ["postgresql実行計画", ["postgresql", "実行計画"]],
    ["日本語のコードレビュー", ["日本語", "コードレビュー"]],
    ["テストからビルド", ["テスト", "ビルド"]],
    ["設定を変更する", ["設定", "変更"]],
    // Three or more Hiragana are a word, and so is a pair at the start.
    ["テストひらがなビルド", ["テスト", "ひらがな", "ビルド"]],
    ["すしレシピ", ["すし", "レシピ"]],
    ["の", ["の"]],
  ])("splits %s where the script changes", (query, words) => {
    expect(texts(query)).toEqual(words);
  });

  it("finds each part of the query", () => {
    const items = entries({
      sql: "PostgreSQLの実行計画を分析して最適化する",
      review: "日本語でコードレビューを行う",
      pr: "GitHubのPRを作成する",
      build: "テストを実行してビルドする",
    });
    for (const [query, name] of [
      ["PostgreSQL実行計画", "sql"],
      ["日本語のコードレビュー", "review"],
      ["GitHubのPR", "pr"],
      ["テストからビルド", "build"],
    ])
      expect(search(query, "all", items)).toEqual([name]);
    expect(search("テストひらがなビルド", "all", items)).toEqual([]);
  });

  it("finds pairs of characters from a longer Han word that no skill has", () => {
    const items = entries({
      review: "审查代码变更中的缺陷与性能瓶颈",
      restart: "排查Kubernetes容器重启与网络问题",
      clusters: "Manage Kubernetes clusters and pods",
    });
    expect(search("代码审查性能", "any", items)).toEqual(["review"]);
    expect(search("代码审查性能", "all", items)).toEqual([]);
    expect(search("代码审查性能", "phrase", items)).toEqual([]);
    expect(search("Kubernetes容器排查", "any", items)[0]).toBe("restart");
    expect(rankedPage(items, "代码审查性能", 0, 5).corrected).toBeUndefined();
  });

  it("only tries the first pairs of a long query", () => {
    const run = (from: number) =>
      String.fromCodePoint(...Array.from({ length: 40 }, (_, i) => from + i));
    const items = entries({ first: run(0x4e00).slice(0, 2) + "を" });
    const last = entries({ last: run(0x5e00).slice(-2) + "を" });
    const query = `${run(0x4e00)} ${run(0x5e00)}`;
    expect(search(query, "any", items)).toEqual(["first"]);
    expect(search(query, "any", last)).toEqual([]);
    expect(search(run(0x5e00), "any", last)).toEqual(["last"]);
  });
});

describe("typing mistakes", () => {
  const items = entries({
    auth: "Handle OAuth authentication and tokens",
    clusters: "Manage kubernetes clusters and helm charts",
    docker: "Build slim docker containers with packet and pocket tools",
    misc: "Use fails, shift, reach, flash and help carefully",
    ui: "Run playwright browser tests",
  });
  const find = (query: string, mode?: SkillMatchMode, list = items) => {
    const { results, corrected } = rankedPage(list, query, 0, 50, mode);
    return { names: results.map(({ name }) => name), corrected };
  };

  it.each([
    ["kuberntes", "kubernetes", "clusters"],
    ["dockerr", "docker", "docker"],
    ["authenticaiton", "authentication", "auth"],
    ["kubernates", "kubernetes", "clusters"],
  ])("finds and reports %s as %s", (typed, word, name) => {
    expect(find(typed)).toEqual({
      names: [name],
      corrected: { [typed]: [word] },
    });
  });

  it.each(["rails", "swift", "react", "flask", "hemp", "elph", "xdocker"])(
    "does not take %s for another word",
    (query) => {
      expect(find(query)).toEqual({ names: [], corrected: undefined });
    }
  );

  it("names every word it searched for instead", () => {
    const page = rankedPage(items, "pcket playwirght", 0, 10);
    expect(page.corrected).toEqual({
      pcket: ["packet", "pocket"],
      playwirght: ["playwright"],
    });
    expect(formatSearchPage(page, "pcket playwirght").split("\n")).toEqual([
      'No skill mentions "pcket". Searched for "packet" or "pocket" instead.',
      'No skill mentions "playwirght". Searched for "playwright" instead.',
      "Matching skills (2):",
      expect.stringContaining("- docker"),
      expect.stringContaining("- ui"),
    ]);
  });

  it("corrects words of any alphabet and never names a part of one", () => {
    const list = entries({
      turkish: "Isı haritası oluşturur",
      russian: "Развертывание сервера",
      mixed: "PostgreSQLの実行計画",
      name: "Uses terraform_modules and terraform2",
    });
    const corrected = (query: string) => find(query, "any", list).corrected;
    expect(corrected("haritasi")).toEqual({ haritasi: ["haritası"] });
    expect(corrected("haritalar")).toBeUndefined();
    expect(corrected("развертыание")).toEqual({
      развертыание: ["развертывание"],
    });
    expect(corrected("postgrsql")).toEqual({ postgrsql: ["postgresql"] });
    expect(corrected("teraform")).toEqual({ teraform: ["terraform"] });
    expect(corrected("modles")).toEqual({ modles: ["modules"] });
    expect(corrected("実行企画書")).toBeUndefined();
  });

  it("corrects a phrase, also when skills only have its short form", () => {
    const list = entries({
      build: "Set up CI for a repository",
      client: "Send a request to a server",
      cluster: "Debug k8s pods",
      crm: "Connect a CRM integration",
      review: "Review a PR",
    });
    for (const mode of ["any", "all"] as const) {
      expect(find("pull requets", mode, list)).toEqual({
        names: ["review"],
        corrected: { requets: ["request"] },
      });
      expect(find("continuous integraton", mode, list)).toEqual({
        names: ["build"],
        corrected: { integraton: ["integration"] },
      });
      expect(find("continous integration", mode, list)).toEqual({
        names: ["build"],
        corrected: { continous: ["continuous"] },
      });
      expect(find("kuberntes", mode, list)).toEqual({
        names: ["cluster"],
        corrected: { kuberntes: ["kubernetes"] },
      });
    }
    expect(find("machine lerning", "any", list).corrected).toBeUndefined();
  });

  it("takes the corrected words of a name for the name", () => {
    const list = entries({
      "api-code-review": "Review the code of an API",
      "code-review": "Look at changes",
    });
    expect(find("code reveiw", "any", list).names[0]).toBe("code-review");
  });

  it("only guesses for a word that no skill mentions", () => {
    expect(rankedPage(items, "kubernetes", 0, 10)).not.toHaveProperty(
      "corrected"
    );
    expect(find("kuberntes", "phrase").names).toEqual([]);
    const both = entries({
      right: "Guide for kubernetes",
      wrong: "Guide for kuberntes",
    });
    expect(find("kuberntes", "any", both).names).toEqual(["wrong"]);
  });

  it("needs every other word too when all have to match", () => {
    expect(find("kuberntes helm", "all")).toEqual({
      names: ["clusters"],
      corrected: { kuberntes: ["kubernetes"] },
    });
    for (const query of ["kuberntes tokens", "kuberntes zzzzz", "helm tokens"])
      expect(find(query, "all")).toEqual({ names: [], corrected: undefined });
  });

  it("ranks a word as typed above a guess and shows where the guess is", () => {
    const list = entries({
      guess: `${"intro ".repeat(60)}kubernetes cluster rollback`,
      typed: "Guide for alpha workflows",
    });
    expect(find("alpha kuberntes", "any", list).names).toEqual([
      "typed",
      "guess",
    ]);
    expect(rankedPage(list, "kuberntes", 0, 1).results[0].description).toMatch(
      /^intro .*\.\.\..* kubernetes cluster rollback$/
    );
  });

  it("leaves a long query and long words alone", () => {
    const words = Array.from({ length: 1000 }, (_, i) => `kuberntes${i}`);
    expect(find(["kuberntes", ...words].join(" ")).names).toEqual([]);
    expect(find("k".repeat(50_000)).names).toEqual([]);
    expect(find("漢".repeat(10_000)).names).toEqual([]);
  });
});

describe("a catalog of 40 skills", () => {
  const catalog40 = Object.entries({
    "ts-types": "Strict TypeScript generics and schema validation.",
    "cpp-systems": "Modern C++17 and C++20 systems programming with RAII.",
    "csharp-api": "Build C# and .NET web APIs with async services.",
    "fsharp-fp": "Functional F# domain modeling and parsers.",
    "c-embedded": "Portable ANSI C firmware for microcontrollers.",
    "rust-tokio": "Concurrent Rust async services using Tokio.",
    "python-uv": "Python packaging, virtual environments and wheels with uv.",
    "go-services": "Idiomatic Go goroutines, channels and race detection.",
    "nodejs-perf": "Profile Node.js event loop lag and V8 heap snapshots.",
    "sql-tuning": "Optimize slow PostgreSQL queries and composite indexes.",
    "db-migrations":
      "Zero-downtime PostgreSQL schema migrations and rollbacks.",
    "redis-cache": "Redis caching, TTL policies and distributed locks.",
    "graphql-api":
      "Design GraphQL schemas, pagination and DataLoader batching.",
    "rest-openapi": "REST API guidelines, status codes and OpenAPI 3.1 specs.",
    "react-hooks": "Debug React hooks, stale closures and Suspense boundaries.",
    "vite-bundle":
      "Analyze Vite bundle chunks, tree shaking and code splitting.",
    "playwright-e2e":
      "Reliable Playwright browser end-to-end tests and traces.",
    "web-a11y": "Audit web accessibility, ARIA roles and WCAG contrast.",
    "app-i18n": "Set up internationalization, ICU messages and plural rules.",
    "app-l10n": "Manage localization workflows and locale routing.",
    "k8s-ops": "Troubleshoot Kubernetes pods, Ingress and autoscaling.",
    "docker-build": "Containerize apps with slim multi-stage Docker images.",
    "terraform-iac": "Author modular Terraform HCL and remote state locking.",
    "github-ci": "Fast GitHub Actions CI/CD workflows and caching.",
    observability: "Configure OpenTelemetry observability and Grafana alerts.",
    incidents: "Run live production outages and blameless postmortems.",
    "deploy-check": "Verify production releases, flags and rollback plans.",
    "unit-tests": "Write isolated Vitest and Jest unit tests with mocks.",
    "pr-review": "Inspect pull requests and PR diffs for bugs and edge cases.",
    "owasp-audit": "Audit code for SQL injection, XSS and security flaws.",
    "oauth-auth": "Implement OAuth2 and JWT authentication flows.",
    "gzip-assets": "Configure HTTP asset compression with Brotli and gzip.",
    "cli-install": "Automate package installation scripts across platforms.",
    "app-config": "Manage typed runtime configuration and environment files.",
    "commit-msg": "Draft Conventional Commits messages from staged git diffs.",
    "es-review": "Revisión de código para pull requests en español.",
    "fr-deploy": "Déploiement en production avec plan de retour arrière.",
    "jp-sql": "PostgreSQLの実行計画を分析してクエリを最適化する。",
    "jp-review": "日本語でプルリクエストのコードレビューを行う。",
    "zh-review": "审查代码变更中的潜在缺陷与性能瓶颈。",
  }).map(([name, description]) => ({
    name,
    title: name,
    description,
    source: "/skills",
  }));

  it.each([
    ["write a conventional commit message", "commit-msg"],
    ["fix flaky playwright tests", "playwright-e2e"],
    ["optimize slow postgres query", "sql-tuning"],
    ["review PR#12 for bugs", "pr-review"],
    ["write a postmortem for outage", "incidents"],
    ["design a graphql schema", "graphql-api"],
    ["c++ code", "cpp-systems"],
    ["c++17 smart pointers", "cpp-systems"],
    ["c# async services", "csharp-api"],
    ["f# parsers", "fsharp-fp"],
    ["ansi c firmware", "c-embedded"],
    ["authenticate oauth tokens", "oauth-auth"],
    ["migrate postgres schema", "db-migrations"],
    ["validate typescript schemas", "ts-types"],
    ["configure runtime environment", "app-config"],
    ["containerization", "docker-build"],
    ["install cli packages", "cli-install"],
    ["compress http assets", "gzip-assets"],
    ["accessible aria contrast", "web-a11y"],
    ["k8s pods", "k8s-ops"],
    ["a11y audit", "web-a11y"],
    ["i18n plural rules", "app-i18n"],
    ["l10n locale routing", "app-l10n"],
    ["o11y alerts", "observability"],
    ["kuberntes", "k8s-ops"],
    ["docer", "docker-build"],
    ["authenticaiton", "oauth-auth"],
    ["playwirght", "playwright-e2e"],
    ["terrafom", "terraform-iac"],
    ["graphlq", "graphql-api"],
    ["deploiement en production", "fr-deploy"],
    ["revision de codigo", "es-review"],
    ["PostgreSQL実行計画", "jp-sql"],
    ["日本語のコードレビュー", "jp-review"],
    ["コードのレビュー", "jp-review"],
    ["代码审查性能", "zh-review"],
    ["vite tree shaking", "vite-bundle"],
    ["redis distributed locks", "redis-cache"],
    ["rust tokio async", "rust-tokio"],
    ["github actions workflows", "github-ci"],
    ["review a pull request", "pr-review"],
    ["e2e", "playwright-e2e"],
    ["containerize an application", "docker-build"],
    ["nodejs", "nodejs-perf"],
    ["continuous integration", "github-ci"],
    ["review wcag", "web-a11y"],
    ["audit hcl", "terraform-iac"],
    ["test goroutines", "go-services"],
    ["review heap snapshots", "nodejs-perf"],
  ])("puts the right skill first for %j", (query, expected) => {
    expect(search(query, "any", catalog40)[0]).toBe(expected);
  });
});
