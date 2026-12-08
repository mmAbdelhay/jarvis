import type { PrerequisiteId, PrerequisiteStatus } from "@jarvis/platform";
import type { ProjectScan, ScannedProject } from "../src/projects-scan.js";

// The first-run welcome wizard's decisions, with no DOM in them.
//
// Everything the wizard has to *decide* — which steps exist and can be
// skipped, what the primary button says, which installs a choice queues, what
// the Done chips report, whether the wizard shows itself at all — lives here
// so it is tested without a window. welcome.ts draws; this module thinks.
// The same rule as setup.ts: a renderer module may `import type` from a
// workspace package, never a value.

// ---------------------------------------------------------------- the steps

export const STEP_IDS = [
  "welcome",
  "agents",
  "voice",
  "projects",
  "tools",
  "people",
  "phone",
  "done",
] as const;
export type StepId = (typeof STEP_IDS)[number];

export type ShapeName =
  | "core"
  | "orbit"
  | "wave"
  | "folders"
  | "cube"
  | "pair"
  | "phone"
  | "burst"
  | "window";

/** The particle shape each step wears. */
export const STEP_SHAPES: Readonly<Record<StepId, ShapeName>> = {
  welcome: "core",
  agents: "orbit",
  voice: "wave",
  projects: "folders",
  tools: "cube",
  people: "pair",
  phone: "phone",
  done: "burst",
};

/** Illustration on the left, content on the right. The rest are centred. */
export const SPLIT_STEPS: ReadonlySet<StepId> = new Set(["agents", "projects", "tools", "phone"]);

/** Only the two that need an account or a second device can be skipped on
 *  their own; everything else has a sensible default and a Continue. */
export const SKIPPABLE_STEPS: ReadonlySet<StepId> = new Set(["people", "phone"]);

export function isSplit(step: StepId): boolean {
  return SPLIT_STEPS.has(step);
}

export function isSkippable(step: StepId): boolean {
  return SKIPPABLE_STEPS.has(step);
}

export function nextStep(step: StepId): StepId | undefined {
  return STEP_IDS[STEP_IDS.indexOf(step) + 1];
}

export function previousStep(step: StepId): StepId | undefined {
  return STEP_IDS[STEP_IDS.indexOf(step) - 1];
}

// -------------------------------------------------------- the primary button

export type PrimaryLabel =
  | { kind: "getStarted" }
  | { kind: "continue" }
  | { kind: "addProjects"; count: number }
  | { kind: "installTools"; count: number }
  | { kind: "openJarvis" };

/** What the main button says. The counted labels fall back to Continue at
 *  zero: "Add 0 projects" is a button that does nothing, dressed as a promise. */
export function primaryLabel(
  step: StepId,
  counts: { projects: number; tools: number },
): PrimaryLabel {
  if (step === "welcome") return { kind: "getStarted" };
  if (step === "done") return { kind: "openJarvis" };
  if (step === "projects" && counts.projects > 0) {
    return { kind: "addProjects", count: counts.projects };
  }
  if (step === "tools" && counts.tools > 0) return { kind: "installTools", count: counts.tools };
  return { kind: "continue" };
}

// ------------------------------------------------------------ boot decisions

export const WELCOME_DONE_KEY = "jarvis.welcome.completed";

/** Fired on `window` by Settings' "Show welcome again"; welcome.ts listens. */
export const SHOW_WELCOME_EVENT = "jarvis:show-welcome";

/** The wizard shows itself on a first run it has not already been through. */
export function shouldShowWelcome(input: { firstRun: boolean; completed: boolean }): boolean {
  return input.firstRun && !input.completed;
}

export type BootScreen = "welcome" | "setup" | "none";

/** What a launch opens: the wizard on a first run, otherwise the old
 *  prerequisites screen when something *required* is missing, otherwise
 *  nothing. `firstRun` comes from the core's snapshot, so it can still be true
 *  on a launch after the wizard was finished; `completed` is this window's own
 *  memory, and wins. */
