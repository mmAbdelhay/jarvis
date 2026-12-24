import type { Brain, BrainReply } from "@jarvis/core";
import type { GitHubRepositoryFacts } from "@jarvis/core/tracker";
import { describe, expect, it, vi } from "vitest";
import { createTrackerAiFill, type AiFillEvent } from "./tracker-ai-fill.js";
import type { TrackerApi } from "./tracker-service.js";

const SECRET = "ghp_SECRET_TOKEN_123";

const origins: Record<string, string | undefined> = {
  "/p/api": `https://octo:${SECRET}@github.com/acme/api.git`,
  "/p/web": "git@github.com:acme/web.git",
  "/p/solo": undefined,
};

const factsOf: Record<string, GitHubRepositoryFacts> = {
  "acme/api": {
    profileId: "me",
    defaultBranch: "main",
    branches: ["main", "develop", "staging"],
    truncated: false,
  },
  "acme/web": {
    profileId: "me",
    defaultBranch: "main",
    branches: ["main", "dev"],
    truncated: false,
  },
};

const fakeTracker = (
  inspect?: (input: { owner: string; name: string }) => Promise<GitHubRepositoryFacts>,
) => {
  const inspected: string[] = [];
  const api = {
    listWorkspaces: async () => [],
    listEnvironments: async () => [],
    listRepositories: async () => [],
    inspectGitHubRepository: async (input: { owner: string; name: string }) => {
      inspected.push(`${input.owner}/${input.name}`);
      if (inspect) return inspect(input);
      const hit = factsOf[`${input.owner}/${input.name}`.toLowerCase()];
      if (!hit) throw new Error("boom");
      return hit;
    },
  } as unknown as Pick<
    TrackerApi,
    "listWorkspaces" | "listEnvironments" | "listRepositories" | "inspectGitHubRepository"
  >;
  return { api, inspected };
};

const reply = (cells: Record<string, string | null>): BrainReply => {
  const cell = (b: string | null) => ({
    branch: b,
    confidence: b === null ? "none" : "sure",
    reason: "model says so",
  });
  const repo = (name: string) => ({
    owner: "acme",
    name,
    cells: Object.fromEntries(Object.entries(cells).map(([e, b]) => [e, cell(b)])),
  });
  const json = JSON.stringify([
    {
      group: "A",
      environments: ["dev", "uat", "prod"],
      repos: [repo("api"), repo("web")],
      suggestions: [],
    },
  ]);
  return { text: `Here you go\n\`\`\`json\n${json}\n\`\`\``, toolCalls: [] };
};

const setup = (
  brain: Brain,
  extra: { timeoutMs?: number; tracker?: ReturnType<typeof fakeTracker> } = {},
) => {
  const tracker = extra.tracker ?? fakeTracker();
  const events: AiFillEvent[] = [];
  const brains: string[] = [];
  const fill = createTrackerAiFill({
    projects: () => ({ api: "/p/api", web: "/p/web", solo: "/p/solo" }),
    originOf: async (path) => origins[path],
    tracker: tracker.api,
    brainFactory: (prompt) => {
      brains.push(prompt);
      return brain;
    },
    ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
  });
  fill.onEvent((e) => events.push(e));
  return { fill, events, brains, tracker };
};

