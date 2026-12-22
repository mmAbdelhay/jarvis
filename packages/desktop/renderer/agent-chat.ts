// The Chat | Term switch of a Terminal pane running a coding agent (Claude
// Code, Copilot or Codex), and the chat it turns the pane into.
//
// Main does the reading (terminal:agentChat joins the agent's transcript with
// what its screen shows); this file puts the parts together — header, feed,
// question card, composer, side panel, search — and draws what main says.
// Everything an agent or a person wrote reaches the DOM through textContent
// and text nodes, never innerHTML, and a link opens only if it is https,
// through the existing safe external path. The terminal under the chat is
// hidden, never detached (terminal-pane.ts's setChatView), so the pty never
// changes size for it and nothing typed in the chat reaches the pty except
// through the agent* calls, which main re-checks against the screen.
import type { ChatItem } from "@jarvis/platform";
import type { AgentAnswerResult, AgentSendResult } from "../src/agent-view.js";
import type { RendererApi } from "../src/ipc.js";
import type { MessageKey } from "../src/messages.js";
import type { AgentChatView, AgentOf, StorageLike } from "./agent-chat/agent-types.js";
import type { CodeContext } from "./agent-chat/code.js";
import { createComposer } from "./agent-chat/composer.js";
import { createDrawer } from "./agent-chat/drawer.js";
import { el } from "./agent-chat/dom.js";
import { createFeed } from "./agent-chat/feed.js";
import { mergeLive, prependOlder } from "./agent-chat/paging.js";
import { createPanel } from "./agent-chat/panel.js";
import { createProgress, progressOf } from "./agent-chat/progress.js";
import { registerProgressSource, setAgentProgress } from "./agent-progress.js";
import { type ContextInfo, contextOf, createStatusStrip } from "./agent-chat/status.js";
import { createQuestion } from "./agent-chat/question.js";
import { createSearch } from "./agent-chat/search.js";
import { createShell, type Mode } from "./agent-chat/shell.js";
import { createWidthControl } from "./agent-chat/width.js";

export type AgentChatOptions = {
  paneKey: string;
  /** The pane's own element: the switch and the chat are drawn inside it. */
  host: HTMLElement;
  api: Pick<
    RendererApi,
    | "terminalAgentChat"
    | "terminalAgentAnswer"
    | "terminalAgentSend"
    | "terminalAgentStop"
    | "terminalAgentMode"
    | "terminalAgentCommand"
    | "terminalAgentCommands"
    | "terminalAgentFiles"
    | "terminalAgentAttach"
    | "terminalAgentOpenFile"
    | "terminalDictateStart"
    | "terminalDictateKeep"
    | "terminalDictateFinish"
    | "terminalDictateCancel"
  > & {
    /** The existing safe external-open path (main allows http, https, mailto only). */
    plansOpenLink(url: string): unknown;
    pathForFile?(file: File): string;
  };
  t(key: MessageKey): string;
  /** The pane's own switch between its terminal and this chat. */
  setChatView(active: boolean, focusChat?: () => void): void;
  /** Gives the keys back to the pane's terminal. */
  focusTerm(): void;
  /** The pane's first look at a key typed in the composer; false = claimed. */
  chatKey(event: KeyboardEvent): boolean;
  /** Whether a command is running in the pane now (after a reload). */
  isRunning?(): boolean;
  /** One-shot timer; returns its cancel. */
  schedule?(fn: () => void, ms: number): () => void;
  storage?: StorageLike;
  /** Whether the pane is on screen; pushes for one that is not are skipped. */
  isShown?(): boolean;
  /** The tab's file sidebar toggle, shown in the header. */
  toggleFiles?: () => void;
  /** The tab's other toolbar actions, which the header carries while the chat
   *  shows (the tab's own strip is hidden then): Reviews and the menu. */
  toolbar?: { reviews(): void; menu(): void; clear?(): void };
  /** The header row appeared or went (the tab's own toolbar gives way to it). */
  onHeader?(shown: boolean): void;
  /** Re-measures the pane's terminal (its FitAddon): the side panel beside it
   *  in Term came or went. */
  refitTerm?: () => void;
  /** The pane's live terminal rows, for the drawer's window onto them. */
  liveScreen?: () => { rows: number; anchor: number } | undefined;
  now?: () => number;
  copy?: (text: string) => void;
};

