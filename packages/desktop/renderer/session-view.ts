import { chooseRepositories, multipleRepositories, agentTitle } from "./repository-picker.js";
import { openChanges } from "./changes.js";
import { t } from "./context-ui.js";
import { contextPath } from "../src/project-context.js";
import { contextFor, contextKey } from "./context-switcher.js";
import type { Session, SessionOutput, SessionState } from "@jarvis/core";
import type { TranscriptEntry } from "@jarvis/platform";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { currentView, showView } from "./views.js";
import { openMoveWorkFor } from "./move-work.js";
import {
  isOnPhone,
  machineName,
  machineTag,
  onWhereChange,
  phone,
  phoneSessions,
  whereUi,
} from "./where.js";
import {
  detectLanguage,
  dominantLanguage,
  formatAgo,
  formatEndedAt,
  projectLabel,
} from "./format.js";
import {
  NO_PROJECT,
  agentOptions,
  filterSessions,
  sortSessions,
  type SessionSortColumn,
  type SortDirection,
} from "./session-filter.js";
import { enhanceTerminal } from "./terminal-addons.js";
import { openTerminalLink } from "./terminal-links.js";
import { setTerminalFontBase } from "./terminal-font.js";
import { createPane, type TerminalPane } from "./terminal-pane.js";

// The Session view: one agent process's real terminal.
//
// The agent runs under a pty (see platform/src/pty.ts) and draws a full
// terminal UI, so this is a genuine terminal emulator rather than a log
// pane — every byte the agent writes goes to xterm.js untouched, and every
// keystroke goes back to the pty untouched. Nothing in here parses or
// rewrites the stream: an agent's own UI owns what the session looks like,
// which is the whole point of running it this way.
//
// The screen itself is a terminal pane (terminal-pane.ts), the same one the
// Workspace's Terminal tabs are built from, so the two surfaces are the same
// terminal down to the last keystroke. In practice a session looks almost
// exactly as it did before that move: an agent holds the alternate screen
// for nearly the whole of its run, and a pane suppresses its blocks — and
// its editor with them — for as long as anything does. What changes is that
// a session which *does* drop back to a shell prompt with the integration
// marks on it now gets the same blocks everything else does, rather than a
// second, lesser terminal.

const $ = (id: string): HTMLElement | null => document.getElementById(id);

let pane: TerminalPane | undefined;
let currentId: string | undefined;
/** The open session's project, for links clicked in its terminal. */
let currentProject: string | undefined;
/**
 * The session whose backlog fetch has actually settled — never ahead of
 * `currentId`, which flips the instant `openSession` is called and long
 * before its `getSessionLog` await returns.
 *
 * `appendSessionOutput` drops a push unless both agree, for the same
 * reason terminal-pane.ts's own write-gate drops a live `terminal:data`
 * push before attach settles: Electron only delivers `getSessionLog`'s
 * reply after main's handler — which reads the log synchronously — has
 * returned, and a session's own pty output arrives as a separate
 * macrotask. So any push received before this session's fetch resolved was
 * necessarily emitted before that read ran, and is already in the backlog;
 * only a push after that point is new. Keeping this as its own variable,
 * rather than a boolean, is what keeps a slower `openSession` call that
 * resolves after the user has switched away from marking the *new*
 * session's stale backlog as settled.
 */
let settledId: string | undefined;

/** How terminals behave. Read once for the module, exactly as
 *  workspace-terminal.ts reads it and for the same reason: a change to
 *  jarvis.yaml takes effect on restart anyway. Until it resolves — and if
 *  it never does — the pane is built with these, which are the terminal
 *  Jarvis drew before blocks existed. */
let terminalSettings = {
  blocks: false,
  inputEditor: false,
  notifyAfterSeconds: 0,
  home: "",
  // 0 is right as the "not answered yet" value: a pane reads anything that
  // is not a positive number as "keep the default".
  scrollback: 0,
};
try {
  void window.jarvis
    .terminalSettings()
    .then((settings) => {
      terminalSettings = settings;
      setTerminalFontBase(settings.fontSize);
    })
    .catch(() => {
      // Today's terminal. Nothing else about the session is affected.
    });
} catch {
  // A preload without the channel — the same fallback.
}

/** Takes the Workspace to a Terminal pane by key; false when no open tab
 *  holds it. Registered by app.ts (workspace.ts owns the tabs) rather than
 *  imported here, so this module stays loadable without the Workspace. */
let focusTerminalPane: (paneKey: string) => boolean = () => false;

let followSession: (key: string) => boolean = () => true;
let tableRequest = 0;

export function setTerminalPaneFocuser(
  focus: (paneKey: string) => boolean,
  follow?: (key: string) => boolean,
): void {
  followSession = follow ?? (() => true);
  focusTerminalPane = focus;
}

/** Which session the terminal is showing, if any. */
export function openSessionId(): string | undefined {
  return currentId;
}

/**
 * Whether the pane's live terminal — as opposed to the session table or a
 * transcript — is the thing actually on screen right now.
 *
 * Set by `showTable()` (false: the table is up) and `showSurface()` (true
 * only for `"terminal"`, never `"transcript"`, which shows a recorded
 * conversation with no pty behind it). `reassertSessionSize()` reads this:
 * sending a phone-visible size to a laptop that is looking at the table or
 * a transcript would reflow a terminal nobody on the laptop can see, which
 * is exactly what ruling 11's "when the view is shown" does not mean.
 */
let terminalVisible = false;

/**
 * Tells the main process where speech should go: into this session's
 * terminal while its view is open, back to the brain once it is left.
 * Called on every view change rather than inferred, because the main
 * process is the one holding the microphone and has no idea what is on
 * screen.
 */
function setVoiceTarget(sessionId: string | undefined): void {
  void window.jarvis.setVoiceTarget(sessionId);
  renderVoiceTarget(sessionId !== undefined, false);
}

/** Called by app.ts when the user navigates away from the Session view. */
export function releaseVoice(): void {
  setVoiceTarget(undefined);
}

/** Called by app.ts when the Session view is shown again. */
export function claimVoice(): void {
  if (currentId === undefined) return;
  setVoiceTarget(currentId);
}

/** Reflects both where speech will land and whether it is being captured
 *  right now — the indicator is the only thing telling the user which
 *  agent is about to be spoken to. */
export function renderVoiceTarget(active: boolean, listening: boolean): void {
  const badge = $("session-voice");
  if (badge === null) return;
  badge.hidden = !active;
  badge.classList.toggle("session-voice--listening", listening);
  badge.textContent = listening
    ? MESSAGES.voiceListeningHere(PRIMARY_LANGUAGE)
    : MESSAGES.voiceGoesHere(PRIMARY_LANGUAGE);
}

/** Bytes to whichever session is on screen. Nothing to send them to before
 *  one has been opened, which is the same guard the module has always had
 *  around every one of these channels. */
function sendInput(data: string): void {
  if (currentId === undefined) return;
  void window.jarvis.sendSessionInput(currentId, data);
}

