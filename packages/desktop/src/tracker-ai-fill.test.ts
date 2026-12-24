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
    listAccountProfiles: async () => [
      { id: "me", label: "Work", githubLogin: "work-login" },
      { id: "nologin", label: "Side label", githubLogin: "" },
    ],
    inspectGitHubRepository: async (input: { owner: string; name: string }) => {
      inspected.push(`${input.owner}/${input.name}`);
      if (inspect) return inspect(input);
      const hit = factsOf[`${input.owner}/${input.name}`.toLowerCase()];
      if (!hit) throw new Error("boom");
      return hit;
    },
  } as unknown as Pick<
    TrackerApi,
    | "listWorkspaces"
    | "listEnvironments"
    | "listRepositories"
    | "inspectGitHubRepository"
    | "listAccountProfiles"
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
  extra: {
    timeoutMs?: number;
    tracker?: ReturnType<typeof fakeTracker>;
    factory?: () => Brain;
  } = {},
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
      return extra.factory ? extra.factory() : brain;
    },
    ...(extra.timeoutMs === undefined ? {} : { timeoutMs: extra.timeoutMs }),
  });
  fill.onEvent((e) => events.push(e));
  return { fill, events, brains, tracker };
};

let flowCount = 0;
const fid = (): string => `flow-${++flowCount}`;