export function bootScreen(input: {
  firstRun: boolean;
  completed: boolean;
  missingRequired: boolean;
}): BootScreen {
  if (shouldShowWelcome(input)) return "welcome";
  return input.missingRequired ? "setup" : "none";
}

// -------------------------------------------------------------------- phone

/** Whether a pairing link points at this computer only. A phone cannot reach
 *  127.0.0.1, so a QR for it is a code that cannot work — the Phone step says
 *  so instead of presenting it as ready. */
export function pairingHostIsLoopback(uri: string): boolean {
  const query = uri.includes("?") ? uri.slice(uri.indexOf("?") + 1) : "";
  const host = new URLSearchParams(query).get("host") ?? "";
  return host === "localhost" || host === "::1" || host.startsWith("127.");
}

/** The owner password's one rule the wizard checks itself (the bridge checks
 *  the rest): at least 12 characters. */
export const OWNER_PASSWORD_MIN = 12;

// ------------------------------------------------------------------- motion

export type MotionPlan = {
  /** Particles spring toward the next shape; false snaps them there. */
  particlesAnimate: boolean;
  /** Frames are drawn continuously; false draws one still per change. */
  continuousFrames: boolean;
  /** The greeting types out; false shows it whole. */
  typeGreeting: boolean;
  /** Steps slide as they change; false only crossfades. */
  slideSteps: boolean;
  /** The finale spreads the particles to the window's edges. */
  spreadFinale: boolean;
};

export function motionPlan(prefersReducedMotion: boolean): MotionPlan {
  return prefersReducedMotion
    ? {
        particlesAnimate: false,
        continuousFrames: false,
        typeGreeting: false,
        slideSteps: false,
        spreadFinale: false,
      }
    : {
        particlesAnimate: true,
        continuousFrames: true,
        typeGreeting: true,
        slideSteps: true,
        spreadFinale: true,
      };
}

// ----------------------------------------------------------------- geometry

/** The part of the window above the footer is the stage. These mirror the
 *  prototype (design/collab/beta2/welcome-wizard.html): 40px of drag strip
 *  above it, a 92px footer below it. */
export const STAGE_TOP = 40;
export const FOOTER_HEIGHT = 92;

export type FieldLayout = {
  /** Where the shape's centre sits, as a fraction of the window's width. */
  cxFraction: number;
  /** ... and in pixels from the window's top. */
  cy: number;
  /** Multiplies the shapes' size; 1 is the prototype's 1120x740 window. */
  scale: number;
  /** Where centred content starts, in pixels from the window's top. */
  contentTop: number;
};

/** The panel's size in a window: the prototype's 1120x740, never larger than
 *  the window minus 24px a side; below 900x600 the window minus 16px. Mirrors
 *  `.wz-window` in styles.css, so geometry can be tested without a layout engine. */
export function panelSize(
  viewportWidth: number,
  viewportHeight: number,
): {
  width: number;
  height: number;
} {
  if (viewportWidth < 900 || viewportHeight < 600) {
    return { width: viewportWidth - 16, height: viewportHeight - 16 };
  }
  return {
    width: Math.min(1120, viewportWidth - 48),
    height: Math.min(740, viewportHeight - 48),
  };
}

const REFERENCE = { width: 1120, stageHeight: 740 - STAGE_TOP - FOOTER_HEIGHT };

/** Where the particle shape and the content go for a step in a window of this
 *  size. The prototype was drawn at 1120x740; this keeps its proportions from
 *  900x600 up to a full screen, by scaling the shapes with the smaller of the
 *  window's two ratios (bounded, so a huge screen does not make a cartoon and
 *  a small one does not make dust). */
