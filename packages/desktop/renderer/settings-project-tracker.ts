// Settings → Projects: the Tracker button on each project row. Opens the project's tracker, links
// the tracker that already holds its repo, or sets a new one up. The decision is pure
// (project-trackers.ts); this file holds the cache, the pending guard and the DOM.
import type * as Tracker from "@jarvis/core/tracker";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES } from "../src/messages.js";
import {
  type ProjectRef,
  type ProjectTrackerState,
  projectTrackerState,
  type TrackerContext,
} from "./project-trackers.js";
import type { TrackerSettingsOpen } from "./settings-tracker.js";

export type ProjectTrackerApi = Partial<
  Pick<
    RendererApi,
    | "trackerListWorkspaces"
    | "trackerListRepositories"
    | "trackerListAccountProfiles"
    | "trackerSetUpProjectTracker"
    | "trackerLinkWorkspaceProject"
    | "trackerUpdateSettings"
    | "collabProjects"
    | "onTrackerChanged"
  >
>;

export interface ProjectTrackerButtons {
  load(): Promise<void>;
  button(row: { name: string; saved: boolean }): HTMLElement | null;
}

type Language = "ar" | "en";
type Picker = { profileId: string | undefined };

export function createProjectTrackerButtons(
  api: ProjectTrackerApi,
  options: {
    language: Language;
    onChange(): void;
    openTracker(request: TrackerSettingsOpen): void;
  },
): ProjectTrackerButtons {
  const T = MESSAGES.projectTrackerUi(options.language);
  const { onChange, openTracker } = options;

  let workspaces: Tracker.Workspace[] | undefined;
  let repositories: Tracker.Repository[] | undefined;
  let profiles: Tracker.AccountProfile[] | undefined;
  let projects: ProjectRef[] | undefined;
  let subscribed = false;
  /** Rows drawn so far (name → saved): what the change check compares. */
  const rows = new Map<string, boolean>();
  /** Per project name, so a redraw keeps an open picker and its choice. */
  const pickers = new Map<string, Picker>();
  const statuses = new Map<string, string>();
  /** Project keys with a write in flight. */
  const pending = new Set<string>();
  let ids = 0;

  const context = (): TrackerContext | undefined =>
    workspaces === undefined ||
    repositories === undefined ||
    profiles === undefined ||
    projects === undefined
      ? undefined
      : { projects, workspaces, repositories, profiles };

  /** A JSON key of every drawn row's state; null until everything is loaded. */
  const signature = (): string | null => {
    const ctx = context();
    if (ctx === undefined) return null;
    return JSON.stringify(
      [...rows].map(([name, saved]) => [name, projectTrackerState({ name, saved }, ctx)]),
    );
  };

  async function readTracker(): Promise<void> {
    const read = async <T>(
      run: (() => Promise<Tracker.TrackerResult<T>>) | undefined,
    ): Promise<T | undefined> => {
      try {
        const result = await run?.();
        return result?.ok ? result.value : undefined;
      } catch {
        return undefined;
      }
    };
    const [w, r, p] = await Promise.all([
      read(api.trackerListWorkspaces),
      read(api.trackerListRepositories),
      read(api.trackerListAccountProfiles),
    ]);
    if (w !== undefined) workspaces = w;
    if (r !== undefined) repositories = r;
    if (p !== undefined) profiles = p;
  }

  async function readProjects(): Promise<void> {
    try {
      const list = await api.collabProjects?.();
      if (list !== undefined) {
        projects = list.map((x) =>
          x.key === undefined ? { name: x.name } : { name: x.name, key: x.key },
        );
      }
    } catch {
      // The list read last stands.
    }
  }

  /** Re-reads the three tracker lists only (never git, via collabProjects). */
  async function refreshTracker(): Promise<void> {
    const before = signature();
    await readTracker();
    if (signature() !== before) onChange();
  }

  async function load(): Promise<void> {
    if (!subscribed) {
      subscribed = true;
      api.onTrackerChanged?.(() => void refreshTracker());
    }
    const before = signature();
    await Promise.all([readTracker(), readProjects()]);
    if (signature() !== before) onChange();
  }

  async function settle<T>(
    projectKey: string,
    name: string,
    write: () => Promise<Tracker.TrackerResult<T>>,
    opened: (value: T) => string,
  ): Promise<void> {
    if (pending.has(projectKey)) return;
    pending.add(projectKey);
    statuses.delete(name);
    onChange();
    let result: Tracker.TrackerResult<T>;
    try {
      result = await write();
    } catch (error: unknown) {
      result = { ok: false, error: { kind: "other", message: String(error) } };
    }
    pending.delete(projectKey);
    if (result.ok) {
      pickers.delete(name);
      await readTracker();
      openTracker({ workspaceId: opened(result.value) });
    } else if (
      result.error.kind === "conflict" &&
      result.error.entity === "workspace" &&
      result.error.id !== undefined
    ) {
      pickers.delete(name);
      await readTracker();
      openTracker({ workspaceId: result.error.id });
    } else {
      statuses.set(name, T.failed(result.error.message));
    }
    onChange();
  }

  const failedWrite = {
    ok: false as const,
    error: { kind: "other" as const, message: "" },
  };

  const setUp = (name: string, projectKey: string, profileId: string): Promise<void> =>
    settle(
      projectKey,
      name,
      async () =>
        (await api.trackerSetUpProjectTracker?.({ projectKey, projectName: name, profileId })) ??
        failedWrite,
      (v) => v.workspace.id,
    );

  function textButton(label: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "settings-add";
    b.textContent = label;
    b.addEventListener("click", onClick);
    return b;
  }

  function stateButton(
    name: string,
    state: ProjectTrackerState,
    wrap: HTMLElement,
  ): HTMLButtonElement {
    const reason = (text: string): HTMLButtonElement => {
      const b = textButton(T.setUp, () => {});
      b.disabled = true;
      b.title = text;
      const note = document.createElement("span");
      note.className = "sr-only";
      ids += 1;
      note.id = `project-tracker-note-${ids}`;
      note.textContent = text;
      b.setAttribute("aria-describedby", note.id);
      wrap.append(note);
      return b;
    };
    switch (state.kind) {
      case "tracker":
        return textButton(T.open, () => openTracker({ workspaceId: state.workspaceId }));
      case "in-other":
        return textButton(T.inOther(state.holder), () =>
          openTracker({ workspaceId: state.workspaceId }),
        );
      case "make-this": {
        const b = textButton(
          T.makeThis,
          () =>
            void settle(
              state.projectKey,
              name,
              async () =>
                (await api.trackerLinkWorkspaceProject?.(state.workspaceId, state.projectKey)) ??
                failedWrite,
              (w) => w.id,
            ),
        );
        b.disabled = pending.has(state.projectKey);
        return b;
      }
      case "set-up": {
        const profile = state.profile;
        const key = state.projectKey;
        const b = textButton(T.setUp, () => {
          if (profile.kind === "none") openTracker({ addProfileFor: name });
          else if (profile.kind === "one") void setUp(name, key, profile.profileId);
          else {
            statuses.delete(name);
            if (pickers.has(name)) pickers.delete(name);
            else pickers.set(name, { profileId: profile.preselect });
            onChange();
          }
        });
        b.disabled = pending.has(key);
        return b;
      }
      case "no-origin":
        return reason(state.reason === "none" ? T.noOrigin : T.notGithub(state.host));
      case "unsaved":
        return reason(T.unsaved);
    }
  }

  function picker(name: string, state: ProjectTrackerState, choice: Picker): HTMLElement {
    const box = document.createElement("span");
    box.className = "settings-project-tracker-picker";
    const select = document.createElement("select");
    select.setAttribute("aria-label", T.pickProfile);
    for (const profile of profiles ?? []) {
      const option = document.createElement("option");
      option.value = profile.id;
      option.textContent = profile.label;
      select.append(option);
    }
    if (choice.profileId !== undefined) select.value = choice.profileId;
    select.addEventListener("change", () => {
      choice.profileId = select.value;
    });
    const key = state.kind === "set-up" ? state.projectKey : "";
    const confirm = textButton(T.confirmSetUp, () => {
      const profileId = select.value;
      choice.profileId = profileId;
      void setUp(name, key, profileId);
    });
    confirm.disabled = pending.has(key);
    const cancel = textButton(T.cancel, () => {
      pickers.delete(name);
      onChange();
    });
    box.append(select, confirm, cancel);
    return box;
  }

  function button(row: { name: string; saved: boolean }): HTMLElement | null {
    if (
      api.trackerListWorkspaces === undefined ||
      api.trackerListRepositories === undefined ||
      api.trackerListAccountProfiles === undefined ||
      api.trackerSetUpProjectTracker === undefined ||
      api.trackerLinkWorkspaceProject === undefined ||
      api.collabProjects === undefined
    ) {
      return null;
    }
    rows.set(row.name, row.saved);
    const wrap = document.createElement("span");
    wrap.className = "settings-project-tracker";
    const ctx = context();
    if (ctx === undefined) {
      const b = textButton(T.open, () => {});
      b.disabled = true;
      wrap.append(b);
      return wrap;
    }
    const state = projectTrackerState(row, ctx);
    wrap.append(stateButton(row.name, state, wrap));
    const choice = pickers.get(row.name);
    if (choice !== undefined && state.kind === "set-up" && state.profile.kind === "choose") {
      wrap.append(picker(row.name, state, choice));
    }
    const status = statuses.get(row.name);
    if (status !== undefined) {
      const line = document.createElement("span");
      line.className = "settings-note";
      line.setAttribute("role", "status");
      line.textContent = status;
      wrap.append(line);
    }
    return wrap;
  }

  return { load, button };
}