describe("tracker ai fill", () => {
  it("drafts two projects together into one tracker with ai", async () => {
    const ask = vi.fn(async () => reply({ dev: "develop", uat: "staging", prod: "main" }));
    const { fill } = setup({ ask });
    const result = await fill.draft({
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(result.drafted).toBe("ai");
    expect(result.drafts).toHaveLength(1);
    const draft = result.drafts[0];
    expect(draft?.repos.map((r) => r.name)).toEqual(["api", "web"]);
    expect(draft?.repos[0]?.cells["uat"]?.branch).toBe("staging");
    // web has no "develop" branch: the check removes it.
    expect(draft?.repos[1]?.cells["dev"]?.branch).toBeNull();
    const call = ask.mock.calls[0] as unknown as [{ tools: unknown[] }];
    expect(call[0].tools).toEqual([]);
  });

  it("brain timeout → heuristic, drafted heuristic, log says so", async () => {
    const { fill, events } = setup(
      { ask: () => new Promise<BrainReply>(() => undefined) },
      { timeoutMs: 20 },
    );
    const result = await fill.draft({
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(result.drafted).toBe("heuristic");
    expect(result.drafts[0]?.drafted).toBe("heuristic");
    expect(result.drafts[0]?.repos[0]?.cells["prod"]?.branch).toBe("main");
    expect(events.some((e) => e.text.includes("Drafted without AI"))).toBe(true);
  });

  it("brain reply maps prod to a non-existent branch → none", async () => {
    const { fill } = setup({ ask: async () => reply({ dev: null, uat: null, prod: "ghost" }) });
    const result = await fill.draft({
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });
    for (const repo of result.drafts[0]?.repos ?? []) {
      expect(repo.cells["prod"]).toMatchObject({ branch: null, confidence: "none" });
    }
  });

  it("revise resumes the same brain instance", async () => {
    const ask = vi.fn(async () => reply({ dev: "develop", uat: null, prod: "main" }));
    const { fill, brains } = setup({ ask });
    const first = await fill.draft({
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "n",
    });
    const revised = await fill.revise({
      flowId: first.flowId,
      drafts: first.drafts,
      request: "use staging for uat",
    });
    expect(brains).toHaveLength(1);
    expect(ask).toHaveBeenCalledTimes(2);
    const second = (ask.mock.calls[1] as unknown as [{ text: string }])[0].text;
    expect(second).toContain("use staging for uat");
    expect(revised.drafts).toHaveLength(1);
    expect(revised.drafts[0]?.repos[1]?.cells["dev"]?.branch).toBeNull();
  });

  it("project without origin is listed with key null and rejected by draft", async () => {
    const { fill } = setup({ ask: async () => reply({}) });
    const list = await fill.listProjects();
    expect(list.find((p) => p.name === "solo")).toMatchObject({
      key: null,
      owner: null,
      repo: null,
    });
    expect(list.find((p) => p.name === "api")).toMatchObject({
      key: "github.com/acme/api",
      owner: "acme",
      repo: "api",
      inTracker: null,
    });
    await expect(
      fill.draft({ projects: ["solo"], grouping: { mode: "together" }, note: "" }),
    ).rejects.toThrow();
    await expect(
      fill.draft({ projects: ["nope"], grouping: { mode: "together" }, note: "" }),
    ).rejects.toThrow();
  });

  it("log lines contain no token and no credentials in URLs", async () => {
    const { fill, events } = setup({ ask: async () => reply({ prod: "main" }) });
    await fill.draft({ projects: ["api", "web"], grouping: { mode: "together" }, note: "" });
    const text = events.map((e) => e.text).join("\n");
    expect(events.length).toBeGreaterThan(1);
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("octo");
    expect(text).not.toMatch(/\/\/[^/\s]*@/);
  });

  it("a repo that cannot be read becomes No access and the draft still returns", async () => {
    const { fill, events } = setup(
      { ask: async () => reply({}) },
      {
        tracker: fakeTracker(async (input) => {
          if (input.name === "web") throw new Error(`rate limited ${SECRET}`);
          return factsOf["acme/api"] as GitHubRepositoryFacts;
        }),
      },
    );
    const result = await fill.draft({
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(result.drafts[0]?.repos.find((r) => r.name === "web")?.profileId).toBeNull();
    const text = events.map((e) => e.text).join("\n");
    expect(text).toContain("No access");
    expect(text).not.toContain(SECRET);
  });

  it('cancel → pending draft rejects "cancelled"', async () => {
    const never = fakeTracker(() => new Promise<GitHubRepositoryFacts>(() => undefined));
    const { fill, events } = setup({ ask: async () => reply({}) }, { tracker: never });
    const pending = fill.draft({ projects: ["api"], grouping: { mode: "together" }, note: "" });
    const settled = expect(pending).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0));
    const flowId = events[0]?.flowId ?? "";
    fill.cancel(flowId);
    await settled;
  });

  it("keeps an existing tracker's values and its own group's facts only", async () => {
    const base = fakeTracker();
    const api = {
      ...base.api,
      listWorkspaces: async () => [{ id: "w1", name: "Acme", projectKey: "github.com/acme/api" }],
      listEnvironments: async () => [
        { name: "dev", order: 0 },
        { name: "prod", order: 1 },
      ],
      listRepositories: async () => [
        {
          id: "r1",
          workspaceId: "w1",
          owner: "acme",
          name: "api",
          label: "api",
          accountProfileId: "me",
          environments: [{ environment: "prod", branch: "legacy" }],
          enabled: true,
        },
      ],
    } as unknown as typeof base.api;
    const { fill } = setup(
      { ask: async () => reply({ dev: "develop", uat: null, prod: "main" }) },
      { tracker: { api, inspected: base.inspected } },
    );
    expect((await fill.listProjects()).find((p) => p.name === "api")?.inTracker).toEqual({
      workspaceId: "w1",
      name: "Acme",
    });
    const result = await fill.draft({
      projects: ["api", "web"],
      grouping: { mode: "each" },
      note: "",
    });
    const existing = result.drafts.find((d) => d.workspaceId === "w1");
    expect(existing?.repos[0]?.cells["prod"]?.branch).toBe("legacy");
    expect(existing?.repos.map((r) => r.name)).toEqual(["api"]);
    expect(existing?.suggestions.some((s) => s.to === "main")).toBe(true);
  });

  it("a flow idle for an hour expires", async () => {
    let clock = 0;
    const tracker = fakeTracker();
    const fill = createTrackerAiFill({
      projects: () => ({ api: "/p/api" }),
      originOf: async (path) => origins[path],
      tracker: tracker.api,
      brainFactory: () => ({ ask: async () => reply({}) }),
      now: () => clock,
    });
    const first = await fill.draft({ projects: ["api"], grouping: { mode: "together" }, note: "" });
    clock = 61 * 60 * 1000;
    await expect(
      fill.revise({ flowId: first.flowId, drafts: first.drafts, request: "x" }),
    ).rejects.toThrow("expired");
  });
});