export function fieldLayout(step: StepId, width: number, height: number): FieldLayout {
  const stageHeight = Math.max(200, height - STAGE_TOP - FOOTER_HEIGHT);
  const fit = Math.min(width / REFERENCE.width, stageHeight / REFERENCE.stageHeight);
  const base = Math.min(1.35, Math.max(0.55, fit));
  if (isSplit(step)) {
    return {
      cxFraction: 0.3,
      cy: STAGE_TOP + stageHeight / 2,
      // The illustration only has the left 30%: never wider than that allows.
      scale: Math.min(0.9 * base, (width * 0.3) / 320),
      contentTop: STAGE_TOP,
    };
  }
  // The prototype puts the shape's centre at 220 (welcome) or 135 (the other
  // centred steps) inside a 608px stage that starts 40px down the window, and
  // its text 180 / 145 below that centre: 440 and 320 from the window's top at
  // 1120x740, which leaves the core's ~125px radius clear of the heading.
  const welcome = step === "welcome";
  const cy = STAGE_TOP + stageHeight * ((welcome ? 220 : 135) / REFERENCE.stageHeight);
  return {
    cxFraction: 0.5,
    cy,
    scale: base,
    contentTop: cy + (welcome ? 180 : 145) * base,
  };
}

// ----------------------------------------------------------------- the clock

export type RelativeAge =
  | { unit: "today" }
  | { unit: "yesterday" }
  | { unit: "days" | "weeks" | "months"; n: number };

/** "edited today", "3 weeks ago". Calendar days, not 24-hour blocks, so a
 *  change from 11pm last night reads as yesterday. */
export function relativeAge(modifiedMs: number, now: number): RelativeAge {
  const day = (ms: number): number => {
    const d = new Date(ms);
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86_400_000;
  };
  const days = Math.max(0, day(now) - day(modifiedMs));
  if (days === 0) return { unit: "today" };
  if (days === 1) return { unit: "yesterday" };
  if (days < 14) return { unit: "days", n: days };
  if (days < 60) return { unit: "weeks", n: Math.floor(days / 7) };
  return { unit: "months", n: Math.max(2, Math.floor(days / 30)) };
}

// ------------------------------------------------------------------ projects

export type ProjectRow = ScannedProject & {
  /** Already in the user's config: shown ticked and locked as "Added". */
  added: boolean;
  /** Picked or dropped by the user rather than found by the scan. */
  chosen?: boolean;
};

const PRESELECT_COUNT = 2;

/** Normalised for comparison only: separators, case on case-insensitive
 *  systems are not worth the risk of a wrong "Added", so only the trailing
 *  slash and backslash-vs-slash are folded. */
export function samePath(a: string, b: string): boolean {
  const norm = (p: string): string => p.replace(/\\/g, "/").replace(/\/+$/, "");
  return norm(a) === norm(b);
}

export function projectRows(scan: ProjectScan, configuredPaths: readonly string[]): ProjectRow[] {
  return scan.projects.map((project) => ({
    ...project,
    added: configuredPaths.some((path) => samePath(path, project.path)),
  }));
}

/** The two most recently touched projects that are not already added. */
export function preselectProjects(rows: readonly ProjectRow[]): string[] {
  return rows
    .filter((row) => !row.added)
    .slice()
    .sort((a, b) => b.modifiedMs - a.modifiedMs)
    .slice(0, PRESELECT_COUNT)
    .map((row) => row.path);
}

/** The header over the list: the folders actually scanned, not a guess. */
export function foundHeader(roots: readonly string[]): string {
  return roots.join(", ");
}

const RESERVED_PROJECT_NAMES = new Set(["__personal__", "__proto__", "constructor", "prototype"]);

/** A project name nobody else has: the folder's own name, then `name-2`, ... */
export function uniqueProjectName(wanted: string, taken: ReadonlySet<string>): string {
  const base = wanted.trim() === "" ? "project" : wanted.trim();
  const free = (name: string): boolean => !taken.has(name) && !RESERVED_PROJECT_NAMES.has(name);
  if (free(base)) return base;
  for (let n = 2; ; n += 1) {
    if (free(`${base}-${n}`)) return `${base}-${n}`;
  }
}

/** The project table with `picks` added. Folders already in it (by path) are
 *  left alone, names are made unique, and the input is not mutated. */