export type AgentChat = {
  /** A command began in the pane: look for an agent at 1s, 3s and 8s. */
  commandStarted(): void;
  /** The command in the pane ended: an agent that ran in it is gone. */
  commandEnded(): void;
  /** The pane regained focus: look now. */
  focused(): void;
  /** main said the view changed (terminal:claudeViewChanged). */
  refresh(): void;
  dispose(): void;
};

/** When after a command starts to look for an agent. */
export const DETECT_AT_MS: readonly number[] = [1000, 3000, 8000];
/** After those, how often to keep looking while the command still runs: a
 *  Codex or Copilot session file may only exist after the first message. */
export const KEEP_LOOKING_MS = 10000;
/** How often a pane that shows an agent checks it is still there. */
export const WATCH_MS = 10000;
/** How long to wait before asking again after the agent seemed to vanish. */
const RE_ASK_MS = 2000;
/** How long after the pane is built to look for a command already running. */
const RELOAD_CHECK_MS = 1500;
/** How long a quiet read for the running pill may take before another may start. */
export const QUIET_TIMEOUT_MS = 5000;
/** Pane width under which the side panel becomes chips above the composer. */
export const NARROW_PX = 1000;
const MODE_KEY = "jarvis.agentChatMode";
const PANEL_KEY = "jarvis.agentChatPanel";
/** The side panel beside the terminal in Term, remembered apart from Chat's. */
const TERM_PANEL_KEY = "jarvis.agentTermPanel";
const PANEL_SECTIONS_KEY = "jarvis.agentChatPanelSections";

const VENDOR_NAMES = { anthropic: "Claude Code", github: "Copilot", openai: "Codex" } as const;

function defaultCopy(text: string): void {
  void navigator.clipboard?.writeText(text).catch(() => undefined);
}