function ensurePane(): TerminalPane | undefined {
  if (pane !== undefined) return pane;
  const host = $("session-terminal");
  if (host === null) return undefined;

  // The pane's terminal, on exactly the terms every other terminal gets it.
  // What differs is only where the bytes go: an agent's pty through
  // sendSessionInput/resizeSession, rather than a shell through the
  // terminal channels.
  const view = createPane(host, {
    openLink: (url) => openTerminalLink(currentProject, url),
    // Every keystroke, verbatim — control bytes included, which is what
    // makes Ctrl-C, arrow keys, Escape and shift+tab work rather than only
    // plain text.
    sendInput,
    // The pty's size must track the pane's, or the agent draws its UI to a
    // width that does not exist and the result is visibly mangled.
    resize: (cols, rows) => {
      if (currentId === undefined) return;
      void window.jarvis.resizeSession(currentId, cols, rows);
    },
    // Nothing to replay: a session's backlog is per-session and belongs to
    // openSession, which reads it fresh (and races it against the user
    // clicking a different session) every time one is opened. The pane
    // outlives any one session, so it has no prologue of its own.
    attach: () => Promise.resolve(""),
    settings: terminalSettings,
    notify: (title, body) => {
      try {
        new Notification(title, { body });
      } catch {
        // Notification unsupported or denied: no less a working terminal.
      }
    },
    // What ⌘P's "Run workflow…" offers — the open session's project's saved
    // workflows. Guarded the same way workspace-terminal.ts guards it: a
    // channel that fails leaves the action with nothing to offer, never a
    // terminal that throws.
    workflows: async () => {
      if (currentProject === undefined) return [];
      try {
        return await window.jarvis.terminalWorkflows(currentProject);
      } catch {
        return [];
      }
    },
    // The two AI actions' route to the brain, unchanged from a Terminal tab.
    terminalAi: (kind, text) => window.jarvis.terminalAi(kind, text),
    // No `history`: Jarvis's command log is keyed by *shell*, and a session
    // is an agent's pty rather than a shell of Jarvis's. Absent means the
    // editor's arrows leave the line alone and ⌘P offers no history search
    // — the documented meaning of the hook being missing, not a special
    // case for this route.
    //
    // No `splitKeys` either: the Session view is one agent's terminal and
    // has no tree to split, so the palette leaves those three actions out
    // rather than offering an action that does nothing.
  });

  // Addons, key bindings and the find bar — shared with the Workspace's
  // terminal tabs so the two behave identically. After open(): WebGL needs a
  // real element to attach a context to.
  enhanceTerminal(view.terminal, view.element, {
    sendInput,
    // A link clicked in an agent's output opens as a Workspace tab in that
    // agent's own project, or in the system browser —
    // `browser.openTerminalLinksInternally` decides (terminal-links.ts).
    openLink: (url) => openTerminalLink(currentProject, url),
    // Undefined with blocks switched off, which leaves ⌘↑/⌘↓/⌘⇧F behaving
    // exactly as they do today rather than claiming a key and doing
    // nothing with it.
    blockNav: view.blockNav,
    openPalette: () => view.openPalette(),
  });

  pane = view;
  observeSize(host);
  return view;
}

/** Re-fits on any change to the pane's box — window resize, view switch,
 *  or the header wrapping to a second line. */
function observeSize(host: HTMLElement): void {
  if (typeof ResizeObserver === "undefined") return;
  new ResizeObserver(() => refit()).observe(host);
}

function refit(): void {
  // A pane with no layout yet (the view is hidden, or the window is
  // minimised) measures as zero, which the pane's own refit already
  // declines to fit at.
  pane?.refit();
}

/**
 * Re-sends the open session's current pty size, unconditionally (ruling
 * 11: last writer wins, both sides re-assert).
 *
 * fit() only calls back into resize() on a genuine change of the pane's
 * own cell grid, so a phone that resized the pty while this view was not
 * looking leaves the laptop believing its old size forever — refit() alone
 * would never notice, since nothing about *this* pane's box changed. This
 * sends the laptop's real cols/rows every time the view could plausibly be
 * shown, whether or not they changed.
 *
 * On a genuine box change, `refit()` above already made the pane's own
 * `resize` hook send this exact size through its own path; the explicit
 * send below then repeats it. That is harmless — `resizeSession` is
 * idempotent — and is what covers the "unchanged locally" case the hook
 * never fires for at all.
 */
export function reassertSessionSize(): void {
  refit();
  if (currentId === undefined) return;
  if (pane === undefined) return;
  if (currentView() !== "session") return;
  // The table and a transcript both leave `currentView()` at "session" —
  // only `terminalVisible` tells the two apart from a terminal actually on
  // screen.
  if (!terminalVisible) return;
  const { cols, rows } = pane.terminal;
  if (cols < 1 || rows < 1) return;
  void window.jarvis.resizeSession(currentId, cols, rows);
}

// Registered once, at module init, so a phone-driven resize is picked up
// even if the window regains focus while some other view is on screen —
// reassertSessionSize itself is what declines to send in that case.
//
// Keyed on `window` itself, rather than left as a bare addEventListener:
// the app only ever loads this module once, but session-view.test.ts
// re-imports it fresh (vi.resetModules) for every test while jsdom's
// `window` outlives all of them, so a plain addEventListener would leave
// one stale, closed-over listener behind per test. Swapping the listener
// on each module load keeps exactly one live — the current module's own —
// the same singleton the production app has.
type FocusHost = typeof window & { __reassertSessionSizeOnFocus__?: () => void };
const focusHost = window as FocusHost;
if (focusHost.__reassertSessionSizeOnFocus__ !== undefined) {
  window.removeEventListener("focus", focusHost.__reassertSessionSizeOnFocus__);
}
const handleWindowFocus = (): void => reassertSessionSize();
focusHost.__reassertSessionSizeOnFocus__ = handleWindowFocus;
window.addEventListener("focus", handleWindowFocus);

/** Clears the live terminal's screen once everything already queued for its
 *  parser has been drawn — see the call site for why the ordering matters.
 *  Never throws: a terminal that will not take the write leaves the screen
 *  as it is, which is a great deal better than an exception in the middle of
 *  opening a session. */
function clearLiveScreen(view: TerminalPane | undefined): void {
  const terminal = view?.terminal;
  if (terminal === undefined) return;
  try {
    terminal.write("", () => {
      try {
        terminal.reset();
      } catch {
        // A pane disposed while this was queued. Nothing to clear.
      }
    });
  } catch {
    // Nothing written, nothing cleared.
  }
}

/**
 * Opens one session's terminal. The backlog is written first so a session
 * opened partway through a run shows what it already drew; every later
 * chunk arrives through appendSessionOutput. Switching sessions clears the
 * screen rather than interleaving two agents' output.
 */

/**
 * Every recorded session as a table, and the Session view's default screen.
 *
 * The view used to be one session's terminal and nothing else, so a session
 * could only be reached through the History overlay. The table makes the
 * whole record — 95 sessions on the machine this was built for, of which 89
 * were started in a terminal Jarvis never ran — the thing Session actually
 * shows.
 */
export async function renderSessionTable(): Promise<void> {
  const table = $("session-table");
  const body = $("session-table-body");
  if (table === null || body === null) return;

  const request = ++tableRequest;
  const key = contextKey();
  const start = $("session-start-agent");
  if (start) {
    start.hidden = !multipleRepositories(key);
    start.textContent = agentTitle();
    start.onclick = () => void chooseRepositories(key, { kind: "agent", open: openSession });
  }
  if (key) {
    if (currentId !== undefined) releaseVoice();
    currentId = undefined;
    currentProject = undefined;
    showTable();
    drawRows();
  }
  // Both in parallel, one await point: getHistory() is sessionStore's own
  // record (Jarvis's sessions plus whatever the transcript importer has
  // read, never a row process-scan.ts found — session-import.ts's own
  // discipline is that nothing there can prove a live process, so it is
  // never persisted); listSessions is the merged live list, of which only
  // the "external" rows are new here — its Jarvis half duplicates what
  // getHistory() already returned.
  const [history, live] = await Promise.allSettled([
    window.jarvis.getHistory(),
    window.jarvis.listSessions(),
  ]);

  if (request !== tableRequest || (key && (key !== contextKey() || currentView() !== "session")))
    return;
  if (history.status === "fulfilled") {
    loaded = history.value;
  } else {
    console.error(`Failed to load sessions: ${errorMessage(history.reason)}`);
    loaded = [];
  }

  if (live.status === "fulfilled") {
    loaded = [...loaded, ...live.value.filter((session) => session.origin === "external")];
  } else {
    console.error(`Failed to load external sessions: ${errorMessage(live.reason)}`);
  }

  showTable();
  fillFilterOptions();
  drawRows();
}