export function withProjects(
  projects: Readonly<Record<string, string>>,
  picks: readonly { name: string; path: string }[],
): { projects: Record<string, string>; added: string[] } {
  const next: Record<string, string> = { ...projects };
  const taken = new Set(Object.keys(next));
  const added: string[] = [];
  for (const pick of picks) {
    if (Object.values(next).some((path) => samePath(path, pick.path))) continue;
    const name = uniqueProjectName(pick.name, taken);
    taken.add(name);
    next[name] = pick.path;
    added.push(name);
  }
  return { projects: next, added };
}

/** The last folder of a path, for a folder chosen from the native dialog. */
export function folderName(path: string): string {
  const parts = path
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "");
  return parts[parts.length - 1] ?? path;
}

// --------------------------------------------------------------------- agents

export type AgentId = "claude" | "codex";

export const AGENTS: readonly { id: AgentId; prerequisite: PrerequisiteId; command: string }[] = [
  { id: "claude", prerequisite: "agent", command: "claude" },
  { id: "codex", prerequisite: "codex", command: "codex" },
];

export type AgentRowState =
  /** Installed and named in `agents:` — a session can start. */
  | "ready"
  /** The CLI is there but no `agents:` entry runs it. Honest, not "Ready". */
  | "unregistered"
  | "installing"
  | "failed"
  /** Missing, and Jarvis can install it. */
  | "installable"
  /** Missing, and Jarvis cannot (no package manager, unsupported platform). */
  | "unavailable";

export type RegisteredAgent = { command: string; vendor?: string };

/** `claude` and `/usr/local/bin/claude` are the same command. */
function commandName(command: string): string {
  const parts = command.trim().replace(/\\/g, "/").split("/");
  return (parts[parts.length - 1] ?? "").replace(/\.(exe|cmd)$/i, "");
}

export function agentRowState(
  agent: AgentId,
  statuses: readonly PrerequisiteStatus[],
  registered: readonly RegisteredAgent[],
  install: InstallState | undefined,
): AgentRowState {
  const def = AGENTS.find((candidate) => candidate.id === agent);
  if (def === undefined) return "unavailable";
  const status = statuses.find((candidate) => candidate.id === def.prerequisite);
  if (install === "queued" || install === "running") return "installing";
  if (install === "failed") return "failed";
  if (status?.installed === true || install === "done") {
    const known = registered.some((entry) => commandName(entry.command) === def.command);
    // Claude Code is in a fresh config; an installed Codex is not usable until named.
    return known || agent === "claude" ? "ready" : "unregistered";
  }
  return status?.installable === true ? "installable" : "unavailable";
}

// --------------------------------------------------------------------- voice

export type VoiceChoice = { en: boolean; ar: boolean };

/** What leaving the Voice step queues: whisper and ffmpeg (what dictation
 *  needs), piper and the chosen voices — only what is missing, and only what
 *  Jarvis can install itself. */
export function voiceInstallIds(
  choice: VoiceChoice,
  statuses: readonly PrerequisiteStatus[],
): PrerequisiteId[] {
  const wanted: PrerequisiteId[] = ["whisper", "ffmpeg", "piper"];
  if (choice.en) wanted.push("voice-en");
  if (choice.ar) wanted.push("voice-ar");
  return wanted.filter((id) => needsInstall(id, statuses));
}

export function needsInstall(id: PrerequisiteId, statuses: readonly PrerequisiteStatus[]): boolean {
  const status = statuses.find((candidate) => candidate.id === id);
  return status !== undefined && !status.installed && status.installable;
}

export type SpeechState =
  /** Whisper and ffmpeg are both there: dictation works. */
  | { state: "ready" }
  /** Something it needs failed to install; Retry puts it back. */
  | { state: "failed"; id: PrerequisiteId }
  /** Something it needs is not Jarvis's to install (no package manager, or a
   *  platform with no step): Settings → Tools shows the line to run. */
  | { state: "manual"; id: PrerequisiteId; manual?: string }
  | { state: "pending" }
  /** Installable, and nothing has asked for it yet. */
  | { state: "later"; id: PrerequisiteId };

/** What dictation needs, which is what the app itself checks before it
 *  records: the whisper binary and ffmpeg. Piper only speaks answers back and
 *  is judged separately (see voiceEngineState). */
