// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as Tracker from "@jarvis/core/tracker";
import { renderTrackerSettings, type TrackerSettingsApi } from "./settings-tracker.js";
import { showView } from "./views.js";

// Settings → Tracker (PT catalog §4.11-4.15) over a fake tracker that keeps its own store, so
// each flow reads back what it wrote. The cases mirror PT's renderer tests
// (views/settings/*.test.ts, components/settings/app/app-settings-cards.test.ts).

type Result<T> = Tracker.TrackerResult<T>;
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const fail = (error: Tracker.TrackerError): Result<never> => ({ ok: false, error });

const SETTINGS: Tracker.AppSettings = {
  syncIntervalMinutes: 3,
  branchExclusions: [],
  staleAfterDays: 30,
  doneAfterDays: 14,
  copyBranchPattern: "{branch}--{env}",
  firstSyncWindowDays: 90,
  agentWriteApproval: "user",
  kindLabelMap: { bug: "bug", hotfix: "hotfix" },
  kindBranchPrefixes: {
    feature: ["feature/", "feat/"],
    bug: ["fix/", "bug/"],
    hotfix: ["hotfix/"],
  },
  patchIdOverlapThreshold: 0.8,
  mcpEnabled: false,
  mcpPort: 47831,
  mcpOrganise: false,
  startAtLogin: false,
  keepRunningInTray: true,
  firstRunDone: false,
  theme: "system",
  openWorkspaceId: null,
};

const WORK: Tracker.AccountProfile = {
  id: "p-work",
  label: "work",
  githubLogin: "octo-work",
  tokenSource: "gh",
  sshHost: "github-work",
  commitName: "Octo Cat",
  commitEmail: "octo@work.test",
  myIdentities: ["octo-work"],
};

const PASTED: Tracker.AccountProfile = {
  id: "p-home",
  label: "home",
  githubLogin: "octo-home",
  tokenSource: "keychain",
  sshHost: "github.com",
  commitName: "Octo",
  commitEmail: "octo@home.test",
  myIdentities: [],
};

const BACKEND: Tracker.Repository = {
  id: "r-backend",
  workspaceId: "ws-1",
  owner: "acme",
  name: "backend",
  label: "backend",
  accountProfileId: "p-work",
  environments: [
    { environment: "dev", branch: "develop" },
    { environment: "master", branch: "main" },
  ],
  enabled: false,
};

const PASSED_CHECK: Tracker.RepositoryAccessCheck = {
  repositoryId: "r-backend",
  checkedAt: "2026-12-01T10:00:00.000Z",
  passed: true,
  parts: {
    api: { passed: true, message: "API as octo-work, push allowed" },
    ssh: { passed: true, message: "SSH as octo-work" },
    remote: { passed: true, message: "git ls-remote answered" },
  },
  apiLogin: "octo-work",
  sshLogin: "octo-work",
  canPush: true,
  message: "API as octo-work ✓, SSH as octo-work ✓, push ✓",
};

const FAILED_CHECK: Tracker.RepositoryAccessCheck = {
  ...PASSED_CHECK,
  passed: false,
  parts: {
    api: { passed: true, message: "API as octo-work, push allowed" },
    ssh: {
      passed: false,
      message: "No SSH key answers for github-work. Add a Host github-work entry to ~/.ssh/config.",
      reason: "no-key",
    },
    remote: { passed: false, message: "git ls-remote failed", reason: "permission-denied" },
  },
  sshLogin: undefined,
  message: "API as octo-work ✓, SSH ✗, push ✓",
};

type Seed = {
  settings?: Partial<Tracker.AppSettings>;
  profiles?: Tracker.AccountProfile[];
  repositories?: Tracker.Repository[];
  workspaces?: Tracker.Workspace[];
  environments?: Record<string, Tracker.Environment[]>;
  tokens?: Record<string, boolean>;
  checks?: Record<string, Tracker.RepositoryAccessCheck>;
  overrides?: Tracker.ApprovalOverrides;
};

function fakeTracker(seed: Seed = {}) {
  const store = {
    settings: { ...structuredClone(SETTINGS), ...seed.settings },
    profiles: structuredClone(seed.profiles ?? [WORK]),
    repositories: structuredClone(seed.repositories ?? [BACKEND]),
    workspaces: structuredClone(seed.workspaces ?? [{ id: "ws-1", name: "Default" }]),
    environments: structuredClone(
      seed.environments ?? {
        "ws-1": [
          { workspaceId: "ws-1", name: "dev", order: 0 },
          { workspaceId: "ws-1", name: "uat", order: 1 },
          { workspaceId: "ws-1", name: "master", order: 2 },
        ],
      },
    ),
    tokens: new Map(Object.entries(seed.tokens ?? {})),
    checks: new Map(Object.entries(seed.checks ?? {})),
    overrides: structuredClone(seed.overrides ?? { byRepository: {}, byKind: {} }),
  };
  let pushed: (() => void) | undefined;
  let next = 1;
  const ws = (id?: string) => id ?? store.workspaces[0]?.id ?? "ws-1";
  const api = {
    trackerGetSettings: vi.fn(async () => ok(structuredClone(store.settings))),
    trackerUpdateSettings: vi.fn(async (partial: Partial<Tracker.AppSettings>) => {
      Object.assign(store.settings, partial);
      return ok(structuredClone(store.settings));
    }),
    trackerListAccountProfiles: vi.fn(async () => ok(structuredClone(store.profiles))),
    trackerAddAccountProfile: vi.fn(async (input: Tracker.AccountProfileInput) => {
      const profile = { id: `p-${next++}`, ...input };
      store.profiles.push(profile);
      return ok(structuredClone(profile));
    }),
    trackerUpdateAccountProfile: vi.fn(
      async (id: string, changes: Tracker.AccountProfileUpdate) => {
        const profile = store.profiles.find((p) => p.id === id);
        if (profile === undefined) return fail({ kind: "not-found", message: "gone" });
        Object.assign(profile, changes);
        return ok(structuredClone(profile));
      },
    ),
    trackerRemoveAccountProfile: vi.fn(async (id: string) => {
      store.profiles = store.profiles.filter((p) => p.id !== id);
      return ok(undefined);
    }),
    trackerListGhAccounts: vi.fn(async () =>
      ok<Tracker.GhAccount[]>([
        {
          login: "octo-work",
          host: "github.com",
          active: true,
          scopes: ["repo"],
          state: "success",
        },
        { login: "octo-old", host: "github.com", active: false, scopes: [], state: "error" },
      ]),
    ),
    trackerSetProfileToken: vi.fn(async (id: string, _token: string) => {
      store.tokens.set(id, true);
      return ok(undefined);
    }),
    trackerClearProfileToken: vi.fn(async (id: string) => {
      store.tokens.set(id, false);
      return ok(undefined);
    }),
    trackerHasProfileToken: vi.fn(async (id: string) => ok(store.tokens.get(id) ?? false)),
    trackerCheckRepositoryAccess: vi.fn(async (id: string) => {
      const check = { ...PASSED_CHECK, repositoryId: id };
      store.checks.set(id, check);
      const repo = store.repositories.find((r) => r.id === id);
      if (repo !== undefined) repo.enabled = true;
      return ok(structuredClone(check));
    }),
    trackerGetRepositoryAccessCheck: vi.fn(async (id: string) =>
      ok(structuredClone(store.checks.get(id))),
    ),
    trackerDisableRepository: vi.fn(async (id: string) => {
      const repo = store.repositories.find((r) => r.id === id);
      if (repo === undefined) return fail({ kind: "not-found", message: "gone" });
      repo.enabled = false;
      return ok(structuredClone(repo));
    }),
    trackerListRepositories: vi.fn(async () => ok(structuredClone(store.repositories))),
    trackerAddRepository: vi.fn(async (input: Tracker.RepositoryInput) => {
      const repo: Tracker.Repository = {
        id: `r-${next++}`,
        workspaceId: ws(input.workspaceId),
        owner: input.owner,
        name: input.name,
        label: input.label,
        accountProfileId: input.accountProfileId,
        ...(input.remoteUrl === undefined ? {} : { remoteUrl: input.remoteUrl }),
        ...(input.order === undefined ? {} : { order: input.order }),
        environments: input.environments ?? [],
        enabled: false,
      };
      store.repositories.push(repo);
      return ok(structuredClone(repo));
    }),
    trackerUpdateRepository: vi.fn(async (id: string, changes: Tracker.RepositoryUpdate) => {
      const repo = store.repositories.find((r) => r.id === id);
      if (repo === undefined) return fail({ kind: "not-found", message: "gone" });
      for (const [key, value] of Object.entries(changes)) {
        if (value === null) delete (repo as unknown as Record<string, unknown>)[key];
        else (repo as unknown as Record<string, unknown>)[key] = value;
      }
      return ok<Tracker.RepositoryUpdateResult>({ repository: structuredClone(repo) });
    }),
    trackerSetRepositoryEnvironments: vi.fn(
      async (id: string, mapping: Tracker.RepoEnvironmentBranch[]) => {
        const repo = store.repositories.find((r) => r.id === id);
        if (repo === undefined) return fail({ kind: "not-found", message: "gone" });
        repo.environments = mapping;
        return ok(structuredClone(repo));
      },
    ),
    trackerRemoveRepository: vi.fn(async (id: string) => {
      store.repositories = store.repositories.filter((r) => r.id !== id);
      return ok(undefined);
    }),
    trackerGetAllSyncStatus: vi.fn(async () =>
      ok<Tracker.RepositorySyncOverview[]>(
        store.repositories.map((r) => ({
          repositoryId: r.id,
          label: r.label,
          owner: r.owner,
          name: r.name,
          enabled: r.enabled,
        })),
      ),
    ),
    trackerListWorkspaces: vi.fn(async () => ok(structuredClone(store.workspaces))),
    trackerCreateWorkspace: vi.fn(async (name: string) => {
      const workspace = { id: `ws-${next++}`, name };
      store.workspaces.push(workspace);
      store.environments[workspace.id] = [];
      return ok(structuredClone(workspace));
    }),
    trackerLinkWorkspaceProject: vi.fn(async (id: string, projectKey: string | null) => {
      const workspace = store.workspaces.find((w) => w.id === id);
      if (workspace === undefined) return fail({ kind: "not-found", message: "gone" });
      if (projectKey === null) delete workspace.projectKey;
      else workspace.projectKey = projectKey;
      return ok(structuredClone(workspace));
    }),
    trackerRenameWorkspace: vi.fn(async (id: string, name: string) => {
      const workspace = store.workspaces.find((w) => w.id === id);
      if (workspace === undefined) return fail({ kind: "not-found", message: "gone" });
      workspace.name = name;
      return ok(structuredClone(workspace));
    }),
    trackerGetWorkspaceContents: vi.fn(async (id: string) =>
      ok<Tracker.WorkspaceContents>({
        repositories: store.repositories.filter((r) => r.workspaceId === id).length,
        features: 0,
      }),
    ),
    trackerDeleteWorkspace: vi.fn(async (id: string) => {
      store.workspaces = store.workspaces.filter((w) => w.id !== id);
      return ok(undefined);
    }),
    trackerListEnvironments: vi.fn(async (workspaceId?: string) =>
      ok(structuredClone(store.environments[ws(workspaceId)] ?? [])),
    ),
    trackerUpdateEnvironments: vi.fn(async (list: Tracker.Environment[], workspaceId?: string) => {
      const id = ws(workspaceId);
      store.environments[id] = list.map((e, order) => ({ ...e, workspaceId: id, order }));
      return ok(structuredClone(store.environments[id] ?? []));
    }),
    trackerRenameEnvironment: vi.fn(async (from: string, to: string, workspaceId?: string) => {
      const list = store.environments[ws(workspaceId)] ?? [];
      const env = list.find((e) => e.name === from);
      if (env === undefined) return fail({ kind: "not-found", message: `No environment ${from}` });
      env.name = to;
      for (const repo of store.repositories) {
        for (const entry of repo.environments)
          if (entry.environment === from) entry.environment = to;
      }
      return ok(structuredClone(list));
    }),
    // P4: as core stores them, null clearing (PT approval-modes).
    trackerGetApprovalOverrides: vi.fn(async () => ok(structuredClone(store.overrides))),
    trackerUpdateApprovalOverrides: vi.fn(async (update: Tracker.ApprovalOverridesUpdate) => {
      const apply = (into: Record<string, unknown>, changes: Record<string, unknown> = {}) => {
        for (const [id, mode] of Object.entries(changes)) {
          if (mode === null) delete into[id];
          else into[id] = mode;
        }
      };
      apply(store.overrides.byRepository, update.byRepository);
      apply(store.overrides.byKind, update.byKind);
      return ok<Tracker.ApprovalOverrides>(structuredClone(store.overrides));
    }),
    onTrackerChanged: vi.fn((cb: () => void) => {
      pushed = cb;
    }),
    trackerGhStatus: vi.fn(async () =>
      ok<{ installed: boolean; path?: string }>({ installed: true, path: "/opt/homebrew/bin/gh" }),
    ),
    trackerAiFillProjects: vi.fn(async () =>
      ok([
        {
          name: "portal",
          key: "github.com/acme/portal",
          owner: "acme",
          repo: "portal",
          inTracker: null,
        },
        {
          name: "backend",
          key: "github.com/acme/backend",
          owner: "acme",
          repo: "backend",
          inTracker: null,
        },
      ]),
    ),
    trackerAiFillDraft: vi.fn(),
    trackerAiFillRevise: vi.fn(),
    trackerAiFillCancel: vi.fn(async () => ok(undefined)),
    trackerApplyTrackerDrafts: vi.fn(),
    onTrackerAiFillEvent: vi.fn(() => () => undefined),
    collabProjects: vi.fn(async () => [
      { name: "portal", key: "github.com/acme/portal" },
      { name: "backend", key: "github.com/acme/backend" },
      { name: "gitlab-thing", key: "gitlab.com/acme/thing" },
      { name: "notes" },
    ]),
  } satisfies TrackerSettingsApi;
  return { api, store, push: () => pushed?.() };
}

