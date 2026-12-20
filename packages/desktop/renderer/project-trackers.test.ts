import { describe, expect, it } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import {
  branchTable,
  linkableProjects,
  projectTrackerState,
  type TrackerContext,
  trackerOptions,
} from "./project-trackers.js";

const K = "github.com/acme/api";
const WS_DEFAULT: Tracker.Workspace = { id: "ws-1", name: "Default" };
const WS_API: Tracker.Workspace = { id: "ws-2", name: "api", projectKey: K };
const WORK = { id: "p-work", label: "Work", sshHost: "github-work" } as Tracker.AccountProfile;
const OTHER = { id: "p-other", label: "Other", sshHost: "github-other" } as Tracker.AccountProfile;

function repo(
  id: string,
  workspaceId: string,
  owner: string,
  name: string,
  environments: Tracker.RepoEnvironmentBranch[] = [],
): Tracker.Repository {
  return {
    id,
    workspaceId,
    owner,
    name,
    label: name,
    accountProfileId: "p",
    environments,
    enabled: true,
  };
}

function ctx(over: Partial<TrackerContext> = {}): TrackerContext {
  return {
    projects: [],
    workspaces: [WS_DEFAULT, WS_API],
    repositories: [],
    profiles: [],
    ...over,
  };
}

describe("trackerOptions", () => {
  it("names a linked tracker by its project and lists it before the others", () => {
    expect(trackerOptions([WS_DEFAULT, WS_API], [{ name: "API Server", key: K }])).toEqual([
      {
        workspaceId: "ws-2",
        label: "API Server",
        group: "projects",
        projectKey: K,
        projectRemoved: false,
      },
      { workspaceId: "ws-1", label: "Default", group: "other", projectRemoved: false },
    ]);
  });
  it("flags a removed project only when the list loaded", () => {
    expect(trackerOptions([WS_API], [])[0]).toMatchObject({
      label: "api",
      group: "projects",
      projectRemoved: true,
    });
    expect(trackerOptions([WS_API], undefined)[0]).toMatchObject({
      label: "api",
      group: "projects",
      projectRemoved: false,
    });
  });
  it("takes the first project on a shared key", () => {
    expect(
      trackerOptions(
        [WS_API],
        [
          { name: "first", key: K },
          { name: "second", key: K },
        ],
      )[0]?.label,
    ).toBe("first");
  });
  it("orders found (project order), removed, then other", () => {
    const a = { id: "a", name: "A", projectKey: "github.com/x/a" };
    const b = { id: "b", name: "B", projectKey: "github.com/x/b" };
    const gone = { id: "g", name: "Gone", projectKey: "github.com/x/g" };
    const out = trackerOptions(
      [WS_DEFAULT, gone, a, b],
      [
        { name: "pb", key: b.projectKey },
        { name: "pa", key: a.projectKey },
      ],
    );
    expect(out.map((o) => o.workspaceId)).toEqual(["b", "a", "g", "ws-1"]);
  });
});