/** Every session the last load returned, before any filtering. The filters
 *  work on this rather than re-querying: 96 rows is nothing to scan in the
 *  renderer, and it keeps typing in the search box instant. */
let loaded: Session[] = [];
let sortColumn: SessionSortColumn = "lastActivityAt";
let sortDirection: SortDirection = "desc";

/** Registry agent ids (jarvis.yaml), independent of whether any of them has
 *  run a session yet — app.ts sets this from getSettings() at load and
 *  again after every Save, the same snapshot pattern prayer.ts's own
 *  setPrayerSnapshot uses. */
let knownAgents: string[] = [];
export function setKnownAgents(agents: string[]): void {
  knownAgents = agents;
}

/** Configured project names (jarvis.yaml's `projects:`) — the edit form's
 *  project select offers these plus "no project", the same pair
 *  history:edit itself accepts (an unconfigured name is rejected there).
 *  app.ts sets this from getProjects() the same two places it already
 *  keeps its own `knownProjects` in sync. */
let knownProjects: string[] = [];
export function setKnownProjects(projects: string[]): void {
  knownProjects = projects;
}

/** The one row currently showing its inline edit form (bug 7), or none.
 *  Only one at a time: opening a second closes whichever was open, the
 *  same one-at-a-time rule the table's own sort/filter controls assume. */
let editingId: string | undefined;

/** Every SessionState, for the edit form's state select — duplicated here
 *  rather than imported as a value from @jarvis/core (a renderer module may
 *  only import *types* from a workspace package; see
 *  no-value-imports.test.ts). The same convention app.ts's own
 *  LIVE_STATES follows. */
const SESSION_STATES: readonly SessionState[] = ["starting", "running", "waiting", "done", "dead"];

/** The project filter offers what the table actually contains — a project
 *  with no sessions would be a dead end. The agent filter is different on
 *  purpose: it also offers every registry agent, even one with nothing
 *  behind it yet, so a freshly added agent is not a dead end until it has
 *  run something (see agentOptions). */
function fillFilterOptions(): void {
  const projectSelect = $("session-filter-project") as HTMLSelectElement | null;
  if (projectSelect !== null) {
    projectSelect.hidden = !!contextKey();
    const chosen = projectSelect.value;
    const names = [
      ...new Set(
        everySession()
          .map((s) => s.project)
          .filter((p): p is string => p !== null),
      ),
    ];
    names.sort((a, b) => a.localeCompare(b));
    const options = [option("", "All projects"), ...names.map((n) => option(n, n))];
    if (loaded.some((s) => s.project === null)) options.push(option(NO_PROJECT, "No project"));
    projectSelect.replaceChildren(...options);
    projectSelect.value = chosen;
  }

  const agentSelect = $("session-filter-agent") as HTMLSelectElement | null;
  if (agentSelect !== null) {
    const chosen = agentSelect.value;
    agentSelect.replaceChildren(
      option("", "All agents"),
      ...agentOptions(everySession(), knownAgents).map((id) => option(id, id)),
    );
    agentSelect.value = chosen;
  }

  const machineSelect = $("session-filter-machine") as HTMLSelectElement | null;
  if (machineSelect !== null) {
    const chosen = machineSelect.value;
    machineSelect.replaceChildren(
      option("", whereUi().allMachines),
      option("laptop", machineName("laptop")),
      option("phone", machineName("phone")),
    );
    // With no phone the select is hidden, and must not filter unseen.
    machineSelect.value = phone() === undefined ? "" : chosen;
  }
  const heading = $("session-th-machine");
  if (heading !== null) heading.textContent = whereUi().machine;
}

/** The Session page with only the phone's sessions, from the machine menu. */
export function showPhoneSessions(): void {
  const select = $("session-filter-machine") as HTMLSelectElement | null;
  if (select === null) return;
  select.value = "phone";
  drawRows();
}

/** This computer's sessions, and what the phone last said runs on it. */
const everySession = (): Session[] => [...loaded, ...phoneSessions()];

function option(value: string, label: string): HTMLOptionElement {
  const element = document.createElement("option");
  element.value = value;
  element.textContent = label;
  return element;
}

/** Filter, sort, draw. Every control funnels through here so there is one
 *  description of what the table shows. */
function drawRows(): void {
  const table = $("session-table");
  const body = $("session-table-body");
  if (table === null || body === null) return;

  const scope = contextKey();
  const all = everySession().filter((s) => !scope || s.project === scope);
  const shown = sortSessions(
    filterSessions(all, {
      query: ($("session-search") as HTMLInputElement | null)?.value ?? "",
      project: scope || ($("session-filter-project") as HTMLSelectElement | null)?.value || "",
      agent: ($("session-filter-agent") as HTMLSelectElement | null)?.value ?? "",
      machine: ($("session-filter-machine") as HTMLSelectElement | null)?.value ?? "",
    }),
    sortColumn,
    sortDirection,
  );

  const count = $("session-count");
  if (count !== null) {
    // "12 of 96" only while something is narrowing: a bare total is what the
    // reader wants when nothing is filtered, and the comparison is noise.
    count.textContent =
      shown.length === all.length ? `${all.length} sessions` : `${shown.length} of ${all.length}`;
  }

  markSortedColumn();
  table.querySelector(".session-table-empty")?.remove();
  if (shown.length === 0) {
    // An empty table is indistinguishable from a broken one, and the two
    // reasons for it are worth telling apart.
    const empty = document.createElement("div");
    empty.className = "session-table-empty";
    empty.textContent =
      all.length === 0
        ? scope
          ? t("No sessions in this environment yet.", "لا توجد جلسات في هذه البيئة بعد.")
          : "No sessions recorded yet."
        : "No sessions match these filters.";
    body.replaceChildren();
    table.append(empty);
    return;
  }
  body.replaceChildren(...shown.flatMap(buildSessionRows));
}

/** A session's own row, plus its inline edit form (bug 7) directly beneath
 *  it when that row is the one being edited — a second `<tr>` rather than
 *  a hidden fragment inside the first, so the edit form gets a table row's
 *  own full width regardless of the table's column layout. */
function buildSessionRows(session: Session): HTMLElement[] {
  const row = buildSessionTableRow(session);
  if (editingId !== session.id) return [row];
  return [row, buildEditRow(session)];
}

/** An arrow on the column being sorted, so the order is never a mystery. */
function markSortedColumn(): void {
  for (const th of document.querySelectorAll<HTMLElement>("#session-table th[data-sort]")) {
    const active = th.dataset["sort"] === sortColumn;
    th.classList.toggle("session-th--active", active);
    th.dataset["direction"] = active ? sortDirection : "";
  }
}