let root: HTMLElement;

beforeEach(() => {
  document.body.replaceChildren();
  root = document.createElement("div");
  document.body.append(root);
});

afterEach(() => {
  vi.useRealTimers();
});

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
};

async function mount(seed: Seed = {}) {
  const fake = fakeTracker(seed);
  const view = renderTrackerSettings(root, fake.api, { language: "en" });
  await flush();
  return { ...fake, view };
}

const part = (name: string): HTMLElement => {
  const found = root.querySelector<HTMLElement>(`[data-tracker-part="${name}"]`);
  if (found === null) throw new Error(`no part ${name}`);
  return found;
};

const text = (node: Element | null | undefined): string =>
  (node?.textContent ?? "").replace(/\s+/g, " ").trim();

function button(scope: ParentNode, name: string): HTMLButtonElement {
  const found = [...scope.querySelectorAll("button")].find(
    (b) => text(b) === name || b.getAttribute("aria-label") === name,
  );
  if (found === undefined) {
    const names = [...scope.querySelectorAll("button")].map(
      (b) => b.getAttribute("aria-label") ?? text(b),
    );
    throw new Error(`no button "${name}" in [${names.join(" | ")}]`);
  }
  return found;
}

const hasButton = (scope: ParentNode, name: string): boolean =>
  [...scope.querySelectorAll("button")].some(
    (b) => text(b) === name || b.getAttribute("aria-label") === name,
  );

/** The control a visible label names (label[for]), or one with that aria-label. */
function control<T extends HTMLElement = HTMLInputElement>(scope: ParentNode, name: string): T {
  const label = [...scope.querySelectorAll("label")].find(
    (l) => text(l.querySelector(".settings-tracker-caption") ?? l) === name,
  );
  const byLabel = label?.htmlFor ? document.getElementById(label.htmlFor) : null;
  const found =
    byLabel ??
    [...scope.querySelectorAll<HTMLElement>("input, select, textarea")].find(
      (c) => c.getAttribute("aria-label") === name,
    );
  if (found === null || found === undefined) throw new Error(`no control "${name}"`);
  return found as T;
}