export const SPEECH_IDS: readonly PrerequisiteId[] = ["whisper", "ffmpeg"];

export function speechState(
  statuses: readonly PrerequisiteStatus[],
  queue: ReadonlyMap<PrerequisiteId, InstallState>,
): SpeechState {
  const parts = SPEECH_IDS.map((id) => {
    const status = statuses.find((candidate) => candidate.id === id);
    const queued = queue.get(id);
    if (queued === "failed") return { id, rank: 4, state: "failed" as const };
    if (queued === "done" || status?.installed === true)
      return { id, rank: 0, state: "ok" as const };
    if (queued === "queued" || queued === "running")
      return { id, rank: 2, state: "pending" as const };
    if (status !== undefined && !status.installable) {
      return { id, rank: 3, state: "manual" as const, manual: status.manual };
    }
    return { id, rank: 1, state: "later" as const };
  });
  // Failed beats manual beats pending beats later beats ready.
  const worst = parts.reduce((a, b) => (b.rank > a.rank ? b : a));
  if (worst.state === "ok") return { state: "ready" };
  if (worst.state === "failed") return { state: "failed", id: worst.id };
  if (worst.state === "manual") {
    return {
      state: "manual",
      id: worst.id,
      ...(worst.manual === undefined ? {} : { manual: worst.manual }),
    };
  }
  if (worst.state === "pending") return { state: "pending" };
  return { state: "later", id: worst.id };
}

/** The voice engine's own failure, if there is one: piper not installing is
 *  not "speech recognition" failing but it must not pass in silence. */
export function voiceEngineFailed(
  queue: ReadonlyMap<PrerequisiteId, InstallState>,
): PrerequisiteId | undefined {
  for (const id of ["piper", "voice-en", "voice-ar"] as const) {
    if (queue.get(id) === "failed") return id;
  }
  return undefined;
}

/** The hotkey as it is written on a key cap: `⌥ Space` on a Mac, the
 *  accelerator as-is elsewhere. */
export function formatHotkey(accelerator: string, platform: NodeJS.Platform): string {
  if (platform !== "darwin") return accelerator;
  const glyphs: Record<string, string> = {
    alt: "⌥",
    option: "⌥",
    shift: "⇧",
    ctrl: "⌃",
    control: "⌃",
    cmd: "⌘",
    command: "⌘",
    meta: "⌘",
    super: "⌘",
  };
  const parts = accelerator.split("+");
  const key = parts.pop() ?? "";
  const mods = parts.map((part) => glyphs[part.toLowerCase()] ?? part).join("");
  return mods === "" ? key : `${mods} ${key}`;
}

/** The start and stop key caps for the hotkeys main actually registered, or
 *  undefined when none are: the Voice step names only keys that work. */
export function hotkeyCaps(
  hotkeys: { start: string; stop: string } | undefined,
  platform: NodeJS.Platform,
): { start: string; stop: string } | undefined {
  return hotkeys === undefined
    ? undefined
    : { start: formatHotkey(hotkeys.start, platform), stop: formatHotkey(hotkeys.stop, platform) };
}

/** The mic meter's 0..1 level from time-domain samples (128 = silence). */
export function micLevel(samples: ArrayLike<number>): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const centred = ((samples[i] ?? 128) - 128) / 128;
    sum += centred * centred;
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3);
}

// --------------------------------------------------------------------- tools

export type ToolId = "editor" | "database" | "docker" | "kubernetes";

export const TOOLS: readonly {
  id: ToolId;
  /** What installing it installs. Kubernetes is Headlamp; kubectl is only reported. */
  install: PrerequisiteId;
  /** Where a tool Jarvis cannot install itself is got from: the vendor's own page. */
  getUrl: string;
  /** On unless the user turns it off, when Jarvis can install it (the prototype's defaults). */
  defaultOn: boolean;
}[] = [
  {
    id: "editor",
    install: "code-server",
    getUrl: "https://coder.com/docs/code-server/install",
    defaultOn: true,
  },
  { id: "database", install: "dbgate", getUrl: "https://dbgate.org/download/", defaultOn: true },
  {
    id: "docker",
    install: "docker",
    getUrl: "https://www.docker.com/products/docker-desktop/",
    defaultOn: false,
  },
  { id: "kubernetes", install: "headlamp", getUrl: "https://headlamp.dev/", defaultOn: false },
];

