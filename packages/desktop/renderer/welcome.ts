import type { PrerequisiteId, PrerequisiteStatus } from "@jarvis/platform";
import type { CollabStatus } from "../src/core/collab-service.js";
import type { RendererApi } from "../src/ipc.js";
import { MESSAGES, PRIMARY_LANGUAGE, type WelcomeKey } from "../src/messages.js";
import type { ProjectScan } from "../src/projects-scan.js";
import { hostPlatform, registeredVoiceHotkeys } from "./keys.js";
import { latestRemoteStatus, onRemoteStatusChange } from "./remote-status.js";
import { addProjectsFromWelcome, enableRemoteFromWelcome } from "./settings.js";
import { isRequired, openSetupIfNeeded } from "./setup.js";
import { encodeQr, qrToCanvas } from "./vendor/qr.js";
import { createField, type Field } from "./welcome-field.js";
import { installSummary, startInstaller } from "./welcome-installer.js";
import {
  AGENTS,
  agentRowState,
  bootScreen,
  doneChips,
  emphasisRuns,
  fieldLayout,
  foundHeader,
  hotkeyCaps,
  initialToolSelection,
  isSkippable,
  isSplit,
  micLevel,
  motionPlan,
  nextStep,
  OWNER_PASSWORD_MIN,
  pairingHostIsLoopback,
  preselectProjects,
  previousStep,
  primaryLabel,
  projectRows,
  relativeAge,
  SHOW_WELCOME_EVENT,
  STEP_IDS,
  STEP_SHAPES,
  samePath,
  folderName,
  speechState,
  TOOLS,
  toolInstallIds,
  toolState,
  voiceEngineFailed,
  voiceInstallIds,
  WELCOME_DONE_KEY,
  type InstallQueue,
  type InstallState,
  type MotionPlan,
  type ProjectRow,
  type QueueSnapshot,
  type RegisteredAgent,
  type StepId,
  type ToolId,
  type VoiceChoice,
} from "./welcome-model.js";

// The first-run welcome wizard, ported from the approved prototype
// (design/collab/beta2/welcome-wizard.html). Every step reads and writes real
// state: agents come from the prerequisites bridge, projects from a scan of the
// home folder, tools and voices from the shared install queue, People from the
// collab sign-in, Phone from the remote bridge. welcome-model.ts decides; this
// module draws and talks to the bridge.
//
// Like setup.ts, it is a no-op in a document that does not carry its markup, so
// the dozens of unrelated tests that boot app.ts need no wizard in theirs.

const T = (
  key: WelcomeKey,
  values?: { n?: number; m?: number; name?: string; key?: string; stop?: string },
): string => MESSAGES.welcomeText(key, PRIMARY_LANGUAGE, values);

export type WelcomeBridge = Pick<
  RendererApi,
  | "platform"
  | "checkPrerequisites"
  | "installPrerequisite"
  | "onInstallOutput"
  | "scanProjects"
  | "pickFiles"
  | "pathForFile"
  | "getSettings"
  | "listVoices"
  | "previewVoice"
  | "chatArmClip"
  | "collabStatus"
  | "collabSignIn"
  | "collabCancelSignIn"
  | "onCollab"
  | "plansOpenLink"
  | "openRemotePairing"
  | "cancelRemotePairing"
  | "remoteStatus"
  | "ownerStatus"
  | "setOwnerPassword"
>;

// ----------------------------------------------------------- DOM helpers

const byId = (id: string): HTMLElement | null => document.getElementById(id);
const need = (id: string): HTMLElement => {
  const found = byId(id);
  if (found === null) throw new Error(`Missing element #${id}`);
  return found;
};

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  if (className !== undefined) element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