function type(input: HTMLInputElement | HTMLSelectElement, value: string): void {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function errorOf(input: HTMLElement): string {
  const ids = (input.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids
    .map((id) => document.getElementById(id))
    .filter((node) => node?.classList.contains("settings-tracker-error"))
    .map((node) => text(node))
    .join(" ");
}

const dialog = (): HTMLElement => {
  const found = root.querySelector<HTMLElement>('[role="dialog"]');
  if (found === null || found.closest("[hidden]") !== null) throw new Error("no open dialog");
  return found;
};

const dialogOpen = (): boolean => {
  const found = root.querySelector<HTMLElement>('[role="dialog"]');
  return found !== null && found.closest("[hidden]") === null;
};

// ---------------------------------------------------------------------------------------------
// App settings (§4.11)
// ---------------------------------------------------------------------------------------------

describe("App settings", () => {
  const card = (id: string): HTMLElement => {
    const found = part("app").querySelector<HTMLElement>(`[data-testid="settings-${id}"]`);
    if (found === null) throw new Error(`no card ${id}`);
    return found;
  };

  it("shows the P1 cards, P4's agent cards and none of the dropped ones", async () => {
    await mount();
    const titles = [...part("app").querySelectorAll("form h4")].map((h) => text(h));
    expect(titles).toEqual([
      "Sync",
      "Thresholds",
      "Branches",
      "Kind guessing",
      "Agents",
      "Approval overrides",
    ]);
    expect(text(part("app"))).not.toContain("Appearance");
    expect(text(part("app"))).not.toContain("Start at login");
  });

  it("sends only the changed field in one update, and says so out of sight", async () => {
    const { api } = await mount();
    const sync = card("sync");
    expect(control(sync, "Sync interval").value).toBe("3");
    type(control(sync, "Sync interval"), "5");
    button(sync, "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledTimes(1);
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({ syncIntervalMinutes: 5 });
    expect(text(part("app").querySelector('[data-role="announcement"]'))).toBe(
      "Sync settings saved.",
    );
    expect(control(card("sync"), "Sync interval").value).toBe("5");
  });

  it('says "Nothing changed." instead of sending an empty edit', async () => {
    const { api } = await mount();
    button(card("sync"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).not.toHaveBeenCalled();
    expect(text(card("sync").querySelector('[data-role="status"]'))).toBe("Nothing changed.");
  });

  it("refuses a field that is not a number without asking core, and focuses it", async () => {
    const { api } = await mount();
    type(control(card("sync"), "First sync window"), "0x10");
    button(card("sync"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).not.toHaveBeenCalled();
    const input = control(card("sync"), "First sync window");
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(errorOf(input)).toBe("Enter a number.");
    expect(document.activeElement).toBe(input);
  });

  it("shows core's validation error next to its field, and a fieldless one next to Save", async () => {
    const { api } = await mount();
    api.trackerUpdateSettings.mockResolvedValueOnce(
      fail({
        kind: "validation",
        message: "The sync interval is at least 1 minute",
        field: "syncIntervalMinutes",
      }),
    );
    type(control(card("sync"), "Sync interval"), "0");
    button(card("sync"), "Save").click();
    await flush();
    const input = control(card("sync"), "Sync interval");
    expect(errorOf(input)).toBe("The sync interval is at least 1 minute");
    expect(document.activeElement).toBe(input);

    api.trackerUpdateSettings.mockResolvedValueOnce(
      fail({ kind: "other", message: "The store is locked" }),
    );
    type(control(card("sync"), "Sync interval"), "4");
    button(card("sync"), "Save").click();
    await flush();
    const status = card("sync").querySelector('[data-role="status"]');
    expect(text(status)).toBe("The store is locked");
    expect(status?.classList.contains("settings-tracker-status--error")).toBe(true);
    expect(text(part("app").querySelector('[data-role="announcement"]'))).toBe("");
  });

  it("shows Saving… and sends a double submit once", async () => {
    const { api } = await mount();
    let release: (value: Result<Tracker.AppSettings>) => void = () => {};
    api.trackerUpdateSettings.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    type(control(card("sync"), "Sync interval"), "6");
    button(card("sync"), "Save").click();
    await flush();
    expect(button(card("sync"), "Saving…").disabled).toBe(true);
    card("sync").dispatchEvent(new Event("submit", { cancelable: true }));
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledTimes(1);
    release(ok({ ...SETTINGS, syncIntervalMinutes: 6 }));
    await flush();
    expect(button(card("sync"), "Save").disabled).toBe(false);
  });

  it("puts the saved values back on Cancel", async () => {
    await mount();
    type(control(card("sync"), "Sync interval"), "9");
    button(card("sync"), "Cancel").click();
    await flush();
    expect(control(card("sync"), "Sync interval").value).toBe("3");
  });

  it("shows the patch-id overlap as a percentage and sends it as a share", async () => {
    const { api } = await mount();
    const thresholds = card("thresholds");
    expect(control(thresholds, "Patch-id overlap").value).toBe("80");
    type(control(thresholds, "Patch-id overlap"), "50");
    type(control(thresholds, "Done after"), "7");
    button(thresholds, "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({
      doneAfterDays: 7,
      patchIdOverlapThreshold: 0.5,
    });
  });

  it("adds and removes a branch exclusion, and places core's error on the row it names", async () => {
    const { api } = await mount();
    button(card("branches"), "Add pattern").click();
    await flush();
    const row = control(card("branches"), "Branch exclusions: pattern 1");
    expect(document.activeElement).toBe(row);
    type(row, "dependabot/*");
    button(card("branches"), "Add pattern").click();
    await flush();
    api.trackerUpdateSettings.mockResolvedValueOnce(
      fail({ kind: "validation", message: "Enter a pattern", field: "branchExclusions.1" }),
    );
    button(card("branches"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({
      branchExclusions: ["dependabot/*", ""],
    });
    expect(errorOf(control(card("branches"), "Branch exclusions: pattern 2"))).toBe(
      "Enter a pattern",
    );
    button(card("branches"), "Remove pattern 2").click();
    button(card("branches"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenLastCalledWith({
      branchExclusions: ["dependabot/*"],
    });
  });

  it("refuses a label listed for two kinds, any case and spacing, before asking core", async () => {
    const { api } = await mount();
    const kinds = card("kinds");
    button(kinds, "Add label").click();
    await flush();
    type(control(card("kinds"), "Label 3"), " BUG ");
    type(control<HTMLSelectElement>(card("kinds"), "Kind for label BUG"), "feature");
    button(card("kinds"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).not.toHaveBeenCalled();
    expect(errorOf(control(card("kinds"), "Label 3"))).toBe('Label "BUG" is listed for two kinds');
  });

  it("sends all three prefix lists when one changes", async () => {
    const { api } = await mount();
    type(control(card("kinds"), "Hotfix prefixes: prefix 1"), "hot/");
    button(card("kinds"), "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({
      kindBranchPrefixes: {
        feature: ["feature/", "feat/"],
        bug: ["fix/", "bug/"],
        hotfix: ["hot/"],
      },
    });
  });

  it("shows an error with a retry when the settings fail to load, then the cards", async () => {
    const fake = fakeTracker();
    fake.api.trackerGetSettings.mockResolvedValueOnce(fail({ kind: "other", message: "locked" }));
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("app"))).toContain("Could not load the settings");
    expect(text(part("app"))).toContain("locked");
    button(part("app"), "Try again").click();
    await flush();
    expect(text(part("app"))).not.toContain("Could not load the settings");
    expect(control(part("app"), "Sync interval").value).toBe("3");
  });

  it("says when a reload changed a field the user also changed, and follows the rest", async () => {
    const { store, push } = await mount();
    type(control(card("sync"), "Sync interval"), "10");
    store.settings.syncIntervalMinutes = 4;
    store.settings.firstSyncWindowDays = 30;
    push();
    await flush();
    expect(control(card("sync"), "Sync interval").value).toBe("10");
    expect(control(card("sync"), "First sync window").value).toBe("30");
    expect(text(card("sync"))).toContain(
      "Changed since you opened this: sync interval. Saving replaces it.",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// Agents and approval overrides (P4; PT approval-overrides-card.test.ts)
// ---------------------------------------------------------------------------------------------

const PORTAL: Tracker.Repository = {
  ...BACKEND,
  id: "r-portal",
  name: "portal",
  label: "portal",
  environments: [],
};

describe("the global agent approval mode", () => {
  it("defaults to asking the user and saves a switch to self", async () => {
    const { api } = await mount();
    const agents = part("app").querySelector<HTMLElement>('[data-testid="settings-agents"]');
    if (agents === null) throw new Error("no agents card");
    const user = agents.querySelector<HTMLInputElement>('[data-testid="settings-approval-user"]');
    expect(user?.checked).toBe(true);
    expect(text(agents)).toContain("Ask me (default)");
    const self = agents.querySelector<HTMLInputElement>('[data-testid="settings-approval-self"]');
    if (self === null) throw new Error("no self radio");
    self.checked = true;
    self.dispatchEvent(new Event("change", { bubbles: true }));
    button(part("app").querySelector('[data-testid="settings-agents"]') ?? root, "Save").click();
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenCalledExactlyOnceWith({
      agentWriteApproval: "self",
    });
    expect(text(part("app").querySelector('[data-role="announcement"]'))).toBe(
      "Agent settings saved.",
    );
  });

  it("shows core's refusal of the mode under the radios", async () => {
    const { api } = await mount();
    api.trackerUpdateSettings.mockResolvedValueOnce(
      fail({ kind: "validation", message: "Pick user or self", field: "agentWriteApproval" }),
    );
    const radio = root.querySelector<HTMLInputElement>('[data-testid="settings-approval-self"]');
    if (radio === null) throw new Error("no self radio");
    radio.checked = true;
    radio.dispatchEvent(new Event("change", { bubbles: true }));
    button(part("app").querySelector('[data-testid="settings-agents"]') ?? root, "Save").click();
    await flush();
    const self = root.querySelector<HTMLInputElement>('[data-testid="settings-approval-self"]');
    expect(self?.getAttribute("aria-invalid")).toBe("true");
    expect(self === null ? "" : errorOf(self)).toBe("Pick user or self");
  });
});

describe("the approval overrides card", () => {
  const overrides = (): HTMLElement => {
    const found = part("app").querySelector<HTMLElement>(
      '[data-testid="settings-approval-overrides"]',
    );
    if (found === null) throw new Error("no overrides card");
    return found;
  };
  const select = (testid: string): HTMLSelectElement => {
    const found = overrides().querySelector<HTMLSelectElement>(
      `[data-testid="approval-override-${testid}"]`,
    );
    if (found === null) throw new Error(`no override ${testid}`);
    return found;
  };
  const has = (testid: string): boolean =>
    overrides().querySelector(`[data-testid="approval-override-${testid}"]`) !== null;
  const mountOverrides = (stored?: Tracker.ApprovalOverrides) =>
    mount({
      repositories: [BACKEND, PORTAL],
      ...(stored === undefined ? {} : { overrides: stored }),
    });
  const save = async (): Promise<void> => {
    button(overrides(), "Save").click();
    await flush();
  };

  it("shows each repo following the global mode, and notes the force-push rule", async () => {
    const { api } = await mountOverrides({ byRepository: { "r-portal": "self" }, byKind: {} });
    expect(api.trackerGetApprovalOverrides).toHaveBeenCalled();
    expect(select("repo-r-backend").value).toBe("inherit");
    expect(select("repo-r-portal").value).toBe("self");
    expect(control<HTMLSelectElement>(overrides(), "backend")).toBe(select("repo-r-backend"));
    expect(text(overrides())).toContain("always needs you");
    // Every kind an agent can ask for is offered by name, following the repo; the test kind never.
    expect(has("no-kinds")).toBe(false);
    for (const kind of [
      "send-to-environment",
      "continue-conflict",
      "sync-copy",
      "merge-stack-next",
      "rebase-stack-child",
    ]) {
      expect(select(`kind-${kind}`).value, kind).toBe("inherit");
    }
    expect(has("kind-test-noop")).toBe(false);
    for (const name of [
      "Send to environment",
      "Continue a conflicted copy",
      "Sync copy branch",
      "Merge next in a stack",
      "Rebase a stack branch",
    ]) {
      expect(text(overrides())).toContain(name);
    }
    expect(
      text(overrides().querySelector('[data-testid="approval-override-hint-rebase-stack-child"]')),
    ).toBe("A rebase of a teammate's branch always waits for your override, whatever is set here.");
  });

  it("never lists deleting or restoring branches: they are always the user's own click", async () => {
    await mountOverrides({ byRepository: {}, byKind: { "delete-branches": "self" } });
    for (const kind of ["delete-branches", "restore-branch"]) {
      expect(has(`kind-${kind}`)).toBe(false);
    }
    expect(text(overrides())).not.toContain("Delete branches");
    expect(text(overrides())).not.toContain("Restore a deleted branch");
  });

  it("says under a continue's override that the stricter of it and the original kind's applies", async () => {
    await mountOverrides();
    const hint = overrides().querySelector<HTMLElement>(
      '[data-testid="approval-override-hint-continue-conflict"]',
    );
    expect(text(hint)).toContain("The stricter of this and the original action's kind applies");
    expect(select("kind-continue-conflict").getAttribute("aria-describedby")).toBe(hint?.id);
    expect(
      overrides().querySelector('[data-testid="approval-override-hint-sync-copy"]'),
    ).toBeNull();
  });

  it("saves an override for one kind", async () => {
    const { api } = await mountOverrides();
    type(select("kind-send-to-environment"), "self");
    await save();
    expect(api.trackerUpdateApprovalOverrides).toHaveBeenCalledExactlyOnceWith({
      byKind: { "send-to-environment": "self" },
    });
  });

  it("saves only the repos changed, clearing one set back to the global mode", async () => {
    const { api } = await mountOverrides({ byRepository: { "r-portal": "self" }, byKind: {} });
    type(select("repo-r-backend"), "user");
    type(select("repo-r-portal"), "inherit");
    await save();
    expect(api.trackerUpdateApprovalOverrides).toHaveBeenCalledExactlyOnceWith({
      byRepository: { "r-backend": "user", "r-portal": null },
    });
    expect(text(part("app").querySelector('[data-role="announcement"]'))).toBe(
      "Approval overrides saved.",
    );
    expect(select("repo-r-portal").value).toBe("inherit");
    expect(select("repo-r-backend").value).toBe("user");
  });

  it('says "Nothing changed." instead of saving', async () => {
    const { api } = await mountOverrides();
    await save();
    expect(api.trackerUpdateApprovalOverrides).not.toHaveBeenCalled();
    expect(text(overrides().querySelector('[data-role="status"]'))).toBe("Nothing changed.");
  });

  it("shows an action kind already set, and clears it", async () => {
    const { api } = await mountOverrides({ byRepository: {}, byKind: { "test-noop": "self" } });
    expect(select("kind-test-noop").value).toBe("self");
    type(select("kind-test-noop"), "inherit");
    await save();
    expect(api.trackerUpdateApprovalOverrides).toHaveBeenCalledExactlyOnceWith({
      byKind: { "test-noop": null },
    });
  });

  it("shows core refusing a save next to Save, keeping the choice", async () => {
    const { api } = await mountOverrides();
    api.trackerUpdateApprovalOverrides.mockResolvedValueOnce(
      fail({ kind: "not-found", message: "No repository r-backend." }),
    );
    type(select("repo-r-backend"), "self");
    await save();
    const status = overrides().querySelector('[data-role="status"]');
    expect(text(status)).toBe("No repository r-backend.");
    expect(status?.classList.contains("settings-tracker-status--error")).toBe(true);
    expect(select("repo-r-backend").value).toBe("self");
  });

  it("cancels back to what was loaded", async () => {
    await mountOverrides();
    type(select("repo-r-backend"), "self");
    button(overrides(), "Cancel").click();
    await flush();
    expect(select("repo-r-backend").value).toBe("inherit");
  });

  it("keeps a choice made when a reload brings a new repo, and follows the rest", async () => {
    const { store, push } = await mount({ repositories: [BACKEND] });
    type(select("repo-r-backend"), "self");
    store.repositories.push(structuredClone(PORTAL));
    store.overrides.byKind["sync-copy"] = "user";
    push();
    await flush();
    expect(select("repo-r-backend").value).toBe("self");
    expect(select("repo-r-portal").value).toBe("inherit");
    expect(select("kind-sync-copy").value).toBe("user");
  });

  it("shows a failed load with a retry", async () => {
    const fake = fakeTracker({ repositories: [BACKEND, PORTAL] });
    fake.api.trackerGetApprovalOverrides.mockResolvedValueOnce(
      fail({ kind: "other", message: "The store is closed." }),
    );
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    const error = overrides().querySelector<HTMLElement>(
      '[data-testid="settings-approval-overrides-error"]',
    );
    expect(text(error)).toContain("Could not load the approval overrides");
    expect(text(error)).toContain("The store is closed.");
    if (error === null) throw new Error("no error");
    button(error, "Try again").click();
    await flush();
    expect(has("repo-r-backend")).toBe(true);
  });

  it("speaks Arabic", async () => {
    const fake = fakeTracker({ repositories: [BACKEND] });
    renderTrackerSettings(root, fake.api, { language: "ar" });
    await flush();
    expect(text(overrides())).toContain("استثناءات الموافقة");
    expect(text(overrides())).toContain("مثل الوضع العام");
    expect(text(part("app"))).toContain("اسألني (الافتراضي)");
  });
});

// ---------------------------------------------------------------------------------------------
// Profiles (§4.12)
// ---------------------------------------------------------------------------------------------

describe("Profiles", () => {
  const profileCard = (label: string): HTMLElement => {
    const found = [...part("profiles").querySelectorAll<HTMLElement>("article")].find(
      (a) => text(a.querySelector("h4")) === label,
    );
    if (found === undefined) throw new Error(`no profile ${label}`);
    return found;
  };

  it("shows each profile with its fields, token status and the repos that use it", async () => {
    await mount({ profiles: [WORK, PASTED], tokens: { "p-home": true } });
    const work = profileCard("work");
    expect(text(work)).toContain("GitHub login octo-work");
    expect(text(work)).toContain("Token source From gh");
    expect(text(work)).toContain("SSH host github-work");
    expect(text(work)).toContain("Commits as Octo Cat <octo@work.test>");
    expect(text(work)).toContain("Me identities octo-work");
    expect(text(work)).toContain("Used by backend");
    expect(text(work)).toContain("Token from gh");
    const home = profileCard("home");
    expect(text(home)).toContain("Token source Pasted in this app");
    expect(text(home)).toContain("Me identities None");
    expect(text(home)).toContain("Used by No repositories");
    expect(text(home)).toContain("Token stored");
    // Logins and hosts read left to right inside an Arabic page.
    const login = [...work.querySelectorAll("dd")].find((dd) => text(dd) === "octo-work");
    expect(login?.getAttribute("dir")).toBe("ltr");
  });

  it('says "No profiles yet" when there are none, and offers Add', async () => {
    await mount({ profiles: [], repositories: [] });
    expect(text(part("profiles"))).toContain("No profiles yet");
    expect(hasButton(part("profiles"), "Add a profile")).toBe(true);
  });

  it("shows an error with a retry when the profiles fail to load", async () => {
    const fake = fakeTracker();
    fake.api.trackerListAccountProfiles.mockResolvedValueOnce(
      fail({ kind: "other", message: "store closed" }),
    );
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("profiles"))).toContain("Could not load the profiles");
    button(part("profiles"), "Try again").click();
    await flush();
    expect(text(profileCard("work"))).toContain("octo-work");
  });

  it("adds a profile as typed, lists it and announces it", async () => {
    const { api } = await mount();
    button(part("profiles"), "Add a profile").click();
    await flush();
    const form = part("profiles").querySelector("form") as HTMLFormElement;
    expect(text(form.querySelector("h4"))).toBe("Add a profile");
    type(control(form, "Label"), "oss");
    type(control(form, "GitHub login"), "octo-oss");
    expect(control(form, "SSH host").value).toBe("github.com");
    type(control(form, "Commit name"), "Octo");
    type(control(form, "Commit email"), "octo@oss.test");
    control(form, "Pasted in this app").click();
    button(form, "Add identity").click();
    button(form, "Add identity").click();
    await flush();
    type(control(part("profiles"), "Me identities: identity 1"), "octo@oss.test");
    button(part("profiles"), "Save").click();
    await flush();
    expect(api.trackerAddAccountProfile).toHaveBeenCalledWith({
      label: "oss",
      githubLogin: "octo-oss",
      tokenSource: "keychain",
      sshHost: "github.com",
      commitName: "Octo",
      commitEmail: "octo@oss.test",
      myIdentities: ["octo@oss.test"],
    });
    expect(text(profileCard("oss"))).toContain("octo-oss");
    expect(part("profiles").querySelector("form h4")).toBeNull();
    expect(text(part("profiles").querySelector('[data-role="announcement"]'))).toBe(
      "Profile oss added.",
    );
  });

  it('puts "label already taken" on Label and a field error on its field', async () => {
    const { api } = await mount();
    button(part("profiles"), "Add a profile").click();
    await flush();
    api.trackerAddAccountProfile.mockResolvedValueOnce(
      fail({ kind: "conflict", message: 'A profile named "work" already exists' }),
    );
    type(control(part("profiles"), "Label"), "work");
    button(part("profiles"), "Save").click();
    await flush();
    const label = control(part("profiles"), "Label");
    expect(errorOf(label)).toBe('A profile named "work" already exists');
    expect(document.activeElement).toBe(label);

    api.trackerAddAccountProfile.mockResolvedValueOnce(
      fail({ kind: "validation", message: "Enter an email", field: "commitEmail" }),
    );
    button(part("profiles"), "Save").click();
    await flush();
    expect(errorOf(control(part("profiles"), "Commit email"))).toBe("Enter an email");
    expect(errorOf(control(part("profiles"), "Label"))).toBe("");
  });

  it("asks gh only when the button is pressed, and fills the login picked", async () => {
    const { api } = await mount();
    button(part("profiles"), "Add a profile").click();
    await flush();
    expect(api.trackerListGhAccounts).not.toHaveBeenCalled();
    button(part("profiles"), "Pick from gh accounts").click();
    await flush();
    expect(api.trackerListGhAccounts).toHaveBeenCalledTimes(1);
    const list = part("profiles").querySelector('[aria-label="gh accounts"]');
    expect(text(list)).toContain("octo-work active");
    expect(text(list)).toContain("octo-old gh: error");
    button(list as HTMLElement, "octo-work active").click();
    await flush();
    expect(control(part("profiles"), "GitHub login").value).toBe("octo-work");
    expect(part("profiles").querySelector('[aria-label="gh accounts"]')).toBeNull();
  });

  it("says plainly when gh can't be asked", async () => {
    const { api } = await mount();
    api.trackerListGhAccounts.mockResolvedValueOnce(
      fail({ kind: "other", message: "gh is not installed" }),
    );
    button(part("profiles"), "Add a profile").click();
    await flush();
    button(part("profiles"), "Pick from gh accounts").click();
    await flush();
    expect(text(part("profiles"))).toContain("Could not list gh accounts: gh is not installed");
  });

  it("edits a profile, sending only what changed", async () => {
    const { api } = await mount();
    button(part("profiles"), "Edit work").click();
    await flush();
    button(part("profiles"), "Save").click();
    await flush();
    expect(api.trackerUpdateAccountProfile).not.toHaveBeenCalled();
    expect(text(part("profiles").querySelector("form [data-role='status']"))).toBe(
      "Nothing changed.",
    );
    type(control(part("profiles"), "Commit name"), "Octo C.");
    button(part("profiles"), "Save").click();
    await flush();
    expect(api.trackerUpdateAccountProfile).toHaveBeenCalledWith("p-work", {
      commitName: "Octo C.",
    });
    expect(text(profileCard("work"))).toContain("Commits as Octo C. <octo@work.test>");
  });

  it("asks before removing, naming the profile and its repos, and shows core's refusal", async () => {
    const { api } = await mount();
    api.trackerRemoveAccountProfile.mockResolvedValueOnce(
      fail({
        kind: "conflict",
        message: "Profile work is used by backend; move those repositories first",
      }),
    );
    button(profileCard("work"), "Remove work").click();
    await flush();
    expect(text(dialog())).toContain("Remove the profile work?");
    expect(text(dialog())).toContain(
      "It is used by backend: move those repositories to another profile first, or the tracker refuses.",
    );
    button(dialog(), "Remove").click();
    await flush();
    expect(api.trackerRemoveAccountProfile).toHaveBeenCalledWith("p-work");
    expect(text(profileCard("work"))).toContain(
      "Profile work is used by backend; move those repositories first",
    );
  });

  it("calls nothing when the removal is cancelled", async () => {
    const { api } = await mount();
    button(profileCard("work"), "Remove work").click();
    await flush();
    button(dialog(), "Cancel").click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(api.trackerRemoveAccountProfile).not.toHaveBeenCalled();
  });

  describe("the token of a pasted-token profile", () => {
    const TOKEN = "ghp_supersecret123456";

    it("is a password box that is emptied on Save and never shows the token", async () => {
      const { api } = await mount({ profiles: [PASTED], repositories: [] });
      const box = control(profileCard("home"), "Paste a token");
      expect(box.type).toBe("password");
      expect(box.value).toBe("");
      expect(text(profileCard("home"))).toContain("No token");
      box.value = TOKEN;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      button(profileCard("home"), "Save token").click();
      expect(box.value).toBe("");
      await flush();
      expect(api.trackerSetProfileToken).toHaveBeenCalledWith("p-home", TOKEN);
      expect(text(profileCard("home"))).toContain("Token stored");
      const replace = control(profileCard("home"), "Replace the token");
      expect(replace.value).toBe("");
      expect(document.body.outerHTML).not.toContain(TOKEN);
      for (const input of document.querySelectorAll("input")) expect(input.value).not.toBe(TOKEN);
    });

    it("never shows the token when saving fails with a message quoting it", async () => {
      const { api } = await mount({ profiles: [PASTED], repositories: [] });
      api.trackerSetProfileToken.mockResolvedValueOnce(
        fail({ kind: "validation", message: `Bad token ${TOKEN}` }),
      );
      const box = control(profileCard("home"), "Paste a token");
      box.value = TOKEN;
      box.dispatchEvent(new Event("input", { bubbles: true }));
      button(profileCard("home"), "Save token").click();
      await flush();
      expect(text(profileCard("home"))).toContain(
        "The token was not stored. Check it and paste it again.",
      );
      expect(document.body.outerHTML).not.toContain(TOKEN);
    });

    it("clears a stored token and refreshes the status", async () => {
      const { api } = await mount({
        profiles: [PASTED],
        repositories: [],
        tokens: { "p-home": true },
      });
      button(profileCard("home"), "Clear token").click();
      await flush();
      expect(api.trackerClearProfileToken).toHaveBeenCalledWith("p-home");
      expect(text(profileCard("home"))).toContain("No token");
    });

    it("offers to clear a leftover pasted token on a gh profile", async () => {
      await mount({ tokens: { "p-work": true } });
      expect(text(profileCard("work"))).toContain(
        "Token from gh. A pasted token is also stored but not used.",
      );
      expect(hasButton(profileCard("work"), "Clear the pasted token")).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------------------------
// Repositories (§4.13)
// ---------------------------------------------------------------------------------------------

describe("Repositories", () => {
  const repoCard = (label: string): HTMLElement => {
    const found = [...part("repositories").querySelectorAll<HTMLElement>("article")].find(
      (a) => text(a.querySelector("h4")) === label,
    );
    if (found === undefined) throw new Error(`no repo ${label}`);
    return found;
  };
  const notice = (label: string): string =>
    text(repoCard(label).querySelector('[data-testid="repository-notice"]'));

  it("shows each repo with its fields, mapping and last check per part", async () => {
    await mount({ checks: { "r-backend": FAILED_CHECK } });
    const card = repoCard("backend");
    expect(text(card)).toContain("Off");
    expect(text(card)).toContain("Repository acme/backend");
    expect(text(card)).toContain("Profile work");
    expect(text(card)).toContain("Order None");
    expect(text(card)).toContain("Remote From the profile");
    expect(text(card)).toContain("Branches dev → develop, master → main");
    expect(text(card)).toContain("Last sync Not synced yet");
    expect(text(card)).toContain("Failed");
    expect(text(card)).toContain("API as octo-work ✓, SSH ✗, push ✓");
    const parts = [...card.querySelectorAll('[data-testid="repository-check-part"]')].map(text);
    expect(parts).toEqual([
      "✓ GitHub API passed, API as octo-work, push allowed",
      "✗ SSH key failed, No SSH key answers for github-work. Add a Host github-work entry to ~/.ssh/config.",
      "✗ Remote (git ls-remote) failed, git ls-remote failed",
    ]);
    const fullName = [...card.querySelectorAll("dd")].find((dd) => text(dd) === "acme/backend");
    expect(fullName?.getAttribute("dir")).toBe("ltr");
  });

  it("says when a repo was never tested, and never runs a check on load", async () => {
    const { api } = await mount();
    expect(text(repoCard("backend"))).toContain(
      "Never tested. Test connection checks the token, the SSH key and the remote.",
    );
    expect(api.trackerCheckRepositoryAccess).not.toHaveBeenCalled();
  });

  it('says "No repositories yet" with none', async () => {
    await mount({ repositories: [] });
    expect(text(part("repositories"))).toContain("No repositories yet");
  });

  it("shows an error with a retry when the repositories fail to load", async () => {
    const fake = fakeTracker();
    fake.api.trackerListRepositories.mockResolvedValueOnce(fail({ kind: "other", message: "x" }));
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("repositories"))).toContain("Could not load the repositories");
    button(part("repositories"), "Try again").click();
    await flush();
    expect(text(repoCard("backend"))).toContain("acme/backend");
  });

  it("needs a profile before a repository can be added", async () => {
    await mount({ profiles: [], repositories: [] });
    expect(button(part("repositories"), "Add a repository").disabled).toBe(true);
    expect(text(part("repositories"))).toContain("A repository needs a profile first");
  });

  it('shows "Checking…" while Test connection runs, then a pass that switches it on', async () => {
    const { api } = await mount();
    let release: (value: Result<Tracker.RepositoryAccessCheck>) => void = () => {};
    api.trackerCheckRepositoryAccess.mockReturnValueOnce(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    button(repoCard("backend"), "Switch on (runs Test connection)").click();
    await flush();
    expect(button(repoCard("backend"), "Checking…").disabled).toBe(true);
    expect(button(repoCard("backend"), "Edit backend").disabled).toBe(true);
    expect(text(repoCard("backend"))).toContain(
      "Checking the token, SSH key and remote; this can take a few seconds.",
    );
    release(ok(PASSED_CHECK));
    await flush();
    expect(notice("backend")).toBe("Test connection passed, so backend is switched on.");
  });

  it("shows a failed check per part, and that the repo stays off", async () => {
    const { api, store } = await mount();
    api.trackerCheckRepositoryAccess.mockImplementationOnce(async (id: string) => {
      store.checks.set(id, FAILED_CHECK);
      return ok(FAILED_CHECK);
    });
    button(repoCard("backend"), "Switch on (runs Test connection)").click();
    await flush();
    expect(notice("backend")).toBe(
      "Test connection failed, so backend stays off. Fix what failed below, then run it again.",
    );
    expect(text(repoCard("backend"))).toContain("Add a Host github-work entry to ~/.ssh/config.");
  });

  it("shows a check that could not run as an error notice", async () => {
    const { api } = await mount();
    api.trackerCheckRepositoryAccess.mockResolvedValueOnce(
      fail({ kind: "other", message: "gh is not installed" }),
    );
    button(repoCard("backend"), "Switch on (runs Test connection)").click();
    await flush();
    expect(notice("backend")).toBe("gh is not installed");
    expect(
      repoCard("backend")
        .querySelector('[data-testid="repository-notice"]')
        ?.classList.contains("settings-tracker-status--error"),
    ).toBe(true);
  });

  it("switches a repo off", async () => {
    const { api } = await mount({ repositories: [{ ...BACKEND, enabled: true }] });
    expect(text(repoCard("backend"))).toContain("On");
    button(repoCard("backend"), "Switch off").click();
    await flush();
    expect(api.trackerDisableRepository).toHaveBeenCalledWith("r-backend");
    expect(notice("backend")).toBe(
      "backend is switched off; syncs skip it. Switching it on runs Test connection.",
    );
  });

  it("adds a repo from a Jarvis project, with the default same-named mapping", async () => {
    const { api } = await mount({ repositories: [] });
    button(part("repositories"), "Add a repository").click();
    await flush();
    const pick = control<HTMLSelectElement>(part("repositories"), "From a Jarvis project");
    // Only github.com origins, which are what the tracker follows.
    expect([...pick.options].map((o) => o.textContent)).toEqual([
      "Pick a project",
      "portal (acme/portal)",
      "backend (acme/backend)",
    ]);
    type(pick, "portal");
    await flush();
    const form = part("repositories");
    expect(control(form, "Owner").value).toBe("acme");
    expect(control(form, "Name").value).toBe("portal");
    expect(control(form, "Label").value).toBe("portal");
    expect(control<HTMLSelectElement>(form, "Profile").value).toBe("p-work");
    expect(control(form, "dev branch").value).toBe("dev");
    control(form, "uat is not in this repo").click();
    await flush();
    button(part("repositories"), "Save").click();
    await flush();
    expect(api.trackerAddRepository).toHaveBeenCalledWith({
      owner: "acme",
      name: "portal",
      label: "portal",
      accountProfileId: "p-work",
      environments: [
        { environment: "dev", branch: "dev" },
        { environment: "master", branch: "master" },
      ],
      workspaceId: "ws-1",
    });
    expect(notice("portal")).toBe("portal stays off until Test connection passes.");
  });

  it("offers no project already tracked", async () => {
    await mount();
    button(part("repositories"), "Add a repository").click();
    await flush();
    const pick = control<HTMLSelectElement>(part("repositories"), "From a Jarvis project");
    expect([...pick.options].map((o) => o.textContent)).toEqual([
      "Pick a project",
      "portal (acme/portal)",
    ]);
  });

  it("refuses an order that is not a whole number without calling core", async () => {
    const { api } = await mount();
    button(part("repositories"), "Add a repository").click();
    await flush();
    type(control(part("repositories"), "Order"), "1.5");
    button(part("repositories"), "Save").click();
    await flush();
    expect(api.trackerAddRepository).not.toHaveBeenCalled();
    expect(errorOf(control(part("repositories"), "Order"))).toBe(
      "Enter a whole number, or leave it empty",
    );
  });

  it("puts an owner/name clash on Owner and a branch error on its box", async () => {
    const { api } = await mount();
    button(part("repositories"), "Add a repository").click();
    await flush();
    type(control(part("repositories"), "Owner"), "ACME");
    type(control(part("repositories"), "Name"), "backend");
    type(control(part("repositories"), "Label"), "api");
    api.trackerAddRepository.mockResolvedValueOnce(
      fail({ kind: "conflict", message: "acme/backend is already tracked" }),
    );
    button(part("repositories"), "Save").click();
    await flush();
    expect(errorOf(control(part("repositories"), "Owner"))).toBe("acme/backend is already tracked");

    api.trackerAddRepository.mockResolvedValueOnce(
      fail({
        kind: "validation",
        message: "Not a valid branch name",
        field: "environments.1.branch",
      }),
    );
    button(part("repositories"), "Save").click();
    await flush();
    expect(errorOf(control(part("repositories"), "uat branch"))).toBe("Not a valid branch name");
  });

  it("edits a repo, sending only the changes, and asks before a rename", async () => {
    const { api } = await mount();
    button(repoCard("backend"), "Edit backend").click();
    await flush();
    type(control(part("repositories"), "Order"), "2");
    button(part("repositories"), "Save").click();
    await flush();
    expect(api.trackerUpdateRepository).toHaveBeenCalledWith("r-backend", { order: 2 });
    expect(text(repoCard("backend"))).toContain("Order 2");

    button(repoCard("backend"), "Edit backend").click();
    await flush();
    type(control(part("repositories"), "Name"), "api");
    button(part("repositories"), "Save").click();
    await flush();
    expect(text(dialog())).toContain("Rename acme/backend?");
    button(dialog(), "Cancel").click();
    await flush();
    expect(api.trackerUpdateRepository).toHaveBeenCalledTimes(1);
    button(part("repositories"), "Save").click();
    await flush();
    api.trackerUpdateRepository.mockResolvedValueOnce(
      ok({
        repository: { ...BACKEND, name: "api", order: 2, enabled: false },
        wipedFeatureLinks: { members: 0, manualMembers: 0, unlinks: 0, dismissedSuggestions: 0 },
      }),
    );
    button(dialog(), "Rename").click();
    await flush();
    expect(api.trackerUpdateRepository).toHaveBeenLastCalledWith("r-backend", { name: "api" });
    expect(notice("backend")).toContain("Renamed to acme/api.");
  });

  it("saves environment branches, keeping a branch changed elsewhere meanwhile", async () => {
    const { api, store } = await mount();
    button(repoCard("backend"), "Environment branches of backend").click();
    await flush();
    const form = part("repositories");
    expect(control(form, "dev branch").value).toBe("develop");
    expect(control(form, "uat is not in this repo").checked).toBe(true);
    control(form, "uat is not in this repo").click();
    await flush();
    type(control(part("repositories"), "uat branch"), "staging");
    // Someone else moved master meanwhile.
    const stored = store.repositories[0];
    if (stored !== undefined)
      stored.environments = [
        { environment: "dev", branch: "develop" },
        { environment: "master", branch: "trunk" },
      ];
    button(part("repositories"), "Save").click();
    await flush();
    expect(api.trackerSetRepositoryEnvironments).toHaveBeenCalledWith("r-backend", [
      { environment: "dev", branch: "develop" },
      { environment: "uat", branch: "staging" },
      { environment: "master", branch: "trunk" },
    ]);
  });

  it("confirms with the consequences, then removes the repo", async () => {
    const { api } = await mount();
    button(repoCard("backend"), "Remove backend").click();
    await flush();
    expect(text(dialog())).toContain("Remove the repository backend?");
    expect(text(dialog())).toContain("acme/backend goes from the tracker");
    button(dialog(), "Remove").click();
    await flush();
    expect(api.trackerRemoveRepository).toHaveBeenCalledWith("r-backend");
    expect(text(part("repositories"))).toContain("No repositories yet");
    expect(text(part("repositories").querySelector('[data-role="announcement"]'))).toBe(
      "Repository backend removed.",
    );
  });

  it("lists only the open workspace's repos and says which it is", async () => {
    await mount({
      workspaces: [
        { id: "ws-1", name: "Default" },
        { id: "ws-2", name: "Shop" },
      ],
      settings: { openWorkspaceId: "ws-2" },
      environments: { "ws-1": [], "ws-2": [{ workspaceId: "ws-2", name: "prod", order: 0 }] },
    });
    expect(text(part("repositories"))).toContain("No repositories yet");
    expect(text(part("repositories"))).toContain("Tracker Shop");
  });
});

// ---------------------------------------------------------------------------------------------
// Environments (§4.14)
// ---------------------------------------------------------------------------------------------

describe("Environments", () => {
  const names = (): string[] =>
    [...part("environments").querySelectorAll("[data-environment-name]")].map(
      (li) => li.getAttribute("data-environment-name") ?? "",
    );

  it("moves without saving, then sends the whole list in the new order", async () => {
    const { api } = await mount();
    expect(names()).toEqual(["dev", "uat", "master"]);
    button(part("environments"), "Move dev down").click();
    await flush();
    expect(names()).toEqual(["uat", "dev", "master"]);
    expect(text(part("environments"))).toContain("The new order isn't saved yet.");
    expect(button(part("environments"), "Add an environment").disabled).toBe(true);
    expect(text(part("environments").querySelector('[data-role="announcement"]'))).toBe(
      "dev moved to position 2 of 3. Not saved yet.",
    );
    button(part("environments"), "Save order").click();
    await flush();
    expect(api.trackerUpdateEnvironments).toHaveBeenCalledWith(
      [{ name: "uat" }, { name: "dev" }, { name: "master" }],
      "ws-1",
    );
    expect(text(part("environments").querySelector('[data-role="announcement"]'))).toBe(
      "Promotion order saved.",
    );
  });

  it("puts the saved order back on Cancel", async () => {
    const { api } = await mount();
    button(part("environments"), "Move master up").click();
    await flush();
    button(part("environments"), "Cancel").click();
    await flush();
    expect(names()).toEqual(["dev", "uat", "master"]);
    expect(api.trackerUpdateEnvironments).not.toHaveBeenCalled();
  });

  it("shows core's refusal of a new order next to Save order", async () => {
    const { api } = await mount();
    api.trackerUpdateEnvironments.mockResolvedValueOnce(fail({ kind: "other", message: "nope" }));
    button(part("environments"), "Move dev down").click();
    await flush();
    button(part("environments"), "Save order").click();
    await flush();
    expect(
      text(part("environments").querySelector('[data-testid="environments-order-status"]')),
    ).toBe("nope");
  });

  it("adds an environment last, and places core's error on the name", async () => {
    const { api } = await mount();
    button(part("environments"), "Add an environment").click();
    await flush();
    const name = control(part("environments"), "Name");
    expect(document.activeElement).toBe(name);
    api.trackerUpdateEnvironments.mockResolvedValueOnce(
      fail({
        kind: "validation",
        message: "Use letters, digits, - and _",
        field: "environments.3.name",
      }),
    );
    type(name, "st age");
    button(part("environments"), "Save").click();
    await flush();
    expect(errorOf(control(part("environments"), "Name"))).toBe("Use letters, digits, - and _");
    type(control(part("environments"), "Name"), "staging");
    button(part("environments"), "Save").click();
    await flush();
    expect(api.trackerUpdateEnvironments).toHaveBeenLastCalledWith(
      [{ name: "dev" }, { name: "uat" }, { name: "master" }, { name: "staging" }],
      "ws-1",
    );
    expect(names()).toEqual(["dev", "uat", "master", "staging"]);
    expect(text(part("environments").querySelector('[data-role="announcement"]'))).toBe(
      "Environment staging added.",
    );
  });

  it("renames inline, and puts a clash on the box", async () => {
    const { api } = await mount();
    button(part("environments"), "Rename uat").click();
    await flush();
    const box = control(part("environments"), "New name for uat");
    expect(box.value).toBe("uat");
    api.trackerRenameEnvironment.mockResolvedValueOnce(
      fail({ kind: "conflict", message: "An environment named dev already exists" }),
    );
    type(box, "dev");
    button(part("environments"), "Save").click();
    await flush();
    expect(errorOf(control(part("environments"), "New name for uat"))).toBe(
      "An environment named dev already exists",
    );
    type(control(part("environments"), "New name for uat"), "staging");
    button(part("environments"), "Save").click();
    await flush();
    expect(api.trackerRenameEnvironment).toHaveBeenLastCalledWith("uat", "staging", "ws-1");
    expect(names()).toEqual(["dev", "staging", "master"]);
    expect(text(part("environments").querySelector('[data-role="announcement"]'))).toBe(
      "Environment uat renamed to staging.",
    );
  });

  it("states what goes with a removal, naming the repos that map it, then removes it", async () => {
    const { api } = await mount();
    button(part("environments"), "Remove master").click();
    await flush();
    expect(text(dialog())).toContain("Remove master?");
    expect(text(dialog())).toContain("its branch mapping in backend (main)");
    button(dialog(), "Remove").click();
    await flush();
    expect(api.trackerUpdateEnvironments).toHaveBeenCalledWith(
      [{ name: "dev" }, { name: "uat" }],
      "ws-1",
    );
    expect(names()).toEqual(["dev", "uat"]);
  });

  it("shows an error with a retry when the environments fail to load", async () => {
    const fake = fakeTracker();
    fake.api.trackerListEnvironments.mockResolvedValueOnce(fail({ kind: "other", message: "x" }));
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("environments"))).toContain("Could not load the environments");
    button(part("environments"), "Try again").click();
    await flush();
    expect(names()).toEqual(["dev", "uat", "master"]);
  });

  it("says there are none yet, and still offers Add", async () => {
    await mount({ environments: { "ws-1": [] } });
    expect(text(part("environments"))).toContain("No environments yet");
    expect(button(part("environments"), "Add an environment").disabled).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Workspaces (§4.15)
// ---------------------------------------------------------------------------------------------

describe("Project picker", () => {
  const TWO: Seed = {
    workspaces: [
      { id: "ws-1", name: "Default" },
      { id: "ws-2", name: "Shop" },
    ],
    settings: { openWorkspaceId: "ws-2" },
    environments: { "ws-1": [], "ws-2": [] },
  };
  const LINKED: Seed = {
    ...TWO,
    workspaces: [
      { id: "ws-1", name: "Default" },
      { id: "ws-2", name: "api", projectKey: "github.com/acme/api" },
    ],
  };
  const picker = (): HTMLSelectElement => {
    const found = part("workspaces").querySelector<HTMLSelectElement>('[data-k="ws:pick"]');
    if (found === null) throw new Error("no picker");
    return found;
  };
  const optionTexts = (): string[] => [...picker().options].map((o) => text(o));
  const choose = (select: HTMLSelectElement, value: string): void => {
    select.value = value;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const withProjects = (fake: {
    api: { collabProjects: { mockResolvedValue: (v: never) => void } };
  }) =>
    fake.api.collabProjects.mockResolvedValue([
      { name: "API Server", key: "github.com/acme/api" },
      { name: "Web", key: "github.com/acme/web" },
    ] as never);

  it("lists linked projects by their current name first, then Other", async () => {
    const fake = fakeTracker(LINKED);
    withProjects(fake);
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect([...picker().querySelectorAll("optgroup")].map((g) => g.label)).toEqual([
      "Projects",
      "Other",
    ]);
    expect(optionTexts()).toEqual(["API Server", "Default"]);
  });

  it("names the open tracker by its project's current name in the repositories and environments notes", async () => {
    const fake = fakeTracker({ ...LINKED, settings: { openWorkspaceId: "ws-2" } });
    withProjects(fake);
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("repositories"))).toContain("Tracker API Server:");
    expect(text(part("repositories"))).not.toContain("Tracker api:");
    expect(text(part("environments"))).toContain("Tracker API Server:");
  });

  it("names a linked tracker by its project in the Delete tracker dialog", async () => {
    const fake = fakeTracker({
      ...LINKED,
      workspaces: [
        { id: "ws-1", name: "Default" },
        { id: "ws-2", name: "Mobile", projectKey: "github.com/acme/api" },
      ],
    });
    withProjects(fake);
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    button(part("workspaces"), "Delete tracker").click();
    await flush();
    expect(text(dialog())).toContain("API Server");
    expect(text(dialog())).not.toContain("Mobile");
  });

  it("labels a linked tracker whose project is gone '(project removed)'", async () => {
    await mount(LINKED);
    expect(optionTexts()).toContain("api (project removed)");
  });

  it("picking another tracker stores it, null for the default", async () => {
    const { api } = await mount(TWO);
    choose(picker(), "ws-1");
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenLastCalledWith({ openWorkspaceId: null });
    choose(picker(), "ws-2");
    await flush();
    expect(api.trackerUpdateSettings).toHaveBeenLastCalledWith({ openWorkspaceId: "ws-2" });
  });

  it("links an Other tracker to a project without one, and unlinks it", async () => {
    const fake = fakeTracker({
      ...TWO,
      workspaces: [
        { id: "ws-1", name: "Default", projectKey: "github.com/acme/web" },
        { id: "ws-2", name: "Shop" },
      ],
    });
    withProjects(fake);
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    button(part("workspaces"), "Link to project…").click();
    await flush();
    const list = control<HTMLSelectElement>(part("workspaces"), "Link to project…");
    expect([...list.options].map((o) => o.value)).toEqual(["github.com/acme/api"]);
    button(part("workspaces"), "Link").click();
    await flush();
    expect(fake.api.trackerLinkWorkspaceProject).toHaveBeenCalledWith(
      "ws-2",
      "github.com/acme/api",
    );
    expect(hasButton(part("workspaces"), "Link to project…")).toBe(false);
    button(part("workspaces"), "Unlink").click();
    await flush();
    expect(fake.api.trackerLinkWorkspaceProject).toHaveBeenLastCalledWith("ws-2", null);
  });

  it("disables Delete tracker with 'Remove its 2 repos first', and for the default", async () => {
    const { store } = await mount({
      ...TWO,
      repositories: [
        { ...BACKEND, id: "r-2", workspaceId: "ws-2", label: "shop" },
        { ...BACKEND, id: "r-3", workspaceId: "ws-2", label: "shop2" },
      ],
    });
    expect(button(part("workspaces"), "Delete tracker").disabled).toBe(true);
    expect(text(part("workspaces").querySelector('[data-testid="delete-reason"]'))).toBe(
      "Remove its 2 repos first",
    );
    expect(store.workspaces).toHaveLength(2);
  });

  it("disables Delete tracker for the default", async () => {
    await mount({ ...TWO, settings: {} });
    expect(button(part("workspaces"), "Delete tracker").disabled).toBe(true);
    expect(text(part("workspaces").querySelector('[data-testid="delete-reason"]'))).toBe(
      "The default tracker can't be deleted",
    );
  });

  it("the delete reason is tied to the disabled button", async () => {
    await mount({ ...TWO, settings: {} });
    const reason = part("workspaces").querySelector('[data-testid="delete-reason"]');
    expect(button(part("workspaces"), "Delete tracker").getAttribute("aria-describedby")).toBe(
      reason?.id,
    );
    expect(reason?.id).not.toBe("");
  });

  it("keeps Delete tracker disabled while the repositories aren't loaded", async () => {
    const fake = fakeTracker(TWO);
    fake.api.trackerListRepositories.mockResolvedValue(
      fail({ kind: "other", message: "no repos" }),
    );
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(button(part("workspaces"), "Delete tracker").disabled).toBe(true);
  });

  it("still shows the service's refusal when it knows of repos the list lacks", async () => {
    const { api } = await mount(TWO);
    api.trackerGetWorkspaceContents.mockResolvedValueOnce(ok({ repositories: 1, features: 0 }));
    button(part("workspaces"), "Delete tracker").click();
    await flush();
    expect(dialogOpen()).toBe(false);
    expect(text(part("workspaces").querySelector('[data-testid="workspaces-error"]'))).toBe(
      "Shop can't be deleted. It still has 1 repository: remove it in Settings → Repositories first.",
    );
    expect(api.trackerDeleteWorkspace).not.toHaveBeenCalled();
  });

  it("drops an open link form when a push links the tracker", async () => {
    const fake = fakeTracker(TWO);
    withProjects(fake);
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    button(part("workspaces"), "Link to project…").click();
    await flush();
    const ws2 = fake.store.workspaces.find((w) => w.id === "ws-2");
    if (ws2) ws2.projectKey = "github.com/acme/api";
    fake.push();
    await flush();
    expect(part("workspaces").querySelector('[data-k="ws:link-pick"]')).toBeNull();
    expect(hasButton(part("workspaces"), "Unlink")).toBe(true);
  });

  it("shows the open tracker's branch table, '—' where not in the repo", async () => {
    await mount({
      repositories: [
        {
          ...BACKEND,
          environments: [
            { environment: "dev", branch: "develop" },
            { environment: "master", branch: "main" },
          ],
        },
      ],
    });
    const cells = [
      ...part("repositories").querySelectorAll(".settings-tracker-branch-table tbody td"),
    ].map((c) => text(c));
    expect(cells).toEqual(["develop", "—", "main"]);
  });

  it("draws the header part, then one part per tab panel", async () => {
    await mount();
    expect(
      [...root.querySelectorAll("[data-tracker-part]")].map((p) =>
        p.getAttribute("data-tracker-part"),
      ),
    ).toEqual(["workspaces", "environments", "repositories", "profiles", "app"]);
    expect(part("workspaces").closest('[role="tabpanel"]')).toBeNull();
    expect(part("profiles").closest('[role="tabpanel"]')?.getAttribute("data-panel")).toBe(
      "accounts",
    );
    expect(part("app").closest('[role="tabpanel"]')?.getAttribute("data-panel")).toBe("rules");
  });

  it("titles the first part 'Project'", async () => {
    await mount();
    expect(text(part("workspaces").querySelector("h3"))).toBe("Project");
  });

  it("open() stores the workspace as open, with null for the default, and focuses the heading", async () => {
    const { api, view } = await mount(TWO);
    await view.open({ workspaceId: "ws-1" });
    expect(api.trackerUpdateSettings).toHaveBeenLastCalledWith({ openWorkspaceId: null });
    expect(document.activeElement).toBe(part("workspaces").querySelector("h3"));
  });

  it("open() shows a failed write in the workspaces part and doesn't move focus", async () => {
    const { api, view } = await mount(TWO);
    api.trackerUpdateSettings.mockResolvedValueOnce(fail({ kind: "other", message: "disk full" }));
    await view.open({ workspaceId: "ws-2" });
    expect(text(part("workspaces").querySelector('[data-testid="workspaces-error"]'))).toBe(
      "disk full",
    );
    expect(document.activeElement).not.toBe(part("workspaces").querySelector("h3"));
  });

  it("creates a workspace and lists it, and shows core's refusal of a name", async () => {
    const { api } = await mount();
    type(control(part("workspaces"), "New tracker"), "Ops");
    button(part("workspaces"), "+ Create").click();
    await flush();
    expect(api.trackerCreateWorkspace).toHaveBeenCalledWith("Ops");
    expect(optionTexts()).toContain("Ops");
    expect(control(part("workspaces"), "New tracker").value).toBe("");
    expect(text(part("workspaces").querySelector('[data-role="announcement"]'))).toBe(
      "Tracker Ops created.",
    );

    api.trackerCreateWorkspace.mockResolvedValueOnce(
      fail({ kind: "conflict", message: "A workspace named Ops already exists" }),
    );
    type(control(part("workspaces"), "New tracker"), "ops");
    button(part("workspaces"), "+ Create").click();
    await flush();
    expect(text(part("workspaces").querySelector('[data-testid="workspaces-error"]'))).toBe(
      "A workspace named Ops already exists",
    );
    expect(control(part("workspaces"), "New tracker").value).toBe("ops");
  });

  it("renames the open unlinked tracker, the default too, and not a linked one", async () => {
    const { api } = await mount();
    button(part("workspaces"), "Rename Default").click();
    await flush();
    type(control(part("workspaces"), "New name for Default"), "Main");
    button(part("workspaces"), "Save").click();
    await flush();
    expect(api.trackerRenameWorkspace).toHaveBeenCalledWith("ws-1", "Main");
    expect(optionTexts()).toContain("Main");
    document.body.replaceChildren(root);
    root.replaceChildren();
    await mount(LINKED);
    expect(hasButton(part("workspaces"), "Rename api")).toBe(false);
  });

  it("names what a delete removes, styles it destructive, and deletes on confirm", async () => {
    const { api } = await mount(TWO);
    api.trackerGetWorkspaceContents.mockResolvedValueOnce(ok({ repositories: 0, features: 2 }));
    button(part("workspaces"), "Delete tracker").click();
    await flush();
    expect(text(dialog())).toContain("Delete Shop?");
    expect(text(dialog())).toContain(
      "Deletes Shop with 2 features and their grouping, holds and targets in this tracker. The action history stays. GitHub isn't touched.",
    );
    expect(button(dialog(), "Delete tracker").classList.contains("settings-add--danger")).toBe(
      true,
    );
    button(dialog(), "Delete tracker").click();
    await flush();
    expect(api.trackerDeleteWorkspace).toHaveBeenCalledWith("ws-2");
  });

  it("cancelling the dialog deletes nothing", async () => {
    const { api } = await mount(TWO);
    button(part("workspaces"), "Delete tracker").click();
    await flush();
    button(dialog(), "Cancel").click();
    await flush();
    expect(api.trackerDeleteWorkspace).not.toHaveBeenCalled();
  });

  it("deletes the open workspace, then opens the default", async () => {
    const { api } = await mount(TWO);
    button(part("workspaces"), "Delete tracker").click();
    await flush();
    button(dialog(), "Delete tracker").click();
    await flush();
    expect(api.trackerDeleteWorkspace).toHaveBeenCalledWith("ws-2");
    expect(api.trackerUpdateSettings).toHaveBeenCalledWith({ openWorkspaceId: null });
    expect(text(part("workspaces").querySelector('[data-role="announcement"]'))).toBe(
      "Tracker Shop deleted. Default is open now.",
    );
  });
});

// ---------------------------------------------------------------------------------------------
// The section as a whole
// ---------------------------------------------------------------------------------------------

describe("Settings → Tracker", () => {
  it("re-reads everything when the tracker says it changed", async () => {
    const { api, store, push } = await mount();
    store.profiles.push({ ...PASTED });
    push();
    await flush();
    expect(api.trackerListAccountProfiles).toHaveBeenCalledTimes(2);
    expect(text(part("profiles"))).toContain("octo-home");
  });

  it("reloads on demand (reopening Settings)", async () => {
    const { api, view } = await mount();
    await view.reload();
    expect(api.trackerListRepositories).toHaveBeenCalledTimes(2);
  });

  it("survives an IPC call that rejects instead of answering", async () => {
    const fake = fakeTracker();
    fake.api.trackerListWorkspaces.mockRejectedValueOnce(new Error("channel gone"));
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    expect(text(part("workspaces"))).toContain("channel gone");
  });

  it("builds nothing with innerHTML-style markup from data", async () => {
    await mount({
      profiles: [{ ...WORK, label: "<img src=x onerror=alert(1)>" }],
    });
    expect(root.querySelector("img")).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Fix round: focus, stale forms, background reloads, the token box, live regions, dialogs
// ---------------------------------------------------------------------------------------------

describe("Fix round", () => {
  const profileCard = (label: string): HTMLElement => {
    const found = [...part("profiles").querySelectorAll<HTMLElement>("article")].find(
      (a) => text(a.querySelector("h4")) === label,
    );
    if (found === undefined) throw new Error(`no profile ${label}`);
    return found;
  };
  const repoCard = (label: string): HTMLElement => {
    const found = [...part("repositories").querySelectorAll<HTMLElement>("article")].find(
      (a) => text(a.querySelector("h4")) === label,
    );
    if (found === undefined) throw new Error(`no repo ${label}`);
    return found;
  };
  const deferred = <T>() => {
    let release: (value: T) => void = () => {};
    const promise = new Promise<T>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  };

  describe("focus after a slow action (PT focusIfStillThere)", () => {
    it("leaves focus where the user moved it while Test connection ran", async () => {
      const { api } = await mount();
      const slow = deferred<Result<Tracker.RepositoryAccessCheck>>();
      api.trackerCheckRepositoryAccess.mockReturnValueOnce(slow.promise);
      button(repoCard("backend"), "Switch on (runs Test connection)").click();
      await flush();
      control(part("app"), "Sync interval").focus();
      slow.release(ok(PASSED_CHECK));
      await flush();
      expect(document.activeElement).toBe(control(part("app"), "Sync interval"));
    });

    it("still lands on the button when focus was nowhere", async () => {
      const { api } = await mount();
      const slow = deferred<Result<Tracker.RepositoryAccessCheck>>();
      api.trackerCheckRepositoryAccess.mockReturnValueOnce(slow.promise);
      button(repoCard("backend"), "Switch on (runs Test connection)").click();
      await flush();
      (document.activeElement as HTMLElement | null)?.blur();
      slow.release(ok(PASSED_CHECK));
      await flush();
      expect(document.activeElement?.getAttribute("data-k")).toBe("repos:check:r-backend");
    });

    it("leaves focus where the user moved it while a token was saved", async () => {
      const { api } = await mount({ profiles: [PASTED], repositories: [] });
      const slow = deferred<Result<undefined>>();
      api.trackerSetProfileToken.mockReturnValueOnce(slow.promise);
      type(control(profileCard("home"), "Paste a token"), "ghp_abc");
      button(profileCard("home"), "Save token").click();
      await flush();
      control(part("workspaces"), "New tracker").focus();
      slow.release(ok(undefined));
      await flush();
      expect(document.activeElement).toBe(control(part("workspaces"), "New tracker"));
    });
  });

  describe("stale forms", () => {
    it("drops an edit form whose repository went, so Add is usable again", async () => {
      const { store, push } = await mount();
      button(repoCard("backend"), "Edit backend").click();
      await flush();
      store.repositories = [];
      push();
      await flush();
      expect(part("repositories").querySelector("form")).toBeNull();
      expect(button(part("repositories"), "Add a repository").disabled).toBe(false);
    });

    it("drops a rename form whose environment went", async () => {
      const { store, push } = await mount();
      button(part("environments"), "Rename uat").click();
      await flush();
      const envs = store.environments;
      envs["ws-1"] = (envs["ws-1"] ?? []).filter((e) => e.name !== "uat");
      push();
      await flush();
      expect(part("environments").querySelector("form")).toBeNull();
      expect(button(part("environments"), "Add an environment").disabled).toBe(false);
    });

    it("drops a profile edit form whose profile went", async () => {
      const { store, push } = await mount({ profiles: [WORK, PASTED] });
      button(part("profiles"), "Edit home").click();
      await flush();
      store.profiles = store.profiles.filter((p) => p.id !== "p-home");
      push();
      await flush();
      expect(part("profiles").querySelector("form.settings-tracker-card")).toBeNull();
      expect(button(part("profiles"), "Add a profile").disabled).toBe(false);
    });

    it("drops a workspace rename whose workspace went", async () => {
      const { store, push } = await mount({
        workspaces: [
          { id: "ws-1", name: "Default" },
          { id: "ws-2", name: "Shop" },
        ],
        settings: { openWorkspaceId: "ws-2" },
        environments: { "ws-1": [], "ws-2": [] },
      });
      button(part("workspaces"), "Rename Shop").click();
      await flush();
      store.workspaces = store.workspaces.filter((w) => w.id !== "ws-2");
      push();
      await flush();
      expect(part("workspaces").querySelector('[data-k="ws:rename-box"]')).toBeNull();
    });

    it("starts every form afresh when Settings is reopened", async () => {
      const { view } = await mount();
      type(control(part("app"), "Sync interval"), "42");
      button(part("profiles"), "Add a profile").click();
      await flush();
      type(control(part("profiles"), "Label"), "half");
      button(part("environments"), "Rename uat").click();
      await flush();
      await view.reload();
      await flush();
      expect(control(part("app"), "Sync interval").value).toBe("3");
      expect(part("profiles").querySelector("form.settings-tracker-card")).toBeNull();
      expect(button(part("profiles"), "Add a profile").disabled).toBe(false);
      expect(part("environments").querySelector("form")).toBeNull();
    });
  });

  describe("background reloads", () => {
    it("never rebuilds the part holding focus while its form has typing", async () => {
      const { store, push } = await mount();
      button(part("profiles"), "Add a profile").click();
      await flush();
      const label = control(part("profiles"), "Label");
      type(label, "half");
      label.focus();
      store.profiles.push({ ...PASTED });
      store.workspaces.push({ id: "ws-9", name: "Ops" });
      push();
      await flush();
      expect(label.isConnected).toBe(true);
      expect(document.activeElement).toBe(label);
      // Other parts follow the push.
      expect(text(part("workspaces"))).toContain("Ops");
      // Once focus leaves, the held part catches up.
      control(part("workspaces"), "New tracker").focus();
      await flush();
      expect(text(part("profiles"))).toContain("octo-home");
      expect(control(part("profiles"), "Label").value).toBe("half");
    });

    it("leaves parts whose data did not change alone", async () => {
      const { store, push } = await mount();
      const before = control(part("workspaces"), "New tracker");
      store.profiles.push({ ...PASTED });
      push();
      await flush();
      expect(before.isConnected).toBe(true);
      expect(text(part("profiles"))).toContain("octo-home");
    });
  });

  describe("the token box", () => {
    const TOKEN = "ghp_typed_not_saved";

    it("keeps the live box (and what is typed) across a redraw, and empties it on reopen", async () => {
      const { view } = await mount({ profiles: [PASTED], repositories: [] });
      const box = control(profileCard("home"), "Paste a token");
      type(box, TOKEN);
      button(part("profiles"), "Add a profile").click();
      await flush();
      button(part("profiles"), "Cancel").click();
      await flush();
      expect(control(profileCard("home"), "Paste a token")).toBe(box);
      expect(box.value).toBe(TOKEN);
      await view.reload();
      await flush();
      expect(control(profileCard("home"), "Paste a token").value).toBe("");
      expect(box.value).toBe("");
    });

    it("drops what was typed when the profile switches to gh", async () => {
      const { store, push } = await mount({ profiles: [PASTED], repositories: [] });
      type(control(profileCard("home"), "Paste a token"), TOKEN);
      const stored = store.profiles[0];
      if (stored !== undefined) stored.tokenSource = "gh";
      push();
      await flush();
      if (stored !== undefined) stored.tokenSource = "keychain";
      push();
      await flush();
      expect(control(profileCard("home"), "Paste a token").value).toBe("");
    });

    it('says "Enter a token" on the box when Save token is pressed with it empty', async () => {
      const { api } = await mount({ profiles: [PASTED], repositories: [] });
      button(profileCard("home"), "Save token").click();
      await flush();
      expect(api.trackerSetProfileToken).not.toHaveBeenCalled();
      const box = control(profileCard("home"), "Paste a token");
      expect(box.getAttribute("aria-invalid")).toBe("true");
      expect(errorOf(box)).toBe("Enter a token");
    });

    it("describes core's refusal on the box too, and drops it once a save passes", async () => {
      const { api } = await mount({ profiles: [PASTED], repositories: [] });
      api.trackerSetProfileToken.mockResolvedValueOnce(
        fail({ kind: "validation", message: "Tokens can't contain spaces" }),
      );
      type(control(profileCard("home"), "Paste a token"), "a b");
      button(profileCard("home"), "Save token").click();
      await flush();
      const box = control(profileCard("home"), "Paste a token");
      expect(errorOf(box)).toBe("Tokens can't contain spaces");
      type(box, "good");
      button(profileCard("home"), "Save token").click();
      await flush();
      const after = control(profileCard("home"), "Replace the token");
      expect(after.hasAttribute("aria-invalid")).toBe(false);
      expect(after.hasAttribute("aria-describedby")).toBe(false);
    });

    it("puts focus on the status line after clearing a gh profile's leftover token", async () => {
      await mount({ tokens: { "p-work": true } });
      button(profileCard("work"), "Clear the pasted token").click();
      await flush();
      expect(document.activeElement?.getAttribute("data-k")).toBe("profiles:token-status:p-work");
    });
  });

  describe("project suggestions", () => {
    it("re-reads the projects on each reload", async () => {
      const { api, view } = await mount();
      await view.reload();
      await flush();
      expect(api.collabProjects).toHaveBeenCalledTimes(2);
    });

    it("offers a project whose host is a profile's SSH alias, with that profile picked", async () => {
      const fake = fakeTracker({ profiles: [PASTED, WORK], repositories: [] });
      fake.api.collabProjects.mockResolvedValue([
        { name: "shop", key: "github-work/acme/shop" },
        { name: "other", key: "elsewhere/acme/other" },
      ]);
      renderTrackerSettings(root, fake.api, { language: "en" });
      await flush();
      button(part("repositories"), "Add a repository").click();
      await flush();
      const pick = control<HTMLSelectElement>(part("repositories"), "From a Jarvis project");
      expect([...pick.options].map((o) => o.textContent)).toEqual([
        "Pick a project",
        "shop (acme/shop)",
      ]);
      type(pick, "shop");
      await flush();
      expect(control<HTMLSelectElement>(part("repositories"), "Profile").value).toBe("p-work");
    });
  });

  describe("live regions", () => {
    it("has one persistent announcement region per part, not repeated by a sync push", async () => {
      const { push, store } = await mount({ profiles: [PASTED], repositories: [] });
      for (const name of ["app", "profiles", "repositories", "environments", "workspaces"]) {
        expect(part(name).querySelectorAll('[data-role="announcement"]')).toHaveLength(1);
      }
      button(part("profiles"), "Add a profile").click();
      await flush();
      type(control(part("profiles"), "Label"), "oss");
      type(control(part("profiles"), "GitHub login"), "octo-oss");
      type(control(part("profiles"), "Commit name"), "Octo");
      type(control(part("profiles"), "Commit email"), "o@o.test");
      button(part("profiles"), "Save").click();
      await flush();
      const region = part("profiles").querySelector('[data-role="announcement"]');
      expect(text(region)).toBe("Profile oss added.");
      store.profiles.push({ ...WORK });
      push();
      await flush();
      expect(part("profiles").querySelector('[data-role="announcement"]')).toBe(region);
    });
  });

  describe("confirm dialogs", () => {
    it("falls back to the part's heading when the opener was redrawn away", async () => {
      const { store, push } = await mount();
      const remove = button(profileCard("work"), "Remove work");
      remove.focus();
      remove.click();
      await flush();
      store.profiles[0] = { ...WORK, commitName: "Changed" };
      push();
      await flush();
      button(dialog(), "Cancel").click();
      await flush();
      expect(document.activeElement).toBe(part("profiles").querySelector("h3"));
    });

    it("closes when the route changes, removing nothing", async () => {
      const { api } = await mount();
      button(profileCard("work"), "Remove work").click();
      await flush();
      showView("people");
      await flush();
      expect(dialogOpen()).toBe(false);
      expect(api.trackerRemoveAccountProfile).not.toHaveBeenCalled();
      showView("settings");
    });
  });

  describe("environment colour", () => {
    it("paints a swatch only for a colour CSS accepts", async () => {
      const supports = vi
        .spyOn(CSS, "supports")
        .mockImplementation(
          (property: string, value?: string) => property === "color" && value === "red",
        );
      await mount({
        environments: {
          "ws-1": [
            { workspaceId: "ws-1", name: "dev", order: 0, color: "red" },
            { workspaceId: "ws-1", name: "uat", order: 1, color: "url(x)" },
          ],
        },
      });
      const row = (name: string) =>
        part("environments").querySelector(`[data-environment-name="${name}"]`);
      const swatch = row("dev")?.querySelector<HTMLElement>(".settings-tracker-swatch");
      expect(swatch?.style.backgroundColor).toBe("red");
      expect(row("uat")?.querySelector(".settings-tracker-swatch")).toBeNull();
      supports.mockRestore();
    });
  });
});

// ---------------------------------------------------------------------------------------------
// The tabbed page (Task 10)
// ---------------------------------------------------------------------------------------------

describe("Tabbed page", () => {
  // The AI dialog listens on the document while open; close any left by a test.
  afterEach(() => {
    for (let i = 0; i < 3; i += 1) {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    }
  });
  const tab = (name: string): HTMLElement => {
    const found = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) =>
      text(t).startsWith(name),
    );
    if (found === undefined) throw new Error(`no tab ${name}`);
    return found;
  };
  const panelOf = (t: HTMLElement): HTMLElement => {
    const found = document.getElementById(t.getAttribute("aria-controls") ?? "");
    if (found === null) throw new Error("no panel");
    return found;
  };
  const SHOP: Seed = {
    workspaces: [
      { id: "ws-1", name: "Default" },
      { id: "ws-2", name: "Shop", projectKey: "github.com/acme/portal" },
    ],
    environments: { "ws-1": [], "ws-2": [] },
    repositories: [BACKEND],
  };

  it("shows tabs and Overview by default", async () => {
    await mount({ repositories: [BACKEND], profiles: [WORK] });
    const names = [...root.querySelectorAll('[role="tab"]')].map((t) => text(t));
    expect(names.map((n) => n.replace(/\s*\d+$/, ""))).toEqual([
      "Overview",
      "Environments",
      "Repositories",
      "Accounts",
      "Rules",
    ]);
    expect(root.querySelectorAll('[role="tablist"]')).toHaveLength(1);
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
    expect(tab("Rules").getAttribute("aria-selected")).toBe("false");
    expect(panelOf(tab("Overview")).hidden).toBe(false);
    expect(panelOf(tab("Rules")).hidden).toBe(true);
    expect(panelOf(tab("Overview")).getAttribute("role")).toBe("tabpanel");
    expect(text(tab("Repositories"))).toContain("1");
    expect(text(panelOf(tab("Overview")))).toContain("develop");
  });

  it("moves between tabs with the arrow keys, Home and End", async () => {
    await mount({ repositories: [BACKEND] });
    const key = (target: HTMLElement, k: string): void => {
      target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
    };
    key(tab("Overview"), "ArrowRight");
    expect(tab("Environments").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Environments"));
    key(tab("Environments"), "End");
    expect(tab("Rules").getAttribute("aria-selected")).toBe("true");
    key(tab("Rules"), "ArrowRight");
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
    key(tab("Overview"), "ArrowLeft");
    expect(tab("Rules").getAttribute("aria-selected")).toBe("true");
    key(tab("Rules"), "Home");
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
    expect(tab("Overview").tabIndex).toBe(0);
    expect(tab("Rules").tabIndex).toBe(-1);
  });

  it("the store always has a Default tracker: a fresh store shows the tabs, never a separate empty page", async () => {
    await mount({ repositories: [] });
    expect(root.querySelector('[data-testid="tracker-empty"]')).toBeNull();
    expect(root.querySelector<HTMLElement>('[role="tablist"]')?.hidden).toBe(false);
  });

  it("a tracker without repositories keeps its tabs, and Overview offers all three ways in", async () => {
    await mount({ repositories: [] });
    const overview = panelOf(tab("Overview"));
    expect(overview.hidden).toBe(false);
    expect(text(overview)).toContain("No repositories in this tracker yet");
    expect(hasButton(overview, "✨ Fill with AI")).toBe(true);
    expect(hasButton(overview, "Set up by hand")).toBe(true);
    expect(hasButton(overview, "Add a GitHub account")).toBe(true);
    tab("Accounts").click();
    expect(panelOf(tab("Accounts")).hidden).toBe(false);
  });

  it("Add a GitHub account in Overview opens the Accounts tab", async () => {
    await mount({ repositories: [], profiles: [] });
    button(panelOf(tab("Overview")), "Add a GitHub account").click();
    await flush();
    expect(tab("Accounts").getAttribute("aria-selected")).toBe("true");
    expect(panelOf(tab("Accounts")).hidden).toBe(false);
  });

  it("Overview's Set up by hand opens the Repositories tab", async () => {
    await mount({ repositories: [] });
    button(panelOf(tab("Overview")), "Set up by hand").click();
    await flush();
    expect(tab("Repositories").getAttribute("aria-selected")).toBe("true");
  });

  it("the header's Set up by hand shows the create form and the tabs", async () => {
    await mount({ repositories: [] });
    button(root.querySelector(".tkr-header-actions") as HTMLElement, "Set up by hand").click();
    await flush();
    expect(root.querySelector<HTMLElement>('[role="tablist"]')?.hidden).toBe(false);
    const box = control(part("workspaces"), "New tracker");
    expect(box.closest("[hidden]")).toBeNull();
  });

  it("M11: Overview doesn't flash its empty block while repositories load, or after a failed load", async () => {
    const loading = fakeTracker({ repositories: [BACKEND] });
    loading.api.trackerListRepositories.mockReturnValue(new Promise(() => undefined));
    renderTrackerSettings(root, loading.api, { language: "en" });
    await flush();
    expect(text(panelOf(tab("Overview")))).not.toContain("No repositories in this tracker yet");
    root.replaceChildren();
    const failed = fakeTracker({ repositories: [BACKEND] });
    failed.api.trackerListRepositories.mockResolvedValue(fail({ kind: "other", message: "x" }));
    renderTrackerSettings(root, failed.api, { language: "en" });
    await flush();
    expect(text(panelOf(tab("Overview")))).not.toContain("No repositories in this tracker yet");
  });

  it("Fill with AI opens the dialog", async () => {
    await mount({ repositories: [BACKEND] });
    expect(document.querySelector(".tai-dialog")).toBeNull();
    button(root, "✨ Fill with AI").click();
    await flush();
    const open = document.querySelector<HTMLElement>(".tai-dialog");
    expect(open).not.toBeNull();
    expect(open?.closest("[hidden]")).toBeNull();
  });

  it("Re-check with AI opens the dialog with the linked project ticked", async () => {
    await mount({ ...SHOP, settings: { openWorkspaceId: "ws-2" } });
    button(panelOf(tab("Overview")), "✨ Re-check with AI").click();
    await flush();
    const box = document.querySelector<HTMLInputElement>('.tai-dialog [data-project="portal"]');
    expect(box?.checked).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>('.tai-dialog [data-project="backend"]')?.checked,
    ).toBe(false);
  });

  it("Re-check with AI opens with nothing ticked when the tracker has no link", async () => {
    await mount({ repositories: [BACKEND] });
    button(panelOf(tab("Overview")), "✨ Re-check with AI").click();
    await flush();
    expect(document.querySelectorAll<HTMLInputElement>(".tai-dialog [data-project]").length).toBe(
      2,
    );
    expect(document.querySelectorAll(".tai-dialog [data-project]:checked")).toHaveLength(0);
  });

  it('Accounts shows "gh at /opt/homebrew/bin/gh"', async () => {
    await mount({ profiles: [WORK], repositories: [BACKEND] });
    tab("Accounts").click();
    const panel = panelOf(tab("Accounts"));
    expect(panel.hidden).toBe(false);
    expect(text(panel)).toContain("gh at /opt/homebrew/bin/gh");
  });

  it("Accounts says so when gh is not installed", async () => {
    const fake = fakeTracker({ profiles: [WORK], repositories: [BACKEND] });
    fake.api.trackerGhStatus.mockResolvedValue(ok({ installed: false }));
    renderTrackerSettings(root, fake.api, { language: "en" });
    await flush();
    tab("Accounts").click();
    expect(text(panelOf(tab("Accounts")))).toContain("GitHub CLI (gh) isn't installed");
  });

  it("workspace rename lives in the header menu", async () => {
    await mount({ repositories: [BACKEND] });
    const menuNow = (): HTMLElement =>
      part("workspaces").querySelector<HTMLElement>('[role="menu"]') as HTMLElement;
    expect(menuNow()).not.toBeNull();
    expect(menuNow().hidden).toBe(true);
    expect(menuNow().closest('[role="tabpanel"]')).toBeNull();
    expect(button(part("workspaces"), "Tracker actions").getAttribute("aria-expanded")).toBe(
      "false",
    );
    button(part("workspaces"), "Tracker actions").click();
    await flush();
    expect(menuNow().hidden).toBe(false);
    expect(button(part("workspaces"), "Tracker actions").getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(hasButton(menuNow(), "Rename Default")).toBe(true);
    button(menuNow(), "Rename Default").click();
    await flush();
    expect(part("workspaces").querySelector<HTMLElement>('[role="menu"]')?.hidden).toBe(true);
    expect(part("workspaces").querySelector('[data-k="ws:rename-box"]')).not.toBeNull();
  });

  it("Escape closes the header menu and gives focus back to its button", async () => {
    await mount({ repositories: [BACKEND] });
    button(part("workspaces"), "Tracker actions").click();
    await flush();
    const menu = (): HTMLElement =>
      part("workspaces").querySelector<HTMLElement>('[role="menu"]') as HTMLElement;
    expect(menu().hidden).toBe(false);
    menu().dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await flush();
    expect(menu().hidden).toBe(true);
    expect(document.activeElement).toBe(button(part("workspaces"), "Tracker actions"));
  });

  it("open({workspaceId}) selects that tracker and Overview", async () => {
    const { view } = await mount({ ...SHOP, profiles: [WORK] });
    tab("Accounts").click();
    expect(tab("Accounts").getAttribute("aria-selected")).toBe("true");
    await view.open({ workspaceId: "ws-2" });
    await flush();
    expect(tab("Overview").getAttribute("aria-selected")).toBe("true");
    const picker = part("workspaces").querySelector<HTMLSelectElement>('[data-k="ws:pick"]');
    expect(picker?.value).toBe("ws-2");
  });

  it("Rules shows the four cards", async () => {
    await mount({ repositories: [BACKEND] });
    tab("Rules").click();
    const panel = panelOf(tab("Rules"));
    const cards = [...panel.querySelectorAll<HTMLElement>('[data-testid="rules-card"]')];
    expect(cards.map((c) => text(c.querySelector("h4")))).toEqual([
      "Sync",
      "Lifecycle",
      "Branches",
      "Agent writes",
    ]);
    expect(panel.querySelector('[data-testid="settings-sync"]')).not.toBeNull();
  });

  it("names the tabs in Arabic", async () => {
    const fake = fakeTracker({ repositories: [BACKEND] });
    renderTrackerSettings(root, fake.api, { language: "ar" });
    await flush();
    const names = [...root.querySelectorAll('[role="tab"]')].map((t) => text(t));
    expect(names[0]).toContain("نظرة عامة");
    expect(names).toHaveLength(5);
  });
});