export type ToolState =
  /** Already there: on, locked, "Installed". */
  | "installed"
  /** A toggle. */
  | "installable"
  /** Not installable by Jarvis (needs root, no package manager): a "Get ..." link. */
  | "link";

export function toolState(id: ToolId, statuses: readonly PrerequisiteStatus[]): ToolState {
  const def = TOOLS.find((tool) => tool.id === id);
  const status = statuses.find((candidate) => candidate.id === def?.install);
  if (status?.installed === true) return "installed";
  return status?.installable === true ? "installable" : "link";
}

/** Which tools start switched on: those already installed, and the default-on
 *  ones Jarvis can install. */
export function initialToolSelection(statuses: readonly PrerequisiteStatus[]): Set<ToolId> {
  const on = new Set<ToolId>();
  for (const tool of TOOLS) {
    const state = toolState(tool.id, statuses);
    if (state === "installed" || (state === "installable" && tool.defaultOn)) on.add(tool.id);
  }
  return on;
}

/** The installs a selection means: switched-on, installable, not yet installed. */
export function toolInstallIds(
  selection: ReadonlySet<ToolId>,
  statuses: readonly PrerequisiteStatus[],
): PrerequisiteId[] {
  return TOOLS.filter(
    (tool) => selection.has(tool.id) && toolState(tool.id, statuses) === "installable",
  ).map((tool) => tool.install);
}

// ------------------------------------------------------------ install queue

export type InstallState = "queued" | "running" | "done" | "failed";

export type QueueSnapshot = {
  items: readonly { id: PrerequisiteId; state: InstallState; detail?: string }[];
  /** What is being installed now. */
  current: PrerequisiteId | undefined;
  /** 1-based position of the current item within this batch. */
  position: number;
  /** Items in this batch: queued, running or finished since the queue was last idle. */
  total: number;
  /** The running item's percentage, only when its output said one. */
  percent: number | undefined;
  /** Anything queued or running. */
  active: boolean;
};

export type InstallResult = { ok: boolean; detail?: string };

/** The last "NN%" in a chunk of install output, if there is one. */
export function parsePercent(chunk: string): number | undefined {
  let found: number | undefined;
  for (const match of chunk.matchAll(/(\d{1,3}(?:\.\d+)?)\s*%/g)) {
    const value = Number(match[1]);
    if (Number.isFinite(value) && value >= 0 && value <= 100) found = Math.floor(value);
  }
  return found;
}

/**
 * One sequential install queue, shared by every step.
 *
 * Installs run one at a time, in the order they were asked for. Asking for
 * something already queued, running or installed is a no-op; asking for
 * something that failed runs it again — which is what Retry is. Output is
 * tagged with the id main is installing, and only the running item's counts.
 * It outlives the wizard: the status bar reads it after the overlay is gone.
 */
export class InstallQueue {
  private readonly entries = new Map<
    PrerequisiteId,
    { state: InstallState; detail?: string; inBatch: boolean }
  >();
  private readonly order: PrerequisiteId[] = [];
  private running: PrerequisiteId | undefined;
  private percent: number | undefined;
  private draining = false;
  private readonly listeners = new Set<(snapshot: QueueSnapshot) => void>();

  constructor(private readonly run: (id: PrerequisiteId) => Promise<InstallResult>) {}