function sessionProject(session: Session) {
  const owner = session.project && contextFor(session.project);
  return owner ? contextPath(owner) : projectLabel(session);
}

function buildSessionTableRow(session: Session): HTMLElement {
  const row = document.createElement("tr");
  row.className = "session-table-row";

  // The prompt is what a reader scans for, so it carries the row: full size
  // on its own line, with everything that merely locates the session — the
  // project, the directory it ran in, the branch — muted beneath it. Seven
  // columns of equal weight made the thing you are looking for the same size
  // as the word "done".
  const main = document.createElement("td");
  main.className = "session-cell-main";

  const summary = document.createElement("div");
  summary.className = "session-summary";
  const text =
    session.repositories && (!session.summary || /^[\d;?]+[A-Za-z]$/.test(session.summary))
      ? t("Agent session", "جلسة الوكيل")
      : session.summary === ""
        ? "No prompt recorded"
        : session.summary;
  const language = detectLanguage(text);
  summary.dir = language === "ar" ? "rtl" : "ltr";
  summary.classList.toggle("arabic", language === "ar");
  summary.classList.toggle("session-summary--empty", session.summary === "");
  summary.textContent = text;

  const meta = document.createElement("div");
  meta.className = "session-meta mono";
  const label = document.createElement("span");
  label.className = "session-chip";
  label.textContent = sessionProject(session);
  meta.append(label);
  if (session.repositories)
    meta.append(detail(session.repositories.map((r) => r.name).join(" + ")));
  else if (session.projectPath !== "") meta.append(detail(session.projectPath));
  if (session.branch !== undefined && session.branch !== "") meta.append(detail(session.branch));

  main.append(summary, meta);

  const agent = document.createElement("td");
  agent.className = "session-cell-agent mono";
  const agentChip = document.createElement("span");
  agentChip.className = "session-chip";
  agentChip.textContent = session.agentId;
  // The model on hover rather than on a second wrapped line: it matters when
  // you ask for it and is noise on all 96 rows at once.
  if (session.model !== undefined) agentChip.title = session.model;
  agent.append(agentChip);

  const away = isOnPhone(session);
  const machine = document.createElement("td");
  machine.className = "session-cell-machine only-phone";
  machine.append(machineTag(away ? "phone" : "laptop"));

  const state = document.createElement("td");
  state.className = "session-cell-state mono";
  // The dot and its word live in a span, not in the cell: `display: flex` on
  // a <td> takes it out of table layout, which loses the row's shared height
  // and leaves its bottom border drawn at a different place from its
  // neighbours'.
  const stateBox = document.createElement("span");
  stateBox.className = "session-state";
  const dot = document.createElement("span");
  dot.className = `session-dot session-dot--${session.state}`;
  const stateText = document.createElement("span");
  stateText.textContent = session.state;
  stateBox.append(dot, stateText);
  state.append(stateBox);

  const when = document.createElement("td");
  when.className = "session-cell-when mono";
  when.textContent = formatAgo(session.lastActivityAt, Date.now());
  // The exact moment is one hover away; "4m ago" is what the row is read for.
  when.title = formatEndedAt(session.lastActivityAt);

  // A row process-scan.ts found running outside Jarvis: read-only, so it
  // gets a chip in place of the state Jarvis cannot actually observe for
  // it, and no Resume button — there is no transcript id Jarvis minted to
  // resume, and the process is already running.
  //
  // One the user typed into a Jarvis Terminal pane is just as read-only here
  // (no session Jarvis minted), but it is not outside Jarvis: its own chip,
  // and a click goes to its pane (openSession).
  const external = session.origin === "external";
  if (external) {
    const inTerminal = session.terminalPaneKey !== undefined;
    const chip = document.createElement("span");
    chip.className = `session-chip ${inTerminal ? "session-chip--terminal" : "session-chip--external"}`;
    chip.textContent = inTerminal
      ? MESSAGES.sessionInJarvisTerminal(PRIMARY_LANGUAGE)
      : MESSAGES.sessionOutsideJarvis(PRIMARY_LANGUAGE);
    meta.append(chip);
  }

  const actions = document.createElement("td");
  actions.className = "session-cell-actions";
  if (away) {
    const { project } = session;
    if (project !== null && knownProjects.includes(project)) {
      const move = document.createElement("button");
      move.type = "button";
      move.className = "session-table-resume";
      move.textContent = whereUi().moveHere;
      move.addEventListener("click", (event) => {
        event.stopPropagation();
        openMoveWorkFor(project);
      });
      actions.append(move);
    }
  } else if (!external) {
    // A flex row of its own (not display:flex on the <td> itself — see the
    // state cell's own comment above on why that breaks a row's shared
    // height and border) so Resume and the edit button sit on one line
    // rather than wrapping under each other when the column is squeezed.
    const rowActions = document.createElement("span");
    rowActions.className = "session-row-actions";

    const resume = document.createElement("button");
    resume.type = "button";
    resume.className = "session-table-resume";
    resume.textContent = "Resume";
    resume.addEventListener("click", (event) => {
      // The row opens the transcript; the button continues the session.
      // Both are useful and they must not fire together.
      event.stopPropagation();
      void resumeInTerminal(session.id);
    });
    if (!session.repositories) rowActions.append(resume);
    if (contextKey()) {
      const changes = document.createElement("button");
      changes.type = "button";
      changes.className = "session-table-resume";
      changes.textContent = t("View changes", "عرض التغييرات");
      changes.addEventListener("click", (event) => {
        event.stopPropagation();
        releaseVoice();
        if (session.repositories && session.project)
          void chooseRepositories(session.project, {
            kind: "changes",
            sessionId: session.id,
            open: openChanges,
          });
        else void openChanges(session.id);
      });
      rowActions.append(changes);
    }

    // Stored rows only (bug 7) — an external row has no sessionStore row
    // to edit at all, only a live process-scan chip above.
    const edit = document.createElement("button");
    edit.type = "button";
    // Its own class and its own rule — a compact square icon button the
    // same height as Resume, not Resume's class reused.
    edit.className = "session-table-edit";
    edit.textContent = "✎";
    edit.title = "Edit session";
    edit.setAttribute("aria-label", "Edit session");
    edit.addEventListener("click", (event) => {
      // Same reason as resume's own stopPropagation: opening the edit form
      // must not also open the session's terminal.
      event.stopPropagation();
      editingId = editingId === session.id ? undefined : session.id;
      drawRows();
    });
    rowActions.append(edit);

    actions.append(rowActions);
  }

  row.append(main, agent, machine, state, when, actions);
  // The phone's terminals are on the phone: its rows only say what runs there.
  if (away) row.classList.add("session-table-row--phone");
  else row.addEventListener("click", () => void openSession(session));
  return row;
}

/** A labelled field in the edit panel's grid: a small muted uppercase
 *  caption above the control (the Settings look, stacked rather than beside
 *  it), with a real `<label for>` rather than an aria-label — one input, one
 *  id, one association. */
function editField(
  labelText: string,
  id: string,
  control: HTMLInputElement | HTMLSelectElement,
): HTMLElement {
  const field = document.createElement("div");
  field.className = "session-edit-field";
  const label = document.createElement("label");
  label.htmlFor = id;
  label.textContent = labelText;
  control.id = id;
  field.append(label, control);
  return field;
}