const SVG = "http://www.w3.org/2000/svg";
/** An icon from path data written in this file — never from data. */
function icon(...paths: string[]): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("class", "i");
  svg.setAttribute("viewBox", "0 0 24 24");
  for (const d of paths) {
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

const ICONS = {
  check: "m5 12 5 5 9-10",
  claude: "M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6 5.6 18.4",
  codex: "m8 9-3 3 3 3M16 9l3 3-3 3M13 6l-2 12",
  editor: "m8 9-3 3 3 3M16 9l3 3-3 3",
  database:
    "M5 6c0 1.7 3.1 3 7 3s7-1.3 7-3-3.1-3-7-3-7 1.3-7 3zM5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6M5 12c0 1.7 3.1 3 7 3s7-1.3 7-3",
  docker:
    "M3 12a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2zM7 10V7h4v3M11 10V5h4v5",
  kubernetes: "M12 2 4 6.5v11L12 22l8-4.5v-11zM15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  play: "M8 5v14l11-7z",
  github:
    "M12 2a10 10 0 0 0-3.2 19.5c.5.1.7-.2.7-.5v-1.7c-2.8.6-3.4-1.3-3.4-1.3-.4-1.2-1.1-1.5-1.1-1.5-.9-.6.1-.6.1-.6 1 .1 1.5 1 1.5 1 .9 1.5 2.3 1.1 2.9.8.1-.6.3-1.1.6-1.3-2.2-.3-4.6-1.1-4.6-5 0-1.1.4-2 1-2.7-.1-.3-.4-1.3.1-2.7 0 0 .8-.3 2.8 1a9.6 9.6 0 0 1 5 0c1.9-1.3 2.8-1 2.8-1 .5 1.4.2 2.4.1 2.7.6.7 1 1.6 1 2.7 0 3.9-2.4 4.7-4.6 5 .4.3.7.9.7 1.8v2.7c0 .3.2.6.7.5A10 10 0 0 0 12 2z",
  folder: "M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
};

const TOOL_ICON: Record<ToolId, string> = {
  editor: ICONS.editor,
  database: ICONS.database,
  docker: ICONS.docker,
  kubernetes: ICONS.kubernetes,
};

const tick = (): HTMLElement => {
  const span = h("span", "wz-tick");
  span.append(icon(ICONS.check));
  return span;
};

/** A row that is a checkbox: reachable by Tab, announced as one, and toggled
 *  by Space as well as by a click. Enter is left alone, it means Next. */
function makeCheckbox(
  element: HTMLElement,
  key: string,
  checked: boolean,
  toggle: () => void,
): void {
  element.tabIndex = 0;
  element.setAttribute("role", "checkbox");
  element.setAttribute("aria-checked", checked ? "true" : "false");
  element.dataset["fk"] = key;
  element.addEventListener("click", toggle);
  element.addEventListener("keydown", (event) => {
    if (event.target !== element || event.key !== " ") return;
    event.preventDefault();
    toggle();
  });
}

/** Replaces a panel's rows and puts keyboard focus back on the row that had it,
 *  so toggling with Space does not drop the user out of the list. */
function rebuild(panel: HTMLElement, children: readonly Node[]): void {
  const active = document.activeElement;
  const key =
    active instanceof HTMLElement && panel.contains(active) ? active.dataset["fk"] : undefined;
  panel.replaceChildren(...children);
  if (key === undefined) return;
  for (const candidate of panel.querySelectorAll<HTMLElement>("[data-fk]")) {
    if (candidate.dataset["fk"] === key) candidate.focus();
  }
}

// ------------------------------------------------------------- the state

type Wizard = {
  bridge: WelcomeBridge;
  queue: InstallQueue;
  step: StepId;
  motion: MotionPlan;
  field: Field | undefined;
  statuses: PrerequisiteStatus[];
  statusesLoaded: boolean;
  registered: RegisteredAgent[];
  configuredPaths: string[];
  voice: VoiceChoice;
  voiceVisited: boolean;
  scan: ProjectScan | undefined;
  rows: ProjectRow[];
  picked: Set<string>;
  projectsAdded: number;
  projectError: string | undefined;
  tools: Set<ToolId>;
  toolsTouched: boolean;
  collab: CollabStatus | undefined;
  collabError: boolean;
  codeCopied: boolean;
  phone: {
    enabled: boolean;
    busy: boolean;
    error: string | undefined;
    hasPassword: boolean | undefined;
    openedByUs: boolean;
  };
  voices: { en: string | undefined; ar: string | undefined } | undefined;
  mic: { stop: () => void } | undefined;
  micMessage: "idle" | "listening" | "works" | "denied";
  finished: number;
  queueSig: string;
  micPending: boolean;
  visibilityHandler: (() => void) | undefined;
  timers: ReturnType<typeof setTimeout>[];
  stopRemote: (() => void) | undefined;
  keyHandler: ((event: KeyboardEvent) => void) | undefined;
  resizeHandler: (() => void) | undefined;
  unsubscribeQueue: (() => void) | undefined;
  closing: boolean;
};

let wiz: Wizard | undefined;
let wired = false;
let activeBridge: WelcomeBridge | undefined;
let collabSeen: CollabStatus | undefined;

export function present(): boolean {
  return byId("welcome-overlay") !== null;
}

export function isOpen(): boolean {
  const overlay = byId("welcome-overlay");
  return overlay !== null && !overlay.hidden;
}

// ----------------------------------------------------------- persistence

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

export function welcomeCompleted(): boolean {
  return storage()?.getItem(WELCOME_DONE_KEY) === "1";
}

function markCompleted(): void {
  try {
    storage()?.setItem(WELCOME_DONE_KEY, "1");
  } catch {
    // A full or blocked store means the wizard may show once more. Not an error worth surfacing.
  }
}

// ------------------------------------------------------------ boot & wiring

/** Wires the overlay's own controls once. Called from app.ts at boot. */
export function initWelcome(bridge: WelcomeBridge): void {
  if (!present() || wired) return;
  wired = true;
  activeBridge = bridge;
  startInstaller(bridge);
  need("wz-close").addEventListener("click", () => closeWelcome());
  need("wz-next").addEventListener("click", () => void advance());
  need("wz-back").addEventListener("click", () => goBack());
  need("wz-skip").addEventListener("click", () => skip());
  need("wz-micbtn").addEventListener("click", () => void tryMic());
  need("wz-drop").addEventListener("click", () => void chooseFolder());
  wireDrop(need("wz-drop"));
  // Settings' "Show welcome again".
  window.addEventListener(SHOW_WELCOME_EVENT, () => {
    if (activeBridge !== undefined) void openWelcome(activeBridge);
  });
  // Main registered a different voice hotkey pair (or none): say so here too.
  window.addEventListener("jarvis:voice-hotkeys", () => {
    if (wiz === undefined) return;
    setVoiceLead();
    renderMicMessage();
  });
  // The collab status can change at any time; remember it, repaint if it is on screen.
  bridge.onCollab?.((update) => {
    if (!("state" in update)) return;
    collabSeen = update;
    if (wiz !== undefined) {
      wiz.collab = update;
      if (wiz.step === "people") renderPeople();
      if (wiz.step === "done") renderChips();
    }
  });
}

/** What a launch opens. The wizard on a first run it has not been through; the
 *  old prerequisites screen when something required is missing on a later
 *  launch; otherwise nothing. */
export async function openWelcomeOrSetup(
  bridge: WelcomeBridge,
  firstRun: boolean,
): Promise<"welcome" | "setup" | "none"> {
  if (!present()) {
    return (await openSetupIfNeeded(bridge, firstRun)) ? "setup" : "none";
  }
  // A first run opens straight to the wizard: waiting for the prerequisites
  // check first would show the bare app for as long as detection takes.
  if (firstRun && !welcomeCompleted()) {
    await openWelcome(bridge);
    return "welcome";
  }
  let statuses: PrerequisiteStatus[] = [];
  try {
    statuses = await bridge.checkPrerequisites();
  } catch {
    statuses = [];
  }
  const decision = bootScreen({
    firstRun,
    completed: welcomeCompleted(),
    missingRequired: statuses.some((status) => isRequired(status.id) && !status.installed),
  });
  if (decision === "welcome") {
    await openWelcome(bridge);
    return "welcome";
  }
  if (decision === "setup") {
    // Not a first run for this window: the old screen's own rule applies.
    return (await openSetupIfNeeded(bridge, false)) ? "setup" : "none";
  }
  return "none";
}

function prefersReducedMotion(): boolean {
  try {
    return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  } catch {
    return false;
  }
}

/** Opens the wizard from its first step. */
export async function openWelcome(bridge: WelcomeBridge): Promise<void> {
  if (!present()) return;
  if (isOpen()) return;
  activeBridge = bridge;
  const overlay = need("welcome-overlay");
  const queue = startInstaller(bridge);
  const motion = motionPlan(prefersReducedMotion());

  const state: Wizard = {
    bridge,
    queue,
    step: "welcome",
    motion,
    field: undefined,
    statuses: [],
    statusesLoaded: false,
    registered: [],
    configuredPaths: [],
    // A replay from Settings starts with no voice picked: only a first run
    // assumes the user wants both.
    voice: welcomeCompleted() ? { en: false, ar: false } : { en: true, ar: true },
    voiceVisited: false,
    scan: undefined,
    rows: [],
    picked: new Set(),
    projectsAdded: 0,
    projectError: undefined,
    tools: new Set(),
    toolsTouched: false,
    collab: collabSeen,
    collabError: false,
    codeCopied: false,
    phone: {
      enabled: false,
      busy: false,
      error: undefined,
      hasPassword: undefined,
      openedByUs: false,
    },
    voices: undefined,
    mic: undefined,
    micMessage: "idle",
    finished: 0,
    queueSig: "",
    micPending: false,
    visibilityHandler: undefined,
    timers: [],
    stopRemote: undefined,
    keyHandler: undefined,
    resizeHandler: undefined,
    unsubscribeQueue: undefined,
    closing: false,
  };
  wiz = state;

  overlay.classList.remove("wz-finale", "wz-reveal", "wz-leaving");
  paintStaticText();
  buildSegments();
  overlay.hidden = false;

  const canvas = need("wz-field") as HTMLCanvasElement;
  state.field = createField(canvas, { animate: motion.particlesAnimate });
  state.field.start();

  state.keyHandler = (event) => onKey(event);
  document.addEventListener("keydown", state.keyHandler);
  state.resizeHandler = () => {
    const current = wiz;
    if (current === undefined) return;
    const layout = layoutFor(current.step);
    current.field?.resize({ cxFraction: layout.cxFraction, cy: layout.cy, scale: layout.scale });
    positionSteps();
  };
  window.addEventListener("resize", state.resizeHandler);
  state.unsubscribeQueue = queue.subscribe((snapshot) => onQueue(snapshot));
  // A hidden window (minimised, or behind the browser during GitHub approval)
  // keeps animating because the main window does not throttle: stop the loop.
  state.visibilityHandler = () => {
    if (wiz !== state || state.closing) return;
    if (document.hidden) state.field?.stop();
    else state.field?.start();
  };
  document.addEventListener("visibilitychange", state.visibilityHandler);
  setBackgroundInert(true);

  // Real data for the steps that need it before they are shown.
  void refreshStatuses().then(() => renderCurrent());
  void bridge
    .getSettings()
    .then((config) => {
      if (wiz !== state) return;
      state.registered = Object.values(config.registry.agents).map((agent) => ({
        command: agent.command,
        ...(agent.vendor === undefined ? {} : { vendor: agent.vendor }),
      }));
      state.configuredPaths = Object.values(config.projects);
      renderCurrent();
    })
    .catch(() => undefined);

  show("welcome", true);
  onQueue(queue.snapshot());
  // So Enter means "Get started" even when focus was on the Settings button that opened this.
  (need("wz-next") as HTMLButtonElement).focus();
}

/** Closes the overlay and stops everything that ran for it — the particle loop
 *  above all, which must cost nothing while the wizard is not on screen. The
 *  install queue is not the overlay's, and keeps going. */
export function closeWelcome(): void {
  const state = wiz;
  const overlay = byId("welcome-overlay");
  if (overlay === null) return;
  // Closing by any route counts as having seen it: it never reappears by itself.
  markCompleted();
  if (state !== undefined) {
    state.closing = true;
    for (const timer of state.timers) clearTimeout(timer);
    state.field?.stop();
    state.mic?.stop();
    state.unsubscribeQueue?.();
    state.stopRemote?.();
    if (state.keyHandler !== undefined) document.removeEventListener("keydown", state.keyHandler);
    if (state.visibilityHandler !== undefined)
      document.removeEventListener("visibilitychange", state.visibilityHandler);
    if (state.resizeHandler !== undefined)
      window.removeEventListener("resize", state.resizeHandler);
    cancelOwnPairing(state);
  }
  wiz = undefined;
  overlay.hidden = true;
  overlay.classList.remove("wz-finale", "wz-reveal", "wz-leaving");
  setBackgroundInert(false);
  if (state !== undefined) handOffIfRequiredMissing(state.bridge, state.queue);
}

/** A first run that ends with no agent must not end in an app that cannot
 *  start a session: if the one required tool is still missing, and not being
 *  installed, the older prerequisites screen takes over. */
function handOffIfRequiredMissing(bridge: WelcomeBridge, queue: InstallQueue): void {
  void (async () => {
    try {
      const statuses = await bridge.checkPrerequisites();
      const missing = statuses.filter((status) => isRequired(status.id) && !status.installed);
      const stranded = missing.some((status) => {
        const queued = queue.stateOf(status.id);
        return queued !== "queued" && queued !== "running";
      });
      if (stranded) {
        await openSetupIfNeeded(bridge, false);
        return;
      }
      // Still installing: if it fails after the wizard is gone, hand over then.
      const waiting = missing.filter((status) => {
        const queued = queue.stateOf(status.id);
        return queued === "queued" || queued === "running";
      });
      if (waiting.length === 0) return;
      const unsubscribe = queue.subscribe((snapshot) => {
        const states = waiting.map(
          (status) => snapshot.items.find((item) => item.id === status.id)?.state,
        );
        if (states.some((state) => state === "failed")) {
          unsubscribe();
          void openSetupIfNeeded(bridge, false).catch(() => undefined);
        } else if (states.every((state) => state === "done")) {
          unsubscribe();
        }
      });
    } catch {
      // A check that cannot run leaves the launch as it is.
    }
  })();
}

let inerted: Element[] = [];

/** While the wizard is open the app underneath is out of the tab order and
 *  out of reach of Enter: `aria-modal` alone does not do that. */
function setBackgroundInert(on: boolean): void {
  for (const element of inerted) element.removeAttribute("inert");
  inerted = [];
  if (!on) return;
  const overlay = byId("welcome-overlay");
  if (overlay === null) return;
  const keep = new Set<Element>([overlay]);
  // A call must stay answerable: the incoming-call toast lives in #call-root.
  for (const id of ["remote-confirm", "call-root"]) {
    const live = byId(id);
    if (live !== null) keep.add(live);
  }
  // Every sibling along the way up to <body>, so the overlay itself stays live.
  for (let node: Element | null = overlay; node !== null && node !== document.body; ) {
    const parent: Element | null = node.parentElement;
    if (parent === null) break;
    for (const sibling of [...parent.children]) {
      if (sibling === node || keep.has(sibling) || /^(SCRIPT|STYLE)$/.test(sibling.tagName))
        continue;
      sibling.setAttribute("inert", "");
      inerted.push(sibling);
    }
    node = parent;
  }
}

// ------------------------------------------------------------- text & shell

function paintStaticText(): void {
  need("wz-close").textContent = T("close");
  need("wz-back").textContent = T("back");
  need("wz-skip").textContent = T("skip");
  need("welcome-overlay").setAttribute("aria-label", T("dialogLabel"));
  for (const element of document.querySelectorAll<HTMLElement>("#welcome-overlay [data-t]")) {
    element.textContent = T(element.dataset["t"] as WelcomeKey);
  }
  for (const element of document.querySelectorAll<HTMLElement>("#welcome-overlay [data-h]")) {
    setHeading(element, T(element.dataset["h"] as WelcomeKey));
  }
  setVoiceLead();
  need("wz-drop-text").textContent = T("projectsDrop");
}

function setHeading(element: HTMLElement, text: string, split = false): void {
  element.replaceChildren();
  for (const run of emphasisRuns(text)) {
    const parent = run.em ? h("span", "wz-grad") : element;
    if (split) {
      // A space is a no-break space: an inline-block holding only a
      // collapsible space has no width, and "Hello, I'm Jarvis." would
      // read "Hello,I'mJarvis.".
      for (const char of [...run.text]) {
        parent.append(h("span", "wz-ch", char === " " ? "\u00A0" : char));
      }
    } else {
      parent.append(document.createTextNode(run.text));
    }
    if (run.em) element.append(parent);
  }
}

/** The key caps for the hotkeys main really registered; undefined when none are. */
function voiceCaps(): { start: string; stop: string } | undefined {
  return hotkeyCaps(registeredVoiceHotkeys(), hostPlatform());
}

function setVoiceLead(): void {
  const lead = need("wz-voice-lead");
  const caps = voiceCaps();
  if (caps === undefined) {
    lead.textContent = T("voiceLeadNoKey");
    return;
  }
  const nodes: Node[] = [];
  for (const part of T("voiceLead").split(/(\{key\}|\{stop\})/)) {
    if (part === "{key}") nodes.push(h("span", "wz-kbd", caps.start));
    else if (part === "{stop}") nodes.push(h("span", "wz-kbd", caps.stop));
    else if (part !== "") nodes.push(document.createTextNode(part));
  }
  lead.replaceChildren(...nodes);
}

function buildSegments(): void {
  const seg = need("wz-seg");
  seg.replaceChildren(...STEP_IDS.map(() => h("i")));
}

function stageSize(): { width: number; height: number } {
  // Measured inside the panel, not the window: the panel is the prototype's
  // 1120x740 on any screen big enough, so every position matches it.
  const panel = need("wz-window");
  return {
    width: panel.clientWidth || 1120,
    height: panel.clientHeight || 740,
  };
}

function layoutFor(step: StepId): ReturnType<typeof fieldLayout> {
  const { width, height } = stageSize();
  return fieldLayout(step, width, height);
}

/** Centred steps start under the shape; the model says where. */
function positionSteps(): void {
  for (const section of document.querySelectorAll<HTMLElement>("#wz-stage .wz-step")) {
    const id = section.dataset["step"] as StepId;
    if (isSplit(id)) continue;
    section.style.setProperty("--wz-top", `${Math.round(layoutFor(id).contentTop - 40)}px`);
  }
}

function sectionFor(step: StepId): HTMLElement {
  return need("wz-stage").querySelector<HTMLElement>(`[data-step="${step}"]`) as HTMLElement;
}

function show(step: StepId, first = false): void {
  const state = wiz;
  if (state === undefined) return;
  const previous = state.step;
  if (!first && previous !== step) {
    const out = sectionFor(previous);
    out.classList.remove("on");
    out.classList.add("out");
    state.timers.push(setTimeout(() => out.classList.remove("out"), 500));
    leaveStep(previous);
  }
  state.step = step;
  positionSteps();
  const section = sectionFor(step);
  section.classList.add("on");

  const layout = layoutFor(step);
  const overlay = need("welcome-overlay");
  overlay.style.setProperty("--wz-cx", `${layout.cxFraction * 100}%`);
  overlay.style.setProperty("--wz-cy", `${layout.cy}px`);
  state.field?.setShape(STEP_SHAPES[step], {
    cxFraction: layout.cxFraction,
    cy: layout.cy,
    scale: layout.scale,
  });

  STEP_IDS.forEach((_id, index) => {
    const bar = need("wz-seg").children[index] as HTMLElement | undefined;
    if (bar === undefined) return;
    const at = STEP_IDS.indexOf(step);
    bar.className = index < at ? "done" : index === at ? "cur" : "";
  });
  need("wz-back").classList.toggle("wz-invisible", step === "welcome");
  need("wz-skip").classList.toggle("wz-invisible", !isSkippable(step));
  renderPrimary();
  enterStep(step);
  // Enter always means Next, whichever button brought us here.
  if (!first) (need("wz-next") as HTMLButtonElement).focus();
}

function renderPrimary(): void {
  const state = wiz;
  if (state === undefined) return;
  const label = primaryLabel(state.step, {
    projects: selectedNewProjects().length,
    tools: toolInstallIds(state.tools, state.statuses).length,
  });
  const text =
    label.kind === "getStarted"
      ? T("getStarted")
      : label.kind === "continue"
        ? T("continue")
        : label.kind === "openJarvis"
          ? T("openJarvis")
          : label.kind === "addProjects"
            ? label.count === 1
              ? T("addOneProject")
              : T("addProjects", { n: label.count })
            : label.count === 1
              ? T("installOneTool")
              : T("installTools", { n: label.count });
  need("wz-next-text").textContent = `${text} `;
}

function renderCurrent(): void {
  const state = wiz;
  if (state === undefined) return;
  if (state.step === "agents") renderAgents();
  if (state.step === "voice") renderVoices();
  if (state.step === "projects") renderProjects();
  if (state.step === "tools") renderTools();
  if (state.step === "done") renderChips();
  renderPrimary();
}

async function refreshStatuses(): Promise<void> {
  const state = wiz;
  if (state === undefined) return;
  try {
    const statuses = await state.bridge.checkPrerequisites();
    if (wiz === state) {
      state.statuses = statuses;
      state.statusesLoaded = true;
      if (!state.toolsTouched) state.tools = initialToolSelection(statuses);
    }
  } catch {
    // The steps draw what they have; an unreadable check is "nothing installed", not a crash.
  }
}

// ------------------------------------------------------------- navigation

function selectedNewProjects(): ProjectRow[] {
  const state = wiz;
  if (state === undefined) return [];
  return state.rows.filter((row) => !row.added && state.picked.has(row.path));
}

async function advance(): Promise<void> {
  const state = wiz;
  if (state === undefined || state.closing) return;
  const button = need("wz-next") as HTMLButtonElement;
  if (button.disabled) return;

  if (state.step === "projects") {
    const picks = selectedNewProjects();
    if (picks.length > 0) {
      button.disabled = true;
      const result = await addProjectsFromWelcome(
        picks.map((row) => ({ name: row.name, path: row.path })),
      );
      button.disabled = false;
      if (wiz !== state) return;
      if (!result.ok) {
        state.projectError = T("projectsAddFailed", { name: result.detail });
        renderProjects();
        return;
      }
      state.projectError = undefined;
      state.projectsAdded += result.added.length;
      for (const row of picks) {
        row.added = true;
        state.configuredPaths.push(row.path);
      }
      state.picked.clear();
    }
  }
  if (state.step === "tools") {
    state.queue.enqueue(toolInstallIds(state.tools, state.statuses));
  }
  if (state.step === "done") {
    finish();
    return;
  }
  const next = nextStep(state.step);
  if (next !== undefined) show(next);
}

function goBack(): void {
  const state = wiz;
  if (state === undefined || state.closing) return;
  const previous = previousStep(state.step);
  if (previous !== undefined) show(previous);
}

function skip(): void {
  const state = wiz;
  if (state === undefined || state.closing || !isSkippable(state.step)) return;
  const next = nextStep(state.step);
  if (next !== undefined) show(next);
}

function onKey(event: KeyboardEvent): void {
  const state = wiz;
  if (state === undefined || state.closing) return;
  // A pairing approval is on screen: its own keys (Esc denies) are not ours.
  const confirm = byId("remote-confirm");
  if (confirm !== null && !confirm.hidden) return;
  const target = event.target;
  const typing =
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    (target instanceof HTMLElement && target.isContentEditable);
  const onButton = target instanceof HTMLButtonElement;
  if (event.key === "Enter") {
    // Enter on a focused button activates that button; ours would fire twice.
    if (typing || onButton) return;
    event.preventDefault();
    void advance();
  } else if (event.key === "ArrowLeft") {
    if (typing) return;
    goBack();
  } else if (event.key === "Escape") {
    if (typing) return;
    // Back, as in the prototype; the first step has nowhere to go back to, and
    // closing is the explicit "Skip setup" button, not a stray keypress.
    event.preventDefault();
    goBack();
  }
}

// --------------------------------------------------------- step enter/leave

function enterStep(step: StepId): void {
  const state = wiz;
  if (state === undefined) return;
  if (step === "welcome") typeHello();
  if (step === "agents") {
    void refreshStatuses().then(() => {
      if (wiz !== state) return;
      // Nothing can start a session without Claude Code: begin installing it
      // now rather than waiting to be asked, once.
      const agent = state.statuses.find((status) => status.id === "agent");
      if (
        agent !== undefined &&
        !agent.installed &&
        agent.installable &&
        state.queue.stateOf("agent") === undefined
      ) {
        state.queue.enqueue(["agent"]);
      }
      renderCurrent();
    });
    renderAgents();
  }
  if (step === "voice") {
    state.voiceVisited = true;
    // Downloads start on entry, so the samples can become playable while the
    // user is still here. Only what is missing is queued, so reopening the
    // wizard from Settings starts nothing that is already installed.
    void refreshStatuses().then(() => {
      if (wiz !== state) return;
      state.queue.enqueue(voiceInstallIds(state.voice, state.statuses));
      renderCurrent();
    });
    renderVoices();
    renderMicMessage();
    // Look again on every entry: a voice may have finished since the last visit.
    state.voices = undefined;
    void loadVoices();
  }
  if (step === "projects") void loadProjects();
  if (step === "tools") {
    void refreshStatuses().then(() => renderCurrent());
    renderTools();
  }
  if (step === "people") void loadPeople();
  if (step === "phone") void loadPhone();
  if (step === "done") {
    void refreshStatuses().then(() => renderCurrent());
    renderChips();
  }
}

function leaveStep(step: StepId): void {
  const state = wiz;
  if (state === undefined) return;
  if (step === "voice") {
    state.mic?.stop();
    state.mic = undefined;
  }
  if (step === "phone") {
    state.stopRemote?.();
    state.stopRemote = undefined;
    cancelOwnPairing(state);
  }
}

function typeHello(): void {
  const state = wiz;
  const hello = need("wz-hello");
  setHeading(hello, T("welcomeHello"), true);
  const chars = [...hello.querySelectorAll<HTMLElement>(".wz-ch")];
  if (state === undefined || !state.motion.typeGreeting) {
    for (const char of chars) char.classList.add("in");
    return;
  }
  chars.forEach((char, index) => {
    state.timers.push(setTimeout(() => char.classList.add("in"), 500 + index * 45));
  });
}

// ---------------------------------------------------------- footer progress

function onQueue(snapshot: QueueSnapshot): void {
  const state = wiz;
  if (state === undefined) return;
  const summary = installSummary(snapshot);
  const bg = need("wz-bg");
  const fill = need("wz-barfill");
  const bar = fill.parentElement as HTMLElement;
  bg.classList.toggle("wz-bg--on", snapshot.items.length > 0);
  bg.classList.toggle("wz-bg--bad", summary.state === "failed");
  need("wz-bgtext").textContent = summary.text;
  bg.title = summary.detail === undefined ? "" : `${summary.text}: ${summary.detail}`;
  const indeterminate = summary.state === "running" && summary.percent === undefined;
  bar.classList.toggle("wz-bar--indeterminate", indeterminate);
  fill.style.width = indeterminate
    ? ""
    : summary.state === "running"
      ? `${summary.percent ?? 0}%`
      : "100%";
  need("wz-bgpct").textContent =
    summary.state === "running" && summary.percent !== undefined
      ? `${summary.percent}%`
      : summary.state === "idle" && snapshot.items.length > 0
        ? "✓"
        : "";

  // A finished install changes what the steps should say: look again.
  const finished = snapshot.items.filter(
    (item) => item.state === "done" || item.state === "failed",
  ).length;
  // Progress ticks only move the footer and the status bar, above. The steps
  // are redrawn when an item's *state* changes: rebuilding their rows on every
  // percentage would drop a click that straddles the rebuild.
  const signature = snapshot.items.map((item) => `${item.id}:${item.state}`).join("|");
  if (finished !== state.finished) {
    state.finished = finished;
    state.queueSig = signature;
    // A voice that has just finished is playable now.
    state.voices = undefined;
    if (state.step === "voice") void loadVoices();
    void refreshStatuses().then(() => renderCurrent());
  } else if (signature !== state.queueSig) {
    state.queueSig = signature;
    renderCurrent();
  }
}

function queueStates(): Map<PrerequisiteId, InstallState> {
  const states = new Map<PrerequisiteId, InstallState>();
  for (const item of wiz?.queue.snapshot().items ?? []) states.set(item.id, item.state);
  return states;
}

// ----------------------------------------------------------------- agents

function renderAgents(): void {
  const state = wiz;
  if (state === undefined) return;
  const panel = need("wz-agents");
  const rows: HTMLElement[] = [];
  for (const agent of AGENTS) {
    const status = state.statuses.find((candidate) => candidate.id === agent.prerequisite);
    const rowState = !state.statusesLoaded
      ? undefined
      : agentRowState(
          agent.id,
          state.statuses,
          state.registered,
          state.queue.stateOf(agent.prerequisite),
        );
    const row = h("div", "wz-row");
    const ico = h("div", `wz-ico wz-ico--${agent.id}`);
    ico.append(icon(agent.id === "claude" ? ICONS.claude : ICONS.codex));
    const meta = h("div", "wz-meta");
    meta.append(h("b", undefined, MESSAGES.prerequisiteName(agent.prerequisite, PRIMARY_LANGUAGE)));
    const sub =
      rowState === undefined
        ? T("agentLooking")
        : rowState === "ready"
          ? T("agentReady")
          : rowState === "unregistered"
            ? T("agentUnregistered")
            : rowState === "installing"
              ? T("agentInstalling")
              : rowState === "failed"
                ? T("agentFailed")
                : rowState === "installable"
                  ? T("agentNotInstalled")
                  : (status?.manual ?? T("agentUnavailable"));
    meta.append(h("span", undefined, sub));
    const control = h("div", "wz-state");
    if (rowState === undefined || rowState === "installing") {
      control.classList.add("wz-state--scan");
      control.append(h("i", "wz-spin"));
    } else if (rowState === "ready") {
      control.classList.add("wz-state--ok");
      control.append(tick(), document.createTextNode(T("agentReady")));
    } else if (rowState === "unregistered") {
      // Installed, not usable yet: neutral, no tick.
      control.append(document.createTextNode(T("toolInstalled")));
    } else if (rowState === "installable") {
      const button = h("button", "wz-pill", T("agentInstall"));
      button.type = "button";
      button.addEventListener("click", () => {
        state.queue.enqueue([agent.prerequisite]);
      });
      control.append(button);
    } else if (rowState === "failed") {
      const button = h("button", "wz-pill", T("retry"));
      button.type = "button";
      button.addEventListener("click", () => {
        state.queue.retry(agent.prerequisite);
      });
      control.append(button);
    }
    row.append(ico, meta, control);
    rows.push(row);
  }
  panel.replaceChildren(...rows);
}

// ------------------------------------------------------------------ voice

function renderMicMessage(): void {
  const state = wiz;
  if (state === undefined) return;
  const heard = need("wz-heard");
  const first = h(
    "div",
    state.micMessage === "works" ? "wz-good" : "wz-q",
    state.micMessage === "listening"
      ? T("micListening")
      : state.micMessage === "works"
        ? T("micWorks")
        : state.micMessage === "denied"
          ? T("micDenied")
          : T("micIdle"),
  );
  // One line beside the mic; the speech status is fine print under the cards.
  heard.replaceChildren(first);
  const lines: HTMLElement[] = [];
  const caps = voiceCaps();
  const speech = speechState(state.statuses, queueStates());
  const name = (id: PrerequisiteId): string => MESSAGES.prerequisiteName(id, PRIMARY_LANGUAGE);
  const retryButton = (id: PrerequisiteId): HTMLButtonElement => {
    const button = h("button", "wz-pill", T("retry"));
    button.type = "button";
    button.addEventListener("click", () => state.queue.enqueue([id]));
    return button;
  };
  if (!state.statusesLoaded || speech.state === "pending" || speech.state === "later") {
    lines.push(h("div", undefined, T("speechWaiting")));
  } else if (speech.state === "ready") {
    lines.push(
      h(
        "div",
        undefined,
        caps === undefined
          ? T("speechReadyNoKey")
          : T("speechReady", { key: caps.start, stop: caps.stop }),
      ),
    );
  } else if (speech.state === "failed") {
    const line = h("div", undefined, T("speechFailed", { name: name(speech.id) }));
    line.append(retryButton(speech.id));
    lines.push(line);
  } else {
    // Not Jarvis's to install: say so, and show what Settings → Tools shows.
    lines.push(h("div", undefined, T("speechManual", { name: name(speech.id) })));
    if (speech.manual !== undefined) lines.push(h("div", "wz-fine", speech.manual));
  }
  // The voice engine and voices fail on their own, apart from recognition.
  const engine = voiceEngineFailed(queueStates());
  if (engine !== undefined) {
    const line = h("div", "wz-q wz-q--bad", T("speechFailed", { name: name(engine) }));
    line.append(retryButton(engine));
    lines.push(line);
  }
  need("wz-speech").replaceChildren(...lines);
}

/** The mic button: a real microphone check. Nothing here claims speech works —
 *  there is no transcription path a wizard can try without a live agent pane —
 *  so it shows the level the microphone is really giving, and the honest line
 *  about whether speech itself has finished installing. */
async function tryMic(): Promise<void> {
  const state = wiz;
  if (state === undefined || state.mic !== undefined || state.micPending) return;
  state.micPending = true;
  state.micMessage = "listening";
  renderMicMessage();
  // The user may leave the step, or close the wizard, while either await is open.
  const stillHere = (): boolean => wiz === state && state.step === "voice" && !state.closing;
  try {
    const armed = await state.bridge.chatArmClip({ audio: true, video: false });
    if (!stillHere()) {
      state.micPending = false;
      return;
    }
    if (!armed) throw new Error("not armed");
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!stillHere()) {
      for (const track of stream.getTracks()) track.stop();
      state.micPending = false;
      return;
    }
    const AudioCtx =
      globalThis.AudioContext ??
      (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (AudioCtx === undefined) {
      for (const track of stream.getTracks()) track.stop();
      throw new Error("no audio context");
    }
    const context = new AudioCtx();
    const analyser = context.createAnalyser();
    analyser.fftSize = 512;
    context.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const fill = need("wz-meter-fill");
    const mic = need("wz-micbtn").closest(".wz-mic");
    // The level meter exists only while the mic is listening.
    mic?.classList.add("wz-mic--listening");
    let peak = 0;
    const timer = setInterval(() => {
      analyser.getByteTimeDomainData(samples);
      const level = micLevel(samples);
      peak = Math.max(peak, level);
      fill.style.width = `${Math.round(level * 100)}%`;
      state.field?.pulse();
      if (peak > 0.08 && state.micMessage === "listening") {
        state.micMessage = "works";
        renderMicMessage();
      }
    }, 60);
    const stop = (): void => {
      clearInterval(timer);
      for (const track of stream.getTracks()) track.stop();
      void context.close().catch(() => undefined);
      fill.style.width = "0%";
      mic?.classList.remove("wz-mic--listening");
      if (state.mic !== undefined) state.mic = undefined;
      if (state.micMessage === "listening") state.micMessage = "idle";
      if (wiz === state) renderMicMessage();
    };
    state.mic = { stop };
    state.micPending = false;
    state.timers.push(setTimeout(stop, 6000));
  } catch {
    state.micPending = false;
    state.mic = undefined;
    state.micMessage = "denied";
    renderMicMessage();
  }
}

async function loadVoices(): Promise<void> {
  const state = wiz;
  if (state === undefined || state.voices !== undefined) return;
  try {
    const list = await state.bridge.listVoices();
    const pick = (prefix: string): string | undefined =>
      (
        list.find((voice) => voice.engine === "piper" && voice.language.startsWith(prefix)) ??
        list.find((voice) => voice.language.toLowerCase().startsWith(prefix))
      )?.name;
    state.voices = { en: pick("en"), ar: pick("ar") };
  } catch {
    state.voices = { en: undefined, ar: undefined };
  }
  if (wiz === state) renderVoices();
}

function renderVoices(): void {
  const state = wiz;
  if (state === undefined) return;
  const cards: HTMLElement[] = [];
  for (const language of ["en", "ar"] as const) {
    const card = h("div", `wz-vcard${state.voice[language] ? " wz-vcard--on" : ""}`);
    const name = state.voices?.[language];
    const play = h("button", "wz-play");
    play.type = "button";
    play.append(icon(ICONS.play));
    play.title = name === undefined ? T("voicePlayLater") : T("voicePlay");
    play.disabled = name === undefined;
    play.addEventListener("click", (event) => {
      event.stopPropagation();
      if (name !== undefined) void state.bridge.previewVoice(name, language);
    });
    const meta = h("div", "wz-meta");
    meta.append(
      h("b", undefined, T(language === "en" ? "voiceEnName" : "voiceArName")),
      h("span", undefined, T(language === "en" ? "voiceEnSub" : "voiceArSub")),
    );
    card.append(play, meta);
    makeCheckbox(card, `voice-${language}`, state.voice[language], () => {
      state.voice[language] = !state.voice[language];
      if (state.voice[language]) {
        state.queue.enqueue(voiceInstallIds(state.voice, state.statuses));
      }
      renderVoices();
    });
    cards.push(card);
  }
  rebuild(need("wz-voices"), cards);
  renderMicMessage();
}

// --------------------------------------------------------------- projects

async function loadProjects(): Promise<void> {
  const state = wiz;
  if (state === undefined) return;
  if (state.scan === undefined) {
    renderProjects(true);
    try {
      const [scan, settings] = await Promise.all([
        state.bridge.scanProjects(),
        state.bridge.getSettings().catch(() => undefined),
      ]);
      if (wiz !== state) return;
      if (settings !== undefined) state.configuredPaths = Object.values(settings.projects);
      state.scan = scan;
      state.rows = projectRows(scan, state.configuredPaths);
      state.picked = new Set(preselectProjects(state.rows));
    } catch {
      if (wiz !== state) return;
      state.scan = { roots: [], projects: [] };
    }
  }
  renderProjects();
  renderPrimary();
}

function ageText(modifiedMs: number): string {
  const age = relativeAge(modifiedMs, Date.now());
  switch (age.unit) {
    case "today":
      return T("ageToday");
    case "yesterday":
      return T("ageYesterday");
    case "days":
      return T("ageDays", { n: age.n });
    case "weeks":
      return T("ageWeeks", { n: age.n });
    case "months":
      return T("ageMonths", { n: age.n });
  }
}

function renderProjects(scanning = false): void {
  const state = wiz;
  if (state === undefined) return;
  const panel = need("wz-projects");
  const children: HTMLElement[] = [];
  if (scanning || state.scan === undefined) {
    children.push(h("div", "wz-note", T("projectsScanning")));
  } else {
    if (state.scan.roots.length > 0) {
      children.push(
        h("div", "wz-found", T("projectsFound", { name: foundHeader(state.scan.roots) })),
      );
    }
    if (state.rows.length === 0) children.push(h("div", "wz-note", T("projectsNone")));
    for (const row of state.rows) children.push(projectRowElement(row));
  }
  if (state.projectError !== undefined) children.push(h("div", "wz-error", state.projectError));
  rebuild(panel, children);
  renderPrimary();
}

function projectRowElement(row: ProjectRow): HTMLElement {
  const state = wiz as Wizard;
  const element = h("div", "wz-row");
  const on = row.added || state.picked.has(row.path);
  const box = h(
    "span",
    `wz-check${on ? " wz-check--on" : ""}${row.added ? " wz-check--locked" : ""}`,
  );
  box.append(icon(ICONS.check));
  const meta = h("div", "wz-meta");
  meta.append(h("b", undefined, row.name));
  const detail =
    row.branch === undefined && row.modifiedMs === 0
      ? ""
      : [row.branch, ageText(row.modifiedMs)].filter((part) => part !== undefined).join(" · ");
  meta.append(h("span", "wz-branch", row.chosen === true ? T("projectsChosen") : detail));
  element.append(box, meta);
  if (row.added) {
    element.dataset["locked"] = "1";
    const added = h("div", "wz-state wz-state--ok");
    added.append(tick(), document.createTextNode(T("projectAdded")));
    element.append(added);
  } else {
    element.dataset["pick"] = "1";
    makeCheckbox(element, `project-${row.path}`, on, () => {
      if (state.picked.has(row.path)) state.picked.delete(row.path);
      else state.picked.add(row.path);
      state.projectError = undefined;
      renderProjects();
    });
  }
  return element;
}

function addFolder(path: string): void {
  const state = wiz;
  if (state === undefined || path === "") return;
  const existing = state.rows.find((row) => samePath(row.path, path));
  if (existing === undefined) {
    state.rows.unshift({
      name: folderName(path),
      path,
      modifiedMs: 0,
      added: state.configuredPaths.some((configured) => samePath(configured, path)),
      chosen: true,
    });
  }
  const row = state.rows.find((candidate) => samePath(candidate.path, path));
  if (row !== undefined && !row.added) state.picked.add(row.path);
  state.scan ??= { roots: [], projects: [] };
  renderProjects();
}

async function chooseFolder(): Promise<void> {
  const state = wiz;
  if (state === undefined) return;
  try {
    const paths = await state.bridge.pickFiles({ directory: true });
    if (wiz === state) for (const path of paths) addFolder(path);
  } catch {
    // The dialog failing is the same as cancelling it.
  }
}

function wireDrop(target: HTMLElement): void {
  target.addEventListener("dragover", (event) => {
    event.preventDefault();
    target.classList.add("wz-drop--over");
  });
  target.addEventListener("dragleave", () => target.classList.remove("wz-drop--over"));
  target.addEventListener("drop", (event) => {
    event.preventDefault();
    target.classList.remove("wz-drop--over");
    const bridge = activeBridge;
    if (bridge === undefined) return;
    for (const file of [...(event.dataTransfer?.files ?? [])]) {
      addFolder(bridge.pathForFile(file));
    }
  });
}

// ------------------------------------------------------------------ tools

function renderTools(): void {
  const state = wiz;
  if (state === undefined) return;
  const rows: HTMLElement[] = [];
  const kubectlHere = state.statuses.find((status) => status.id === "kubectl")?.installed === true;
  for (const tool of TOOLS) {
    const toolStatus = toolState(tool.id, state.statuses);
    const queued = state.queue.stateOf(tool.install);
    const row = h("div", "wz-row");
    const ico = h("div", "wz-ico");
    ico.append(icon(TOOL_ICON[tool.id]));
    const meta = h("div", "wz-meta");
    const names: Record<ToolId, [WelcomeKey, WelcomeKey]> = {
      editor: ["toolEditor", "toolEditorSub"],
      database: ["toolDatabase", "toolDatabaseSub"],
      docker: ["toolDocker", "toolDockerSub"],
      kubernetes: ["toolKubernetes", "toolKubernetesSub"],
    };
    const [nameKey, subKey] = names[tool.id];
    meta.append(h("b", undefined, T(nameKey)));
    meta.append(
      h(
        "span",
        undefined,
        tool.id === "kubernetes" && kubectlHere ? `kubectl · ${T(subKey)}` : T(subKey),
      ),
    );
    row.append(ico, meta);

    const toggle = (locked: boolean, on: boolean): HTMLElement =>
      h("span", `wz-tg${on ? " wz-tg--on" : ""}${locked ? " wz-tg--locked" : ""}`);

    if (toolStatus === "installed") {
      row.dataset["locked"] = "1";
      // Icon only, so nothing crowds the card's text: the label is for
      // assistive tech and the tooltip.
      const label = h("div", "wz-state wz-state--ok");
      label.title = T("toolInstalled");
      label.setAttribute("role", "img");
      label.setAttribute("aria-label", T("toolInstalled"));
      label.append(tick());
      row.append(label);
    } else if (queued === "queued" || queued === "running") {
      row.dataset["locked"] = "1";
      const label = h("div", "wz-state wz-state--scan");
      label.append(h("i", "wz-spin"));
      row.append(label);
    } else if (queued === "failed") {
      const label = h("div", "wz-state wz-state--bad", T("toolFailed"));
      const retry = h("button", "wz-pill", T("retry"));
      retry.type = "button";
      retry.addEventListener("click", () => state.queue.retry(tool.install));
      row.append(label, retry);
    } else if (toolStatus === "installable") {
      row.dataset["tg"] = "1";
      row.append(toggle(false, state.tools.has(tool.id)));
      makeCheckbox(row, `tool-${tool.id}`, state.tools.has(tool.id), () => {
        state.toolsTouched = true;
        if (state.tools.has(tool.id)) state.tools.delete(tool.id);
        else state.tools.add(tool.id);
        renderTools();
        renderPrimary();
      });
    } else {
      // Not something Jarvis can install itself (needs root, no package manager):
      // the vendor's own page, opened in the browser.
      const link = h("button", "wz-link", T("toolGet", { name: T(nameKey) }));
      link.type = "button";
      link.addEventListener("click", () => void state.bridge.plansOpenLink(tool.getUrl));
      row.append(link);
    }
    rows.push(row);
  }
  rebuild(need("wz-tools"), rows);
}

// ----------------------------------------------------------------- people

async function loadPeople(): Promise<void> {
  const state = wiz;
  if (state === undefined) return;
  renderPeople();
  try {
    const status = await state.bridge.collabStatus();
    collabSeen = status;
    if (wiz === state) {
      state.collab = status;
      renderPeople();
    }
  } catch {
    // Left as it was; the sign-in button still tries.
  }
}

function renderPeople(): void {
  const state = wiz;
  if (state === undefined) return;
  const box = need("wz-people");
  const status = state.collab;
  const children: HTMLElement[] = [];
  if (status?.state === "signed-in") {
    const row = h("div", "wz-chip");
    row.append(
      tick(),
      document.createTextNode(T("peopleSignedIn", { name: status.name ?? `@${status.login}` })),
    );
    children.push(row);
  } else if (status?.state === "signing-in") {
    const codebox = h("div", "wz-codebox");
    codebox.append(h("div", "wz-note", T("peopleEnterCode")), h("div", "wz-code", status.userCode));
    const actions = h("div", "wz-actions");
    const copy = h("button", "wz-pill", state.codeCopied ? T("peopleCopied") : T("peopleCopy"));
    copy.type = "button";
    copy.addEventListener("click", () => {
      // "Copied" only once the clipboard said so; a refused write says nothing.
      const write = navigator.clipboard?.writeText(status.userCode);
      if (write === undefined) return;
      void write.then(
        () => {
          state.codeCopied = true;
          if (wiz === state) renderPeople();
        },
        () => undefined,
      );
    });
    const open = h("button", "wz-gh", T("peopleOpenGithub"));
    open.type = "button";
    open.addEventListener("click", () => {
      if (/^https:\/\//.test(status.verificationUri))
        void state.bridge.plansOpenLink(status.verificationUri);
    });
    actions.append(copy, open);
    const wait = h("div", "wz-fine");
    wait.append(h("i", "wz-spin"), document.createTextNode(` ${T("peopleWaiting")} `));
    const cancel = h("button", "wz-pill", T("peopleCancel"));
    cancel.type = "button";
    cancel.addEventListener(
      "click",
      () => void state.bridge.collabCancelSignIn().catch(() => undefined),
    );
    wait.append(cancel);
    children.push(codebox, actions, wait);
  } else if (status?.state === "unconfigured") {
    children.push(h("div", "wz-note", T("peopleUnconfigured")));
  } else {
    const button = h("button", "wz-gh");
    button.type = "button";
    button.append(icon(ICONS.github), document.createTextNode(T("peopleSignIn")));
    const svg = button.querySelector("svg");
    if (svg !== null)
      (svg as unknown as HTMLElement).style.cssText = "fill:currentColor;stroke:none";
    button.addEventListener("click", () => {
      state.collabError = false;
      void state.bridge
        .collabSignIn()
        .then((next) => {
          collabSeen = next;
          if (wiz === state) {
            state.collab = next;
            renderPeople();
          }
        })
        .catch(() => {
          state.collabError = true;
          renderPeople();
        });
    });
    children.push(button, h("div", "wz-fine", T("peopleFine")));
    if (status?.state === "signed-out" && status.error !== undefined) {
      children.push(h("div", "wz-error", status.error));
    }
    if (state.collabError) children.push(h("div", "wz-error", T("peopleFailed")));
  }
  box.replaceChildren(...children);
}

// ------------------------------------------------------------------ phone

function cancelOwnPairing(state: Wizard): void {
  if (!state.phone.openedByUs) return;
  state.phone.openedByUs = false;
  void state.bridge.cancelRemotePairing().catch(() => undefined);
}

async function loadPhone(): Promise<void> {
  const state = wiz;
  if (state === undefined) return;
  state.stopRemote?.();
  // A push while the owner is typing a password must not rebuild the field under them.
  state.stopRemote = onRemoteStatusChange(() => renderPhone(false));
  try {
    const [status, owner] = await Promise.all([
      state.bridge.remoteStatus(),
      state.bridge.ownerStatus().catch(() => undefined),
    ]);
    if (wiz !== state) return;
    state.phone.enabled = status.enabled;
    state.phone.hasPassword = owner?.hasPassword;
  } catch {
    // Drawn from the cached status, if there is one.
  }
  renderPhone();
  // The bridge is already on (the user turned it on): a pairing code is what
  // this step is for. Turning it on is never done without a click.
  const status = latestRemoteStatus();
  if (
    status?.enabled === true &&
    status.pairing.kind === "closed" &&
    status.problem === undefined
  ) {
    state.phone.openedByUs = true;
    void state.bridge.openRemotePairing().catch(() => undefined);
  }
}

function renderPhone(force = true): void {
  const state = wiz;
  if (state === undefined) return;
  const box = need("wz-phone");
  if (
    !force &&
    box.contains(document.activeElement) &&
    document.activeElement instanceof HTMLInputElement
  ) {
    return;
  }
  const status = latestRemoteStatus();
  const enabled = status?.enabled === true || state.phone.enabled;
  const children: HTMLElement[] = [];

  if (!enabled) {
    children.push(h("div", "wz-note", T("phoneOff")));
    const needsPassword = state.phone.hasPassword === false;
    // Unknown (the owner account could not be read): the bridge would refuse to
    // listen without a password, so do not offer a switch that cannot work.
    const unknown = state.phone.hasPassword === undefined;
    const inputs: HTMLInputElement[] = [];
    if (needsPassword) {
      for (const label of ["phonePassword", "phonePasswordConfirm"] as const) {
        const input = h("input", "wz-input");
        input.type = "password";
        input.autocomplete = "new-password";
        input.placeholder = T(label);
        input.setAttribute("aria-label", T(label));
        const field = h("div", "wz-actions");
        field.append(input);
        children.push(field);
        inputs.push(input);
      }
    }
    if (unknown) {
      children.push(
        h("div", "wz-error", MESSAGES.remoteOwnerError("unavailable", PRIMARY_LANGUAGE)),
      );
    }
    const button = h("button", "wz-gh", state.phone.busy ? T("phoneEnabling") : T("phoneEnable"));
    button.type = "button";
    button.disabled = state.phone.busy || unknown;
    button.addEventListener("click", () => void turnOnPhone(inputs[0]?.value, inputs[1]?.value));
    const actions = h("div", "wz-actions");
    actions.append(button);
    children.push(actions);
    if (state.phone.error !== undefined) children.push(h("div", "wz-error", state.phone.error));
  } else if (status?.problem !== undefined) {
    children.push(
      h(
        "div",
        "wz-error",
        T("phoneProblem", { name: MESSAGES.remoteProblem(status.problem, PRIMARY_LANGUAGE) }),
      ),
    );
  } else if (status?.pairing.kind === "open") {
    const uri = status.pairing.uri;
    const pair = h("div", "wz-pair");
    const canvas = h("canvas", "wz-qr");
    try {
      qrToCanvas(canvas, encodeQr(uri), 3, 4);
    } catch {
      canvas.hidden = true;
    }
    const list = h("div", "wz-steps-list");
    [T("phoneStep1"), T("phoneStep2"), T("phoneStep3")].forEach((text, index) => {
      const line = h("div");
      line.append(h("span", "wz-num", String(index + 1)));
      const parts = text.split("*");
      for (const [i, part] of parts.entries()) {
        line.append(i % 2 === 1 ? h("b", undefined, part) : document.createTextNode(part));
      }
      list.append(line);
    });
    pair.append(canvas, list);
    children.push(pair);
    if (pairingHostIsLoopback(uri)) {
      children.push(h("div", "wz-note", T("phoneLoopback")));
      const open = h("button", "wz-pill", T("phoneOpenSettings"));
      open.type = "button";
      open.addEventListener("click", () => {
        closeWelcome();
        document.getElementById("nav-settings")?.click();
      });
      children.push(open);
    }
  } else {
    children.push(h("div", "wz-note", T("phonePreparing")));
    const again = h("button", "wz-pill", T("phoneNewCode"));
    again.type = "button";
    again.addEventListener("click", () => {
      state.phone.openedByUs = true;
      void state.bridge.openRemotePairing().catch(() => undefined);
    });
    children.push(again);
  }
  box.replaceChildren(...children);
}

async function turnOnPhone(
  password: string | undefined,
  confirm: string | undefined,
): Promise<void> {
  const state = wiz;
  if (state === undefined || state.phone.busy || state.phone.hasPassword === undefined) return;
  state.phone.error = undefined;
  if (state.phone.hasPassword === false) {
    if ((password ?? "").length < OWNER_PASSWORD_MIN) {
      state.phone.error = T("passwordTooShort");
      renderPhone();
      return;
    }
    if (password !== confirm) {
      state.phone.error = MESSAGES.remoteOwnerError("mismatch", PRIMARY_LANGUAGE);
      renderPhone();
      return;
    }
  }
  state.phone.busy = true;
  renderPhone();
  try {
    if (state.phone.hasPassword === false) {
      const result = await state.bridge.setOwnerPassword(undefined, password ?? "");
      if (!result.ok) {
        state.phone.error = MESSAGES.remoteOwnerError(result.code, PRIMARY_LANGUAGE);
        return;
      }
      state.phone.hasPassword = true;
    }
    const enabled = await enableRemoteFromWelcome();
    if (!enabled.ok) {
      state.phone.error = T("phoneProblem", { name: enabled.detail });
      return;
    }
    state.phone.enabled = true;
    state.phone.openedByUs = true;
    await state.bridge.openRemotePairing().catch(() => undefined);
  } finally {
    state.phone.busy = false;
    if (wiz === state) renderPhone();
  }
}

// ------------------------------------------------------------------- done

function renderChips(): void {
  const state = wiz;
  if (state === undefined) return;
  const chips = doneChips({
    statuses: state.statuses,
    queue: queueStates(),
    voice: state.voice,
    voiceVisited: state.voiceVisited,
    projectsAdded: state.projectsAdded,
    tools: state.tools,
    signedInAs:
      state.collab?.state === "signed-in"
        ? (state.collab.name ?? `@${state.collab.login}`)
        : undefined,
    phoneReady: (latestRemoteStatus()?.devices.length ?? 0) > 0,
    registered: state.registered,
  });
  const details = new Map(state.queue.snapshot().items.map((item) => [item.id, item.detail]));
  const labels: Record<string, WelcomeKey> = {
    claude: "chipClaude",
    codex: "chipCodex",
    speech: "chipSpeech",
    voiceEn: "chipVoiceEn",
    voiceAr: "chipVoiceAr",
    projects: "chipProjectsLabel",
    editor: "chipEditor",
    database: "chipDatabase",
    docker: "chipDocker",
    kubernetes: "chipKubernetes",
    people: "chipPeople",
    phone: "chipPhone",
  };
  const elements = chips.map((chip) => {
    const element = h("span", `wz-chip${chip.state === "done" ? "" : ` wz-chip--${chip.state}`}`);
    let label = T(labels[chip.key] as WelcomeKey);
    if (chip.key === "projects" && chip.count !== undefined) {
      label = chip.count === 1 ? T("chipProject") : T("chipProjects", { n: chip.count });
    }
    if (chip.key === "people" && chip.detail !== undefined) label = `${label} · ${chip.detail}`;
    if (chip.state === "done") element.append(document.createTextNode(`✓ ${label}`));
    else if (chip.state === "later")
      element.append(
        document.createTextNode(
          `${label} · ${T(chip.addInSettings === true ? "chipAddInSettings" : "chipLater")}`,
        ),
      );
    else if (chip.state === "pending")
      element.append(document.createTextNode(`${label} · ${T("chipInstalling")}`));
    else {
      element.append(
        document.createTextNode(
          chip.unknown === true
            ? `${label} · ${T("chipCouldNotCheck")}`
            : chip.missing === true
              ? `${label} · ${T("agentNotInstalled")}`
              : label,
        ),
      );
      if (chip.unknown === true) {
        const again = h("button", undefined, T("retry"));
        again.type = "button";
        again.addEventListener("click", () => void refreshStatuses().then(() => renderChips()));
        element.append(again);
      }
      const id = chip.retry;
      if (id !== undefined) {
        const why = details.get(id);
        if (why !== undefined) element.title = why.slice(0, 300);
        const retry = h(
          "button",
          undefined,
          T(state.queue.stateOf(id) === "failed" ? "retry" : "agentInstall"),
        );
        retry.type = "button";
        // enqueue covers both: a failed item runs again, a never-asked one starts.
        retry.addEventListener("click", () => state.queue.enqueue([id]));
        element.append(retry);
      }
    }
    return element;
  });
  need("wz-chips").replaceChildren(...elements);
}

// ----------------------------------------------------------------- finale

/** Open Jarvis: remember it, spread the particles to the window's edges, let the
 *  real app show through, and close. The installs carry on. */
function finish(): void {
  const state = wiz;
  if (state === undefined || state.closing) return;
  state.closing = true;
  markCompleted();
  state.mic?.stop();
  const overlay = need("welcome-overlay");
  if (!state.motion.spreadFinale) {
    overlay.classList.add("wz-leaving");
    state.timers.push(setTimeout(() => closeWelcome(), 250));
    return;
  }
  overlay.classList.add("wz-finale");
  const layout = layoutFor(state.step);
  state.field?.setShape("window", { cxFraction: 0.5, cy: layout.cy, scale: 1 });
  state.timers.push(setTimeout(() => overlay.classList.add("wz-reveal"), 700));
  state.timers.push(setTimeout(() => overlay.classList.add("wz-leaving"), 2000));
  state.timers.push(setTimeout(() => closeWelcome(), 2700));
}