  subscribe(listener: (snapshot: QueueSnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  stateOf(id: PrerequisiteId): InstallState | undefined {
    return this.entries.get(id)?.state;
  }

  /** Queues what is not already queued, running or done. Returns whether anything was added. */
  enqueue(ids: readonly PrerequisiteId[]): boolean {
    let added = false;
    for (const id of ids) {
      const existing = this.entries.get(id);
      if (existing !== undefined && existing.state !== "failed") continue;
      if (!this.active()) this.startBatch();
      this.entries.set(id, { state: "queued", inBatch: true });
      if (!this.order.includes(id)) this.order.push(id);
      added = true;
    }
    if (added) {
      this.emit();
      void this.drain();
    }
    return added;
  }

  retry(id: PrerequisiteId): boolean {
    return this.entries.get(id)?.state === "failed" ? this.enqueue([id]) : false;
  }

  /** Output from the installer. `id` is what main says it is installing: a
   *  line from some other screen's install is not this item's progress. */
  noteOutput(chunk: string, id?: PrerequisiteId | string): void {
    if (this.running === undefined) return;
    if (id !== undefined && id !== this.running) return;
    const percent = parsePercent(chunk);
    if (percent === undefined || percent === this.percent) return;
    this.percent = percent;
    this.emit();
  }

  snapshot(): QueueSnapshot {
    const inBatch = this.order.filter((id) => this.entries.get(id)?.inBatch === true);
    const finished = inBatch.filter((id) => {
      const state = this.entries.get(id)?.state;
      return state === "done" || state === "failed";
    }).length;
    return {
      items: this.order.map((id) => ({
        id,
        state: this.entries.get(id)?.state ?? "queued",
        ...(this.entries.get(id)?.detail === undefined
          ? {}
          : { detail: this.entries.get(id)?.detail as string }),
      })),
      current: this.running,
      position: Math.min(inBatch.length, finished + 1),
      total: inBatch.length,
      percent: this.running === undefined ? undefined : this.percent,
      active: this.active(),
    };
  }

  private active(): boolean {
    for (const entry of this.entries.values()) {
      if (entry.state === "queued" || entry.state === "running") return true;
    }
    return false;
  }

  /** A new batch begins when the queue was idle: "n of m" counts from one again. */
  private startBatch(): void {
    for (const entry of this.entries.values()) entry.inBatch = false;
  }

  private emit(): void {
    const snapshot = this.snapshot();
    for (const listener of [...this.listeners]) listener(snapshot);
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      for (;;) {
        const next = this.order.find((id) => this.entries.get(id)?.state === "queued");
        if (next === undefined) break;
        const entry = this.entries.get(next);
        if (entry === undefined) break;
        entry.state = "running";
        this.running = next;
        this.percent = undefined;
        this.emit();
        let result: InstallResult;
        try {
          result = await this.run(next);
        } catch (error) {
          result = { ok: false, detail: error instanceof Error ? error.message : String(error) };
        }
        entry.state = result.ok ? "done" : "failed";
        if (result.ok) delete entry.detail;
        else if (result.detail !== undefined) entry.detail = result.detail;
        this.running = undefined;
        this.percent = undefined;
        this.emit();
      }
    } finally {
      this.draining = false;
    }
  }
}

// ------------------------------------------------------------- the Done chips

export type ChipState = "done" | "pending" | "later" | "failed";

export type ChipKey =
  | "claude"
  | "codex"
  | "speech"
  | "voiceEn"
  | "voiceAr"
  | "projects"
  | "editor"
  | "database"
  | "docker"
  | "kubernetes"
  | "people"
  | "phone";

export type Chip = {
  key: ChipKey;
  state: ChipState;
  count?: number;
  /** What Retry puts back on the queue. */
  retry?: PrerequisiteId;
  /** The GitHub login, for People. */
  detail?: string;
  /** Installed, but not usable until the user does something in Settings. */
  addInSettings?: true;
  /** Not installed and not Jarvis's to install: nothing to retry. */
  missing?: true;
  /** The prerequisites check did not answer: Retry looks again. */
  unknown?: true;
};

export type Outcomes = {
  statuses: readonly PrerequisiteStatus[];
  queue: ReadonlyMap<PrerequisiteId, InstallState>;
  voice: VoiceChoice;
  voiceVisited: boolean;
  projectsAdded: number;
  tools: ReadonlySet<ToolId>;
  signedInAs: string | undefined;
  phoneReady: boolean;
  /** The `agents:` entries, to tell an installed Codex from a usable one. */
  registered?: readonly RegisteredAgent[];
};

function installChip(
  key: ChipKey,
  id: PrerequisiteId,
  outcomes: Pick<Outcomes, "statuses" | "queue">,
  wanted: boolean,
): Chip | undefined {
  const queued = outcomes.queue.get(id);
  const installed = outcomes.statuses.find((status) => status.id === id)?.installed === true;
  if (queued === "failed") return { key, state: "failed", retry: id };
  if (queued === "queued" || queued === "running") return { key, state: "pending" };
  if (queued === "done" || installed) return { key, state: "done" };
  return wanted ? { key, state: "later" } : undefined;
}

/** What the Done step reports, from what actually happened: green for done,
 *  blue for still installing, "later" for what was skipped, red with Retry for
 *  what failed. Anything the user never asked for and never had is not listed. */
export function doneChips(outcomes: Outcomes): Chip[] {
  const chips: Chip[] = [];
  const push = (chip: Chip | undefined): void => {
    if (chip !== undefined) chips.push(chip);
  };
  // The one required tool: missing is red with Install, never a calm "later".
  const claude = installChip("claude", "agent", outcomes, true);
  const agentStatus = outcomes.statuses.find((candidate) => candidate.id === "agent");
  if (agentStatus === undefined && claude?.state === "later") {
    // The check failed or has not answered: that is not "not installed".
    push({ key: "claude", state: "failed", unknown: true });
  } else if (claude?.state === "later") {
    const status = agentStatus;
    push(
      status?.installable === true
        ? { key: "claude", state: "failed", retry: "agent" }
        : { key: "claude", state: "failed", missing: true },
    );
  } else {
    push(claude);
  }
  const codex = installChip("codex", "codex", outcomes, false);
  if (codex?.state === "done" && outcomes.registered !== undefined) {
    const known = outcomes.registered.some((entry) => commandName(entry.command) === "codex");
    push(known ? codex : { key: "codex", state: "later", addInSettings: true });
  } else {
    push(codex);
  }
  if (outcomes.voiceVisited) {
    const speech = speechState(outcomes.statuses, outcomes.queue);
    push(
      speech.state === "ready"
        ? { key: "speech", state: "done" }
        : speech.state === "failed"
          ? { key: "speech", state: "failed", retry: speech.id }
          : speech.state === "pending"
            ? { key: "speech", state: "pending" }
            : { key: "speech", state: "later" },
    );
    const engineFailed = voiceEngineFailed(outcomes.queue);
    for (const [key, id, wanted] of [
      ["voiceEn", "voice-en", outcomes.voice.en],
      ["voiceAr", "voice-ar", outcomes.voice.ar],
    ] as const) {
      const chip = installChip(key, id, outcomes, wanted);
      // A voice that downloaded but whose engine did not install cannot speak.
      push(
        chip?.state === "done" && engineFailed === "piper"
          ? { key, state: "failed", retry: "piper" }
          : chip,
      );
    }
  }
  chips.push(
    outcomes.projectsAdded > 0
      ? { key: "projects", state: "done", count: outcomes.projectsAdded }
      : { key: "projects", state: "later" },
  );
  for (const tool of TOOLS) {
    push(installChip(tool.id, tool.install, outcomes, outcomes.tools.has(tool.id)));
  }
  chips.push(
    outcomes.signedInAs === undefined
      ? { key: "people", state: "later" }
      : { key: "people", state: "done", detail: outcomes.signedInAs },
  );
  chips.push({ key: "phone", state: outcomes.phoneReady ? "done" : "later" });
  return chips;
}

/** Splits "First, your *agents*." into plain and emphasised runs. */
export function emphasisRuns(text: string): { text: string; em: boolean }[] {
  const runs: { text: string; em: boolean }[] = [];
  text.split("*").forEach((part, index) => {
    if (part !== "") runs.push({ text: part, em: index % 2 === 1 });
  });
  return runs;
}