describe("tracker ai fill", () => {
  it("drafts two projects together into one tracker with ai", async () => {
    const ask = vi.fn(async () => reply({ dev: "develop", uat: "staging", prod: "main" }));
    const { fill } = setup({ ask });
    const result = await fill.draft({
      flowId: fid(),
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

  it("returns each readable repo's real branches (draft and revise)", async () => {
    const { fill } = setup({ ask: async () => reply({ prod: "main" }) });
    const first = await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    const key = Object.keys(first.facts)[0] ?? "";
    expect(key).toMatch(/\/api$/);
    expect(first.facts[key]?.branches).toContain("main");
    expect(typeof first.facts[key]?.truncated).toBe("boolean");
    const revised = await fill.revise({ flowId: first.flowId, drafts: first.drafts, request: "x" });
    expect(revised.facts).toEqual(first.facts);
  });

  it("a cancel that arrives before the draft makes it reject 'cancelled' without reading anything", async () => {
    const ask = vi.fn(async () => reply({ prod: "main" }));
    const { fill, tracker } = setup({ ask });
    fill.cancel("early-1");
    await expect(
      fill.draft({
        flowId: "early-1",
        projects: ["api"],
        grouping: { mode: "together" },
        note: "",
      }),
    ).rejects.toThrow("cancelled");
    expect(ask).not.toHaveBeenCalled();
    expect(tracker.inspected).toEqual([]);
    // The id is spent: a later draft with it runs.
    const again = await fill.draft({
      flowId: "early-1",
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(again.flowId).toBe("early-1");
  });

  it("a second draft with a live flow id is rejected", async () => {
    const gate = new Promise<BrainReply>(() => undefined);
    const { fill } = setup({ ask: () => gate }, { timeoutMs: 5_000 });
    const first = fill.draft({
      flowId: "dup",
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    await expect(
      fill.draft({ flowId: "dup", projects: ["api"], grouping: { mode: "together" }, note: "" }),
    ).rejects.toThrow(/fill:busy/);
    fill.cancel("dup");
    await expect(first).rejects.toThrow("cancelled");
  });

  it("cancelling right after the draft starts, before its first await settles, rejects it", async () => {
    const ask = vi.fn(async () => reply({ prod: "main" }));
    const { fill, tracker } = setup({ ask });
    const pending = fill.draft({
      flowId: "quick",
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    fill.cancel("quick");
    await expect(pending).rejects.toThrow("cancelled");
    expect(ask).not.toHaveBeenCalled();
    expect(tracker.inspected).toEqual([]);
  });

  it("brain timeout → heuristic, drafted heuristic, log says so", async () => {
    const { fill, events } = setup(
      { ask: () => new Promise<BrainReply>(() => undefined) },
      { timeoutMs: 20 },
    );
    const result = await fill.draft({
      flowId: fid(),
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
      flowId: fid(),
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
      flowId: fid(),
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
      fill.draft({ flowId: fid(), projects: ["solo"], grouping: { mode: "together" }, note: "" }),
    ).rejects.toThrow();
    await expect(
      fill.draft({ flowId: fid(), projects: ["nope"], grouping: { mode: "together" }, note: "" }),
    ).rejects.toThrow();
  });

  it("log lines contain no token and no credentials in URLs", async () => {
    const { fill, events } = setup({ ask: async () => reply({ prod: "main" }) });
    await fill.draft({
      flowId: fid(),
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });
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
      flowId: fid(),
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
    const pending = fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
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
      flowId: fid(),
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
    const first = await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    clock = 61 * 60 * 1000;
    await expect(
      fill.revise({ flowId: first.flowId, drafts: first.drafts, request: "x" }),
    ).rejects.toThrow("expired");
  });

  it("after a timeout, revise asks a NEW brain instance", async () => {
    const hung: Brain = { ask: vi.fn(() => new Promise<BrainReply>(() => undefined)) };
    const fresh: Brain = { ask: vi.fn(async () => reply({ prod: "main" })) };
    const made: Brain[] = [];
    const { fill } = setup(hung, {
      timeoutMs: 20,
      factory: () => {
        const b = made.length === 0 ? hung : fresh;
        made.push(b);
        return b;
      },
    });
    const first = await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(first.drafted).toBe("heuristic");
    const revised = await fill.revise({ flowId: first.flowId, drafts: first.drafts, request: "x" });
    expect(made).toHaveLength(2);
    expect(fresh.ask).toHaveBeenCalledTimes(1);
    expect(hung.ask).toHaveBeenCalledTimes(1);
    expect(revised.drafted).toBe("ai");
  });

  it("a project sharing an already-read repo still gets a log line", async () => {
    const { fill, events } = setup({ ask: async () => reply({}) });
    const dup = createTrackerAiFill({
      projects: () => ({ api: "/p/api", api2: "/p/api" }),
      originOf: async (path) => origins[path],
      tracker: fakeTracker().api,
      brainFactory: () => ({ ask: async () => reply({}) }),
    });
    const lines: string[] = [];
    dup.onEvent((e) => lines.push(e.text));
    await dup.draft({
      flowId: fid(),
      projects: ["api", "api2"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(lines.some((l) => l.startsWith("api2: same repo as api"))).toBe(true);
    void fill;
    void events;
  });

  it("shows the profile's GitHub login, falling back to its label", async () => {
    const { fill, events } = setup({ ask: async () => reply({}) });
    await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(events.map((e) => e.text).join("\n")).toContain("work-login");
    const t = fakeTracker(async () => ({
      ...(factsOf["acme/api"] as GitHubRepositoryFacts),
      profileId: "nologin",
    }));
    const s2 = setup({ ask: async () => reply({}) }, { tracker: t });
    await s2.fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(s2.events.map((e) => e.text).join("\n")).toContain("Side label");
  });

  it("a throwing listener cannot break the flow", async () => {
    const { fill, events } = setup({ ask: async () => reply({ prod: "main" }) });
    fill.onEvent(() => {
      throw new Error("listener broke");
    });
    const result = await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(result.drafts).toHaveLength(1);
    expect(events.length).toBeGreaterThan(1);
  });

  it("a failed revise returns the unchanged drafts with the previous drafted value", async () => {
    let calls = 0;
    const { fill } = setup({
      ask: async () => {
        calls += 1;
        if (calls > 1) throw new Error("brain down");
        return reply({ prod: "main" });
      },
    });
    const first = await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(first.drafted).toBe("ai");
    const revised = await fill.revise({ flowId: first.flowId, drafts: first.drafts, request: "x" });
    expect(revised.drafted).toBe("ai");
    expect(revised.drafts).toEqual(first.drafts);
  });

  it.each([
    ["prose", async () => ({ text: "Sure, prod is main.", toolCalls: [] })],
    ["broken json", async () => ({ text: "```json\n[{oops\n```", toolCalls: [] })],
    [
      "a rejection",
      async (): Promise<BrainReply> => {
        throw new Error("down");
      },
    ],
  ])("brain answers with %s → full heuristic drafts", async (_name, ask) => {
    const { fill } = setup({ ask });
    const result = await fill.draft({
      flowId: fid(),
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(result.drafted).toBe("heuristic");
    expect(result.drafts).toHaveLength(1);
    expect(result.drafts[0]?.repos).toHaveLength(2);
    expect(result.drafts[0]?.repos[0]?.cells["prod"]?.branch).toBe("main");
  });
});

describe("final review: codes, errors and Ask keeping the user's choices", () => {
  const draftOf = async (fill: ReturnType<typeof setup>["fill"]) =>
    fill.draft({
      flowId: fid(),
      projects: ["api", "web"],
      grouping: { mode: "together" },
      note: "",
    });

  it("I7: every log line carries a code and params, with the English text unchanged", async () => {
    const { fill, events } = setup({ ask: async () => reply({ dev: "develop", prod: "main" }) });
    await draftOf(fill);
    const byCode = (code: string) => events.find((e) => e.code === code);
    expect(byCode("reading")).toMatchObject({ params: { count: 2 }, text: "Reading 2 projects" });
    expect(byCode("repo-read")?.params).toMatchObject({
      project: "api",
      key: "github.com/acme/api",
      count: 3,
      login: "work-login",
    });
    expect(byCode("asking")?.text).toBe("Asking the AI to refine the drafts");
    expect(events.every((e) => e.code !== undefined)).toBe(true);
  });
  it("I7: unreadable repos, duplicates and the heuristic fallback are coded", async () => {
    const { fill, events } = setup({ ask: async () => ({ text: "prose", toolCalls: [] }) });
    await fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(events.map((e) => e.code)).toContain("no-ai");
    const dup = setup(
      { ask: async () => reply({}) },
      {
        tracker: fakeTracker(async () => {
          throw new Error("secret detail");
        }),
      },
    );
    await dup.fill.draft({
      flowId: fid(),
      projects: ["api"],
      grouping: { mode: "together" },
      note: "",
    });
    expect(dup.events.find((e) => e.code === "repo-unreadable")?.params).toMatchObject({
      project: "api",
      key: "github.com/acme/api",
    });
  });
  it("I7: refused requests throw codes the window can translate", async () => {
    const { fill } = setup({ ask: async () => reply({}) });
    const base = { grouping: { mode: "together" as const }, note: "" };
    await expect(fill.draft({ flowId: fid(), projects: ["ghost"], ...base })).rejects.toThrow(
      "fill:unknown-project:ghost",
    );
    await expect(fill.draft({ flowId: fid(), projects: ["solo"], ...base })).rejects.toThrow(
      "fill:no-origin:solo",
    );
    await expect(fill.draft({ flowId: fid(), projects: [], ...base })).rejects.toThrow(
      "fill:no-projects",
    );
    await expect(fill.revise({ flowId: "nope", drafts: [], request: "x" })).rejects.toThrow(
      "fill:expired",
    );
  });

  const tick = (drafts: Awaited<ReturnType<typeof draftOf>>["drafts"]) => {
    const window = structuredClone(drafts);
    const d = window[0]!;
    d.suggestions = [
      {
        kind: "branch",
        target: "acme/api:uat",
        from: "staging",
        to: "develop",
        reason: "r",
        accepted: true,
      },
    ];
    d.repos[0]!.profileId = "nologin";
    return window;
  };
  it("I2: a successful Ask keeps a ticked suggestion the model left out, and the chosen account", async () => {
    const { fill } = setup({
      ask: async () => reply({ dev: "develop", uat: "staging", prod: "main" }),
    });
    const first = await draftOf(fill);
    const revised = await fill.revise({
      flowId: first.flowId,
      drafts: tick(first.drafts),
      request: "x",
    });
    expect(revised.drafted).toBe("ai");
    expect(revised.drafts[0]?.suggestions).toEqual([
      expect.objectContaining({ target: "acme/api:uat", to: "develop", accepted: true }),
    ]);
    expect(revised.drafts[0]?.repos[0]?.profileId).toBe("nologin");
  });
  it("I2: a failed Ask changes nothing: ticks and accounts stay", async () => {
    let calls = 0;
    const { fill } = setup({
      ask: async () =>
        ++calls === 1
          ? reply({ dev: "develop", uat: "staging", prod: "main" })
          : { text: "prose", toolCalls: [] },
    });
    const first = await draftOf(fill);
    const revised = await fill.revise({
      flowId: first.flowId,
      drafts: tick(first.drafts),
      request: "x",
    });
    expect(revised.drafts[0]?.suggestions.map((s) => s.accepted)).toEqual([true]);
    expect(revised.drafts[0]?.repos[0]?.profileId).toBe("nologin");
  });
  it("M2: a profile suggestion for an account that does not exist never reaches the window", async () => {
    let calls = 0;
    const { fill } = setup({
      ask: async () =>
        ++calls === 1 ? reply({ dev: "develop", prod: "main" }) : { text: "prose", toolCalls: [] },
    });
    const first = await draftOf(fill);
    const window = structuredClone(first.drafts);
    window[0]!.suggestions = [
      { kind: "profile", target: "acme/api", from: "me", to: "ghost", reason: "r", accepted: true },
    ];
    const revised = await fill.revise({ flowId: first.flowId, drafts: window, request: "x" });
    expect(revised.drafts[0]?.suggestions).toEqual([]);
  });
});