export function createAgentChat(options: AgentChatOptions): AgentChat {
  const { paneKey, host, api, t } = options;
  const schedule =
    options.schedule ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    });
  const now = options.now ?? (() => Date.now());
  const isShown = options.isShown ?? (() => host.isConnected && host.closest("[hidden]") === null);
  const storage = (): StorageLike | undefined => {
    try {
      return options.storage ?? window.localStorage;
    } catch {
      return undefined;
    }
  };

  function remembered(): Mode | undefined {
    try {
      const value = storage()?.getItem(MODE_KEY);
      return value === "chat" || value === "term" ? value : undefined;
    } catch {
      return undefined;
    }
  }
  function remember(mode: Mode): void {
    try {
      storage()?.setItem(MODE_KEY, mode);
    } catch {
      // Only a convenience.
    }
  }
  // Shown or hidden, remembered for Chat and for Term apart.
  const panelKey = (): string => (mode === "chat" ? PANEL_KEY : TERM_PANEL_KEY);
  const panelHidden = (): boolean => {
    try {
      return storage()?.getItem(panelKey()) === "hidden";
    } catch {
      return false;
    }
  };
  const setPanelHidden = (hidden: boolean): void => {
    try {
      storage()?.setItem(panelKey(), hidden ? "hidden" : "shown");
    } catch {
      // Only a convenience.
    }
  };

  const readSections = (): Record<string, unknown> => {
    try {
      const raw = storage()?.getItem(PANEL_SECTIONS_KEY);
      const value: unknown = raw === null || raw === undefined ? {} : JSON.parse(raw);
      return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  const sectionOpen = (kind: string): boolean | undefined => {
    const value = readSections()[kind];
    return typeof value === "boolean" ? value : undefined;
  };
  const setSectionOpen = (kind: string, open: boolean): void => {
    try {
      storage()?.setItem(PANEL_SECTIONS_KEY, JSON.stringify({ ...readSections(), [kind]: open }));
    } catch {
      // Only a convenience.
    }
  };

  // ---- state ------------------------------------------------------------
  let mode: Mode = "term";
  let agent: AgentOf | undefined;
  let items: ChatItem[] = [];
  let older: string | undefined;
  let loadingOlder = false;
  let disposed = false;
  let loading = false;
  let loadAgain = false;
  let answering = false;
  let cancelDetect: (() => void)[] = [];
  let cancelTick: (() => void) | undefined;
  let prependNext = false;
  /** The note on screen is the read-failed one, which a good read clears. */
  let readFailedNote = false;
  /** The side panel shows beside the terminal (Term). */
  let termSideOn = false;

  // ---- parts ------------------------------------------------------------
  const shell = createShell({
    t,
    toggleFiles: options.toggleFiles,
    toolbar: options.toolbar,
    onTab: (next, byUser) => setMode(next, byUser),
    currentMode: () => mode,
  });
  const { bar, panel } = shell;

  const copy = options.copy ?? defaultCopy;
  const openLink = (url: string): void => {
    try {
      void Promise.resolve(api.plansOpenLink(url)).catch(() => undefined);
    } catch {
      // A preload without the channel: the link just does nothing.
    }
  };
  const note = el("p", "agent-chat__note");
  note.setAttribute("role", "status");
  note.hidden = true;
  function showNote(message: string | undefined): void {
    note.textContent = message ?? "";
    note.hidden = message === undefined || message === "";
  }
  function openFile(path: string): void {
    void (async () => {
      try {
        const result = await api.terminalAgentOpenFile(paneKey, path);
        if (!result.ok) showNote(t("agentChatOpenFailed"));
      } catch {
        showNote(t("agentChatOpenFailed"));
      }
    })();
  }
  const code: CodeContext = { t, openLink, copy, openFile };

  const feed = createFeed({
    t,
    openLink,
    openFile,
    copy,
    loadOlder: () => void loadOlder(),
    rendered: () => search.refresh(),
  });
  const search = createSearch({
    t,
    root: feed.column,
    reveal: (node) => feed.reveal(node),
    hasOlder: () => older !== undefined,
    loadOlder,
    onClose: () => composer.focus(),
  });
  const drawer = createDrawer(
    host,
    options.liveScreen === undefined ? {} : { screen: options.liveScreen },
  );
  const question = createQuestion({
    t,
    code,
    drawer,
    answer,
    focusComposer: () => composer.focus(),
    toTerm: () => setMode("term", true),
    now,
    schedule,
  });
  const side = createPanel({
    t,
    openFile,
    hidden: panelHidden,
    setHidden: (hidden) => {
      setPanelHidden(hidden);
    },
    sectionOpen,
    setSectionOpen,
    asideChanged: () => syncTermSide(),
  });
  // The to-do list's progress, over Chat and Term alike.
  const progress = createProgress({ t, open: () => openTodo() });
  // Where the side panel goes in Term: beside the terminal's own surfaces.
  const termSide = el("div", "ac-termside");
  termSide.hidden = true;
  const strip = createStatusStrip({
    t,
    open: (section) => side.reveal(section),
    close: () => side.closePopover(),
  });
  const composer = createComposer({
    t,
    paneKey,
    api: {
      send: (text) => api.terminalAgentSend(paneKey, text),
      stop: () => api.terminalAgentStop(paneKey),
      mode: (next) => api.terminalAgentMode(paneKey, next),
      command: (command) => api.terminalAgentCommand(paneKey, command),
      commands: () => api.terminalAgentCommands(paneKey),
      files: (query) => api.terminalAgentFiles(paneKey, query),
      attach: (file) => api.terminalAgentAttach(paneKey, file),
      ...(typeof api.terminalDictateStart !== "function"
        ? {}
        : {
            dictate: {
              start: () => api.terminalDictateStart(paneKey),
              keep: (id: string) => api.terminalDictateKeep(id),
              finish: (id: string) => api.terminalDictateFinish(id),
              cancel: (id: string) => api.terminalDictateCancel(id),
            },
          }),
      ...(api.pathForFile === undefined
        ? {}
        : { pathForFile: (file: File) => api.pathForFile?.(file) ?? "" }),
    },
    ...(options.storage === undefined ? {} : { storage: options.storage }),
    schedule,
    now,
    chatKey: (event) => options.chatKey(event),
    history: () => {
      const texts: string[] = [];
      for (const item of items) {
        if (
          item.kind === "user" &&
          item.text.trim() !== "" &&
          texts[texts.length - 1] !== item.text
        ) {
          texts.push(item.text);
        }
      }
      return texts;
    },
    note: showNote,
    changed: () => void load(),
    sent: () => feed.scrollToBottom(),
    // An action that answers "gone" proves the agent left: look again and,
    // if it is still not there, leave Chat at once.
    gone: () => {
      lostOnce = true;
      void load();
    },
    dropTarget: panel,
    visible: isShown,
  });

  const width = createWidthControl({ t, panel, storage });
  shell.actions.append(search.toggle, width.toggle, side.toggle);
  shell.top.append(search.element);
  shell.main.insertBefore(feed.element, shell.lower);
  shell.lower.append(question.element, side.chips, note, composer.element, strip.element);
  shell.side.append(side.aside);
  host.prepend(bar);
  bar.after(progress.element);
  host.append(panel, termSide);

  // Escape in the panel beside the terminal hands the keys back to it.
  termSide.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    event.preventDefault();
    event.stopPropagation();
    options.focusTerm();
  });

  panel.addEventListener("keydown", (event) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      event.stopPropagation();
      search.open();
    }
  });

  // ---- the switch -------------------------------------------------------
  function focusComposer(): void {
    composer.focus();
  }

  function setMode(next: Mode, byUser: boolean): void {
    const hadFocus = byUser || host.contains(document.activeElement);
    mode = next;
    shell.setSelected(next);
    panel.hidden = next !== "chat";
    width.sync(next === "chat", paneWidth());
    // One panel, moved to where this mode draws it.
    (next === "chat" ? shell.side : termSide).append(side.aside);
    if (next === "chat") {
      syncTermSide();
      options.setChatView(true, focusComposer);
      if (agent !== undefined) render(agent);
      if (hadFocus) focusComposer();
    } else {
      // The chat leaves the screen: a recording ends, its words go to the draft.
      composer.paneHidden();
      drawer.close();
      options.setChatView(false, undefined);
      if (agent !== undefined) layout(agent);
      syncTermSide();
      if (hadFocus) options.focusTerm();
    }
    if (byUser) remember(next);
  }

  /** The panel beside the terminal in Term: shown or not, placed under the
   *  header rows, and the terminal refitted to the room it leaves. */
  function syncTermSide(): void {
    const on = mode === "term" && agent !== undefined && !side.aside.hidden;
    termSide.hidden = !on;
    if (on) {
      host.dataset["termSide"] = "on";
      const above = progress.element.hidden ? bar : progress.element;
      host.style.setProperty("--ac-term-top", `${above.offsetTop + above.offsetHeight}px`);
    } else delete host.dataset["termSide"];
    if (on !== termSideOn) {
      termSideOn = on;
      refitTerm();
    }
  }

  function refitTerm(): void {
    if (mode !== "term") return;
    try {
      options.refitTerm?.();
    } catch {
      // The terminal refits itself on its next resize.
    }
  }

  /** The progress row's click: the To-do section, in view and focused. */
  function openTodo(): void {
    // A narrow pane has no panel beside the terminal; its chips are the chat's.
    // Not a choice of default: Chat is not remembered for next time.
    if (mode === "term" && panel.dataset["narrow"] === "true") setMode("chat", false);
    side.reveal("todo");
    const target = side.aside.hidden
      ? side.chips.querySelector<HTMLElement>('button[data-section="todo"]')
      : side.aside.querySelector<HTMLElement>('[data-key="toggle:todo"]');
    target?.focus();
  }
  // Term until an agent is found and the last choice says otherwise.
  setMode("term", false);

  // ---- drawing ----------------------------------------------------------
  function paneWidth(): number {
    return host.clientWidth;
  }

  /** The to-do list last read, kept over a read that failed or is still
   *  deriving and brought none — for the same session only. */
  let lastTodos: AgentOf["todos"];
  let lastTodosSession: string | undefined;

  /** The progress row and the running pill's count, from one view. */
  function showProgress(view: AgentOf): void {
    const keep = view.readFailed === true || view.deriving === true;
    const todos =
      view.todos ?? (keep && lastTodosSession === view.sessionId ? lastTodos : undefined);
    lastTodos = todos;
    lastTodosSession = view.sessionId;
    progress.update(todos, view.working !== undefined);
    const counts = progressOf(todos);
    setAgentProgress(
      paneKey,
      counts === undefined
        ? undefined
        : { sessionId: view.sessionId, done: counts.done, total: counts.total },
    );
  }

  // The running pill asks as it is hovered: a pane that is not on screen
  // reads its agent once, for the counts only (no feed, no panel).
  // A reply that never comes frees the next quiet read after QUIET_TIMEOUT_MS
  // (and is ignored if it comes after all).
  let quietLoading = false;
  let quietToken = 0;
  async function quietLoad(): Promise<void> {
    if (disposed || agent === undefined || loading || quietLoading || isShown()) return;
    quietLoading = true;
    quietToken += 1;
    const token = quietToken;
    const cancelTimeout = schedule(() => {
      if (quietToken !== token) return;
      quietToken += 1;
      quietLoading = false;
    }, QUIET_TIMEOUT_MS);
    try {
      const view = await api.terminalAgentChat(paneKey);
      if (
        token === quietToken &&
        !disposed &&
        !loading &&
        view.kind === "agent" &&
        view.sessionId === agent?.sessionId &&
        view.readFailed !== true &&
        agent !== undefined
      ) {
        // The shown agent keeps the new list, so a later layout draws it too.
        const { todos: _todos, working: _working, ...rest } = agent;
        agent = {
          ...rest,
          ...(view.todos === undefined ? {} : { todos: view.todos }),
          ...(view.working === undefined ? {} : { working: view.working }),
        };
        showProgress(view);
      }
    } catch {
      // The pill leaves this pane's count out once it is old.
    } finally {
      cancelTimeout();
      if (token === quietToken) quietLoading = false;
    }
  }
  const stopProgressSource = registerProgressSource(paneKey, () => void quietLoad());

  function layout(view: AgentOf): void {
    // The header names the agent in Term too, where its panel now shows.
    shell.setIdentity(VENDOR_NAMES[view.vendor], view.title);
    const paneWide = paneWidth();
    const narrow = paneWide > 0 && paneWide < NARROW_PX;
    width.sync(mode === "chat", paneWide);
    panel.dataset["narrow"] = String(narrow);
    showProgress(view);
    strip.update(view.status, contextOf(view));
    side.update(
      {
        ...(view.todos === undefined ? {} : { todos: view.todos }),
        agents: view.agents,
        files: view.files,
        ...(contextOf(view) === undefined ? {} : { context: contextOf(view) as ContextInfo }),
        ...(view.status === undefined ? {} : { status: view.status }),
        ...(view.deriving === true ? { deriving: true } : {}),
        now: now(),
      },
      narrow,
    );
    syncTermSide();
  }

  function workingSince(): number | undefined {
    for (let at = items.length - 1; at >= 0; at--) {
      const item = items[at];
      if (item?.kind === "user") return item.at;
    }
    return undefined;
  }

  function renderFeed(view: AgentOf): void {
    const prepended = prependNext;
    prependNext = false;
    feed.setItems(items, {
      ...(view.working === undefined ? {} : { working: view.working }),
      ...(view.working === undefined || workingSince() === undefined
        ? {}
        : { workingSince: workingSince() as number }),
      now: now(),
      older: loadingOlder ? "loading" : older !== undefined ? "more" : "none",
      ...(prepended ? { prepended: true } : {}),
    });
    cancelTick?.();
    cancelTick = undefined;
    if (view.working !== undefined || view.agents.some((a) => a.state === "running")) {
      cancelTick = schedule(() => {
        cancelTick = undefined;
        if (disposed || mode !== "chat" || agent === undefined) return;
        renderFeed(agent);
        layout(agent);
      }, 1000);
    }
  }

  function render(view: AgentOf): void {
    renderFeed(view);
    layout(view);
    // The composer first: closing the drawer hands the keys to it.
    const typing = composer.hasFocus();
    composer.update(
      view,
      view.prompt !== undefined || view.needsTerm === true,
      panel.dataset["narrow"] === "true",
    );
    question.update(view, answering);
    // A composer that locked under the typist must not leave the keys where an
    // Enter would reach anything: they land on the card, which acts on nothing.
    if (typing && question.shown()) question.element.focus();
    if (view.readFailed === true) {
      showNote(t("agentChatReadFailed"));
      readFailedNote = true;
    }
  }

  // ---- reading ----------------------------------------------------------
  function markHeader(shown: boolean): void {
    if (shown) host.dataset["agentHeader"] = "on";
    else delete host.dataset["agentHeader"];
    try {
      options.onHeader?.(shown);
    } catch {
      // Only a layout hint.
    }
  }

  function stopDetecting(): void {
    for (const cancel of cancelDetect) cancel();
    cancelDetect = [];
  }

  // The agent was shown and a reply says "none" (or main failed): while the
  // command still runs that may be a blip, so ask once more before leaving
  // Chat. The draft in the composer is never touched either way.
  let lostOnce = false;
  let cancelReAsk: (() => void) | undefined;
  function agentMissing(): void {
    if (agent === undefined) return;
    if (!lostOnce && options.isRunning?.() === true) {
      lostOnce = true;
      cancelReAsk?.();
      cancelReAsk = schedule(() => {
        cancelReAsk = undefined;
        if (!disposed) void load();
      }, RE_ASK_MS);
      return;
    }
    dropAgent();
  }

  function dropAgent(): void {
    lostOnce = false;
    cancelReAsk?.();
    cancelReAsk = undefined;
    cancelTick?.();
    cancelTick = undefined;
    cancelWatch?.();
    cancelWatch = undefined;
    if (agent === undefined) return;
    // Nothing to write into: a dictation in progress ends with the agent.
    composer.cancelDictation();
    const hadFocus = host.contains(document.activeElement);
    agent = undefined;
    items = [];
    older = undefined;
    bar.hidden = true;
    progress.clear();
    lastTodos = undefined;
    lastTodosSession = undefined;
    setAgentProgress(paneKey, undefined);
    syncTermSide();
    markHeader(false);
    drawer.close();
    feed.setItems([], { now: now(), older: "none" });
    showNote(undefined);
    if (mode === "chat") {
      options.setChatView(false, undefined);
      mode = "term";
      panel.hidden = true;
      termSide.append(side.aside);
      if (hadFocus) options.focusTerm();
    }
    shell.setSelected("term");
    // A command still running may start (or show) an agent again.
    if (options.isRunning?.() === true) {
      stopDetecting();
      cancelDetect = [schedule(keepLooking, KEEP_LOOKING_MS)];
    }
  }

  // A pane that shows an agent still asks now and then: a push or a command end
  // lost on the way (a pane rebuilt after a pop-out) must not leave a chat for
  // an agent that has gone.
  let cancelWatch: (() => void) | undefined;
  function watchAgent(): void {
    cancelWatch?.();
    cancelWatch = undefined;
    if (disposed || agent === undefined) return;
    cancelWatch = schedule(() => {
      cancelWatch = undefined;
      if (disposed || agent === undefined) return;
      if (isShown() && document.visibilityState === "visible") void load();
      watchAgent();
    }, WATCH_MS);
  }

  function apply(view: AgentChatView): void {
    if (view.kind !== "agent") {
      agentMissing();
      return;
    }
    lostOnce = false;
    cancelReAsk?.();
    cancelReAsk = undefined;
    const first = agent === undefined;
    const sameSession = agent?.sessionId === view.sessionId;
    if (view.readFailed === true && sameSession) {
      // A read that failed keeps what is shown and says so.
      agent = { ...view, page: { items: [] } };
    } else {
      if (!sameSession) {
        items = [];
        older = undefined;
      }
      const hadOlderLoaded = items.length > view.page.items.length;
      items = mergeLive(items, view.page.items, view.reset === true || !sameSession);
      if (!hadOlderLoaded || view.reset === true || !sameSession) older = view.page.older;
      agent = view;
    }
    stopDetecting();
    watchAgent();
    bar.hidden = false;
    markHeader(true);
    if (first && remembered() === "chat") setMode("chat", false);
    else if (mode === "chat")
      render(view.readFailed === true && sameSession ? (agent as AgentOf) : view);
    else layout(view.readFailed === true && sameSession ? (agent as AgentOf) : view);
    if (view.readFailed !== true && readFailedNote) {
      readFailedNote = false;
      showNote(undefined);
    }
  }

  async function load(): Promise<void> {
    if (disposed) return;
    if (loading) {
      loadAgain = true;
      return;
    }
    loading = true;
    try {
      const view = await api.terminalAgentChat(paneKey);
      if (!disposed) apply(view);
    } catch {
      // The view stays as it was; the next ask tries again. An agent already
      // shown counts the failure like a "none".
      if (!disposed) agentMissing();
    } finally {
      loading = false;
      if (loadAgain && !disposed) {
        loadAgain = false;
        void load();
      }
    }
  }

  /** One older page; true when it brought items. */
  async function loadOlder(): Promise<boolean> {
    const cursor = older;
    if (cursor === undefined || loadingOlder || disposed || agent === undefined) return false;
    loadingOlder = true;
    if (mode === "chat") renderFeed(agent);
    let got = false;
    try {
      const view = await api.terminalAgentChat(paneKey, { before: cursor });
      if (!disposed && view.kind === "agent" && view.sessionId === agent?.sessionId) {
        if (view.reset === true) {
          items = [...view.page.items];
        } else {
          const before = items.length;
          items = prependOlder(items, view.page.items);
          got = items.length > before;
          prependNext = got;
        }
        older = view.page.older;
      } else older = undefined;
    } catch {
      // Try again on the next scroll.
    } finally {
      loadingOlder = false;
      if (!disposed && agent !== undefined && mode === "chat") renderFeed(agent);
    }
    return got || older !== undefined;
  }

  // ---- answering --------------------------------------------------------
  async function answer(index: number, label: string): Promise<void> {
    if (answering) return;
    answering = true;
    showNote(undefined);
    if (agent !== undefined) question.update(agent, answering);
    try {
      const result: AgentAnswerResult = await api.terminalAgentAnswer(paneKey, index, label);
      if (!result.ok) {
        showNote(t(result.reason === "changed" ? "agentChatAnswerChanged" : "agentChatAnswerGone"));
      }
    } catch {
      showNote(t("agentChatAnswerGone"));
    }
    answering = false;
    if (agent !== undefined) question.update(agent, answering);
    if (!disposed) void load();
  }

  // A reload while a command was running: nothing told this pane a command
  // started, so look once the pane has had a moment to replay its screen.
  const cancelReload = schedule(() => {
    if (!disposed && options.isRunning?.() === true) commandStarted();
  }, RELOAD_CHECK_MS);

  function commandStarted(): void {
    if (disposed) return;
    stopDetecting();
    cancelDetect = DETECT_AT_MS.map((ms) =>
      schedule(() => {
        if (!disposed) void load();
      }, ms),
    );
    const last = DETECT_AT_MS[DETECT_AT_MS.length - 1] ?? 0;
    cancelDetect.push(schedule(keepLooking, last + KEEP_LOOKING_MS));
  }

  // After the first looks found nothing: every 10s while a command runs, the
  // pane shows and the document is visible. Ends on an agent (stopDetecting),
  // a finished command, or dispose.
  function keepLooking(): void {
    if (disposed || agent !== undefined || options.isRunning?.() !== true) return;
    if (isShown() && document.visibilityState === "visible") void load();
    cancelDetect = [schedule(keepLooking, KEEP_LOOKING_MS)];
  }

  // Coming back to the window asks again where an agent may have started
  // unseen (a late-found one, or the polling paused while hidden): once per
  // event, only for a pane that still runs something.
  const onWindowBack = (): void => {
    if (disposed || agent !== undefined || options.isRunning?.() !== true) return;
    if (isShown() && document.visibilityState === "visible") void load();
  };
  window.addEventListener("focus", onWindowBack);
  document.addEventListener("visibilitychange", onWindowBack);

  // The pane's width decides the side panel; watch it where the browser can.
  let sizeObserver: ResizeObserver | undefined;
  if (typeof ResizeObserver !== "undefined") {
    sizeObserver = new ResizeObserver(() => {
      if (disposed || agent === undefined) return;
      if (mode === "chat") {
        layout(agent);
        drawer.place();
        return;
      }
      // In Term only crossing the narrow width changes the layout; the pane's
      // own observer refits the terminal to whatever room it has.
      const paneWide = paneWidth();
      const narrow = paneWide > 0 && paneWide < NARROW_PX;
      if (String(narrow) !== panel.dataset["narrow"]) layout(agent);
    });
    sizeObserver.observe(host);
  }

  return {
    commandStarted,
    commandEnded() {
      if (!disposed && agent !== undefined) void load();
    },
    focused() {
      if (!disposed && isShown()) void load();
    },
    refresh() {
      // Only a pane known to run an agent: a push for any other is not ours
      // to scan for.
      if (!disposed && agent !== undefined && isShown()) void load();
    },
    dispose() {
      disposed = true;
      window.removeEventListener("focus", onWindowBack);
      document.removeEventListener("visibilitychange", onWindowBack);
      cancelReload();
      cancelReAsk?.();
      cancelTick?.();
      cancelWatch?.();
      stopDetecting();
      sizeObserver?.disconnect();
      width.dispose();
      feed.dispose();
      composer.dispose();
      drawer.close();
      stopProgressSource();
      setAgentProgress(paneKey, undefined);
      bar.remove();
      progress.element.remove();
      panel.remove();
      termSide.remove();
      delete host.dataset["agentHeader"];
      delete host.dataset["termSide"];
      host.style.removeProperty("--ac-term-top");
    },
  };
}

export { forgetAgentDraft } from "./agent-chat/composer.js";
export type { AgentSendResult, AgentChatView };
