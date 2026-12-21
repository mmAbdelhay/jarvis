// @vitest-environment jsdom
import type * as Tracker from "@jarvis/core/tracker";
import { describe, expect, it, vi } from "vitest";
import { createProjectTrackerButtons, type ProjectTrackerApi } from "./settings-project-tracker.js";

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });

const profile = (id: string, sshHost: string): Tracker.AccountProfile => ({
  id,
  label: id,
  githubLogin: id,
  tokenSource: "gh",
  sshHost,
  commitName: "n",
  commitEmail: "e@x.test",
  myIdentities: [],
});
const WORK = profile("p-work", "github-work");
const HOME = profile("p-home", "github.com");
const DEFAULT_WS: Tracker.Workspace = { id: "ws-1", name: "Default" };
const repo = (owner: string, name: string, workspaceId: string): Tracker.Repository => ({
  id: `r-${owner}-${name}`,
  workspaceId,
  owner,
  name,
  label: name,
  accountProfileId: "p-work",
  environments: [],
  enabled: true,
});

interface Fixture {
  workspaces: Tracker.Workspace[];
  repositories: Tracker.Repository[];
  profiles: Tracker.AccountProfile[];
  projects: Array<{ name: string; key?: string }>;
}

function setup(fixture: Partial<Fixture> = {}, extra: Partial<ProjectTrackerApi> = {}) {
  const data: Fixture = {
    workspaces: [DEFAULT_WS],
    repositories: [repo("acme", "web", "ws-1")],
    profiles: [WORK],
    projects: [{ name: "new", key: "github.com/acme/new" }],
    ...fixture,
  };
  let listener: (() => void) | undefined;
  const api = {
    trackerListWorkspaces: vi.fn(async () => ok(data.workspaces)),
    trackerListRepositories: vi.fn(async () => ok(data.repositories)),
    trackerListAccountProfiles: vi.fn(async () => ok(data.profiles)),
    collabProjects: vi.fn(async () => data.projects),
    trackerSetUpProjectTracker: vi.fn(async () =>
      ok({
        workspace: { id: "ws-9", name: "new", projectKey: "github.com/acme/new" },
        repository: repo("acme", "new", "ws-9"),
      }),
    ),
    trackerLinkWorkspaceProject: vi.fn(async (id: string, key: string | null) =>
      ok({ id, name: "Default", ...(key === null ? {} : { projectKey: key }) }),
    ),
    trackerUpdateSettings: vi.fn(),
    onTrackerChanged: vi.fn((cb: () => void) => {
      listener = cb;
    }),
    ...extra,
  } as unknown as ProjectTrackerApi & {
    trackerSetUpProjectTracker: ReturnType<typeof vi.fn>;
    trackerLinkWorkspaceProject: ReturnType<typeof vi.fn>;
    collabProjects: ReturnType<typeof vi.fn>;
  };
  const onChange = vi.fn();
  const openTracker = vi.fn();
  const buttons = createProjectTrackerButtons(api, { language: "en", onChange, openTracker });
  const draw = (name: string, saved = true): HTMLElement => {
    const wrap = buttons.button({ name, saved });
    if (wrap === null) throw new Error("no button");
    return wrap;
  };
  const click = (wrap: HTMLElement, index = 0): void => {
    wrap.querySelectorAll("button")[index]?.click();
  };
  return { api, data, buttons, onChange, openTracker, draw, click, push: () => listener?.() };
}
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("project tracker buttons", () => {
  it("shows Set up tracker for an untracked github project and sets it up with the sole profile, then opens it", async () => {
    const t = setup();
    await t.buttons.load();
    const wrap = t.draw("new");
    expect(wrap.querySelector("button")?.textContent).toBe("Set up tracker");
    t.click(wrap);
    await flush();
    expect(t.api.trackerSetUpProjectTracker).toHaveBeenCalledWith({
      projectKey: "github.com/acme/new",
      projectName: "new",
      profileId: "p-work",
    });
    expect(t.openTracker).toHaveBeenCalledWith({ workspaceId: "ws-9" });
  });

  it("a double click sets up once", async () => {
    const t = setup();
    await t.buttons.load();
    const wrap = t.draw("new");
    t.click(wrap);
    t.click(wrap);
    await flush();
    expect(t.api.trackerSetUpProjectTracker).toHaveBeenCalledTimes(1);
  });

  it("on a conflict naming a workspace, opens that one", async () => {
    const t = setup(
      {},
      {
        trackerSetUpProjectTracker: vi.fn(async () => ({
          ok: false as const,
          error: { kind: "conflict" as const, entity: "workspace", id: "ws-2", message: "exists" },
        })),
      },
    );
    await t.buttons.load();
    t.click(t.draw("new"));
    await flush();
    expect(t.openTracker).toHaveBeenCalledWith({ workspaceId: "ws-2" });
  });

  it("shows other failures in a status line, without opening", async () => {
    const t = setup(
      {},
      {
        trackerSetUpProjectTracker: vi.fn(async () => ({
          ok: false as const,
          error: { kind: "other" as const, message: "boom" },
        })),
      },
    );
    await t.buttons.load();
    t.click(t.draw("new"));
    await flush();
    expect(t.openTracker).not.toHaveBeenCalled();
    expect(t.draw("new").querySelector("[role=status]")?.textContent).toBe("Tracker failed: boom");
  });

  it("Make this the project's tracker links Default then opens it", async () => {
    const t = setup({
      projects: [{ name: "web", key: "github.com/acme/web" }],
    });
    await t.buttons.load();
    const wrap = t.draw("web");
    expect(wrap.querySelector("button")?.textContent).toBe("Make this the project's tracker");
    t.click(wrap);
    await flush();
    expect(t.api.trackerLinkWorkspaceProject).toHaveBeenCalledWith("ws-1", "github.com/acme/web");
    expect(t.openTracker).toHaveBeenCalledWith({ workspaceId: "ws-1" });
  });

  it("asks which profile with two, preselecting the alias's", async () => {
    const t = setup({ profiles: [WORK, HOME] });
    await t.buttons.load();
    t.click(t.draw("new"));
    const wrap = t.draw("new");
    const select = wrap.querySelector("select");
    expect(select?.value).toBe("p-home");
    expect(t.api.trackerSetUpProjectTracker).not.toHaveBeenCalled();
    if (select === null) throw new Error("no select");
    select.value = "p-work";
    select.dispatchEvent(new Event("change"));
    t.click(wrap, 1);
    await flush();
    expect(t.api.trackerSetUpProjectTracker).toHaveBeenCalledWith({
      projectKey: "github.com/acme/new",
      projectName: "new",
      profileId: "p-work",
    });
  });

  it("an SSH-alias key with two profiles sets up directly with the alias profile", async () => {
    const t = setup({
      profiles: [WORK, HOME],
      projects: [{ name: "new", key: "github-work/acme/new" }],
    });
    await t.buttons.load();
    const wrap = t.draw("new");
    t.click(wrap);
    await flush();
    expect(wrap.querySelector("select")).toBeNull();
    expect(t.api.trackerSetUpProjectTracker).toHaveBeenCalledWith({
      projectKey: "github-work/acme/new",
      projectName: "new",
      profileId: "p-work",
    });
  });

  it("a repo inside another project's tracker shows In {holder}'s tracker and opens it", async () => {
    const t = setup({
      workspaces: [DEFAULT_WS, { id: "ws-3", name: "x", projectKey: "github.com/acme/other" }],
      repositories: [repo("acme", "new", "ws-3")],
      projects: [
        { name: "other", key: "github.com/acme/other" },
        { name: "new", key: "github.com/acme/new" },
      ],
    });
    await t.buttons.load();
    const wrap = t.draw("new");
    expect(wrap.querySelector("button")?.textContent).toBe("In other's tracker");
    t.click(wrap);
    expect(t.openTracker).toHaveBeenCalledWith({ workspaceId: "ws-3" });
  });

  it("the button drawn while a set-up is pending is disabled", async () => {
    const t = setup();
    await t.buttons.load();
    t.click(t.draw("new"));
    expect(t.draw("new").querySelector("button")?.disabled).toBe(true);
    await flush();
  });

  it("a row drawn unsaved becomes Set up tracker once drawn saved and loaded again", async () => {
    const t = setup();
    await t.buttons.load();
    expect(t.draw("new", false).querySelector("button")?.textContent).toBe("Set up tracker");
    expect(t.draw("new", false).querySelector("button")?.disabled).toBe(true);
    t.onChange.mockClear();
    t.draw("new", true);
    await t.buttons.load();
    expect(t.draw("new").querySelector("button")?.disabled).toBe(false);
  });

  it("survives a rejected tracker read and still redraws after a write", async () => {
    const t = setup();
    await t.buttons.load();
    (t.api.trackerListWorkspaces as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("ipc down"),
    );
    t.click(t.draw("new"));
    await flush();
    expect(t.openTracker).toHaveBeenCalled();
    expect(t.onChange).toHaveBeenCalled();
  });

  it("Cancel closes the picker", async () => {
    const t = setup({ profiles: [WORK, HOME] });
    await t.buttons.load();
    t.click(t.draw("new"));
    t.click(t.draw("new"), 2);
    expect(t.draw("new").querySelector("select")).toBeNull();
  });

  it("with no profile, opens the profiles card first", async () => {
    const t = setup({ profiles: [] });
    await t.buttons.load();
    t.click(t.draw("new"));
    expect(t.openTracker).toHaveBeenCalledWith({ addProfileFor: "new" });
    expect(t.api.trackerSetUpProjectTracker).not.toHaveBeenCalled();
  });

  it("a linked project opens its tracker", async () => {
    const t = setup({
      workspaces: [DEFAULT_WS, { id: "ws-3", name: "x", projectKey: "github.com/acme/new" }],
    });
    await t.buttons.load();
    const wrap = t.draw("new");
    expect(wrap.querySelector("button")?.textContent).toBe("Tracker");
    t.click(wrap);
    expect(t.openTracker).toHaveBeenCalledWith({ workspaceId: "ws-3" });
  });

  it("an unsaved row is disabled with 'Save settings first'", async () => {
    const t = setup();
    await t.buttons.load();
    const button = t.draw("new", false).querySelector("button");
    expect(button?.disabled).toBe(true);
    expect(button?.title).toBe("Save settings first");
    const described = button?.getAttribute("aria-describedby");
    expect(described).toMatch(/^project-tracker-note-/);
  });

  it("no origin: disabled, says why", async () => {
    const t = setup({ projects: [{ name: "plain" }] });
    await t.buttons.load();
    const button = t.draw("plain").querySelector("button");
    expect(button?.disabled).toBe(true);
    expect(button?.title).toBe("This project has no GitHub origin");
  });

  it("is a disabled Tracker button until the first load completes", () => {
    const t = setup();
    const button = t.draw("new").querySelector("button");
    expect(button?.disabled).toBe(true);
    expect(button?.textContent).toBe("Tracker");
  });

  it("returns null without the tracker API", () => {
    const buttons = createProjectTrackerButtons(
      {},
      { language: "en", onChange: vi.fn(), openTracker: vi.fn() },
    );
    expect(buttons.button({ name: "a", saved: true })).toBeNull();
  });

  it("a tracker push that changes nothing calls neither collabProjects nor onChange", async () => {
    const t = setup();
    await t.buttons.load();
    t.draw("new");
    expect(t.onChange).toHaveBeenCalledTimes(1);
    t.push();
    await flush();
    expect(t.api.collabProjects).toHaveBeenCalledTimes(1);
    expect(t.onChange).toHaveBeenCalledTimes(1);
  });

  it("a push that links the project redraws once with Tracker", async () => {
    const t = setup();
    await t.buttons.load();
    t.draw("new");
    t.data.workspaces = [
      DEFAULT_WS,
      { id: "ws-9", name: "new", projectKey: "github.com/acme/new" },
    ];
    t.push();
    await flush();
    expect(t.onChange).toHaveBeenCalledTimes(2);
    expect(t.draw("new").querySelector("button")?.textContent).toBe("Tracker");
  });
});
