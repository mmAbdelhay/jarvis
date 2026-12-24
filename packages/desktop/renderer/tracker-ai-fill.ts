// Settings → Tracker → "Fill with AI": a three-step dialog (Projects → Reading → Review) that asks
// the orchestrator to draft trackers from the picked projects' repos, lets the user check and
// edit the draft, and only then saves it. Plain DOM; every string from the API, GitHub or the
// user (branch names, reasons, names, log lines) goes in through textContent or a property,
// never innerHTML. Esc, the Tab trap and focus return come from collab-modal.
import type * as Tracker from "@jarvis/core/tracker";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES } from "../src/messages.js";
import type {
  AiFillDraftResult,
  AiFillEvent,
  AiFillProject,
  AiFillRepoBranches,
} from "../src/tracker-ai-fill.js";
import { createModal, rebuildKeepFocus } from "./collab-modal.js";

type Language = "ar" | "en";
type Group = "A" | "B" | "C";
type Mode = "together" | "each" | "mix";

export type TrackerAiFillApi = Pick<
  RendererApi,
  | "trackerAiFillProjects"
  | "trackerAiFillDraft"
  | "trackerAiFillRevise"
  | "trackerAiFillCancel"
  | "trackerApplyTrackerDrafts"
  | "onTrackerAiFillEvent"
  | "trackerListAccountProfiles"
>;

export interface TrackerAiFillOptions {
  language: Language;
  /** Project names to tick when the dialog opens. */
  preselect?: string[];
  /** Called with the ids of the trackers just saved (also after a partial apply). */
  onApplied: (workspaceIds: string[]) => void;
  /** "Add a GitHub account" on a no-access row: called after the dialog has closed. */
  onAddAccount?: () => void;
}

/** Core's ENV_NAME_PATTERN (core/src/tracker/ai-fill/draft.ts). The renderer can't import core values; the test pins the two equal. */
export const ENV_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/;
const GROUPS: readonly Group[] = ["A", "B", "C"];
const LOG_ICONS: Record<string, string> = { info: "ℹ️", repo: "🔗", warn: "⚠️", ai: "🧠" };
const TOAST_MS = 4000;
/** Core's LABEL_MAX_LENGTH: tracker names and repository labels. */
const LABEL_MAX = 50;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className !== undefined) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Repo names, branches and logins read left to right inside an Arabic page. */
function ltr<T extends HTMLElement>(node: T): T {
  node.dir = "ltr";
  return node;
}

function button(
  label: string,
  act: string,
  onClick: () => void,
  kind: "primary" | "ai" | "ghost" | "small" = "ghost",
): HTMLButtonElement {
  const b = el("button", `tai-btn tai-btn--${kind}`, label);
  b.type = "button";
  b.dataset["act"] = act;
  b.dataset["k"] = act;
  b.addEventListener("click", onClick);
  return b;
}

const repoKeyOf = (r: { owner: string; name: string }): string => `${r.owner}/${r.name}`;