/**
 * The inline form a row's ✎ button opens (bug 7). Electron has no
 * `prompt()` (see api.ts's own note on that), so this is a real form built
 * into the table rather than a dialog: summary, project, agent, model and
 * state, with Save/Cancel and a status line for whatever history:edit
 * rejects (an unknown project/agent, a bad state, or a state edit while
 * SessionManager still owns the row).
 *
 * It renders as a panel inset under the row — a CSS grid of labelled
 * fields plus a right-aligned actions line — rather than the bare,
 * browser-default controls the form shipped with originally (the user's
 * own words: "the ui design is so wrong"). See styles.css's
 * .session-edit-panel block, which reuses the Settings fields' dark
 * control look rather than inventing a new one.
 */
function buildEditRow(session: Session): HTMLElement {
  const tr = document.createElement("tr");
  tr.className = "session-edit-row";
  const td = document.createElement("td");
  td.className = "session-edit-cell";
  // One cell spanning every column — main/agent/machine/state/when/actions — so
  // the form reads as this row's own full-width drawer, not one more
  // narrow column squeezed beside the others.
  td.colSpan = 6;

  const summaryInput = document.createElement("input");
  summaryInput.type = "text";
  summaryInput.className = "session-edit-summary";
  summaryInput.value = session.summary;

  const projectSelect = document.createElement("select");
  projectSelect.className = "session-edit-project";
  // The session's own current project is always offered even if it is not
  // (or no longer) a configured one — same reasoning as the agent select
  // below, and for the same reason: a <select> silently falls back to its
  // first option when `.value` names one that isn't there, which would
  // make an untouched project field look like an edit to "No project".
  const projectNames = [
    ...new Set(session.project === null ? knownProjects : [...knownProjects, session.project]),
  ].sort((a, b) => a.localeCompare(b));
  // "" is the same "no project" value history:edit itself treats as
  // clearing the override — never NO_PROJECT, which is session-filter.ts's
  // own sentinel for a different job (filtering the table, not editing a
  // row).
  projectSelect.append(option("", "No project"), ...projectNames.map((p) => option(p, p)));
  projectSelect.value = session.project ?? "";

  const agentSelect = document.createElement("select");
  agentSelect.className = "session-edit-agent";
  // The session's own current agent is always offered even if it is not
  // (or no longer) a registry id — same reasoning as agentOptions() for
  // the filter dropdown: a row must never show a value its own select has
  // no option for.
  const agentIds = [...new Set([...knownAgents, session.agentId])].sort((a, b) =>
    a.localeCompare(b),
  );
  agentSelect.append(...agentIds.map((id) => option(id, id)));
  agentSelect.value = session.agentId;

  const modelInput = document.createElement("input");
  modelInput.type = "text";
  modelInput.className = "session-edit-model";
  modelInput.value = session.model ?? "";

  const stateSelect = document.createElement("select");
  stateSelect.className = "session-edit-state";
  stateSelect.append(...SESSION_STATES.map((s) => option(s, s)));
  stateSelect.value = session.state;

  // Own classes, own rules (not Resume's reused) — Cancel is the
  // ghost/secondary action, Save the accent/primary one. Appended to the
  // actions line in this order (Save, then Cancel) so existing callers
  // that address them by DOM position keep working; styles.css reorders
  // them visually with `order` so Cancel reads to Save's left.
  const save = document.createElement("button");
  save.type = "button";
  save.className = "session-edit-save";
  save.textContent = "Save";

  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.className = "session-edit-cancel";
  cancel.textContent = "Cancel";

  const status = document.createElement("span");
  status.className = "session-edit-status";

  save.addEventListener("click", () => void saveEdit());

  async function saveEdit(): Promise<void> {
    // Only the fields the reader actually touched — the same "changed
    // fields only" patch history:edit's own doc expects, so an untouched
    // field's existing override (if any) is left alone rather than
    // re-asserted.
    const patch: Record<string, string | null> = {};
    if (summaryInput.value !== session.summary) patch["summary"] = summaryInput.value;
    if (projectSelect.value !== (session.project ?? "")) {
      // The select's "" option reads as "No project" — an explicit choice
      // to pin this session to no project — never as history:edit's own
      // "clear the override" empty string, which this form has no control
      // for and would just let the importer's project silently come back.
      patch["project"] = projectSelect.value === "" ? null : projectSelect.value;
    }
    if (agentSelect.value !== session.agentId) patch["agentId"] = agentSelect.value;
    if (modelInput.value !== (session.model ?? "")) patch["model"] = modelInput.value;
    if (stateSelect.value !== session.state) patch["state"] = stateSelect.value;

    if (Object.keys(patch).length === 0) {
      editingId = undefined;
      drawRows();
      return;
    }

    try {
      const result = await window.jarvis.editSession(session.id, patch);
      if (!result.ok) {
        status.textContent = result.text;
        return;
      }
    } catch (error) {
      status.textContent = errorMessage(error);
      return;
    }
    editingId = undefined;
    await renderSessionTable();
  }

  function closeForm(): void {
    editingId = undefined;
    drawRows();
  }

  cancel.addEventListener("click", closeForm);

  const panel = document.createElement("div");
  panel.className = "session-edit-panel";
  // Enter in a text input saves, Escape cancels — from anywhere in the
  // panel, including a <select>, which never fires its own Enter.
  panel.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && (event.target as HTMLElement).tagName === "INPUT") {
      event.preventDefault();
      void saveEdit();
    } else if (event.key === "Escape") {
      event.preventDefault();
      closeForm();
    }
  });

  const grid = document.createElement("div");
  grid.className = "session-edit-grid";
  grid.append(
    editField("Title", `session-edit-summary-${session.id}`, summaryInput),
    editField("Project", `session-edit-project-${session.id}`, projectSelect),
    editField("Agent", `session-edit-agent-${session.id}`, agentSelect),
    editField("Model", `session-edit-model-${session.id}`, modelInput),
    editField("State", `session-edit-state-${session.id}`, stateSelect),
  );

  // status, then save, then cancel — the order existing callers address
  // Save/Cancel by (querySelectorAll("button")[0] is Save, [1] is Cancel).
  // styles.css's `order` reorders Cancel before Save visually without
  // touching this document order.
  const actionsRow = document.createElement("div");
  actionsRow.className = "session-edit-actions";
  actionsRow.append(status, save, cancel);

  panel.append(grid, actionsRow);
  td.append(panel);
  tr.append(td);
  return tr;
}

/** One muted fragment of a row's second line. */
function detail(text: string): HTMLElement {
  const element = document.createElement("span");
  element.className = "session-detail-part";
  element.textContent = text;
  return element;
}

/**
 * Continues a session in a Workspace Terminal tab.
 *
 * The selected project is passed because a session whose directory is not
 * any configured project's still needs a project to hang its tab on — the
 * Workspace has no way to display one that belongs to none.
 */
async function resumeInTerminal(id: string): Promise<void> {
  const selected = (document.getElementById("workspace-project") as HTMLSelectElement | null)
    ?.value;
  let result: { ok: boolean; text?: string; project?: string; tabId?: string };
  try {
    result = await window.jarvis.resumeSession(id, selected ?? "");
  } catch (error) {
    result = { ok: false, text: errorMessage(error) };
  }
  if (
    contextKey() &&
    (selected !== contextKey() || (result.project && result.project !== selected))
  )
    return;
  const status = $("session-table-status");
  if (!result.ok) {
    // A button that silently does nothing is the bug this view exists to fix.
    if (status !== null) status.textContent = result.text ?? "";
    return;
  }
  if (status !== null) status.textContent = "";
  // The tab is already open in the main process; the view follows it.
  const select = document.getElementById("workspace-project") as HTMLSelectElement | null;
  if (select !== null && result.project !== undefined && select.value !== result.project) {
    select.value = result.project;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  }
  document.getElementById("nav-workspace")?.click();
}

