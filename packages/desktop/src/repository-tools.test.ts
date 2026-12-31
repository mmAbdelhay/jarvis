import { mkdtempSync, mkdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitChanges, Session, StartInput } from "@jarvis/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseProjectContexts } from "./project-context.js";
import { createRepositoryTools } from "./repository-tools.js";

const homes: string[] = [];
afterEach(() => {
  for (const path of homes.splice(0)) rmSync(path, { force: true, recursive: true });
});

function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-repos-")));
  homes.push(dir);
  const api = join(dir, "store api"),
    web = join(dir, "web");
  for (const root of [api, web]) mkdirSync(join(root, ".git"), { recursive: true });
  const projects = { dev: api, qa: api, other: web };
  const project = {
    name: "Shop",
    environments: ["dev", "qa"].map((key) => ({ key, name: key, production: false })),
    additionalRepositories: [{ id: "web", name: "Portal", path: web }],
  };
  const contexts = {
    version: 1 as const,
    organizations: [{ id: "o", name: "Group", projects: [project] }],
  };
  const history: Session[] = [];
  const start = vi.fn((input: StartInput) => {
    const session: Session = {
      ...input,
      id: "sid",
      agentId: input.agent.id,
      summary: "",
      startedAt: 0,
      lastActivityAt: 0,
      state: "starting",
    };
    history.push(session);
    return session;
  });
  const create = vi.fn(async (path: string) => ({
    ok: true as const,
    value: { path: `${path}-tree`, branch: "feature" },
  }));
  const remove = vi.fn(async () => ({ ok: true as const, value: null }));
  const open = vi.fn(() => ({ ok: true as const, value: "tab" }));
  const tools = createRepositoryTools({
    config: { projects, contexts, sessions: { importWindowDays: 1 } },
    agents: () => [
      { id: "code", command: "codex" },
      { id: "claude", command: "claude" },
      { id: "other", command: "codex", args: ["--cd", "/"] },
    ],
    sessions: { start, get: () => undefined, list: () => history },
    history: () => history,
    git: { changes: async () => ({ ok: true, value: { branch: "main" } as GitChanges }) },
    worktrees: { create, remove },
    terminal: { open },
    language: "en",
  });
  const launch = {
    project: "qa",
    kind: "agent",
    agent: "code",
    ids: ["primary", "web"],
    isolated: false,
  };
  return { ...tools, project, projects, contexts, api, web, launch, open, start, create, remove };
}

describe("linked repositories", () => {
  it("round trips without copying repositories per environment and rejects ambiguous entries", () => {
    const { contexts, projects, project, api } = fixture();
    expect(parseProjectContexts(contexts, projects)).toEqual(contexts);
    for (const extra of [
      { id: "primary" },
      { name: "Store API" },
      { path: `${api}/` },
      { path: "../web" },
    ]) {
      project.additionalRepositories = [{ id: "web", name: "Portal", path: "/web", ...extra }];
      expect(() => parseProjectContexts(contexts, projects)).toThrow();
    }
  });
  it("starts in selection order with explicit writable roots and a stored environment", async () => {
    const { run, launch, start, web, api } = fixture();
    expect((await run(launch)).ok).toBe(true);
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({
        project: "qa",
        projectPath: api,
        agent: expect.objectContaining({
          vendor: "openai",
          args: ["--sandbox", "workspace-write", "--add-dir", web],
        }),
      }),
    );
    expect((await run({ ...launch, ids: ["web"] })).ok).toBe(true);
    expect(start.mock.calls[1]?.[0]).toMatchObject({
      projectPath: web,
      repositories: [{ id: "web", path: web }],
      agent: { args: ["--sandbox", "workspace-write"] },
    });
  });
  it("rejects arbitrary paths, conflicting CLI options, unsupported subsets and missing folders before worktree creation", async () => {
    const { run, launch, start, create, web } = fixture();
    for (const x of [
      { ids: [] },
      { ids: ["web", "web"] },
      { ids: ["/"] },
      { agent: "other" },
      { agent: "claude", ids: ["web"] },
      { project: "other" },
      { sessionId: "x" },
    ])
      expect((await run({ ...launch, ...x })).ok).toBe(false);
    rmSync(web, { recursive: true });
    expect((await run({ ...launch, isolated: true })).ok).toBe(false);
    expect(start).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });
  it("prepares independent checkouts and rolls back on partial failure without starting in the base folder", async () => {
    const { run, launch, start, create, remove, web, api } = fixture();
    create.mockImplementation(async (path) => {
      if (path === web) throw Error();
      return { ok: true, value: { path: `${api}-tree`, branch: "new" } };
    });
    expect((await run({ ...launch, isolated: true })).ok).toBe(false);
    expect(remove).toHaveBeenCalledWith(`${api}-tree`);
    expect(start).not.toHaveBeenCalled();
  });
  it("opens terminals and Git on the selected checkout, revokes stale handles and preserves session history", async () => {
    const { run, launch, web, open, project, gitTarget } = fixture();
    await run(launch);
    const request = { kind: "changes", project: "qa", id: "web" };
    await run({ ...request, kind: "terminal" });
    expect(open).toHaveBeenCalledWith("qa", web);
    const git = await run(request);
    if (!git.ok || git.value.kind !== "changes") throw Error();
    expect(gitTarget(git.value.id)?.projectPath).toBe(web);
    project.additionalRepositories = [];
    expect(gitTarget(git.value.id)).toBeUndefined();
    expect((await run({ ...request, sessionId: "sid", project: "dev" })).ok).toBe(false);
    const saved = await run({ ...request, sessionId: "sid" });
    if (!saved.ok || saved.value.kind !== "changes") throw Error();
    expect(gitTarget(saved.value.id)?.projectPath).toBe(web);
  });
});