describe("projectTrackerState", () => {
  const web = (key?: string) => ({ projects: [{ name: "web", ...(key ? { key } : {}) }] });
  it("is unsaved for an unsaved row or a project the core does not list", () => {
    expect(projectTrackerState({ name: "new", saved: false }, ctx())).toEqual({ kind: "unsaved" });
    expect(projectTrackerState({ name: "web", saved: true }, ctx())).toEqual({ kind: "unsaved" });
  });
  it("has no origin without a key", () => {
    expect(projectTrackerState({ name: "web", saved: true }, ctx(web()))).toEqual({
      kind: "no-origin",
      reason: "none",
    });
  });
  it("does not match a gitlab key to a tracked acme/api", () => {
    const c = ctx({
      ...web("gitlab.com/acme/api"),
      repositories: [repo("r1", "ws-1", "acme", "api")],
    });
    expect(projectTrackerState({ name: "web", saved: true }, c)).toEqual({
      kind: "no-origin",
      reason: "not-github",
      host: "gitlab.com",
    });
  });
  it("returns the linked tracker, for every project on the key", () => {
    const c = ctx({
      projects: [
        { name: "a", key: K },
        { name: "b", key: K },
      ],
    });
    expect(projectTrackerState({ name: "a", saved: true }, c)).toEqual({
      kind: "tracker",
      workspaceId: "ws-2",
    });
    expect(projectTrackerState({ name: "b", saved: true }, c)).toEqual({
      kind: "tracker",
      workspaceId: "ws-2",
    });
  });
  it("names the holder when the repo is in another linked tracker", () => {
    const c = ctx({
      projects: [
        { name: "API Server", key: K },
        { name: "web", key: "github.com/acme/web" },
      ],
      repositories: [repo("r1", "ws-2", "acme", "web")],
    });
    expect(projectTrackerState({ name: "web", saved: true }, c)).toEqual({
      kind: "in-other",
      workspaceId: "ws-2",
      holder: "API Server",
    });
  });
  it("offers make-this when the repo sits in an unlinked tracker (alias key)", () => {
    const c = ctx({
      ...web("github-work/acme/web"),
      profiles: [WORK],
      repositories: [repo("r1", "ws-1", "ACME", "Web")],
    });
    expect(projectTrackerState({ name: "web", saved: true }, c)).toEqual({
      kind: "make-this",
      workspaceId: "ws-1",
      workspaceName: "Default",
      projectKey: "github-work/acme/web",
    });
  });
  it("sets up with the right profile choice", () => {
    const key = "github.com/acme/new";
    const st = (profiles: Tracker.AccountProfile[]) =>
      projectTrackerState({ name: "web", saved: true }, ctx({ ...web(key), profiles }));
    expect(st([])).toEqual({ kind: "set-up", projectKey: key, profile: { kind: "none" } });
    expect(st([WORK])).toEqual({
      kind: "set-up",
      projectKey: key,
      profile: { kind: "one", profileId: WORK.id },
    });
    expect(st([WORK, OTHER])).toEqual({
      kind: "set-up",
      projectKey: key,
      profile: { kind: "choose" },
    });
    const GH = { id: "p-gh", label: "GH", sshHost: "github.com" } as Tracker.AccountProfile;
    expect(st([GH, WORK])).toEqual({
      kind: "set-up",
      projectKey: key,
      profile: { kind: "choose", preselect: GH.id },
    });
    const aliasKey = "github-work/acme/new";
    expect(
      projectTrackerState(
        { name: "web", saved: true },
        ctx({ ...web(aliasKey), profiles: [WORK, OTHER] }),
      ),
    ).toEqual({
      kind: "set-up",
      projectKey: aliasKey,
      profile: { kind: "one", profileId: WORK.id },
    });
  });
  it("rejects a key with an empty owner", () => {
    expect(projectTrackerState({ name: "web", saved: true }, ctx(web("github.com//api")))).toEqual({
      kind: "no-origin",
      reason: "not-github",
      host: "github.com",
    });
  });
  it("rejects a key with extra segments", () => {
    expect(
      projectTrackerState({ name: "web", saved: true }, ctx(web("github.com/a/b/c"))),
    ).toMatchObject({ kind: "no-origin", reason: "not-github" });
  });
});

describe("linkableProjects", () => {
  it("keeps keyed, unlinked projects, first per key", () => {
    expect(
      linkableProjects(
        [{ name: "a", key: "k/x/y" }, { name: "b", key: "k/x/y" }, { name: "c" }],
        [],
      ),
    ).toEqual([{ name: "a", key: "k/x/y" }]);
    expect(linkableProjects([{ name: "a", key: K }], [WS_API])).toEqual([]);
  });
});

describe("branchTable", () => {
  it("maps each repo's branch per environment, null when unmapped", () => {
    const backend = {
      ...repo("r-backend", "ws-1", "acme", "backend", [
        { environment: "dev", branch: "develop" },
        { environment: "master", branch: "main" },
      ]),
    };
    const other = repo("r-x", "ws-2", "acme", "x");
    const envs = ["dev", "uat", "master"].map((name) => ({ name }) as Tracker.Environment);
    expect(branchTable([backend, other], envs, "ws-1")).toEqual({
      environments: ["dev", "uat", "master"],
      rows: [{ repositoryId: "r-backend", label: "backend", branches: ["develop", null, "main"] }],
    });
  });
});