/** The table showing, the terminal put away. */
function showTable(): void {
  const table = $("session-table");
  if (table !== null) table.hidden = false;
  // The header's project chip, path, state and agent describe one open
  // session. Left on over the table they render as an empty chip and a
  // stray rule beside the title, describing nothing.
  setDetailVisible(false);
  const back = $("session-back");
  if (back !== null) back.hidden = true;
  // Resume belongs to the session that was open; left up over the table it
  // would resume that session from a screen that no longer shows it.
  const resume = $("session-resume");
  if (resume !== null) resume.hidden = true;
  const empty = $("session-empty");
  if (empty !== null) empty.hidden = true;
  // The table and the open session's terminal/transcript share one column.
  // Left up, that surface split the column with the table — a squeezed
  // list, two scrollbars, and Back already hidden so nothing closed it.
  setLogVisible(false);
  // Whatever session was open, its terminal is no longer what is on
  // screen — see `terminalVisible`'s own comment.
  terminalVisible = false;
  showView("session");
}

function setLogVisible(visible: boolean): void {
  const log = $("session-log");
  if (log !== null) log.hidden = !visible;
}

function setDetailVisible(visible: boolean): void {
  const detail = $("session-detail");
  if (detail !== null) detail.hidden = !visible;
  for (const id of ["session-view-project", "session-view-path"]) {
    const element = $(id);
    if (element !== null) element.hidden = !visible;
  }
}

/** The terminal showing, the table put away. */
function showTerminal(): void {
  const table = $("session-table");
  if (table !== null) table.hidden = true;
  setLogVisible(true);
  setDetailVisible(true);
  const back = $("session-back");
  if (back !== null) {
    back.hidden = false;
    back.onclick = () => void renderSessionTable();
  }
}

export async function openSession(session: Session): Promise<void> {
  if (session.project && !followSession(session.project)) return;
  ++tableRequest;
  // An agent typed into a Terminal pane is already on screen there — that
  // pane is the session, so go to it. A pane since closed falls through to
  // the transcript view an external row gets.
  if (
    session.origin === "external" &&
    session.terminalPaneKey !== undefined &&
    focusTerminalPane(session.terminalPaneKey)
  ) {
    return;
  }
  currentId = session.id;
  // Reopening the same id must close the gate again: settledId otherwise
  // still equals this session's id from the last time it was open, so a
  // push arriving during this fresh getSessionLog await would pass the
  // gate and land both live and in the backlog about to be written.
  settledId = undefined;
  // The *configured* project, not the display label: this drives
  // openTab(), and there is no workspace to open for a directory that is
  // not a project.
  currentProject = session.project ?? undefined;
  renderHeader(session);
  showView("session");

  // A row outside Jarvis has no pty and nothing Jarvis can type into — only
  // a transcript, when the scan matched one, or a plain notice when it did
  // not. No pane, no voice target: there is no input affordance to give.
  if (session.origin === "external") {
    await openExternalSession(session);
    return;
  }

  showTerminal();
  setVoiceTarget(session.id);

  const view = ensurePane();
  // A different agent's screen must not be drawn over the last one's — and
  // neither must its blocks. The pane outlives any one session (it is
  // pointed at whichever agent is open), so both halves of what it shows
  // are cleared here: the live terminal's screen, and the frozen blocks
  // above it. Today no agent produces blocks at all — an agent binary is
  // exec'd directly, with no shell stage to print the integration marks —
  // but nothing enforces that, and one agent's output under another's
  // terminal is not a failure worth leaving to an architectural accident.
  //
  // The screen is cleared *behind* the write buffer, never straight from
  // here. Terminal.write() always defers its parsing to a macrotask and
  // reset() neither drains nor discards what is queued, so a synchronous
  // reset clears the screen and then lets the previous agent's still-queued
  // bytes paint over it — the interleaving this whole block exists to
  // prevent, arriving by the back door. An empty write is the queue's own
  // "everything before this has been parsed" signal, and the backlog below
  // is written after it, so the parser takes the two in that order: clear,
  // then draw. (The same fix terminal-pane.ts's block-done path carries,
  // for the same reason.)
  clearLiveScreen(view);
  view?.reset();
  // The view was hidden until showView above, so the pane only has a real
  // size now — fit before writing so the backlog is laid out at the width
  // it will be read at.
  refit();

  let backlog = "";
  try {
    backlog = await window.jarvis.getSessionLog(session.id);
  } catch (error) {
    // A failed backlog read must not leave a dead terminal: the live
    // stream still works, so say what is missing and carry on.
    console.error(`Failed to load session output: ${errorMessage(error)}`);
  }

  // Guard against a slower open resolving after the user clicked a
  // different session — without this its backlog would land in the other
  // session's terminal.
  if (currentId !== session.id) return;
  // The fetch above has settled for this exact session: from here on a
  // live push for it is new, not a duplicate of what was just read — see
  // `settledId`'s own comment for why that ordering holds.
  settledId = session.id;

  // A session Jarvis spawned replays its pty backlog into the emulator —
  // that output really is a terminal's. One started in a terminal has no pty
  // and no backlog, only a recorded conversation, and a conversation laid
  // out in xterm is monospace with no way to tell whose words are whose. So
  // the two take different surfaces, and only one is ever on screen.
  if (backlog === "") {
    let entries: TranscriptEntry[] = [];
    try {
      entries = await window.jarvis.getSessionTranscript(session.id);
    } catch (error) {
      console.error(`Failed to load session transcript: ${errorMessage(error)}`);
    }
    if (currentId !== session.id) return;
    if (entries.length > 0) {
      renderTranscriptView(entries);
      return;
    }
  }

  showSurface("terminal");
  // Through the pane rather than straight to xterm: the backlog can carry
  // the same integration marks the live stream does, and a block whose
  // command finished before the view was opened is still a block.
  if (backlog !== "") view?.write(backlog);
  view?.focus();
  // The backlog write has settled: tell the pty this session's real size,
  // even if it matches what the pane already had (ruling 11) — a phone may
  // have resized it while nothing on the laptop was open to notice.
  reassertSessionSize();
}

/**
 * A row process-scan.ts found running outside Jarvis. It has no pty
 * backlog to read — getSessionLog would only ever answer "" for one — so
 * this goes straight for whatever transcript the scan matched, and shows a
 * notice when it found none rather than a blank live-looking terminal
 * nothing is actually attached to.
 */
async function openExternalSession(session: Session): Promise<void> {
  const table = $("session-table");
  if (table !== null) table.hidden = true;
  setLogVisible(true);
  setDetailVisible(true);
  const back = $("session-back");
  if (back !== null) {
    back.hidden = false;
    back.onclick = () => void renderSessionTable();
  }
  // No pty behind this row at all — see `terminalVisible`'s own comment.
  terminalVisible = false;

  let entries: TranscriptEntry[] = [];
  try {
    entries = await window.jarvis.getSessionTranscript(session.id);
  } catch (error) {
    console.error(`Failed to load session transcript: ${errorMessage(error)}`);
  }
  if (currentId !== session.id) return;
  if (entries.length > 0) {
    renderTranscriptView(entries);
    return;
  }

  const view = $("session-transcript");
  if (view === null) return;
  const notice = document.createElement("div");
  notice.className = "session-transcript-notice";
  notice.textContent = MESSAGES.sessionNoTranscript(PRIMARY_LANGUAGE);
  view.replaceChildren(notice);
  showSurface("transcript");
}