export function openTrackerAiFill(
  api: TrackerAiFillApi,
  options: TrackerAiFillOptions,
): { close(): void } {
  const ar = options.language === "ar";
  const T = MESSAGES.trackerAiFillUi(options.language);
  /** A reason the code wrote shows in the user's language; one the model wrote shows as written. */
  const reasonOf = (x: { reason: string; reasonCode?: Tracker.ReasonCode }): string =>
    (x.reasonCode === undefined ? undefined : T.reason(x.reasonCode.code, x.reasonCode.params)) ??
    x.reason;

  interface State {
    step: 1 | 2 | 3;
    projects: AiFillProject[] | undefined;
    loadError: string | undefined;
    sel: Set<string>;
    mode: Mode;
    groups: Record<string, Group>;
    note: string;
    error: string | undefined;
    flowId: string | undefined;
    log: AiFillEvent[];
    drafts: Tracker.TrackerDraft[];
    drafted: "ai" | "heuristic";
    dcur: number;
    draftErrors: Map<string, string>;
    tabs: boolean;
    pending: boolean;
    asking: boolean;
    askMessage: string | undefined;
    envError: string | undefined;
    addingEnv: boolean;
    profiles: Tracker.AccountProfile[];
    branches: Record<string, AiFillRepoBranches>;
  }
  const state: State = {
    step: 1,
    projects: undefined,
    loadError: undefined,
    sel: new Set(),
    mode: "together",
    groups: {},
    note: "",
    error: undefined,
    flowId: undefined,
    log: [],
    drafts: [],
    drafted: "ai",
    dcur: 0,
    draftErrors: new Map(),
    tabs: false,
    pending: false,
    asking: false,
    askMessage: undefined,
    envError: undefined,
    addingEnv: false,
    profiles: [],
    branches: {},
  };
  let closed = false;
  let run = 0;

  // ---- shell ----
  const scrim = el("div", "tai-scrim");
  scrim.hidden = true;
  const dialog = el("div", "tai-dialog");
  dialog.dir = ar ? "rtl" : "ltr";
  dialog.lang = options.language;
  const titleId = "tai-title";
  dialog.setAttribute("aria-labelledby", titleId);
  const head = el("div", "tai-head");
  const heading = el("div", "tai-heading");
  const title = el("div", "tai-title", T.title);
  title.id = titleId;
  heading.append(title, el("div", "tai-sub", T.subtitle));
  const stepper = el("div", "tai-steps");
  stepper.setAttribute("role", "list");
  stepper.setAttribute("aria-label", T.stepsLabel);
  head.append(heading, stepper);
  const body = el("div", "tai-body");
  const footer = el("div", "tai-footer");
  dialog.append(head, body, footer);
  scrim.append(dialog);
  document.body.append(scrim);

  const modal = createModal({
    host: scrim,
    dialog,
    hostKey: "tracker-ai-fill",
    onClose: () => {
      closed = true;
      run++;
      cancelFlow();
      stopListening?.();
      document.removeEventListener("keydown", escGuard, true);
      scrim.remove();
    },
  });
  const close = (): void => modal.hide();
  // Registered before the modal's own Esc handler, so it runs first: Esc does nothing while a
  // save or a revise is in flight (the result must land in a dialog that is still there).
  const escGuard = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && (state.pending || state.asking)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  document.addEventListener("keydown", escGuard, true);
  let stopListening: (() => void) | undefined;

  /** The flow id is the renderer's own, so it can always be cancelled, even before an event. */
  function cancelFlow(): void {
    if (state.flowId === undefined) return;
    const id = state.flowId;
    state.flowId = undefined;
    void api.trackerAiFillCancel(id);
  }

  const toast = (text: string): void => {
    const node = el("div", "tai-toast", text);
    node.setAttribute("role", "status");
    document.body.append(node);
    setTimeout(() => node.remove(), TOAST_MS);
  };

  // ---- helpers over the state ----
  const groupOf = (name: string): string =>
    state.mode === "together" ? "A" : state.mode === "each" ? name : (state.groups[name] ?? "A");
  const trackerCount = (): number => new Set([...state.sel].map(groupOf)).size;
  const profileLabel = (id: string): string => {
    const p = state.profiles.find((x) => x.id === id);
    return p === undefined ? id : `${p.label} (${p.githubLogin})`;
  };
  const current = (): Tracker.TrackerDraft | undefined => state.drafts[state.dcur];

  /** Repos with no account at all (not counting an accepted profile suggestion). */
  const reposWithoutAccess = (): number =>
    state.drafts.reduce(
      (total, d) => total + d.repos.filter((r) => r.profileId === null).length,
      0,
    );
  /** A new tracker with no repository the service could read has nothing to save. */
  const applicable = (d: Tracker.TrackerDraft): boolean =>
    d.workspaceId !== null || toInput(d).repos.length > 0;

  const cellsToCheck = (): number =>
    state.drafts.reduce(
      (total, d) =>
        total +
        d.repos
          .filter((r) => r.profileId !== null)
          .reduce(
            (n, r) =>
              n +
              d.environments.filter((e) => (r.cells[e]?.confidence ?? "none") !== "sure").length,
            0,
          ),
      0,
    );

  function branchOptions(
    d: Tracker.TrackerDraft,
    r: Tracker.TrackerDraft["repos"][number],
  ): string[] {
    const known = state.branches[repoKeyOf(r).toLowerCase()];
    if (known !== undefined) return [...known.branches];
    const names = new Set<string>();
    for (const cell of Object.values(r.cells)) if (cell.branch !== null) names.add(cell.branch);
    for (const s of d.suggestions) {
      if (s.kind !== "branch") continue;
      const at = s.target.lastIndexOf(":");
      if (s.target.slice(0, at) !== repoKeyOf(r)) continue;
      names.add(s.to);
    }
    return [...names];
  }

  /** A cell the tracker already has: it changes only through its accepted suggestion. */
  const isLocked = (r: Tracker.TrackerDraft["repos"][number], cell: Tracker.DraftCell): boolean =>
    r.existing && cell.locked === true;

  /** A name a new environment may not take: an accepted rename's target. */
  const renameTarget = (d: Tracker.TrackerDraft, name: string): boolean =>
    d.suggestions.some(
      (s) =>
        s.kind === "environment-name" && s.accepted && s.to.toLowerCase() === name.toLowerCase(),
    );

  // ---- stepper ----
  function renderStepper(): void {
    const items = ([1, 2, 3] as const).map((n) => {
      const item = el("span", "tai-step", T.stepName(n));
      item.setAttribute("role", "listitem");
      if (n === state.step) {
        item.classList.add("tai-step--on");
        item.setAttribute("aria-current", "step");
      } else if (n < state.step) item.classList.add("tai-step--done");
      return item;
    });
    stepper.replaceChildren(...items);
  }

  function paint(nodes: Node[], foot: Node[]): void {
    renderStepper();
    rebuildKeepFocus(body, nodes);
    footer.replaceChildren(...foot);
  }

  // ---- step 1: projects ----
  function renderProjects(): void {
    const nodes: Node[] = [];
    const projects = state.projects;
    const top = el("div", "tai-toprow");
    top.append(
      el("b", undefined, T.whichProjects),
      el("span", "tai-muted", T.picked(state.sel.size)),
    );
    top.append(el("span", "tai-grow"), el("span", "tai-muted", T.putIn));
    const seg = el("div", "tai-seg");
    const modes: [Mode, string][] = [
      ["together", T.modeTogether],
      ["each", T.modeEach],
      ["mix", T.modeMix],
    ];
    for (const [mode, label] of modes) {
      const b = el(
        "button",
        state.mode === mode ? "tai-seg-btn tai-seg-btn--on" : "tai-seg-btn",
        label,
      );
      b.type = "button";
      b.dataset["mode"] = mode;
      b.dataset["k"] = `mode:${mode}`;
      b.setAttribute("aria-pressed", String(state.mode === mode));
      b.addEventListener("click", () => {
        state.mode = mode;
        renderProjects();
      });
      seg.append(b);
    }
    top.append(seg);
    nodes.push(top);

    if (state.loadError !== undefined) {
      const err = el("div", "tai-error", state.loadError);
      err.setAttribute("role", "alert");
      nodes.push(err);
    } else if (projects === undefined) {
      nodes.push(el("p", "tai-muted", T.loading));
    } else if (projects.length === 0) {
      nodes.push(el("p", "tai-muted", T.noProjects));
    }
    for (const p of projects ?? []) {
      const usable = p.key !== null && p.owner !== null && p.repo !== null;
      const picked = state.sel.has(p.name);
      const row = el(
        "label",
        `tai-proj${picked ? " tai-proj--sel" : ""}${usable ? "" : " tai-proj--off"}`,
      );
      row.dataset["row"] = p.name;
      const box = el("input");
      box.type = "checkbox";
      box.checked = picked;
      box.disabled = !usable;
      box.dataset["project"] = p.name;
      box.dataset["k"] = `project:${p.name}`;
      box.addEventListener("change", () => {
        if (box.checked) state.sel.add(p.name);
        else state.sel.delete(p.name);
        renderProjects();
      });
      const nm = el("div", "tai-proj-name");
      nm.append(
        ltr(el("span", undefined, p.name)),
        ltr(el("small", undefined, usable ? (p.key ?? "") : "")),
      );
      if (!usable) nm.lastElementChild?.replaceChildren(T.noOrigin);
      if (!usable) (nm.lastElementChild as HTMLElement).dir = ar ? "rtl" : "ltr";
      const badge = el("span", "tai-slot");
      if (p.inTracker !== null)
        badge.append(el("span", "tai-pill tai-pill--dim", T.hasTracker(p.inTracker.name)));
      const slot = el("div", "tai-slot");
      if (picked && state.mode === "mix") {
        const select = el("select");
        select.dataset["group"] = p.name;
        select.dataset["k"] = `group:${p.name}`;
        for (const g of GROUPS) {
          const o = el("option", undefined, T.trackerLetter(g));
          o.value = g;
          o.selected = (state.groups[p.name] ?? "A") === g;
          select.append(o);
        }
        select.addEventListener("change", () => {
          state.groups[p.name] = select.value as Group;
          renderProjects();
        });
        slot.append(select);
      } else if (picked) {
        slot.append(
          el(
            "span",
            "tai-pill tai-pill--ai",
            state.mode === "together" ? T.trackerLetter("A") : T.ownTracker,
          ),
        );
      }
      row.append(box, nm, badge, slot);
      nodes.push(row);
    }

    const field = el("div", "tai-field");
    const label = el("label", undefined, `${T.noteLabel} `);
    label.append(el("span", "tai-muted", T.noteOptional));
    const note = el("textarea");
    note.rows = 2;
    note.value = state.note;
    note.placeholder = T.notePlaceholder;
    note.dataset["note"] = "";
    note.dataset["k"] = "note";
    note.id = "tai-note";
    label.htmlFor = note.id;
    note.addEventListener("input", () => {
      state.note = note.value;
    });
    field.append(label, note);
    nodes.push(
      field,
      el(
        "p",
        "tai-muted",
        state.mode === "together" ? T.hintTogether : state.mode === "each" ? T.hintEach : T.hintMix,
      ),
    );

    const foot: Node[] = [button(T.cancel, "cancel", close)];
    foot.push(el("span", "tai-grow"));
    foot.push(
      el("span", "tai-muted", state.sel.size > 0 ? T.willDraft(trackerCount()) : T.pickOne),
    );
    const go = button(T.draftButton, "draft", () => void startDraft(), "ai");
    go.disabled = state.sel.size === 0;
    foot.push(go);
    if (state.error !== undefined) {
      const err = el("div", "tai-error", state.error);
      err.setAttribute("role", "alert");
      nodes.push(err);
    }
    paint(nodes, foot);
  }

  // ---- step 2: reading ----
  function renderReading(): void {
    const log = el("div", "tai-log");
    log.setAttribute("role", "log");
    log.setAttribute("aria-live", "polite");
    const lines = state.log.length > 0 ? state.log : [];
    for (const line of lines) {
      const row = el("div", "tai-line");
      row.append(
        el("span", "tai-line-icon", LOG_ICONS[line.icon] ?? "•"),
        el(
          "span",
          undefined,
          (line.code === undefined ? undefined : T.eventLine(line.code, line.params)) ?? line.text,
        ),
      );
      log.append(row);
    }
    const wait = el("div", "tai-line");
    const spin = el("span", "tai-spin");
    spin.setAttribute("aria-hidden", "true");
    wait.append(el("span", "tai-line-icon"), el("span", undefined, T.writing));
    wait.firstElementChild?.append(spin);
    log.append(wait);
    paint(
      [log],
      [button(T.stop, "stop", stop), el("span", "tai-grow"), el("span", "tai-muted", T.readOnly)],
    );
  }

  function stop(): void {
    run++;
    cancelFlow();
    state.step = 1;
    state.error = T.stopped;
    renderProjects();
  }

  async function startDraft(): Promise<void> {
    const projects = (state.projects ?? []).map((p) => p.name).filter((n) => state.sel.has(n));
    if (projects.length === 0) return;
    const grouping: Tracker.Grouping =
      state.mode === "mix"
        ? {
            mode: "mix",
            groups: Object.fromEntries(projects.map((n) => [n, state.groups[n] ?? "A"])),
          }
        : { mode: state.mode };
    const mine = ++run;
    state.step = 2;
    state.error = undefined;
    // Back from Review and drafting again: the earlier flow is done with.
    cancelFlow();
    const flowId = crypto.randomUUID();
    state.flowId = flowId;
    state.log = [];
    renderReading();
    let result: Tracker.TrackerResult<AiFillDraftResult>;
    try {
      result = await api.trackerAiFillDraft({
        flowId,
        projects,
        grouping,
        note: state.note.trim(),
      });
    } catch (error) {
      result = {
        ok: false,
        error: { kind: "other", message: error instanceof Error ? error.message : String(error) },
      };
    }
    // A stopped or closed run: its flow was cancelled by id when it was stopped.
    if (closed || mine !== run) return;
    if (!result.ok) {
      state.step = 1;
      state.error = T.draftFailed(T.fillError(result.error.message));
      renderProjects();
      return;
    }
    state.flowId = result.value.flowId;
    state.drafts = structuredClone(result.value.drafts);
    state.drafted = result.value.drafted;
    state.branches = result.value.facts;
    state.dcur = 0;
    state.draftErrors = new Map();
    state.tabs = state.drafts.length > 1;
    state.askMessage = undefined;
    state.envError = undefined;
    state.addingEnv = false;
    state.step = 3;
    renderReview();
  }

  // ---- step 3: review ----
  function setCell(r: Tracker.TrackerDraft["repos"][number], env: string, branch: string): void {
    r.cells[env] =
      branch === ""
        ? { branch: null, confidence: "none", reason: T.notMappedReason }
        : { branch, confidence: "sure", reason: T.setByYou };
  }

  function renameEnv(d: Tracker.TrackerDraft, from: string, to: string): void {
    d.environments = d.environments.map((e) => (e === from ? to : e));
    for (const r of d.repos) {
      const cell = r.cells[from];
      if (cell === undefined) continue;
      r.cells = Object.fromEntries(
        Object.entries(r.cells).map(([k, v]) => [k === from ? to : k, v]),
      );
    }
    for (const s of d.suggestions) {
      if (s.kind === "branch" && s.target.endsWith(`:${from}`)) {
        s.target = `${s.target.slice(0, s.target.lastIndexOf(":"))}:${to}`;
      }
    }
  }

  function envEditor(d: Tracker.TrackerDraft): HTMLElement {
    const wrap = el("div", "tai-field");
    wrap.append(el("label", undefined, T.environments));
    const row = el("div", "tai-envs");
    d.environments.forEach((env, i) => {
      if (i > 0) row.append(el("span", "tai-arrow", ar ? "←" : "→"));
      const existing = d.existingEnvironments.includes(env);
      const chip = el("span", "tai-chip");
      const input = el("input");
      input.value = env;
      input.readOnly = existing;
      input.size = Math.max(4, env.length + 1);
      input.dataset["env"] = String(i);
      input.dataset["k"] = `env:${i}`;
      input.setAttribute("aria-label", T.envName(i + 1));
      if (existing) input.title = T.existingEnv;
      input.addEventListener("change", () => {
        const next = input.value.trim();
        if (next === env) return;
        if (!ENV_NAME_PATTERN.test(next)) state.envError = T.envInvalid;
        else if (
          d.environments.some((e) => e.toLowerCase() === next.toLowerCase()) ||
          renameTarget(d, next)
        )
          state.envError = T.envTaken;
        else {
          state.envError = undefined;
          renameEnv(d, env, next);
        }
        renderReview();
      });
      chip.append(input);
      if (!existing) {
        const move = (to: number): void => {
          const other = d.environments[to];
          if (other === undefined) return;
          d.environments[i] = other;
          d.environments[to] = env;
          renderReview();
        };
        const prevExisting =
          i === 0 || d.existingEnvironments.includes(d.environments[i - 1] ?? "");
        const mk = (
          glyph: string,
          label: string,
          act: string,
          go: () => void,
          off: boolean,
        ): void => {
          const b = el("button", "tai-chip-btn", glyph);
          b.type = "button";
          b.title = label;
          b.setAttribute("aria-label", label);
          b.disabled = off;
          b.dataset["k"] = `${act}:${i}`;
          b.dataset["envAct"] = act;
          b.addEventListener("click", go);
          chip.append(b);
        };
        mk(ar ? "›" : "‹", T.moveLeft, "left", () => move(i - 1), prevExisting);
        mk(
          ar ? "‹" : "›",
          T.moveRight,
          "right",
          () => move(i + 1),
          i === d.environments.length - 1,
        );
        mk(
          "✕",
          T.remove,
          "remove",
          () => {
            d.environments = d.environments.filter((e) => e !== env);
            for (const r of d.repos) delete r.cells[env];
            renderReview();
          },
          false,
        );
      }
      row.append(chip);
    });
    if (state.addingEnv) {
      const input = el("input", "tai-add-input");
      input.dataset["addEnv"] = "";
      input.dataset["k"] = "add-env-input";
      input.setAttribute("aria-label", T.addEnvPrompt);
      input.placeholder = T.addEnvPrompt;
      const commit = (): void => {
        const next = input.value.trim();
        if (next === "") {
          state.addingEnv = false;
          state.envError = undefined;
        } else if (!ENV_NAME_PATTERN.test(next)) {
          state.envError = T.envInvalid;
        } else if (
          d.environments.some((e) => e.toLowerCase() === next.toLowerCase()) ||
          renameTarget(d, next)
        ) {
          state.envError = T.envTaken;
        } else {
          d.environments.push(next);
          for (const r of d.repos) {
            r.cells[next] = { branch: null, confidence: "none", reason: T.notMappedReason };
          }
          state.addingEnv = false;
          state.envError = undefined;
        }
        renderReview();
      };
      input.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      });
      row.append(input, button(T.add, "commit-env", commit, "small"));
    } else {
      row.append(
        button(
          T.add,
          "add-env",
          () => {
            state.addingEnv = true;
            state.envError = undefined;
            renderReview();
            body.querySelector<HTMLElement>("[data-add-env]")?.focus();
          },
          "small",
        ),
      );
    }
    wrap.append(row);
    if (state.envError !== undefined) {
      const err = el("div", "tai-error tai-env-error", state.envError);
      err.setAttribute("role", "alert");
      wrap.append(err);
    }
    return wrap;
  }

  function matrix(d: Tracker.TrackerDraft): HTMLElement {
    const table = el("table", "tai-matrix");
    const headRow = el("tr");
    headRow.append(el("th", undefined, T.repository));
    for (const env of d.environments) headRow.append(ltr(el("th", undefined, env.toUpperCase())));
    table.append(headRow);
    for (const r of d.repos) {
      const key = repoKeyOf(r);
      const row = el("tr");
      row.dataset["repo"] = key;
      const first = el("td", "tai-repo");
      first.append(ltr(el("span", undefined, r.projectName)), ltr(el("small", undefined, key)));
      if (r.profileId === null) {
        first.append(el("span", "tai-pill tai-pill--bad", T.noAccessLabel));
        if (options.onAddAccount !== undefined) {
          const onAdd = options.onAddAccount;
          first.append(
            button(
              T.addGithubAccount,
              `add-account:${key}`,
              () => {
                if (state.pending || state.asking) return;
                close();
                onAdd();
              },
              "small",
            ),
          );
        }
      } else if (r.existing) {
        first.append(
          el("span", "tai-pill tai-pill--dim", T.trackedIn(d.name)),
          ltr(el("small", "tai-muted", profileLabel(r.profileId))),
        );
      } else {
        const own = ltr(el("select", "tai-repo-account"));
        own.dataset["repoAccount"] = key;
        own.dataset["k"] = `repo-account:${key}`;
        own.setAttribute("aria-label", `${T.account}: ${r.projectName}`);
        for (const id of new Set([...state.profiles.map((x) => x.id), r.profileId])) {
          const o = el("option", undefined, profileLabel(id));
          o.value = id;
          own.append(o);
        }
        own.value = r.profileId;
        own.addEventListener("change", () => {
          r.profileId = own.value;
          renderReview();
        });
        first.append(own);
      }
      if (r.truncated) first.append(el("small", "tai-muted", T.truncated));
      row.append(first);
      for (const env of d.environments) {
        const cell = r.cells[env] ?? { branch: null, confidence: "none" as const, reason: "" };
        const td = el("td");
        if (r.profileId === null) {
          td.append(el("span", "tai-muted", T.noAccessLeftOut));
          row.append(td);
          continue;
        }
        const wrap = el("div", "tai-cell");
        const locked = isLocked(r, cell);
        const dot = el(
          "span",
          `tai-conf tai-conf--${cell.confidence === "sure" ? "sure" : cell.confidence === "guess" ? "guess" : "none"}`,
        );
        dot.dataset["dot"] = `${key}:${env}`;
        dot.title = T.confidence(cell.confidence);
        dot.setAttribute("role", "img");
        dot.setAttribute("aria-label", T.confidence(cell.confidence));
        if (locked) {
          wrap.append(dot, ltr(el("span", "tai-locked", cell.branch ?? "")));
          wrap.querySelector(".tai-locked")?.setAttribute("data-locked", `${key}:${env}`);
          td.append(wrap, el("div", "tai-why", T.alreadySet));
          row.append(td);
          continue;
        }
        const select = ltr(el("select"));
        select.dataset["cell"] = `${key}:${env}`;
        select.dataset["k"] = `cell:${key}:${env}`;
        select.setAttribute("aria-label", `${r.projectName} ${env}`);
        const none = el("option", undefined, T.notMapped);
        none.value = "";
        select.append(none);
        const options = branchOptions(d, r);
        if (cell.branch !== null && !options.includes(cell.branch)) options.push(cell.branch);
        for (const b of options) {
          const o = el("option", undefined, b);
          o.value = b;
          select.append(o);
        }
        select.value = cell.branch ?? "";
        select.addEventListener("change", () => {
          setCell(r, env, select.value);
          renderReview();
        });
        wrap.append(dot, select);
        td.append(wrap);
        if (cell.reason !== "") td.append(el("div", "tai-why", reasonOf(cell)));
        row.append(td);
      }
      table.append(row);
    }
    return table;
  }

  function suggestionList(d: Tracker.TrackerDraft): HTMLElement | undefined {
    if (d.suggestions.length === 0) return undefined;
    const box = el("div", "tai-suggestions");
    box.append(el("div", "tai-sub-title", T.suggestions));
    d.suggestions.forEach((s, i) => {
      const row = el("label", "tai-suggestion");
      const box2 = el("input");
      box2.type = "checkbox";
      box2.checked = s.accepted;
      box2.dataset["suggestion"] = String(i);
      box2.dataset["k"] = `suggestion:${i}`;
      box2.addEventListener("change", () => {
        s.accepted = box2.checked;
        renderReview();
      });
      const text = el("span");
      const from = s.kind === "profile" ? profileLabel(s.from) : s.from;
      const to = s.kind === "profile" ? profileLabel(s.to) : s.to;
      // Which cell this changes: the repo and environment (or the repo, for an account). Only the
      // data is isolated, so the sentence follows the dialog's direction and the arrow points at
      // the new value in Arabic too.
      const at = s.target.lastIndexOf(":");
      const where =
        s.kind === "branch" && at >= 0
          ? `${s.target.slice(0, at)} · ${s.target.slice(at + 1)}`
          : s.kind === "profile"
            ? s.target
            : "";
      const line = el("span", "tai-suggestion-line");
      if (where !== "") {
        const place = ltr(el("b", undefined, where));
        place.dataset["where"] = String(i);
        line.append(place, document.createTextNode(" "));
      }
      const fromNode = ltr(el("span", undefined, from));
      fromNode.dataset["from"] = String(i);
      const toNode = ltr(el("span", undefined, to));
      toNode.dataset["to"] = String(i);
      line.append(
        document.createTextNode(`${T.suggestionKind(s.kind)}: `),
        fromNode,
        document.createTextNode(` ${T.arrow} `),
        toNode,
      );
      text.append(line);
      if (s.reason !== "") text.append(el("small", "tai-muted", reasonOf(s)));
      row.append(box2, text);
      box.append(row);
    });
    return box;
  }

  function renderReview(): void {
    const d = current();
    if (d === undefined) {
      close();
      return;
    }
    const nodes: Node[] = [];
    if (state.tabs || state.draftErrors.size > 0) {
      const tabs = el("div", "tai-dtabs");
      tabs.setAttribute("role", "tablist");
      state.drafts.forEach((x, i) => {
        const b = el("button", i === state.dcur ? "tai-dtab tai-dtab--on" : "tai-dtab");
        b.type = "button";
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(i === state.dcur));
        b.dataset["k"] = `dtab:${i}`;
        b.append(
          ltr(el("span", undefined, x.name)),
          el("span", "tai-muted", ` · ${T.repoCount(x.repos.length)}`),
        );
        b.addEventListener("click", () => {
          state.dcur = i;
          state.envError = undefined;
          state.addingEnv = false;
          renderReview();
        });
        tabs.append(b);
      });
      nodes.push(tabs);
    }
    const err = state.draftErrors.get(d.group);
    if (err !== undefined) {
      const e = el("div", "tai-error tai-draft-error", T.draftError(err));
      e.setAttribute("role", "alert");
      nodes.push(e);
    }
    if (d.drafted === "heuristic") nodes.push(el("div", "tai-callout tai-heuristic", T.heuristic));

    const fields = el("div", "tai-fields");
    const nameField = el("div", "tai-field");
    const nameLabel = el("label", undefined, T.trackerName);
    const name = el("input");
    name.id = "tai-name";
    nameLabel.htmlFor = name.id;
    name.value = d.name;
    name.maxLength = LABEL_MAX;
    name.dataset["name"] = "";
    name.dataset["k"] = "name";
    name.addEventListener("input", () => {
      d.name = name.value;
    });
    nameField.append(nameLabel, name);

    const linkField = el("div", "tai-field");
    const linkLabel = el("label", undefined, T.linkedProject);
    const link = ltr(el("select"));
    link.id = "tai-link";
    linkLabel.htmlFor = link.id;
    link.dataset["k"] = "link";
    const linkNames = [...new Set([...d.repos.map((r) => r.projectName), d.linkProject])];
    for (const n of linkNames) {
      const o = el("option", undefined, n);
      o.value = n;
      link.append(o);
    }
    link.value = d.linkProject;
    link.addEventListener("change", () => {
      d.linkProject = link.value;
    });
    linkField.append(linkLabel, link);

    const accountField = el("div", "tai-field");
    const accountLabel = el("label", undefined, T.account);
    const account = ltr(el("select"));
    account.id = "tai-account";
    accountLabel.htmlFor = account.id;
    account.dataset["k"] = "account";
    // The draft-wide choice moves every new repo with access; repos can still differ one by one.
    const mine = d.repos.filter((r) => !r.existing && r.profileId !== null);
    const used = [...new Set(mine.map((r) => r.profileId as string))];
    const ids = [...new Set([...state.profiles.map((p) => p.id), ...used])];
    account.dataset["account"] = "";
    if (used.length > 1) {
      const o = el("option", undefined, T.mixed);
      o.value = "";
      o.disabled = true;
      account.append(o);
    }
    for (const id of ids) {
      const o = el("option", undefined, profileLabel(id));
      o.value = id;
      account.append(o);
    }
    if (ids.length === 0) {
      const o = el("option", undefined, T.noAccount);
      o.value = "";
      account.append(o);
    }
    account.value = used.length > 1 ? "" : (used[0] ?? "");
    account.disabled = mine.length === 0;
    account.addEventListener("change", () => {
      for (const r of mine) r.profileId = account.value;
      renderReview();
    });
    accountField.append(accountLabel, account);
    fields.append(nameField, linkField, accountField);
    nodes.push(fields, envEditor(d));

    const card = el("div", "tai-card");
    card.append(matrix(d));
    nodes.push(card);
    const legend = el("div", "tai-legend");
    for (const k of ["sure", "guess", "none"] as const) {
      const item = el("span");
      item.append(
        el("i", `tai-conf tai-conf--${k}`),
        document.createTextNode(k === "sure" ? T.sure : k === "guess" ? T.guess : T.notFound),
      );
      legend.append(item);
    }
    nodes.push(legend);
    const list = suggestionList(d);
    if (list !== undefined) nodes.push(list);

    const askRow = el("div", "tai-ask");
    const askInput = el("input");
    askInput.placeholder = T.askPlaceholder;
    askInput.setAttribute("aria-label", T.askPlaceholder);
    askInput.dataset["ask"] = "";
    askInput.dataset["k"] = "ask-input";
    askInput.disabled = state.asking;
    askInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        void ask(askInput.value);
      }
    });
    const askBtn = button(T.ask, "ask", () => void ask(askInput.value), "ghost");
    askBtn.disabled = state.asking;
    askRow.append(askInput, askBtn);
    nodes.push(askRow);
    const result = el("div", "tai-ask-result tai-muted");
    result.setAttribute("role", "status");
    result.textContent = state.asking ? T.thinking : (state.askMessage ?? "");
    nodes.push(result);

    if (!applicable(d)) {
      nodes.push(el("div", "tai-error tai-need-account", T.needAccountHint));
    }
    const need = cellsToCheck();
    const noAccess = reposWithoutAccess();
    const ready = state.drafts.filter(applicable).length;
    const foot: Node[] = [
      button(T.back, "back", () => {
        if (state.pending || state.asking) return;
        state.step = 1;
        renderProjects();
      }),
    ];
    foot.push(el("span", "tai-grow"));
    if (noAccess > 0) {
      foot.push(el("span", "tai-pill tai-pill--warn", T.reposNeedAccount(noAccess)));
    }
    if (need > 0) foot.push(el("span", "tai-pill tai-pill--warn", T.cellsToCheck(need)));
    else if (noAccess === 0) foot.push(el("span", "tai-pill tai-pill--good", T.allMapped));
    foot.push(
      button(T.discard, "discard", () => {
        if (!state.pending && !state.asking) close();
      }),
    );
    const apply = button(
      state.pending
        ? T.applying
        : ready === state.drafts.length
          ? T.applyN(ready)
          : T.applyNofM(ready, state.drafts.length),
      "apply",
      () => void applyAll(),
      "primary",
    );
    apply.disabled = state.pending || state.asking || ready === 0;
    foot.push(apply);
    paint(nodes, foot);
    if (state.pending || state.asking) {
      // Nothing is editable while a save or a revise is in flight.
      for (const node of dialog.querySelectorAll<HTMLInputElement>(
        "input, select, button, textarea",
      )) {
        node.disabled = true;
      }
    }
  }

  async function ask(raw: string): Promise<void> {
    const request = raw.trim();
    if (request === "" || state.asking || state.pending || state.flowId === undefined) return;
    const mine = run;
    state.asking = true;
    state.askMessage = undefined;
    renderReview();
    const before = new Map<string, string | null>();
    for (const d of state.drafts)
      for (const r of d.repos)
        for (const [env, cell] of Object.entries(r.cells))
          before.set(`${d.group}|${repoKeyOf(r)}|${env}`, cell.branch);
    try {
      const res = await api.trackerAiFillRevise({
        flowId: state.flowId,
        drafts: state.drafts,
        request,
      });
      if (closed || mine !== run) return;
      if (!res.ok) {
        state.askMessage = T.askFailed(T.fillError(res.error.message));
      } else {
        state.flowId = res.value.flowId;
        const changed: string[] = [];
        for (const d of res.value.drafts)
          for (const r of d.repos)
            for (const [env, cell] of Object.entries(r.cells)) {
              const old = before.get(`${d.group}|${repoKeyOf(r)}|${env}`);
              if (old !== cell.branch)
                changed.push(`${r.name} ${env} → ${cell.branch ?? T.notMappedReason}`);
            }
        const group = current()?.group;
        state.drafts = structuredClone(res.value.drafts);
        state.drafted = res.value.drafted;
        state.branches = res.value.facts;
        const at = state.drafts.findIndex((d) => d.group === group);
        state.dcur = at >= 0 ? at : 0;
        state.askMessage = changed.length > 0 ? T.changed(changed.join(", ")) : T.nothingChanged;
      }
    } catch (error) {
      state.askMessage = T.askFailed(
        T.fillError(error instanceof Error ? error.message : String(error)),
      );
    }
    if (closed || mine !== run) return;
    state.asking = false;
    renderReview();
  }

  /** The reviewed draft as the service wants it: filled cells and accepted suggestions only. */
  function toInput(d: Tracker.TrackerDraft): Tracker.ApplyDraftInput {
    const accepted = d.suggestions.filter((s) => s.accepted);
    const renames = accepted
      .filter((s) => s.kind === "environment-name")
      .map((s) => ({ from: s.from, to: s.to }));
    const rename = (env: string): string => renames.find((x) => x.from === env)?.to ?? env;
    const link = (state.projects ?? []).find((p) => p.name === d.linkProject);
    const repos = d.repos.flatMap((r) => {
      const key = repoKeyOf(r);
      const profile = accepted.find((s) => s.kind === "profile" && s.target === key);
      const profileId = profile?.to ?? r.profileId;
      if (profileId === null) return [];
      const mapping: { environment: string; branch: string }[] = [];
      const overrides: { environment: string; branch: string }[] = [];
      for (const env of d.environments) {
        const pick = accepted.find((x) => x.kind === "branch" && x.target === `${key}:${env}`);
        const cell = r.cells[env];
        if (cell !== undefined && isLocked(r, cell)) {
          // Already in the tracker: only an accepted suggestion changes it.
          if (pick !== undefined) overrides.push({ environment: rename(env), branch: pick.to });
          continue;
        }
        const branch = pick?.to ?? cell?.branch ?? null;
        if (branch !== null) mapping.push({ environment: rename(env), branch });
      }
      return [
        {
          owner: r.owner,
          name: r.name,
          // The repository's name; the service falls back to owner/name when that label is taken.
          label: r.name.slice(0, LABEL_MAX),
          profileId,
          existing: r.existing,
          mapping,
          overrides,
          profileOverride: r.existing && profile !== undefined,
        },
      ];
    });
    return {
      workspaceId: d.workspaceId,
      name: d.name.trim().slice(0, LABEL_MAX),
      linkProjectKey: link?.key ?? null,
      environments: d.environments.map(rename),
      repos,
      renames,
    };
  }

  async function applyAll(): Promise<void> {
    if (state.pending || state.asking || !state.drafts.some(applicable)) return;
    state.pending = true;
    state.draftErrors = new Map();
    renderReview();
    const sent = state.drafts.filter(applicable);
    const skipped = state.drafts.filter((d) => !applicable(d));
    const inputs = sent.map(toInput);
    let results: Tracker.ApplyDraftResult[] | undefined;
    let failure: string | undefined;
    try {
      const res = await api.trackerApplyTrackerDrafts(inputs);
      if (res.ok) results = res.value;
      else failure = res.error.message;
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    }
    state.pending = false;
    if (results === undefined) {
      if (closed) return;
      for (const d of sent) state.draftErrors.set(d.group, T.applyFailed(failure ?? ""));
      renderReview();
      return;
    }
    const savedIds: string[] = [];
    const left: Tracker.TrackerDraft[] = [...skipped];
    let addedRepos = 0;
    sent.forEach((d, i) => {
      const r = results[i];
      if (r?.ok === true) {
        savedIds.push(r.workspaceId);
        addedRepos += (inputs[i]?.repos ?? []).filter((x) => !x.existing).length;
      } else {
        left.push(d);
        state.draftErrors.set(d.group, r === undefined ? "" : r.error);
      }
    });
    if (savedIds.length > 0) options.onApplied(savedIds);
    if (left.length === 0) {
      toast(T.savedToast(savedIds.length, addedRepos > 0));
      close();
      return;
    }
    if (closed) {
      toast(T.partialToast(savedIds.length, left.length));
      return;
    }
    state.drafts = left;
    state.dcur = 0;
    state.tabs = true;
    toast(T.partialToast(savedIds.length, left.length));
    renderReview();
  }

  // ---- start ----
  const off = api.onTrackerAiFillEvent((event) => {
    if (closed || state.step !== 2 || event.flowId !== state.flowId) return;
    state.log.push(event);
    renderReading();
  });
  stopListening = typeof off === "function" ? off : undefined;
  modal.show();
  renderProjects();
  void api
    .trackerListAccountProfiles()
    .then((res) => {
      if (res.ok && !closed) state.profiles = res.value;
    })
    .catch(() => undefined);
  void api
    .trackerAiFillProjects()
    .then((res) => {
      if (closed) return;
      if (res.ok) {
        state.projects = res.value;
        const usable = new Set(
          res.value
            .filter((p) => p.key !== null && p.owner !== null && p.repo !== null)
            .map((p) => p.name),
        );
        for (const name of options.preselect ?? []) if (usable.has(name)) state.sel.add(name);
      } else {
        state.projects = [];
        state.loadError = T.loadFailed(res.error.message);
      }
      if (state.step === 1) renderProjects();
    })
    .catch((error: unknown) => {
      if (closed) return;
      state.projects = [];
      state.loadError = T.loadFailed(error instanceof Error ? error.message : String(error));
      if (state.step === 1) renderProjects();
    });
  return { close };
}