/** One chunk from the "session:output" channel. Ignored unless it belongs
 *  to the session on screen — the channel carries every session's output,
 *  since the main process has no idea which one is open. */
export function appendSessionOutput(output: SessionOutput): void {
  if (output.sessionId !== currentId) return;
  // Dropped until this session's own backlog fetch has settled — see
  // `settledId`'s comment for why a push before that point is redundant
  // with the backlog rather than lost.
  if (output.sessionId !== settledId) return;
  pane?.write(output.chunk);
}

/** Keeps the header's state honest as the session progresses, and is how a
 *  session that exits while its terminal is open stops claiming to run. */
export function updateSessionHeader(sessions: Session[]): void {
  if (currentId === undefined) return;
  const session = sessions.find((candidate) => candidate.id === currentId);
  if (session === undefined) return;
  renderHeader(session);
}

export function wireSessionView(): void {
  $("nav-session")?.addEventListener("click", () => {
    // The table, always — Session is the list of sessions, and a session's
    // terminal is what you get by picking one. Reopening whatever happened
    // to be loaded made the view depend on invisible state.
    //
    // reassertSessionSize() is chained onto the table's own render rather
    // than called alongside it: renderSessionTable() only shows the table
    // — and terminalVisible only turns false — after its `getHistory`
    // await settles. Calling it straight away would still see the
    // terminal that was open a moment ago and send its now-stale size,
    // describing a terminal that is about to be hidden.
    void renderSessionTable().then(() => reassertSessionSize());
    claimVoice();
  });

  $("session-search")?.addEventListener("input", () => drawRows());
  $("session-filter-project")?.addEventListener("change", () => drawRows());
  $("session-filter-agent")?.addEventListener("change", () => drawRows());
  $("session-filter-machine")?.addEventListener("change", () => drawRows());
  onWhereChange(() => {
    // An open edit form holds typed words; the next draw catches up.
    if ($("session-table")?.hidden !== false || editingId !== undefined) return;
    fillFilterOptions();
    drawRows();
  });

  for (const th of document.querySelectorAll<HTMLElement>("#session-table th[data-sort]")) {
    th.addEventListener("click", () => {
      const column = th.dataset["sort"] as SessionSortColumn | undefined;
      if (column === undefined) return;
      // Clicking the sorted column reverses it; clicking another takes it
      // over, starting from the direction that column is usually read in.
      if (column === sortColumn) {
        sortDirection = sortDirection === "asc" ? "desc" : "asc";
      } else {
        sortColumn = column;
        sortDirection = column === "lastActivityAt" ? "desc" : "asc";
      }
      drawRows();
    });
  }

  // Clicking anywhere in the pane focuses the terminal, so typing goes to
  // the agent without hunting for a cursor.
  $("session-terminal")?.addEventListener("click", () => pane?.focus());

  window.addEventListener("resize", () => refit());

  // The table is pulled (getHistory + listSessions above), never pushed —
  // unlike the Dashboard SESSIONS card, which redraws on its own from the
  // "sessions:update" the scan already broadcasts, this one needs an
  // explicit re-render once the scan settles.
  wireSessionsRefresh($("session-refresh"), () => void renderSessionTable());
}

/**
 * Wires a Refresh button to sessions:refresh — the Sessions view header and
 * the Dashboard SESSIONS card header both use this, since both trigger the
 * exact same scan. Disabled and spinning for the duration of the call;
 * `afterRefresh` runs once it settles, for a caller (the Session table)
 * that is pulled rather than redrawn by the "sessions:update" push the scan
 * itself broadcasts. Takes the element rather than an id — the caller does
 * its own `$(id)` lookup, so id-contract.test.ts still sees the literal.
 */
export function wireSessionsRefresh(button: HTMLElement | null, afterRefresh?: () => void): void {
  if (button === null || !(button instanceof HTMLButtonElement)) return;
  button.setAttribute("aria-label", MESSAGES.refreshSessions(PRIMARY_LANGUAGE));
  button.addEventListener("click", () => {
    void runSessionsRefresh(button, afterRefresh);
  });
}

async function runSessionsRefresh(
  button: HTMLButtonElement,
  afterRefresh?: () => void,
): Promise<void> {
  button.disabled = true;
  button.classList.add("icon-btn--spinning");
  try {
    await window.jarvis.refreshSessions();
  } catch (error) {
    console.error(`Sessions refresh failed: ${errorMessage(error)}`);
  } finally {
    button.disabled = false;
    button.classList.remove("icon-btn--spinning");
  }
  afterRefresh?.();
}

function renderHeader(session: Session): void {
  setText($("session-view-project"), sessionProject(session));
  const path = $("session-view-path");
  setText(path, session.repositories?.map((r) => r.name).join(" + ") ?? session.projectPath);
  if (path) path.title = session.repositories?.map((r) => r.path).join("\n") ?? session.projectPath;
  const state = $("session-view-state");
  if (state !== null) state.textContent = session.state;
  const agent = $("session-view-agent");
  if (agent !== null) {
    agent.textContent = [session.agentId, session.model].filter(Boolean).join(" · ");
  }
  const empty = $("session-empty");
  if (empty !== null) empty.hidden = true;
  renderResume(session);
  renderAddToTodo(session);
}

/** The session the "Add to todo" menu acts on: the one in the header. */
let todoSession: Session | undefined;

function todoItem(text: string, onClick: () => void): HTMLButtonElement {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "session-todo-item";
  item.textContent = text;
  item.dir = detectLanguage(text) === "ar" ? "rtl" : "ltr";
  item.addEventListener("click", onClick);
  return item;
}

/**
 * The header's "Add to todo" action: a small menu with the points this
 * session is already linked to, a new point made from its summary, and a
 * search over existing points. Every title and summary goes in through
 * textContent.
 */
function renderAddToTodo(session: Session): void {
  const button = $("session-add-todo");
  const menu = $("session-todo-menu");
  if (button === null || menu === null) return;
  if (todoSession?.id !== session.id) menu.hidden = true;
  todoSession = session;
  button.hidden = false;
  button.textContent = MESSAGES.todosAddToTodo(PRIMARY_LANGUAGE);
  button.onclick = () => {
    if (!menu.hidden) {
      menu.hidden = true;
      return;
    }
    menu.hidden = false;
    void drawTodoMenu(menu, session);
  };
  // Escape is heard on the menu and its button only, never on the document.
  const onKey = (event: KeyboardEvent): void => {
    if (event.key !== "Escape" || menu.hidden) return;
    event.stopPropagation();
    menu.hidden = true;
    button.focus();
  };
  menu.onkeydown = onKey;
  button.onkeydown = onKey;
  wireTodoMenuOutsideClick();
}

let todoOutsideClickWired = false;

/** A click anywhere but the button and the menu closes the menu. */
function wireTodoMenuOutsideClick(): void {
  if (todoOutsideClickWired) return;
  todoOutsideClickWired = true;
  document.addEventListener("click", (event) => {
    const menu = $("session-todo-menu");
    const button = $("session-add-todo");
    if (menu === null || menu.hidden) return;
    const target = event.target;
    if (target instanceof Node && (menu.contains(target) || button?.contains(target))) return;
    menu.hidden = true;
  });
}

async function drawTodoMenu(menu: HTMLElement, session: Session): Promise<void> {
  const L = PRIMARY_LANGUAGE;
  let linked: { id: string; title: string }[] = [];
  try {
    linked = await window.jarvis.todosPointsForSession(session.id);
  } catch {
    // The menu still offers the two ways to link.
  }
  if (menu.hidden || todoSession?.id !== session.id) return;
  const close = (): void => {
    menu.hidden = true;
  };
  // A failed call keeps the menu open and says so in it.
  const fail = (): void => {
    menu.querySelector(".session-todo-error")?.remove();
    const line = document.createElement("div");
    line.className = "session-todo-note session-todo-error";
    line.setAttribute("role", "alert");
    line.textContent = MESSAGES.todosError(L);
    menu.append(line);
  };
  const link = async (pointId: string): Promise<void> => {
    try {
      await window.jarvis.todosLink({ pointId, sessionId: session.id, agentId: session.agentId });
      close();
    } catch {
      fail();
    }
  };
  const nodes: HTMLElement[] = [];
  if (linked.length > 0) {
    const note = document.createElement("div");
    note.className = "session-todo-note";
    note.textContent = MESSAGES.todosLinkedTo(linked.map((p) => p.title).join(", "), L);
    nodes.push(note);
    for (const point of linked) {
      nodes.push(
        todoItem(point.title, () => {
          close();
          window.dispatchEvent(new CustomEvent("jarvis:open-todos", { detail: point.id }));
        }),
      );
    }
  }
  nodes.push(
    todoItem(MESSAGES.todosNewFromSession(L), () => {
      void (async () => {
        try {
          const snapshot = await window.jarvis.todosSnapshot();
          const list =
            snapshot.lists.find(
              (l) =>
                l.kind === "project" && session.project !== null && l.project === session.project,
            ) ??
            snapshot.lists.find((l) => l.kind === "project") ??
            snapshot.lists[0];
          if (list === undefined) throw new Error("no list");
          const firstLine = session.summary.trim().split("\n")[0]?.trim() ?? "";
          // The summary is the title as written: quick-add tokens in it
          // (#word, !p1, due fri) must not be read as instructions.
          const title =
            firstLine === ""
              ? MESSAGES.todosSessionPointFallback(session.agentId, L)
              : firstLine.slice(0, 500);
          const added = await window.jarvis.todosAddPoint({ listId: list.id, title });
          // The point is worked by the agent that ran this session.
          // If that fails the point still gets linked (a retry would make a
          // duplicate); the error line then says the account was not set.
          let accountFailed = false;
          try {
            await window.jarvis.todosUpdatePoint(added.id, {
              agentAccount: { agentId: session.agentId },
            });
          } catch {
            accountFailed = true;
          }
          await link(added.id);
          if (accountFailed) {
            menu.hidden = false;
            fail();
          }
        } catch {
          fail();
        }
      })();
    }),
  );
  const existing = todoItem(MESSAGES.todosLinkExisting(L), () => {
    existing.hidden = true;
    const search = document.createElement("input");
    search.type = "search";
    search.className = "session-todo-search";
    search.placeholder = MESSAGES.todosSearchPoints(L);
    search.setAttribute("aria-label", MESSAGES.todosSearchPoints(L));
    const results = document.createElement("div");
    results.className = "session-todo-results";
    menu.append(search, results);
    search.focus();
    void window.jarvis
      .todosSnapshot()
      .then((snapshot) => {
        const draw = (): void => {
          const needle = search.value.trim().toLowerCase();
          const found = snapshot.points
            .filter((p) => p.status !== "done" && p.title.toLowerCase().includes(needle))
            .slice(0, 8);
          if (found.length === 0) {
            const none = document.createElement("div");
            none.className = "session-todo-note";
            none.textContent = MESSAGES.todosNoMatchingPoints(L);
            results.replaceChildren(none);
            return;
          }
          results.replaceChildren(...found.map((p) => todoItem(p.title, () => void link(p.id))));
        };
        search.addEventListener("input", draw);
        draw();
      })
      .catch(fail);
  });
  nodes.push(existing);
  menu.replaceChildren(...nodes);
}

/**
 * The Resume button, offered only for a session that has ended.
 *
 * A session Jarvis is already running has a live process behind it, and
 * resuming that would put a second agent on the same conversation. A past
 * one — every session imported from a terminal is past, since the importer
 * never claims a state it cannot observe — is exactly what resume is for.
 */
function renderResume(session: Session): void {
  const button = $("session-resume");
  if (button === null) return;
  const ended = session.state === "done" || session.state === "dead";
  button.hidden = !ended || !!session.repositories;
  if (!ended || session.repositories) return;
  // The same path as the table's own Resume: one way to continue a
  // session, reachable from either screen.
  button.onclick = () => {
    void resumeInTerminal(session.id);
  };
}

/**
 * A recorded conversation, laid out as one.
 *
 * Every turn's words go in through textContent: a transcript is whatever
 * someone typed at an agent, so it is displayed and never interpreted. Tools
 * are named as chips beside the reply rather than printed inline, because
 * which tools ran is the shape of a turn while their arguments are not.
 */
function renderTranscriptView(entries: TranscriptEntry[]): void {
  const view = $("session-transcript");
  if (view === null) return;
  view.replaceChildren(...entries.map(buildTranscriptTurn));
  showSurface("transcript");
  view.scrollTop = 0;
}

function buildTranscriptTurn(entry: TranscriptEntry): HTMLElement {
  const turn = document.createElement("div");
  turn.className = `transcript-turn transcript-turn--${entry.role}`;

  if (entry.text !== "") {
    const body = document.createElement("div");
    body.className = "transcript-text";
    // Dominance, not presence: a turn is a paragraph, and an English reply
    // that quotes one Arabic string is English. Laying the whole block
    // right-to-left because of that quotation moved its full stops to the
    // front of every line.
    const language = dominantLanguage(entry.text);
    body.dir = language === "ar" ? "rtl" : "ltr";
    body.classList.toggle("arabic", language === "ar");
    body.textContent = entry.text;
    turn.append(body);
  }

  if (entry.tools.length > 0) {
    const tools = document.createElement("div");
    tools.className = "transcript-tools";
    for (const name of entry.tools) {
      const chip = document.createElement("span");
      chip.className = "transcript-tool";
      chip.textContent = name;
      tools.append(chip);
    }
    turn.append(tools);
  }
  return turn;
}

/** Exactly one of the session view's two surfaces is ever on screen. */
function showSurface(which: "terminal" | "transcript"): void {
  const terminalHost = $("session-terminal");
  if (terminalHost !== null) terminalHost.hidden = which !== "terminal";
  const transcript = $("session-transcript");
  if (transcript !== null) transcript.hidden = which !== "transcript";
  // A transcript has no pty behind it — see `terminalVisible`'s own comment.
  terminalVisible = which === "terminal";
}

/** Sets text and direction together — an Arabic project name must not be
 *  laid out left-to-right. Same rule as changes.ts's own setText. */
function setText(element: HTMLElement | null, text: string): void {
  if (element === null) return;
  const language = detectLanguage(text);
  element.dir = language === "ar" ? "rtl" : "ltr";
  element.classList.toggle("arabic", language === "ar");
  element.textContent = text;
}

/** Shown before any session has been opened, so the view is never a blank
 *  black rectangle with no explanation. */
export function renderEmptyState(): void {
  const empty = $("session-empty");
  if (empty === null) return;
  empty.textContent = MESSAGES.sessionNone(PRIMARY_LANGUAGE);
  empty.hidden = currentId !== undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
