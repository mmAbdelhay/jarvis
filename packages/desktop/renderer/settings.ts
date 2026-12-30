import { openSetup } from "./setup.js";
import { environmentDatabases } from "./settings-databases.js";
import {
  prepareContextSettings,
  renderContextSettings,
  openEnvironmentSettings,
} from "./settings-context.js";
import { action, element, t } from "./context-ui.js";
import {
  projectContexts,
  contextList,
  contextPath,
  localConnections,
} from "../src/project-context.js";
import { SHOW_WELCOME_EVENT, withProjects } from "./welcome-model.js";
import type { AgentConfig, ProviderVendor, ReviewsConfig, RoutingRule } from "@jarvis/core";
import type {
  ChatDriver,
  ChatEntry,
  ContainerFacts,
  DbGateConnection,
  DbGateEngine,
  DockerEntry,
  EditorRoot,
} from "@jarvis/platform";
import type { AwakeConfig, JarvisConfig, WorkspaceConfig, WorkspaceLayout } from "../src/config.js";
import type { AwakeStatus } from "../src/keep-awake.js";
import { latestAwakeStatus, onAwakeStatusChange } from "./keep-awake.js";
import type { ReviewStatus } from "../src/review-service.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { PERSONAL_PROJECT } from "../src/personal.js";
import type { BindChoice, OwnerStatus, RemoteDeviceStatus, RemoteStatus } from "@jarvis/remote";
import {
  isMeshAddress,
  isVirtualInterface,
  primaryBindChoices,
  proposedBindAddress,
} from "./remote-bind.js";
import { latestRemoteStatus, onRemoteStatusChange, withNameInBdi } from "./remote-status.js";
import { remoteDeviceClient, remoteWebState, remoteWebUrl } from "../src/remote-web.js";
import { encodeQr, qrToCanvas } from "./vendor/qr.js";
import { fingerprintTailFromUri } from "./pairing-tail.js";
import {
  openDevices,
  openPhoneAccess,
  renderPhoneSync,
  wirePhoneSettings,
} from "./phone-settings.js";
import { openMoveWork } from "./move-work.js";
import { openPhoneWork } from "./phone-work.js";
import { syncPrayerSettings } from "./prayer.js";
import {
  type ProjectTrackerButtons,
  createProjectTrackerButtons,
} from "./settings-project-tracker.js";
import {
  renderTrackerSettings,
  type TrackerSettingsOpen,
  type TrackerSettingsView,
} from "./settings-tracker.js";
import { mountFirebaseSettings } from "./push-firebase-settings.js";
import { setTerminalFontBase } from "./terminal-font.js";
import { isTerminalFontSize } from "../src/terminal-font-size.js";
import { TREE_SCALE_MAX, TREE_SCALE_MIN, TREE_SCALE_STEP } from "../src/tree-scale.js";

// Settings' own route. One in-memory draft, edited in place and re-rendered
// wholesale on every mutation — every field commits on "change" (blur or
// Enter), never on "input", so a full re-render never steals focus out from
// under a keystroke in progress.
//
// There is no Save button. A change is written the moment it is committed
// (scheduleAutosave), the status line says so, and Undo puts the previous
// config back. The page used to be two systems at once — most fields waited
// in a draft for a Save that nothing reminded you to press, while the
// remote and background switches applied on touch — and the only way to
// back out of an edit was to leave the page. No innerHTML anywhere in this file, same
// discipline as every other renderer module: config values are locally
// authored, but there is no reason to be the one file that breaks the rule.

const $ = (id: string): HTMLElement => {
  const element = document.getElementById(id);
  if (element === null) throw new Error(`Missing element #${id}`);
  return element;
};

let draft: JarvisConfig | undefined;
/** What the file holds as far as this page knows: the last config read or
 *  successfully saved. The draft differing from it is what "unsaved" means. */
let savedBaseline: JarvisConfig | undefined;
/** The config as it stood when Settings was first opened in this run of the
 *  app — what the services built at startup are still running on. Restart is
 *  offered while a startup-only key differs from it, and stops being offered
 *  if the change is undone. */
let restartBaseline: JarvisConfig | undefined;
/** Configs to go back to, oldest first: the baseline as it stood before each
 *  save made from this visit. Emptied when Settings is reopened, because a
 *  snapshot from an earlier visit may predate a change made elsewhere. */
let undoStack: JarvisConfig[] = [];
/** True while the save in flight is an Undo, which must not become a step
 *  Undo can itself go back to. */
let undoing = false;
let autosaveQueued = false;
let saveInFlight = false;
/** A change arrived while a save was in flight; save once more after it. */
let saveAgain = false;
/** One listener for the app's lifetime, however often initSettings runs. */
let autosaveWired = false;

/** The bridge's own status, distinct from `draft.remote` (the config the
 *  user is editing): this is what it is actually doing right now — closed
 *  by default until either latestRemoteStatus() or a real remoteStatus()
 *  call supplies one. */
const DEFAULT_REMOTE_STATUS: RemoteStatus = {
  enabled: false,
  listening: undefined,
  pairing: { kind: "closed" },
  devices: [],
  problem: undefined,
  // M11 Task 2 minimal compile fix (Task 4 owns the real desktop wiring).
  sidecarProxy: "off",
  tailnet: { kind: "off" },
};
let remoteStatusCache: RemoteStatus | undefined;

/** Phase 0: the owner account as last read from `remote:ownerStatus` —
 *  undefined until the first read lands (or when it failed), which the
 *  Enable gate treats as "no password": closed until proven otherwise. */
let ownerStatusCache: OwnerStatus | undefined;
/** Whether the change-password form is showing (it always shows while no
 *  password exists yet). */
let ownerFormOpen = false;
/** True while a set/change/delete/sign-out round trip is in flight. */
let ownerBusy = false;
/** The owner block's last outcome line — never carries a password. */
let ownerMessage: { text: string; warning: boolean } | undefined;
/** `RemoteStatus.ownerVersion` as last pushed: a change means the owner
 *  account changed remotely (a passkey registered from a phone). */
let lastOwnerVersion: number | undefined;

// The pairing QR: rendered at a small internal resolution and scaled up to
// its fixed 176px CSS box (styles.css, image-rendering: pixelated) rather
// than one canvas pixel per module — a version-10 code is 65 modules wide
// including the quiet zone, and 3px/module keeps the browser's upscaling
// crisp without a huge backing bitmap.
const QR_MODULE_PX = 3;
const QR_QUIET_ZONE_MODULES = 4;

/** Called once, at app start (app.ts), same as initWorkspace — wires the
 *  static single-field controls and the three "+ Add" buttons. openSettings
 *  (below) only ever fetches and renders; it is called every time the
 *  Settings nav button is clicked, and must never re-attach listeners to
 *  elements that already have them. */
/** The section nav: one section is on screen at a time, the one whose link
 *  was last chosen. The links stay real anchors to their sections, so each
 *  names what it shows; the click is handled here rather than followed,
 *  because there is no longer one long page to jump within. */
function wireSettingsNav(): void {
  // Looked up without `$()`: the test harness lays down sections without the
  // nav around them, and a missing heading must not stop the page.
  for (const group of ["app", "agents", "projects", "voice", "devices"] as const) {
    const heading = document.getElementById(`settings-nav-group-${group}`);
    if (heading !== null) {
      heading.textContent = MESSAGES.settingsNavGroup(group, PRIMARY_LANGUAGE);
    }
  }
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".settings-nav-link")];
  const show = (link: HTMLAnchorElement): void => {
    const target = link.getAttribute("href")?.slice(1);
    for (const other of links) {
      const on = other === link;
      other.classList.toggle("settings-nav-link--on", on);
      if (on) other.setAttribute("aria-current", "page");
      else other.removeAttribute("aria-current");
    }
    for (const section of document.querySelectorAll<HTMLElement>(".settings-section")) {
      section.classList.toggle("settings-section--on", section.id === target);
    }
    document.querySelector(".settings-body")?.scrollTo?.(0, 0);
  };
  for (const link of links) {
    link.addEventListener("click", (event) => {
      event.preventDefault();
      show(link);
    });
  }
  const first = links.find((link) => link.classList.contains("settings-nav-link--on")) ?? links[0];
  if (first !== undefined) show(first);
}

export function initSettings(): void {
  wireStaticFields();
  wireSettingsNav();
  restartBaseline = undefined;
  // Every committed edit raises `change` or is a click (add, remove, a
  // checklist's confirm), and each field's own listener has already updated
  // the draft by the time the event bubbles here. One listener therefore
  // covers every control on the page, including ones added later; a draft
  // that turns out equal to what is saved is not written.
  if (!autosaveWired) {
    autosaveWired = true;
    for (const type of ["change", "click"]) {
      document.addEventListener(type, (event) => {
        const view = document.getElementById("view-settings");
        const target = event.target instanceof Node ? event.target : null;
        // Settings → Tracker writes through its own channels at once and never edits the
        // draft, so nothing inside it is a jarvis.yaml edit.
        // Phone access writes through access:set the same way.
        if (
          target !== null &&
          (document.getElementById("settings-tracker")?.contains(target) ||
            document.getElementById("settings-phone-access")?.contains(target))
        ) {
          return;
        }
        if (view === null || (target !== null && view.contains(target))) {
          scheduleAutosave();
        }
      });
    }
  }
  wirePhoneSettings(() => (remoteStatusCache ?? DEFAULT_REMOTE_STATUS).devices);
  // Keep awake: the topbar button or a phone may change the mode while
  // Settings is open. A field the user has not touched follows it, so a
  // later Save does not put the old value back; the status line redraws.
  stopAwakeListener?.();
  stopAwakeListener = onAwakeStatusChange((status) => {
    followAwakeStatus(status);
    renderAwakeStatus();
  });
  // Reopens the prerequisites screen. It shows itself on a first run and
  // when something required is missing; this is how a user reaches it the
  // rest of the time — after installing a tool, or to see what a tab wants.
  // Moved here from openSettings (M3 carry-over): openSettings runs on every
  // nav click, and a listener re-attached there would fire once per past
  // visit to the route.
  $("settings-tools").addEventListener("click", () => {
    void openSetup(window.jarvis);
  });
  // The welcome wizard, any time. Asked for by event rather than by import:
  // welcome.ts imports this module (it writes projects through it), and a
  // second import the other way would be a cycle.
  const welcomeButton = document.getElementById("settings-welcome");
  if (welcomeButton !== null) {
    welcomeButton.textContent = MESSAGES.welcomeText("settingsWelcome", PRIMARY_LANGUAGE);
    welcomeButton.title = MESSAGES.welcomeText("settingsWelcomeHint", PRIMARY_LANGUAGE);
    welcomeButton.addEventListener("click", () => {
      window.dispatchEvent(new Event(SHOW_WELCOME_EVENT));
    });
  }
  // Attached once, for the app's lifetime — not per openSettings — so it
  // never stacks. It re-renders only the pair area and the device list:
  // a push can arrive while some other Settings field is mid-edit, and a
  // full renderSettings() would blow that away.
  onRemoteStatusChange((status) => {
    remoteStatusCache = status;
    renderRemotePairArea();
    renderPairedDevices();
    void renderPhoneSync(status.devices);
    if (status.ownerVersion !== undefined && status.ownerVersion !== lastOwnerVersion) {
      lastOwnerVersion = status.ownerVersion;
      void refreshOwnerPasskeys();
    }
  });
}

export async function openSettings(): Promise<void> {
  clearSaveStatus();
  otherBindPicked = false;
  revokeAsking = undefined;
  revokedName = undefined;
  // Whatever remote-status.ts already knows, shown immediately — the pair
  // area and device list do not wait on a fresh round trip to draw.
  remoteStatusCache = latestRemoteStatus();
  draft = await window.jarvis.getSettings();
  prepareContextSettings(draft);
  tailnetDraftStale = false;
  savedBaseline = structuredClone(draft);
  restartBaseline ??= structuredClone(draft);
  undoStack = [];
  renderSaveState();
  ownerFormOpen = false;
  ownerBusy = false;
  ownerMessage = undefined;
  // Awaited before the first render so the Enable switch is never drawn
  // enabled and then snapped shut a moment later.
  await refreshOwnerStatus();
  // Reopening Settings re-reads the tracker (PT reloads each Settings screen on mount); the
  // first open mounts it inside renderSettings, which reads it already.
  const trackerWasMounted =
    trackerView !== undefined && trackerHost === document.getElementById("settings-tracker");
  renderSettings();
  if (trackerWasMounted) void trackerView?.reload();
  void projectTrackers?.load();

  void loadVoices();
  void loadReviewsStatus();
  void loadBindChoices();
  // Then refreshed: remoteStatus() is a pull, distinct from the onRemoteStatus
  // push above — a value paired or revoked from a phone while this window
  // was elsewhere is otherwise not visible until the next push.
  try {
    remoteStatusCache = await window.jarvis.remoteStatus();
  } catch {
    // The cached value (from latestRemoteStatus(), or default-closed) stands.
  }
  renderRemotePairArea();
  renderPairedDevices();
  openDevices();
  void openPhoneAccess();
  void openMoveWork();
  void openPhoneWork();
  void renderPhoneSync((remoteStatusCache ?? DEFAULT_REMOTE_STATUS).devices);
}

function renderSettings(): void {
  if (draft === undefined) return;
  syncPrayerSettings(draft.prayer);
  renderAgents();
  renderRouting();
  renderProjects();
  renderDatabases();
  renderEditors();
  renderDocker();
  renderChat();
  renderBrain();
  renderVoice();
  renderTerminal();
  renderBrowser();
  renderWorkspaceLayout();
  renderWhisper();
  renderRemote();
  renderReviews();
  renderTracker();
  renderAwake();
}

// Tracker (PR Tracker port, Task 10): its own module, mounted once and kept. It writes through
// the tracker channels at once and never touches `draft`, so renderSettings' wholesale redraws
// (one per draft edit) must not rebuild it: that would drop a half-filled tracker form. Looked up
// without `$()`, like Reviews: the test harness lays down Settings without this section.
let trackerView: TrackerSettingsView | undefined;
let trackerHost: HTMLElement | undefined;

function renderTracker(): void {
  const host = document.getElementById("settings-tracker");
  if (host === null) return;
  const title = MESSAGES.trackerSettingsUi(PRIMARY_LANGUAGE).title;
  const heading = document.getElementById("settings-tracker-title");
  if (heading !== null) heading.textContent = title;
  const navLink = document.getElementById("settings-nav-tracker");
  if (navLink !== null) navLink.textContent = title;
  if (trackerView !== undefined && trackerHost === host) return;
  trackerHost = host;
  trackerView = renderTrackerSettings(host, window.jarvis);
}

function renderTerminal(): void {
  if (draft === undefined) return;
  ($("settings-terminal-font-size") as HTMLInputElement).value = String(draft.terminal.fontSize);
}

function renderBrowser(): void {
  if (draft === undefined) return;
  ($("settings-allow-popups") as HTMLInputElement).checked = draft.browser.allowPopups;
  ($("settings-terminal-links-internal") as HTMLInputElement).checked =
    draft.browser.openTerminalLinksInternally;
  ($("settings-browser-homepage") as HTMLInputElement).value = draft.browser.homePage ?? "";
}

function renderWorkspaceLayout(): void {
  if (draft === undefined) return;
  ($("settings-workspace-layout") as HTMLSelectElement).value = draft.workspace.layout;
  renderTreeScale(draft.workspace);
}

function renderTreeScale({ layout, treeScale }: WorkspaceConfig): void {
  $("settings-tree-scale-row").hidden = layout !== "vertical";
  const offered = new Set<number>();
  for (let scale = TREE_SCALE_MIN; scale <= TREE_SCALE_MAX; scale += TREE_SCALE_STEP) {
    offered.add(scale);
  }
  // jarvis.yaml may hold a size between two steps; without an option of its
  // own the field would show empty.
  offered.add(treeScale);
  const select = $("settings-tree-scale") as HTMLSelectElement;
  select.replaceChildren(
    ...[...offered]
      .sort((a, b) => a - b)
      .map((scale) => {
        const option = document.createElement("option");
        option.value = String(scale);
        option.textContent = MESSAGES.settingsTreeScaleOption(scale, PRIMARY_LANGUAGE);
        return option;
      }),
  );
  select.value = String(treeScale);
}

// ---------------------------------------------------------- Keep awake
//
// Keep awake (Task 18): mode, the simulated-input fallback and its idle
// threshold, committed into the draft on "change" like every section and
// written by Save. The status line is the core's own awake:status, kept
// current by renderer/keep-awake.ts.

const AWAKE_DEFAULTS: AwakeConfig = { mode: "off", simulateInput: false, idleSeconds: 240 };
const AWAKE_MODE_ORDER: readonly AwakeConfig["mode"][] = ["off", "on", "agents"];
let stopAwakeListener: (() => void) | undefined;

function awakeDraft(): AwakeConfig | undefined {
  if (draft === undefined) return undefined;
  draft.awake ??= { ...AWAKE_DEFAULTS };
  return draft.awake;
}

/** A pushed mode/fallback replaces an untouched draft field (and its
 *  baseline), never one the user has changed and not saved yet. */
function followAwakeStatus(status: AwakeStatus): void {
  if (draft === undefined || savedBaseline === undefined) return;
  const current = draft.awake ?? AWAKE_DEFAULTS;
  const baseline = savedBaseline.awake ?? AWAKE_DEFAULTS;
  const next = { ...current };
  const nextBaseline = { ...baseline };
  let changed = false;
  if (current.mode === baseline.mode && current.mode !== status.mode) {
    next.mode = status.mode;
    nextBaseline.mode = status.mode;
    changed = true;
  }
  if (
    current.simulateInput === baseline.simulateInput &&
    current.simulateInput !== status.simulateInput
  ) {
    next.simulateInput = status.simulateInput;
    nextBaseline.simulateInput = status.simulateInput;
    changed = true;
  }
  if (!changed) return;
  draft.awake = next;
  savedBaseline.awake = nextBaseline;
  // Only the two controls that changed: a rebuild would lose an
  // idle-seconds edit still being typed.
  const mode = document.getElementById("settings-awake-mode");
  if (mode instanceof HTMLSelectElement) mode.value = next.mode;
  const simulate = document.getElementById("settings-awake-simulate");
  if (simulate instanceof HTMLInputElement) simulate.checked = next.simulateInput;
}

function renderAwakeStatus(): void {
  const line = document.getElementById("settings-awake-status");
  if (line === null) return;
  const status = latestAwakeStatus();
  line.textContent =
    status === undefined ? "" : MESSAGES.awakeSettingsStatus(status, PRIMARY_LANGUAGE);
  line.classList.toggle(
    "settings-awake-status--warn",
    status?.simulateInput === true && status.inputState === "needs-permission",
  );
}

function renderAwake(): void {
  const host = document.getElementById("settings-awake");
  if (host === null || draft === undefined) return;
  const language = PRIMARY_LANGUAGE;
  const title = document.getElementById("settings-awake-title");
  if (title !== null) title.textContent = MESSAGES.awakeSettingsTitle(language);
  const cfg = draft.awake ?? AWAKE_DEFAULTS;
  const mac = window.jarvis.platform === "darwin";

  const mode = document.createElement("select");
  mode.id = "settings-awake-mode";
  for (const value of AWAKE_MODE_ORDER) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = MESSAGES.awakeModeName(value, language);
    mode.append(option);
  }
  mode.value = cfg.mode;
  mode.addEventListener("change", () => {
    const section = awakeDraft();
    const value = AWAKE_MODE_ORDER.find((m) => m === mode.value);
    if (section === undefined || value === undefined) return;
    section.mode = value;
    clearSaveStatus();
  });

  const simulate = reviewsSwitch(
    "settings-awake-simulate",
    cfg.simulateInput,
    MESSAGES.awakeSettingsSimulate(language),
    (on) => {
      const section = awakeDraft();
      if (section !== undefined) section.simulateInput = on;
    },
  );
  const simulateInput = simulate.querySelector("input");
  if (simulateInput !== null) simulateInput.disabled = !mac;

  const idle = document.createElement("input");
  idle.type = "number";
  idle.id = "settings-awake-idle";
  idle.min = "60";
  idle.max = "3600";
  idle.step = "1";
  idle.value = String(cfg.idleSeconds);
  idle.addEventListener("change", () => {
    const section = awakeDraft();
    if (section === undefined) return;
    const typed = Number(idle.value);
    const seconds = Number.isFinite(typed)
      ? Math.min(3600, Math.max(60, Math.round(typed)))
      : section.idleSeconds;
    section.idleSeconds = seconds;
    idle.value = String(seconds);
    clearSaveStatus();
  });

  const status = document.createElement("div");
  status.id = "settings-awake-status";
  status.className = "settings-awake-status";

  host.replaceChildren(
    reviewsField(MESSAGES.awakeSettingsMode(language), mode, mode.id),
    reviewsField(MESSAGES.awakeSettingsSimulate(language), simulate),
    ...(mac ? [] : [reviewsNote(MESSAGES.awakeSettingsMacOnly(language))]),
    reviewsField(MESSAGES.awakeSettingsIdle(language), idle, idle.id),
    reviewsNote(MESSAGES.awakeSettingsIdleNote(language)),
    status,
  );
  renderAwakeStatus();
}

// ------------------------------------------------------------- Reviews
//
// Reviews (Task 12): the whole section is built here, from MESSAGES (it is
// bilingual), into #settings-reviews. Every field commits into the draft
// on "change", like every other section; Save writes it. The gh line and
// the repo list are redrawn on their own when reviews:status answers, so
// that answer never rebuilds a field mid-edit.

/** DEFAULT_REVIEWS_CONFIG (@jarvis/core), restated: the renderer may only
 *  type-import a workspace package. A fresh object every call. */
function defaultReviews(): ReviewsConfig {
  return {
    enabled: true,
    intervalSeconds: 60,
    repos: {},
    authors: [],
    requireText: "",
    ignoreBots: true,
    autoLink: true,
    batchSeconds: 30,
    trust: "collaborators",
    notify: {
      comment: true,
      queued: true,
      requested: true,
      ciFailed: true,
      approved: true,
      conflicts: true,
      stale: true,
    },
    quietHours: null,
  };
}

/** What reviews:status last said — undefined until it answers. */
let reviewsStatusCache: ReviewStatus | undefined;
/** Repositories reviews:list and reviews:status have named. */
let reviewsSeenRepos: string[] = [];

/** The draft's reviews section, created from the defaults on first edit. */
function reviewsDraft(): ReviewsConfig | undefined {
  if (draft === undefined) return undefined;
  draft.reviews ??= defaultReviews();
  return draft.reviews;
}

async function loadReviewsStatus(): Promise<void> {
  try {
    reviewsStatusCache = await window.jarvis.reviewsStatus();
  } catch {
    reviewsStatusCache = undefined;
  }
  let listed: Awaited<ReturnType<typeof window.jarvis.reviewsList>> = [];
  try {
    listed = await window.jarvis.reviewsList();
  } catch {
    listed = [];
  }
  reviewsSeenRepos = [
    ...(reviewsStatusCache?.repos ?? []),
    ...listed.map((entry) => entry.pr.repo),
    ...Object.keys(reviewsStatusCache?.repoErrors ?? {}),
  ];
  renderReviewsGh();
  renderReviewsRepos();
}

function reviewsField(label: string, control: Node, forId?: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "settings-field";
  const caption = document.createElement(forId === undefined ? "span" : "label");
  caption.textContent = label;
  if (caption instanceof HTMLLabelElement && forId !== undefined) caption.htmlFor = forId;
  row.append(caption, control);
  return row;
}

function reviewsNote(text: string, id?: string): HTMLElement {
  const note = document.createElement("div");
  note.className = "settings-note";
  if (id !== undefined) note.id = id;
  note.textContent = text;
  return note;
}

function reviewsSwitch(
  id: string,
  checked: boolean,
  label: string,
  onChange: (checked: boolean) => void,
): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "settings-switch";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.id = id;
  input.checked = checked;
  input.setAttribute("aria-label", label);
  input.addEventListener("change", () => {
    onChange(input.checked);
    clearSaveStatus();
  });
  const track = document.createElement("span");
  track.className = "settings-switch-track";
  track.setAttribute("aria-hidden", "true");
  wrap.append(input, track);
  return wrap;
}

function reviewsText(
  id: string,
  value: string,
  onChange: (value: string, input: HTMLInputElement) => void,
  placeholder?: string,
): HTMLInputElement {
  const input = document.createElement("input");
  input.type = "text";
  input.id = id;
  input.className = "mono";
  input.autocomplete = "off";
  input.value = value;
  if (placeholder !== undefined) input.placeholder = placeholder;
  input.addEventListener("change", () => {
    onChange(input.value, input);
    clearSaveStatus();
  });
  return input;
}

/** "a, @b ,, c" → ["a", "b", "c"]: GitHub logins, comma-separated. */
export function parseReviewAuthors(text: string): string[] {
  return text
    .split(",")
    .map((part) => part.trim().replace(/^@/, ""))
    .filter((part) => part !== "");
}

function renderReviews(): void {
  const host = document.getElementById("settings-reviews");
  if (host === null || draft === undefined) return;
  const language = PRIMARY_LANGUAGE;
  const title = document.getElementById("settings-reviews-title");
  if (title !== null) title.textContent = MESSAGES.reviewsSettingsTitle(language);
  const cfg = draft.reviews ?? defaultReviews();

  // gh: its state, and the two ways out of a bad one.
  const gh = document.createElement("span");
  gh.className = "settings-reviews-gh";
  const ghState = document.createElement("span");
  ghState.id = "settings-reviews-gh";
  const login = document.createElement("button");
  login.type = "button";
  login.id = "settings-reviews-login";
  login.className = "settings-add";
  login.textContent = MESSAGES.reviewsSettingsRunLogin(language);
  login.addEventListener("click", () => void runGhAuthLogin());
  const check = document.createElement("button");
  check.type = "button";
  check.id = "settings-reviews-check";
  check.className = "settings-add";
  check.textContent = MESSAGES.reviewsSettingsCheckAgain(language);
  check.addEventListener("click", () => {
    void Promise.resolve()
      .then(() => window.jarvis.reviewsPollNow())
      .then((outcome) => {
        // Inside the cooldown nothing was checked: say so rather than do nothing.
        checkNote.textContent =
          outcome?.ran === false
            ? MESSAGES.reviewsCheckCooldown(
                Math.max(1, Math.ceil((outcome.retryAt - Date.now()) / 1000)),
                language,
              )
            : "";
      })
      .catch(() => {})
      .then(() => loadReviewsStatus());
  });
  const checkNote = document.createElement("span");
  checkNote.id = "settings-reviews-check-note";
  gh.append(ghState, login, check, checkNote);

  const enabledState = document.createElement("span");
  enabledState.textContent = MESSAGES.reviewsSettingsOnOff(cfg.enabled, language);
  const listen = document.createElement("span");
  listen.className = "settings-reviews-inline";
  listen.append(
    reviewsSwitch(
      "settings-reviews-enabled",
      cfg.enabled,
      MESSAGES.reviewsSettingsListen(language),
      (on) => {
        const section = reviewsDraft();
        if (section === undefined) return;
        section.enabled = on;
        enabledState.textContent = MESSAGES.reviewsSettingsOnOff(on, language);
      },
    ),
    enabledState,
  );

  const interval = reviewsText(
    "settings-reviews-interval",
    String(cfg.intervalSeconds),
    (typed, input) => {
      const section = reviewsDraft();
      if (section === undefined) return;
      const seconds = Number(typed.trim());
      // A half-typed value never lands as NaN; range is Save's validation.
      if (typed.trim() !== "" && Number.isFinite(seconds)) section.intervalSeconds = seconds;
      input.value = String(section.intervalSeconds);
    },
  );
  interval.inputMode = "numeric";

  const repos = document.createElement("div");
  repos.id = "settings-reviews-repos";
  repos.className = "settings-reviews-repos";

  const authors = reviewsText(
    "settings-reviews-authors",
    cfg.authors.join(", "),
    (typed, input) => {
      const section = reviewsDraft();
      if (section === undefined) return;
      section.authors = parseReviewAuthors(typed);
      input.value = section.authors.join(", ");
    },
  );
  const require = reviewsText(
    "settings-reviews-require",
    cfg.requireText,
    (typed) => {
      const section = reviewsDraft();
      if (section !== undefined) section.requireText = typed.trim();
    },
    "@jarvis",
  );
  const trust = document.createElement("select");
  trust.id = "settings-reviews-trust";
  for (const value of ["collaborators", "anyone"] as const) {
    const option = document.createElement("option");
    option.value = value;
    option.textContent =
      value === "anyone"
        ? MESSAGES.reviewsTrustAnyone(language)
        : MESSAGES.reviewsTrustCollaborators(language);
    trust.append(option);
  }
  trust.value = cfg.trust;
  trust.addEventListener("change", () => {
    const section = reviewsDraft();
    if (section !== undefined)
      section.trust = trust.value === "anyone" ? "anyone" : "collaborators";
  });
  const quietTime = (id: string, value: string, which: "from" | "to"): HTMLInputElement => {
    const input = document.createElement("input");
    input.type = "time";
    input.id = id;
    input.value = value;
    input.addEventListener("change", () => {
      const section = reviewsDraft();
      if (section === undefined) return;
      const other = which === "from" ? quietTo.value : quietFrom.value;
      // Equal times are refused by Save; keep the field on its last good value.
      if (input.value === "" || input.value === other) {
        input.value = section.quietHours?.[which] ?? value;
        return;
      }
      if (section.quietHours !== null)
        section.quietHours = { ...section.quietHours, [which]: input.value };
      clearSaveStatus();
    });
    return input;
  };
  const quietFrom = quietTime(
    "settings-reviews-quiet-from",
    cfg.quietHours?.from ?? "22:00",
    "from",
  );
  const quietTo = quietTime("settings-reviews-quiet-to", cfg.quietHours?.to ?? "08:00", "to");
  const pushOn = cfg.notify.comment || cfg.notify.queued || cfg.notify.requested;

  host.replaceChildren(
    reviewsField(MESSAGES.reviewsSettingsGhLabel(language), gh),
    reviewsNote(MESSAGES.reviewsSettingsGhNote(language)),
    reviewsNote("", "settings-reviews-login-note"),
    reviewsField(MESSAGES.reviewsSettingsListen(language), listen),
    reviewsField(MESSAGES.reviewsSettingsInterval(language), interval, interval.id),
    reviewsField(MESSAGES.reviewsSettingsRepos(language), repos),
    reviewsNote(MESSAGES.reviewsSettingsReposNote(language)),
    reviewsField(MESSAGES.reviewsSettingsAuthors(language), authors, authors.id),
    reviewsNote(MESSAGES.reviewsSettingsAuthorsNote(language)),
    reviewsField(MESSAGES.reviewsSettingsRequire(language), require, require.id),
    reviewsField(
      MESSAGES.reviewsSettingsIgnoreBots(language),
      reviewsSwitch(
        "settings-reviews-ignore-bots",
        cfg.ignoreBots,
        MESSAGES.reviewsSettingsIgnoreBots(language),
        (on) => {
          const section = reviewsDraft();
          if (section !== undefined) section.ignoreBots = on;
        },
      ),
    ),
    reviewsField(
      MESSAGES.reviewsSettingsAutoLink(language),
      reviewsSwitch(
        "settings-reviews-auto-link",
        cfg.autoLink,
        MESSAGES.reviewsSettingsAutoLink(language),
        (on) => {
          const section = reviewsDraft();
          if (section !== undefined) section.autoLink = on;
        },
      ),
    ),
    reviewsField(MESSAGES.reviewsTrustLabel(language), trust, trust.id),
    reviewsNote(MESSAGES.reviewsSettingsDeliveryNote(cfg.batchSeconds, language)),
    reviewsField(
      MESSAGES.reviewsSettingsPush(language),
      reviewsSwitch(
        "settings-reviews-push",
        pushOn,
        MESSAGES.reviewsSettingsPush(language),
        (on) => {
          const section = reviewsDraft();
          if (section !== undefined) {
            section.notify = { ...section.notify, comment: on, queued: on, requested: on };
          }
        },
      ),
    ),
    reviewsNote(MESSAGES.reviewsSettingsPushNote(language)),
    ...(
      [
        ["ciFailed", "settings-reviews-notify-ci", MESSAGES.reviewsSettingsNotifyCi(language)],
        [
          "approved",
          "settings-reviews-notify-approved",
          MESSAGES.reviewsSettingsNotifyApproved(language),
        ],
        [
          "conflicts",
          "settings-reviews-notify-conflicts",
          MESSAGES.reviewsSettingsNotifyConflicts(language),
        ],
        ["stale", "settings-reviews-notify-stale", MESSAGES.reviewsSettingsNotifyStale(language)],
      ] as const
    ).map(([key, id, label]) =>
      reviewsField(
        label,
        reviewsSwitch(id, cfg.notify[key], label, (on) => {
          const section = reviewsDraft();
          if (section !== undefined) section.notify = { ...section.notify, [key]: on };
        }),
      ),
    ),
    reviewsField(
      MESSAGES.reviewsSettingsQuietHours(language),
      reviewsSwitch(
        "settings-reviews-quiet",
        cfg.quietHours !== null,
        MESSAGES.reviewsSettingsQuietHours(language),
        (on) => {
          const section = reviewsDraft();
          if (section === undefined) return;
          section.quietHours = on ? { from: quietFrom.value, to: quietTo.value } : null;
        },
      ),
    ),
    reviewsField(MESSAGES.reviewsSettingsQuietFrom(language), quietFrom, quietFrom.id),
    reviewsField(MESSAGES.reviewsSettingsQuietTo(language), quietTo, quietTo.id),
    reviewsNote(MESSAGES.reviewsSettingsQuietNote(language)),
  );
  renderReviewsGh();
  renderReviewsRepos();
}

function renderReviewsGh(): void {
  const state = document.getElementById("settings-reviews-gh");
  if (state === null) return;
  const gh = reviewsStatusCache?.gh ?? null;
  const kind = gh === null ? "unknown" : gh.kind;
  const login = gh !== null && gh.kind === "ok" ? gh.login : "";
  state.textContent = MESSAGES.reviewsSettingsGhState(kind, login, PRIMARY_LANGUAGE);
  state.className = `settings-reviews-gh-state settings-reviews-gh-state--${kind}`;
  const button = document.getElementById("settings-reviews-login");
  if (button !== null) button.hidden = kind === "ok" || kind === "unreachable";
}

function renderReviewsRepos(): void {
  const host = document.getElementById("settings-reviews-repos");
  if (host === null || draft === undefined) return;
  const cfg = draft.reviews ?? defaultReviews();
  const byLower = new Map<string, string>();
  for (const repo of [...Object.keys(cfg.repos), ...reviewsSeenRepos]) {
    if (!byLower.has(repo.toLowerCase())) byLower.set(repo.toLowerCase(), repo);
  }
  const repos = [...byLower.values()].sort((a, b) => a.localeCompare(b));
  host.replaceChildren();
  if (repos.length === 0) {
    host.append(reviewsNote(MESSAGES.reviewsSettingsReposEmpty(PRIMARY_LANGUAGE)));
    return;
  }
  for (const repo of repos) {
    const label = document.createElement("label");
    label.className = "settings-reviews-repo mono";
    const box = document.createElement("input");
    box.type = "checkbox";
    box.dataset["repo"] = repo;
    const key = Object.keys(cfg.repos).find((name) => name.toLowerCase() === repo.toLowerCase());
    box.checked = key === undefined ? true : cfg.repos[key] !== false;
    box.addEventListener("change", () => {
      const section = reviewsDraft();
      if (section === undefined) return;
      const existing = Object.keys(section.repos).find(
        (name) => name.toLowerCase() === repo.toLowerCase(),
      );
      section.repos[existing ?? repo] = box.checked;
      clearSaveStatus();
    });
    const name = document.createElement("span");
    name.textContent = repo;
    label.append(box, name);
    host.append(label);
  }
}

/** Opens a Terminal tab in the first project with `gh auth login` typed at
 *  its prompt — not run: no Enter is sent, the user presses it. */
async function runGhAuthLogin(): Promise<void> {
  const note = document.getElementById("settings-reviews-login-note");
  if (note !== null) note.textContent = "";
  const project = draft === undefined ? undefined : Object.keys(draft.projects)[0];
  if (project === undefined) {
    if (note !== null) note.textContent = MESSAGES.reviewsSettingsNoProject(PRIMARY_LANGUAGE);
    return;
  }
  try {
    const result = await window.jarvis.openTerminal(project);
    if (!result.ok) {
      if (note !== null) note.textContent = result.text;
      return;
    }
    await window.jarvis.sendTerminalInput(result.value, "gh auth login");
    document.getElementById("nav-workspace")?.click();
  } catch (error: unknown) {
    console.error(`settings: gh auth login failed: ${String(error)}`);
  }
}

/** Called by every edit: the last save's outcome no longer describes the
 *  page, and the edit itself is queued to be written. */
function clearSaveStatus(): void {
  const status = $("settings-status");
  status.textContent = "";
  status.classList.remove("settings-status--error");
  scheduleAutosave();
}

/** Writes the draft once the event that changed it has finished — a
 *  microtask, so a handler that mutates in several steps is saved whole,
 *  and several edits in one turn are one write. */
function scheduleAutosave(): void {
  if (autosaveQueued) return;
  autosaveQueued = true;
  queueMicrotask(() => {
    autosaveQueued = false;
    void saveSettings();
  });
}

/** One labelled text field, committing on change (blur/Enter), not on
 *  every keystroke. */
/** What a field is called on screen: its config key, except where the key
 *  would read as code (MESSAGES.settingsFieldCaption). The stylesheet
 *  capitalises the first letter; `data-field` keeps the key either way. */
function captionFor(field: string): string {
  return MESSAGES.settingsFieldCaption(field, PRIMARY_LANGUAGE) ?? field;
}

function fieldInput(
  labelText: string,
  value: string,
  onChange: (value: string) => void,
): HTMLElement {
  const label = document.createElement("label");
  // The label carries the field name too, so the stylesheet can give a path
  // more width than a port without knowing anything about either.
  label.dataset["field"] = labelText;
  const caption = document.createElement("span");
  caption.textContent = captionFor(labelText);
  label.append(caption);
  const input = document.createElement("input");
  input.type = "text";
  // A connection row carries nine of these; the label alone is not enough
  // to address one from a test or from the DOM.
  input.dataset["field"] = labelText;
  input.value = value;
  input.addEventListener("change", () => {
    onChange(input.value);
    clearSaveStatus();
  });
  label.append(input);
  return label;
}

/** What a path field's Browse button should pick. */
type PathKind = "directory" | "file";

/** The Browse button beside a path input: opens the native picker (a folder
 *  or a file, as the field needs) starting from whatever the field already
 *  holds, and commits the choice exactly as typing it would have. The text
 *  input stays — a path can still be pasted, and a remote or not-yet-created
 *  one has to be. Cancelling the dialog changes nothing. */
function browseButton(
  kind: PathKind,
  current: () => string,
  onPick: (path: string) => void,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "settings-add settings-browse";
  button.textContent = MESSAGES.settingsBrowse(PRIMARY_LANGUAGE);
  button.addEventListener("click", () => {
    const start = current();
    void window.jarvis
      .pickFiles({
        directory: kind === "directory",
        ...(start === "" ? {} : { defaultPath: start }),
      })
      .then((paths) => {
        const picked = paths[0];
        if (picked !== undefined) onPick(picked);
      })
      .catch((error: unknown) => {
        console.error(`settings: browse failed: ${String(error)}`);
      });
  });
  return button;
}

/** fieldInput for a path: the same labelled input, with Browse beside it.
 *  `toValue` turns the picked absolute path into what the field stores (an
 *  editor root is project-relative) or refuses it by returning undefined. */
function fieldPath(
  labelText: string,
  value: string,
  kind: PathKind,
  onChange: (value: string) => void,
  options: { start?: () => string; toValue?: (picked: string) => string | undefined } = {},
): HTMLElement {
  const label = fieldInput(labelText, value, onChange);
  const input = label.querySelector("input") as HTMLInputElement;
  const wrap = document.createElement("span");
  wrap.className = "settings-path";
  input.replaceWith(wrap);
  wrap.append(
    input,
    browseButton(
      kind,
      () => options.start?.() ?? input.value,
      (picked) => {
        const next = options.toValue === undefined ? picked : options.toValue(picked);
        if (next === undefined) return;
        input.value = next;
        // The same event typing-then-blur raises, so the field's own
        // listener commits it and nothing here duplicates that path.
        input.dispatchEvent(new Event("change", { bubbles: true }));
      },
    ),
  );
  return label;
}

/** Browse for a field that lives in index.html rather than in a rendered
 *  row: the button is inserted after the input, once. */
function attachBrowse(inputId: string, kind: PathKind): void {
  const input = $(inputId) as HTMLInputElement;
  const wrap = document.createElement("span");
  wrap.className = "settings-path";
  input.replaceWith(wrap);
  wrap.append(
    input,
    browseButton(
      kind,
      () => input.value,
      (picked) => {
        input.value = picked;
        input.dispatchEvent(new Event("change", { bubbles: true }));
      },
    ),
  );
}

/** One labelled `<select>`, committing on change — fieldInput's sibling. */
function fieldSelect(
  labelText: string,
  value: string,
  options: string[],
  onChange: (value: string) => void,
): HTMLElement {
  const label = document.createElement("label");
  label.dataset["field"] = labelText;
  const caption = document.createElement("span");
  caption.textContent = captionFor(labelText);
  label.append(caption);
  const select = document.createElement("select");
  select.dataset["field"] = labelText;
  const paths =
    labelText === "project" && draft?.contexts
      ? new Map(contextList(draft.contexts).map((c) => [c.environment.key, contextPath(c)]))
      : undefined;
  for (const option of options) {
    const element = document.createElement("option");
    element.value = option;
    element.textContent = paths?.get(option) ?? option;
    select.append(element);
  }
  select.value = value;
  select.addEventListener("change", () => {
    onChange(select.value);
    clearSaveStatus();
  });
  label.append(select);
  return label;
}

function removeControl(onClick: () => void): HTMLElement {
  const remove = document.createElement("span");
  remove.className = "settings-row-remove";
  remove.textContent = "×";
  remove.setAttribute("role", "button");
  remove.addEventListener("click", () => {
    onClick();
    clearSaveStatus();
    renderSettings();
  });
  return remove;
}

function spacer(): HTMLElement {
  const element = document.createElement("div");
  element.className = "settings-row-spacer";
  return element;
}

// ---------------------------------------------------------------- Agents

function renderAgents(): void {
  if (draft === undefined) return;
  const container = $("settings-agents");
  container.replaceChildren();
  for (const [id, agent] of Object.entries(draft.registry.agents)) {
    container.append(renderAgentRow(id, agent));
  }
}

const VENDORS: readonly ProviderVendor[] = ["anthropic", "github", "openai"];

function renderAgentRow(id: string, agent: Omit<AgentConfig, "id">): HTMLElement {
  const row = document.createElement("div");
  row.className = "settings-row";

  const idField = fieldInput("id", id, (value) => renameAgent(id, value));
  const commandField = fieldInput("command", agent.command, (value) =>
    updateAgent(id, { command: value }),
  );
  const argsField = fieldInput("args", (agent.args ?? []).join(" "), (value) => {
    const parts = value.trim();
    updateAgent(id, { args: parts === "" ? undefined : parts.split(/\s+/) });
  });
  const modelField = fieldInput("model", agent.model ?? "", (value) =>
    updateAgent(id, { model: value === "" ? undefined : value }),
  );
  const configDirField = fieldPath("configDir", agent.configDir ?? "", "directory", (value) =>
    updateAgent(id, { configDir: value === "" ? undefined : value }),
  );

  const defaultLabel = document.createElement("label");
  const defaultCheckbox = document.createElement("input");
  defaultCheckbox.type = "checkbox";
  defaultCheckbox.checked = agent.default === true;
  defaultCheckbox.addEventListener("change", () => {
    updateAgent(id, { default: defaultCheckbox.checked ? true : undefined });
    clearSaveStatus();
  });
  defaultLabel.append(defaultCheckbox, document.createTextNode(captionFor("default")));

  const vendorLabel = document.createElement("label");
  // In a span, as fieldInput's caption is, so the two are styled as one.
  const vendorCaption = document.createElement("span");
  vendorCaption.textContent = "vendor";
  vendorLabel.append(vendorCaption);
  const vendorSelect = document.createElement("select");
  const noneOption = document.createElement("option");
  noneOption.value = "";
  noneOption.textContent = "(none)";
  vendorSelect.append(noneOption);
  for (const vendor of VENDORS) {
    const option = document.createElement("option");
    option.value = vendor;
    option.textContent = vendor;
    vendorSelect.append(option);
  }
  vendorSelect.value = agent.vendor ?? "";
  vendorSelect.addEventListener("change", () => {
    updateAgent(id, {
      vendor: vendorSelect.value === "" ? undefined : (vendorSelect.value as ProviderVendor),
    });
    clearSaveStatus();
  });
  vendorLabel.append(vendorSelect);

  const testButton = document.createElement("button");
  testButton.type = "button";
  testButton.className = "settings-add";
  testButton.textContent = "Test";
  const testStatus = document.createElement("span");
  testStatus.className = "settings-test-status";
  testButton.addEventListener("click", () => void testAgentRow(id, testStatus));

  row.append(
    idField,
    commandField,
    argsField,
    modelField,
    configDirField,
    defaultLabel,
    vendorLabel,
    testButton,
    testStatus,
    spacer(),
    removeControl(() => removeAgent(id)),
  );
  return row;
}

async function testAgentRow(id: string, status: HTMLElement): Promise<void> {
  if (draft === undefined) return;
  const agent = draft.registry.agents[id];
  if (agent === undefined) return;
  status.textContent = "…";
  status.classList.remove("settings-test-status--ok", "settings-test-status--fail");
  const health = await window.jarvis.testAgent({ id, ...agent });
  status.textContent = health.ok ? "✓" : "✗";
  status.title = health.detail;
  status.classList.toggle("settings-test-status--ok", health.ok);
  status.classList.toggle("settings-test-status--fail", !health.ok);
}

function updateAgent(id: string, patch: Partial<Omit<AgentConfig, "id">>): void {
  if (draft === undefined) return;
  const current = draft.registry.agents[id];
  if (current === undefined) return;
  draft.registry.agents[id] = { ...current, ...patch };
}

/** Renaming an agent's id (the map key) moves every field to the new key
 *  and, since a routing rule or brain.accountId may target the old id,
 *  updates those references too — the same "never leave a dangling
 *  reference" discipline removeAgent already has to apply. */
function renameAgent(oldId: string, newId: string): void {
  if (draft === undefined || newId === "" || newId === oldId) return;
  const agent = draft.registry.agents[oldId];
  if (agent === undefined) return;
  delete draft.registry.agents[oldId];
  draft.registry.agents[newId] = agent;

  for (const rule of draft.registry.routing ?? []) {
    if (rule.agent === oldId) rule.agent = newId;
  }
  if (draft.brain.accountId === oldId) draft.brain.accountId = newId;

  renderSettings();
}

function removeAgent(id: string): void {
  if (draft === undefined) return;
  delete draft.registry.agents[id];

  // Never leave a routing rule or brain.accountId pointing at an agent that
  // no longer exists — the moment the deleting edit happens, not as a
  // parseConfig error the user only sees after clicking Save.
  for (const rule of draft.registry.routing ?? []) {
    if (rule.agent === id) rule.agent = "";
  }
  if (draft.brain.accountId === id) {
    delete draft.brain.accountId;
    delete draft.brain.configDir;
  }
}

function addAgent(): void {
  if (draft === undefined) return;
  let n = 1;
  while (draft.registry.agents[`new-agent-${n}`] !== undefined) n += 1;
  draft.registry.agents[`new-agent-${n}`] = { command: "" };
  renderSettings();
}

// ---------------------------------------------------------------- Routing

function renderRouting(): void {
  if (draft === undefined) return;
  const container = $("settings-routing");
  container.replaceChildren();
  for (const [index, rule] of (draft.registry.routing ?? []).entries()) {
    container.append(renderRoutingRow(rule, index));
  }
}

function renderRoutingRow(rule: RoutingRule, index: number): HTMLElement {
  if (draft === undefined) throw new Error("unreachable: renderRoutingRow needs an open draft");
  const row = document.createElement("div");
  row.className = "settings-row";

  const projectField = fieldInput("project", rule.match.project ?? "", (value) =>
    updateRoutingMatch(index, "project", value),
  );
  const intentField = fieldInput("intent", rule.match.intent ?? "", (value) =>
    updateRoutingMatch(index, "intent", value),
  );

  const agentLabel = document.createElement("label");
  // In a span, as fieldInput's caption is, so the two are styled as one.
  const agentCaption = document.createElement("span");
  agentCaption.textContent = "agent";
  agentLabel.append(agentCaption);
  const agentSelect = document.createElement("select");
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "(select agent)";
  agentSelect.append(placeholder);
  for (const id of Object.keys(draft.registry.agents)) {
    const option = document.createElement("option");
    option.value = id;
    option.textContent = id;
    agentSelect.append(option);
  }
  agentSelect.value = rule.agent;
  agentSelect.addEventListener("change", () => {
    updateRoutingAgent(index, agentSelect.value);
    clearSaveStatus();
  });
  agentLabel.append(agentSelect);

  row.append(
    projectField,
    intentField,
    agentLabel,
    spacer(),
    removeControl(() => removeRoutingRule(index)),
  );
  return row;
}

function updateRoutingMatch(index: number, key: "project" | "intent", value: string): void {
  if (draft === undefined) return;
  const rule = (draft.registry.routing ?? [])[index];
  if (rule === undefined) return;
  rule.match = { ...rule.match, [key]: value === "" ? undefined : value };
}

function updateRoutingAgent(index: number, agent: string): void {
  if (draft === undefined) return;
  const rule = (draft.registry.routing ?? [])[index];
  if (rule === undefined) return;
  rule.agent = agent;
}

function removeRoutingRule(index: number): void {
  if (draft === undefined) return;
  draft.registry.routing = (draft.registry.routing ?? []).filter((_rule, i) => i !== index);
}

function addRoutingRule(): void {
  if (draft === undefined) return;
  draft.registry.routing = [...(draft.registry.routing ?? []), { match: {}, agent: "" }];
  renderSettings();
}

// --------------------------------------------------------------- Projects

// The Tracker button on each project row: made on the first draw, from window.jarvis (null per row
// when the bridge has no tracker API). Its redraw touches only #settings-projects.
let projectTrackers: ProjectTrackerButtons | undefined;

function openTrackerFor(request: TrackerSettingsOpen): void {
  document.getElementById("settings-nav-tracker")?.click();
  void trackerView?.open(request);
}

function renderProjects(): void {
  if (draft === undefined) return;
  projectTrackers ??= createProjectTrackerButtons(window.jarvis, {
    language: PRIMARY_LANGUAGE,
    onChange: renderProjects,
    openTracker: openTrackerFor,
  });
  const container = $("settings-projects");
  container.replaceChildren();
  const config = draft;
  if (
    renderContextSettings({
      config,
      browse: (input) =>
        browseButton(
          "directory",
          () => input.value,
          (value) => {
            input.value = value;
          },
        ),
      changed: () => {
        renderSettings();
        clearSaveStatus();
      },
      projectRow: (project) => {
        const row = element("div", "settings-row");
        const first = project.environments[0];
        if (!first) return row;
        const name = first.key;
        const path = config.projects[name] ?? "";
        row.append(
          fieldPath("path", path, "directory", (value) => {
            for (const env of project.environments) updateProject(env.key, value);
          }),
        );
        const tracker = projectTrackers?.button({
          name,
          saved: path !== "" && savedBaseline?.projects[name] === path,
        });
        if (tracker) row.append(tracker);
        row.append(
          action(
            t("Remove project", "إزالة المشروع"),
            () => {
              if (
                !window.confirm(
                  t(
                    "Remove this project and its environment settings? Files will stay on disk.",
                    "إزالة المشروع وإعدادات بيئاته؟ ستبقى الملفات على القرص.",
                  ),
                )
              )
                return;
              for (const env of project.environments) removeProject(env.key);
              for (const org of config.contexts?.organizations ?? [])
                org.projects = org.projects.filter((p) => p !== project);
              renderSettings();
              clearSaveStatus();
            },
            "scope-link scope-danger",
          ),
        );
        return row;
      },
      connections: (target) =>
        environmentDatabases(
          config,
          target,
          (i, connection) => renderConnectionRow(target.environment.key, i, connection),
          () => {
            addConnection(target.environment.key);
            clearSaveStatus();
          },
          () => {
            renderSettings();
            clearSaveStatus();
          },
        ),
    })
  )
    return;
  for (const [name, path] of Object.entries(draft.projects)) {
    container.append(renderProjectRow(name, path));
  }
}

function renderProjectRow(name: string, path: string): HTMLElement {
  const row = document.createElement("div");
  row.className = "settings-row";
  const nameField = fieldInput("name", name, (value) => renameProject(name, value));
  const pathField = fieldPath("path", path, "directory", (value) => updateProject(name, value));
  const saved = path !== "" && savedBaseline?.projects[name] === path;
  const tracker = projectTrackers?.button({ name, saved }) ?? null;
  row.append(nameField, pathField, spacer());
  if (tracker !== null) row.append(tracker);
  row.append(removeControl(() => removeProject(name)));
  return row;
}

function updateProject(name: string, path: string): void {
  if (draft === undefined || draft.projects[name] === undefined) return;
  draft.projects[name] = path;
}

function renameProject(oldName: string, newName: string): void {
  if (draft === undefined || newName === "" || newName === oldName) return;
  const path = draft.projects[oldName];
  if (path === undefined) return;
  delete draft.projects[oldName];
  draft.projects[newName] = path;
  // `databases` is keyed by project name, and parseConfig rejects a key
  // naming no configured project — so the connections move with the rename
  // in the same mutation rather than being orphaned by it.
  const connections = draft.databases[oldName];
  if (connections !== undefined) {
    delete draft.databases[oldName];
    draft.databases[newName] = connections;
  }
  // `editors` is keyed by project name too, and parseConfig rejects a key
  // naming no configured project — so the roots move with the rename for
  // the same reason the connections above do.
  const roots = draft.editors[oldName];
  if (roots !== undefined) {
    delete draft.editors[oldName];
    draft.editors[newName] = roots;
  }
  // `docker` is keyed by project name too, and parseConfig rejects a key
  // naming no configured project — so the entries move with the rename for
  // the same reason the connections and roots above do.
  const containers = draft.docker[oldName];
  if (containers !== undefined) {
    delete draft.docker[oldName];
    draft.docker[newName] = containers;
  }
  renderSettings();
}

function removeProject(name: string): void {
  if (draft === undefined) return;
  delete draft.projects[name];
  // Same reason as the rename above: a connection list — or a root list, or
  // a container list — keyed to a project that no longer exists is a config
  // parseConfig would refuse to load.
  delete draft.databases[name];
  delete draft.editors[name];
  delete draft.docker[name];
  delete draft.chat[name];
  delete draft.clusters[name];
  delete draft.workflows[name];
}

function addProject(): void {
  if (draft === undefined) return;
  let n = 1;
  while (draft.projects[`new-project-${n}`] !== undefined) n += 1;
  draft.projects[`new-project-${n}`] = "";
  renderSettings();
}

// -------------------------------------------------------------- Databases

// The same four engines @jarvis/platform's DB_GATE_ENGINES lists, restated
// here rather than imported: a *type* import from another workspace package
// is erased at compile time and costs nothing, but a value import is a bare
// specifier that is runtime-fatal in the bundled renderer — the same reason
// workspace.ts restates the Bookmark type instead of importing it. The
// DbGateEngine annotation is what keeps the two lists from drifting: drop an
// engine from platform's union and this stops compiling.
const ENGINE_OPTIONS: readonly DbGateEngine[] = ["mysql", "mariadb", "postgres", "sqlite"];

/** Every connection across every project, flattened into rows. Each row
 *  names its own project, so moving a connection is a select change rather
 *  than a delete and a re-add. */
function renderDatabases(): void {
  if (draft === undefined) return;
  const container = $("settings-databases");
  container.replaceChildren();
  if (draft.contexts && document.getElementById("settings-context-tree")) {
    // Keep the Databases shortcut as an index. Every edit has one owner.
    $("settings-database-add").hidden = true;
    const config = draft;
    for (const c of contextList(draft.contexts)) {
      const env = c.environment;
      const n =
        (localConnections(config.databases, env.key)?.length ?? 0) +
        (env.databaseLinks?.filter((l) => l.source !== env.key).length ?? 0);
      const button = action(contextPath(c), () => {
        openEnvironmentSettings(c);
        renderProjects();
      });
      button.append(element("small", "scope-note", String(n)));
      container.append(button);
    }
    if (!container.childElementCount)
      container.append(
        element(
          "div",
          "scope-note",
          t("Add a project to configure connections.", "أضف مشروعا لإعداد الاتصالات."),
        ),
      );
    return;
  }
  for (const [project, connections] of Object.entries(draft.databases)) {
    connections.forEach((connection, index) => {
      container.append(renderConnectionRow(project, index, connection));
    });
  }
  // parseConfig rejects a connection keyed to a project that does not
  // exist, so with no projects there is no valid row to add — the UI must
  // not be able to produce a draft that cannot be saved.
  ($("settings-database-add") as HTMLButtonElement).disabled =
    Object.keys(draft.projects).length === 0;
}

function renderConnectionRow(
  project: string,
  index: number,
  connection: DbGateConnection,
): HTMLElement {
  if (draft === undefined) return document.createElement("div");
  const row = document.createElement("div");
  row.className = "settings-row";

  const projectField = fieldSelect("project", project, Object.keys(draft.projects), (value) =>
    moveConnection(project, index, value),
  );
  const idField = fieldInput("id", connection.id, (value) => {
    if (value !== "") updateConnection(project, index, { id: value });
  });
  const labelField = fieldInput("label", connection.label ?? "", (value) =>
    updateConnection(project, index, { label: value === "" ? undefined : value }),
  );
  const engineField = fieldSelect("engine", connection.engine, [...ENGINE_OPTIONS], (value) => {
    updateConnection(project, index, { engine: value as DbGateEngine });
    if (document.getElementById("settings-context-tree")) renderProjects();
  });
  const hostField = fieldInput("host", connection.host ?? "", (value) =>
    updateConnection(project, index, { host: value === "" ? undefined : value }),
  );
  const portField = fieldInput(
    "port",
    connection.port === undefined ? "" : String(connection.port),
    (value) => {
      if (value === "") {
        updateConnection(project, index, { port: undefined });
        return;
      }
      // A half-typed port is not a reason to write NaN into the draft, which
      // parseConfig would then reject with a message about a field the user
      // thinks they filled in correctly. An unparseable value is simply not
      // committed; the field re-renders with the last good one.
      const port = Number(value);
      if (Number.isFinite(port)) updateConnection(project, index, { port });
    },
  );
  const userField = fieldInput("user", connection.user ?? "", (value) =>
    updateConnection(project, index, { user: value === "" ? undefined : value }),
  );
  const databaseField = fieldInput("database", connection.database ?? "", (value) =>
    updateConnection(project, index, { database: value === "" ? undefined : value }),
  );
  // The *name* of an environment variable, never a password: jarvis.yaml is
  // rewritten on every save and holds no secrets. Left empty, DbGate asks
  // for the password itself and keeps it in that project's own workspace.
  const passwordField = fieldInput("passwordEnv", connection.passwordEnv ?? "", (value) =>
    updateConnection(project, index, { passwordEnv: value === "" ? undefined : value }),
  );

  row.append(
    projectField,
    idField,
    labelField,
    engineField,
    hostField,
    portField,
    userField,
    connection.engine === "sqlite"
      ? fieldPath("file", connection.file ?? "", "file", (value) =>
          updateConnection(project, index, { file: value || undefined }),
        )
      : databaseField,
    passwordField,
    spacer(),
    removeControl(() => removeConnection(project, index)),
  );
  return row;
}

function updateConnection(project: string, index: number, patch: Partial<DbGateConnection>): void {
  if (draft === undefined) return;
  const connection = draft.databases[project]?.[index];
  if (connection === undefined) return;
  if (patch.id && patch.id !== connection.id && draft.contexts) {
    if (draft.databases[project]?.some((c) => c !== connection && c.id === patch.id)) {
      window.alert(t("Choose a unique connection ID.", "اختر معرف اتصال فريدًا."));
      renderProjects();
      return;
    }
    for (const { environment: env } of contextList(draft.contexts)) {
      if (env.key === project && env.sharedConnections)
        env.sharedConnections = env.sharedConnections.map((id) =>
          id === connection.id ? (patch.id ?? id) : id,
        );
      for (const link of env.databaseLinks ?? []) {
        if (link.source === project && link.id === connection.id) link.id = patch.id;
      }
    }
  }
  Object.assign(connection, patch);
  // An explicit `undefined` in the patch means "cleared", and a key whose
  // value is undefined must not survive into the YAML.
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) delete (connection as Record<string, unknown>)[key];
  }
}

function moveConnection(project: string, index: number, toProject: string): void {
  if (draft === undefined || toProject === project) return;
  const connections = draft.databases[project];
  const connection = connections?.[index];
  if (connections === undefined || connection === undefined) return;
  if (draft.projects[toProject] === undefined) return;

  const remaining = connections.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.databases[project];
  else draft.databases[project] = remaining;
  draft.databases[toProject] = [...(draft.databases[toProject] ?? []), connection];
  renderSettings();
}

function removeConnection(project: string, index: number): void {
  if (draft === undefined) return;
  const connections = draft.databases[project];
  if (connections === undefined) return;
  const id = connections[index]?.id;
  if (draft.contexts) {
    const env = contextList(draft.contexts).find((c) => c.environment.key === project)?.environment;
    if (env?.sharedConnections)
      env.sharedConnections = env.sharedConnections.filter((item) => item !== id);
    if (env?.databaseLinks)
      env.databaseLinks = env.databaseLinks.filter(
        (link) => link.source !== project || link.id !== id,
      );
  }
  const remaining = connections.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.databases[project];
  else draft.databases[project] = remaining;
}

function addConnection(target?: string): void {
  if (draft === undefined) return;
  const project = target ?? Object.keys(draft.projects)[0];
  if (project === undefined) return;
  const existing = localConnections(draft.databases, project) ?? [];
  // Ids are unique within a project (parseConfig enforces it) and end up in
  // environment variable names, so the generated one stays in [A-Za-z0-9_].
  let n = 1;
  while (existing.some((connection) => connection.id === `connection_${n}`)) n += 1;
  draft.databases = {
    ...draft.databases,
    [project]: [...existing, { id: `connection_${n}`, engine: "mysql" }],
  };
  renderSettings();
}

// ----------------------------------------------------------- Editor roots

/** Every editor root across every project, flattened into rows — the same
 *  shape the databases section above uses, and for the same reason: a row
 *  names its own project, so moving a root is a select change rather than a
 *  delete and a re-add. */
function renderEditors(): void {
  if (draft === undefined) return;
  const container = $("settings-editors");
  container.replaceChildren();
  for (const [project, roots] of Object.entries(draft.editors)) {
    roots.forEach((root, index) => {
      container.append(renderEditorRootRow(project, index, root));
    });
  }
  // parseConfig rejects a root keyed to a project that does not exist, so
  // with no projects there is no valid row to add.
  ($("settings-editor-add") as HTMLButtonElement).disabled =
    Object.keys(draft.projects).length === 0;
}

function renderEditorRootRow(project: string, index: number, root: EditorRoot): HTMLElement {
  if (draft === undefined) return document.createElement("div");
  const row = document.createElement("div");
  row.className = "settings-row";

  const projectField = fieldSelect("project", project, Object.keys(draft.projects), (value) =>
    moveEditorRoot(project, index, value),
  );
  const nameField = fieldInput("name", root.name, (value) => {
    if (value !== "") updateEditorRoot(project, index, { name: value });
  });
  // Relative to the project directory, always — parseConfig refuses an
  // absolute or climbing path, so a draft with one cannot be saved.
  const projectPath = draft.projects[project] ?? "";
  const pathField = fieldPath(
    "path",
    root.path,
    "directory",
    (value) => {
      if (value !== "") updateEditorRoot(project, index, { path: value });
    },
    {
      // The dialog opens in the project, since that is the only place a
      // valid answer can be, and hands back an absolute path the config
      // would refuse — so it is rewritten relative to the project here.
      start: () => projectPath,
      toValue: (picked) => {
        const relative = relativeToProject(picked, projectPath);
        if (relative === undefined) {
          showSettingsError(MESSAGES.settingsBrowseOutsideProject(project, PRIMARY_LANGUAGE));
        }
        return relative;
      },
    },
  );

  row.append(
    projectField,
    nameField,
    pathField,
    spacer(),
    removeControl(() => removeEditorRoot(project, index)),
  );
  return row;
}

/** `picked` as a path relative to the project directory — "." for the
 *  directory itself — or undefined when it lies outside it. Separator-aware,
 *  so "/p/acme-old" is not inside "/p/acme"; both separators are accepted
 *  because the picker answers in the host's own. */
export function relativeToProject(picked: string, projectPath: string): string | undefined {
  const trim = (path: string): string => path.replace(/[\\/]+$/, "");
  const base = trim(projectPath);
  const target = trim(picked);
  if (base === "") return undefined;
  if (target === base) return ".";
  for (const separator of ["/", "\\"]) {
    if (target.startsWith(`${base}${separator}`)) return target.slice(base.length + 1);
  }
  return undefined;
}

/** A refusal that never reached a save: shown where a failed save would be. */
function showSettingsError(text: string): void {
  const status = $("settings-status");
  status.textContent = text;
  status.classList.add("settings-status--error");
}

function updateEditorRoot(project: string, index: number, patch: Partial<EditorRoot>): void {
  if (draft === undefined) return;
  const root = draft.editors[project]?.[index];
  if (root === undefined) return;
  Object.assign(root, patch);
}

function moveEditorRoot(project: string, index: number, toProject: string): void {
  if (draft === undefined || toProject === project) return;
  const roots = draft.editors[project];
  const root = roots?.[index];
  if (roots === undefined || root === undefined) return;
  if (draft.projects[toProject] === undefined) return;

  const remaining = roots.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.editors[project];
  else draft.editors[project] = remaining;
  draft.editors[toProject] = [...(draft.editors[toProject] ?? []), root];
  renderSettings();
}

function removeEditorRoot(project: string, index: number): void {
  if (draft === undefined) return;
  const roots = draft.editors[project];
  if (roots === undefined) return;
  const remaining = roots.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.editors[project];
  else draft.editors[project] = remaining;
}

function addEditorRoot(): void {
  if (draft === undefined) return;
  const project = Object.keys(draft.projects)[0];
  if (project === undefined) return;
  const existing = draft.editors[project] ?? [];
  // Names are unique within a project (parseConfig enforces it), and the
  // generated path is "." — the project itself, which is always valid, so a
  // freshly added row can be saved before it is filled in.
  let n = 1;
  while (existing.some((root) => root.name === `root-${n}`)) n += 1;
  draft.editors[project] = [...existing, { name: `root-${n}`, path: "." }];
  renderSettings();
}

// ------------------------------------------------------------------ Docker

/** Every configured container across every project, flattened into rows —
 *  the same shape the databases and editor-roots sections above use, and
 *  for the same reason: a row names its own project, so moving a container
 *  is a select change rather than a delete and a re-add. */
function renderDocker(): void {
  if (draft === undefined) return;
  const container = $("settings-docker");
  container.replaceChildren();
  for (const [project, entries] of Object.entries(draft.docker)) {
    entries.forEach((entry, index) => {
      container.append(renderDockerRow(project, index, entry));
    });
  }
  // parseConfig rejects a container keyed to a project that does not exist,
  // so with no projects there is no valid row to add.
  ($("settings-docker-add") as HTMLButtonElement).disabled =
    Object.keys(draft.projects).length === 0;
  renderDockerPicker();
}

function renderDockerRow(project: string, index: number, entry: DockerEntry): HTMLElement {
  if (draft === undefined) return document.createElement("div");
  const row = document.createElement("div");
  row.className = "settings-row";

  const projectField = fieldSelect("project", project, Object.keys(draft.projects), (value) =>
    moveDockerEntry(project, index, value),
  );
  const nameField = fieldInput("name", entry.name, (value) => {
    if (value !== "") updateDockerEntry(project, index, { name: value });
  });
  const containerField = fieldInput("container", entry.container, (value) => {
    if (value !== "") updateDockerEntry(project, index, { container: value });
  });

  row.append(
    projectField,
    nameField,
    containerField,
    spacer(),
    removeControl(() => removeDockerEntry(project, index)),
  );
  return row;
}

function updateDockerEntry(project: string, index: number, patch: Partial<DockerEntry>): void {
  if (draft === undefined) return;
  const entry = draft.docker[project]?.[index];
  if (entry === undefined) return;
  Object.assign(entry, patch);
}

function moveDockerEntry(project: string, index: number, toProject: string): void {
  if (draft === undefined || toProject === project) return;
  const entries = draft.docker[project];
  const entry = entries?.[index];
  if (entries === undefined || entry === undefined) return;
  if (draft.projects[toProject] === undefined) return;

  const remaining = entries.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.docker[project];
  else draft.docker[project] = remaining;
  draft.docker[toProject] = [...(draft.docker[toProject] ?? []), entry];
  renderSettings();
}

function removeDockerEntry(project: string, index: number): void {
  if (draft === undefined) return;
  const entries = draft.docker[project];
  if (entries === undefined) return;
  const remaining = entries.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.docker[project];
  else draft.docker[project] = remaining;
}

function addDockerEntry(): void {
  if (draft === undefined) return;
  const project = Object.keys(draft.projects)[0];
  if (project === undefined) return;
  const existing = draft.docker[project] ?? [];
  // Names are unique within a project (parseConfig enforces it), same as
  // addEditorRoot's generated name.
  let n = 1;
  while (existing.some((entry) => entry.name === `container-${n}`)) n += 1;
  // `container` is seeded with the same placeholder rather than left empty,
  // for the reason addEditorRoot seeds `path: "."`: parseConfig rejects an
  // empty `docker.<p>[i].container`, so a freshly added row must already be
  // saveable before the user has filled in the real container name.
  draft.docker[project] = [...existing, { name: `container-${n}`, container: `container-${n}` }];
  renderSettings();
}

/** A display name no other entry in this project already uses — `app`,
 *  `app-2`, … — because parseConfig rejects duplicate names within a
 *  project, and two compose stacks filed under one project can each have an
 *  `app` service. The same rule addDockerEntry follows for its own generated
 *  names. */
function uniqueDockerName(existing: readonly DockerEntry[], base: string): string {
  if (!existing.some((entry) => entry.name === base)) return base;
  let n = 2;
  while (existing.some((entry) => entry.name === `${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

/** One container offered by the picker. `project` is "" until the container
 *  is matched to a project by its compose directory or the user picks one —
 *  never a guess: on a machine with one configured project and twenty
 *  unrelated containers, defaulting the select to "the first project" drew
 *  every one of them as if it belonged there. */
type DockerPickerEntry = { facts: ContainerFacts; project: string; checked: boolean };

let dockerPicker: DockerPickerEntry[] | undefined;
/** The picker's own refusal line (a ticked row with no project). */
let dockerPickerProblem: string | undefined;

/** True when `dir` is `base` itself or a path under it — a trailing-
 *  separator-aware prefix test, so "/p/acme-old" does not match
 *  "/p/acme". */
function isInsideProject(dir: string, base: string): boolean {
  if (base === "") return false;
  return dir === base || dir.startsWith(base.endsWith("/") ? base : `${base}/`);
}

/** The first configured project whose directory contains this container's
 *  compose working directory, if any. */
function projectForContainer(facts: ContainerFacts): string | undefined {
  if (draft === undefined || facts.composeWorkingDir === undefined) return undefined;
  for (const [project, path] of Object.entries(draft.projects)) {
    if (isInsideProject(facts.composeWorkingDir, path)) return project;
  }
  return undefined;
}

/** Every container name Settings already lists, under any project. */
function configuredContainers(): Set<string> {
  const names = new Set<string>();
  for (const entries of Object.values(draft?.docker ?? {})) {
    for (const entry of entries) names.add(entry.container);
  }
  return names;
}

/** Fetches the machine's containers and opens the checklist. Only the ones
 *  Settings does not list yet are offered; those that live inside a
 *  configured project's directory come first, ticked and filed under it, and
 *  the rest follow unticked with no project. Changes nothing until the
 *  checklist is confirmed. */
async function autopopulateDocker(): Promise<void> {
  const result = await window.jarvis.dockerContainers();
  if (!result.ok) {
    showSettingsError(result.text);
    return;
  }
  if (draft === undefined) return;
  const configured = configuredContainers();
  const entries = result.value
    .filter((facts) => !configured.has(facts.name))
    .map((facts): DockerPickerEntry => {
      const matched = projectForContainer(facts);
      return { facts, project: matched ?? "", checked: matched !== undefined };
    });
  // Matched first, each group in Docker's own order (sort is stable).
  dockerPicker = entries.sort((a, b) => Number(b.checked) - Number(a.checked));
  dockerPickerProblem = undefined;
  renderDockerPicker();
}

function closeDockerPicker(): void {
  dockerPicker = undefined;
  dockerPickerProblem = undefined;
  renderDockerPicker();
}

function renderDockerPicker(): void {
  if (draft === undefined) return;
  const container = $("settings-docker-picker");
  container.replaceChildren();
  if (dockerPicker === undefined) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  const projects = Object.keys(draft.projects);

  const heading = document.createElement("div");
  heading.className = "settings-note";
  heading.textContent =
    dockerPicker.length === 0
      ? MESSAGES.settingsDockerPickerEmpty(PRIMARY_LANGUAGE)
      : MESSAGES.settingsDockerPickerHint(PRIMARY_LANGUAGE);
  container.append(heading);

  for (const entry of dockerPicker) {
    // A plain row, not a <label>: the project <select> below must not be
    // nested inside a control whose implicit click target is the checkbox.
    const row = document.createElement("div");
    row.className = "settings-row settings-docker-pick";
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = entry.checked;
    checkbox.setAttribute("aria-label", entry.facts.name);
    const select = document.createElement("select");
    select.dataset["field"] = "project";
    const none = document.createElement("option");
    none.value = "";
    none.textContent = MESSAGES.settingsDockerChooseProject(PRIMARY_LANGUAGE);
    select.append(none);
    for (const project of projects) {
      const option = document.createElement("option");
      option.value = project;
      option.textContent = project;
      select.append(option);
    }
    select.value = entry.project;
    checkbox.addEventListener("change", () => {
      entry.checked = checkbox.checked;
      // With one project there is nothing to choose, so ticking is enough.
      if (entry.checked && entry.project === "" && projects.length === 1) {
        entry.project = projects[0] ?? "";
        select.value = entry.project;
      }
    });
    // Visible and editable, never a silent default: a container with no
    // matching project directory needs a project the user picked. Picking
    // one is also saying "add this", so it ticks the row.
    select.addEventListener("change", () => {
      entry.project = select.value;
      if (entry.project !== "") {
        entry.checked = true;
        checkbox.checked = true;
      }
    });
    const name = document.createElement("span");
    name.className = "settings-docker-pick-name";
    name.textContent = entry.facts.name;
    const status = document.createElement("span");
    status.className = "settings-note settings-docker-pick-status";
    status.textContent = entry.facts.status === "" ? entry.facts.state : entry.facts.status;
    row.append(checkbox, name, status, select);
    container.append(row);
  }

  const problem = document.createElement("div");
  problem.className = "settings-note settings-note--warning";
  problem.hidden = dockerPickerProblem === undefined;
  problem.textContent = dockerPickerProblem ?? "";
  container.append(problem);

  const actions = document.createElement("div");
  actions.className = "settings-docker-pick-actions";
  if (dockerPicker.length > 0) {
    const confirm = document.createElement("button");
    confirm.type = "button";
    confirm.id = "settings-docker-confirm";
    confirm.className = "settings-add settings-add--primary";
    confirm.textContent = MESSAGES.settingsDockerPickerConfirm(PRIMARY_LANGUAGE);
    confirm.addEventListener("click", () => confirmDockerPicker());
    actions.append(confirm);
  }
  const cancel = document.createElement("button");
  cancel.type = "button";
  cancel.id = "settings-docker-cancel";
  cancel.className = "settings-add";
  cancel.textContent = MESSAGES.settingsDockerPickerCancel(PRIMARY_LANGUAGE);
  cancel.addEventListener("click", () => closeDockerPicker());
  actions.append(cancel);
  container.append(actions);
}

/** Replaces each ticked container's project entry with the union of what
 *  was already configured and the newly ticked containers, defaulting a new
 *  entry's name to its compose service label and falling back to the
 *  container name — suffixed if that name is already taken in the project,
 *  since two stacks can each have an `app`. A container already configured
 *  is left exactly as it was — an existing custom name is never
 *  overwritten. */
function confirmDockerPicker(): void {
  if (draft === undefined || dockerPicker === undefined) return;
  // A ticked row with no project is refused out loud, with the checklist
  // left open — skipping it silently would read as "added" and not be.
  const unfiled = dockerPicker.filter(
    (entry) => entry.checked && draft?.projects[entry.project] === undefined,
  );
  if (unfiled.length > 0) {
    dockerPickerProblem = MESSAGES.settingsDockerNeedsProject(
      unfiled.map((entry) => entry.facts.name),
      PRIMARY_LANGUAGE,
    );
    renderDockerPicker();
    return;
  }
  for (const entry of dockerPicker) {
    if (!entry.checked) continue;
    const existing = draft.docker[entry.project] ?? [];
    if (existing.some((row) => row.container === entry.facts.name)) continue;
    const name = uniqueDockerName(existing, entry.facts.composeService ?? entry.facts.name);
    draft.docker[entry.project] = [...existing, { name, container: entry.facts.name }];
  }
  dockerPicker = undefined;
  dockerPickerProblem = undefined;
  clearSaveStatus();
  renderSettings();
}

// -------------------------------------------------------------------- Chat

// The drivers @jarvis/platform's CHAT_DRIVERS declares, restated here for
// the same reason ENGINE_OPTIONS is: a value import from a workspace
// package is runtime-fatal in the renderer bundle, and only the type may
// cross. The `satisfies` is what keeps the two from drifting, and it is
// stricter than ENGINE_OPTIONS' annotation — this one fails to compile when
// a driver is *added* to the union as well as when one is removed, which is
// the direction that would otherwise leave a driver unpickable in Settings.
const DRIVER_OPTIONS = Object.keys({
  slack: true,
  teams: true,
} satisfies Record<ChatDriver, true>) as ChatDriver[];

/** Every chat across every project, flattened into rows — the same shape
 *  the sections above use, and for the same reason: a row names its own
 *  project, so moving a chat is a select change rather than a delete and a
 *  re-add. */
function renderChat(): void {
  if (draft === undefined) return;
  const container = $("settings-chat");
  container.replaceChildren();
  for (const [project, entries] of Object.entries(draft.chat)) {
    entries.forEach((entry, index) => {
      container.append(renderChatRow(project, index, entry));
    });
  }
  // parseConfig rejects a chat keyed to a project that does not exist, so
  // with no projects there is no valid row to add.
  ($("settings-chat-add") as HTMLButtonElement).disabled = Object.keys(draft.projects).length === 0;
}

function renderChatRow(project: string, index: number, entry: ChatEntry): HTMLElement {
  if (draft === undefined) return document.createElement("div");
  const row = document.createElement("div");
  row.className = "settings-row";

  const projectField = fieldSelect("project", project, Object.keys(draft.projects), (value) =>
    moveChatEntry(project, index, value),
  );
  const nameField = fieldInput("name", entry.name, (value) => {
    if (value !== "") updateChatEntry(project, index, { name: value });
  });
  const driverField = fieldSelect("driver", entry.driver, DRIVER_OPTIONS, (value) => {
    if (isDriverOption(value)) updateChatEntry(project, index, { driver: value });
  });
  // Which org's Slack or Teams, and optional: an emptied field means the
  // provider's own picker, so it drops the key rather than saving
  // `account: ""` — which parseConfig refuses, and would otherwise make a
  // config Settings itself wrote unloadable.
  const accountField = fieldInput("account", entry.account ?? "", (value) => {
    updateChatAccount(project, index, value);
  });

  row.append(
    projectField,
    nameField,
    driverField,
    accountField,
    spacer(),
    removeControl(() => removeChatEntry(project, index)),
  );
  return row;
}

function isDriverOption(value: string): value is ChatDriver {
  return (DRIVER_OPTIONS as string[]).includes(value);
}

function updateChatEntry(project: string, index: number, patch: Partial<ChatEntry>): void {
  if (draft === undefined) return;
  const entry = draft.chat[project]?.[index];
  if (entry === undefined) return;
  Object.assign(entry, patch);
}

/** Kept apart from updateChatEntry because clearing this field must delete
 *  the key, and Object.assign with `undefined` leaves it present. */
function updateChatAccount(project: string, index: number, value: string): void {
  if (draft === undefined) return;
  const entry = draft.chat[project]?.[index];
  if (entry === undefined) return;
  if (value === "") delete entry.account;
  else entry.account = value;
}

function moveChatEntry(project: string, index: number, toProject: string): void {
  if (draft === undefined || toProject === project) return;
  const entries = draft.chat[project];
  const entry = entries?.[index];
  if (entries === undefined || entry === undefined) return;
  if (draft.projects[toProject] === undefined) return;

  const remaining = entries.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.chat[project];
  else draft.chat[project] = remaining;
  draft.chat[toProject] = [...(draft.chat[toProject] ?? []), entry];
  renderSettings();
}

function removeChatEntry(project: string, index: number): void {
  if (draft === undefined) return;
  const entries = draft.chat[project];
  if (entries === undefined) return;
  const remaining = entries.filter((_entry, i) => i !== index);
  if (remaining.length === 0) delete draft.chat[project];
  else draft.chat[project] = remaining;
}

function addChatEntry(): void {
  if (draft === undefined) return;
  const project = Object.keys(draft.projects)[0];
  if (project === undefined) return;
  const existing = draft.chat[project] ?? [];
  // Names are unique within a project (parseConfig enforces it), and a row
  // with no account is already valid — so a freshly added row can be saved
  // before it is filled in, exactly as addEditorRoot's can.
  let n = 1;
  while (existing.some((entry) => entry.name === `chat-${n}`)) n += 1;
  draft.chat[project] = [...existing, { name: `chat-${n}`, driver: "slack" }];
  renderSettings();
}

// ------------------------------------------------------------------ Brain

function renderBrain(): void {
  if (draft === undefined) return;
  ($("settings-brain-cwd") as HTMLInputElement).value = draft.brain.cwd;
  ($("settings-brain-prompt") as HTMLTextAreaElement).value = draft.brain.systemPrompt;

  const select = $("settings-brain-account") as HTMLSelectElement;
  select.replaceChildren();
  const none = document.createElement("option");
  none.value = "";
  none.textContent = "(none)";
  select.append(none);
  // Mirrors parseConfig's own requirement: only an agent that declares a
  // configDir can ever be brain.accountId, so an agent with none is not
  // offered here at all — the UI cannot produce a draft parseConfig would
  // reject for this reason.
  for (const [id, agent] of Object.entries(draft.registry.agents)) {
    if (agent.configDir === undefined || agent.configDir === "") continue;
    const option = document.createElement("option");
    option.value = id;
    option.textContent = id;
    select.append(option);
  }
  select.value = draft.brain.accountId ?? "";
}

// ------------------------------------------------------------------ Voice

/** Every installed voice, read once when Settings first opens. */
let installedVoices: {
  name: string;
  language: string;
  upgraded: boolean;
  engine: "piper" | "say";
}[] = [];

/** Which entry the English picker should be showing: the neural engine when
 *  it is selected, otherwise the configured `say` voice. The picker is the
 *  single control — choosing a voice is what chooses the engine. */
function selectedEnglishVoice(): string {
  if (draft === undefined) return "";
  if (draft.voice.engine === "piper") {
    return (
      installedVoices.find((voice) => voice.engine === "piper")?.name ?? draft.voice.englishVoice
    );
  }
  return draft.voice.englishVoice;
}

function renderVoice(): void {
  if (draft === undefined) return;
  fillVoiceSelect("settings-voice-en", "en", selectedEnglishVoice());
  fillVoiceSelect("settings-voice-ar", "ar", draft.voice.arabicVoice);
  ($("settings-speak-greeting") as HTMLInputElement).checked = draft.voice.speakGreeting;
  ($("settings-greeting-en") as HTMLTextAreaElement).value = draft.voice.greeting.en;
  ($("settings-greeting-ar") as HTMLTextAreaElement).value = draft.voice.greeting.ar;
  renderVoiceNote();
}

/**
 * macOS ships every voice in a compact form and offers Enhanced and Premium
 * downloads for many of them; the compact ones are the robotic-sounding
 * originals. Saying so here is the difference between a user who thinks the
 * app sounds bad and one who knows there is a better voice a download away.
 */
function renderVoiceNote(): void {
  const note = $("settings-voice-note");
  note.replaceChildren();
  // The advice below names a macOS preference pane. Elsewhere every voice on
  // the list is a Piper model, which has no compact and enhanced versions to
  // choose between, and the note would be directions to a screen that does
  // not exist.
  if (window.jarvis.platform !== "darwin") return;
  if (installedVoices.length === 0) return;
  if (installedVoices.some((voice) => voice.upgraded)) return;

  note.textContent =
    "Every installed voice is the compact version, which is why they sound synthetic. " +
    "System Settings → Accessibility → Spoken Content → System Voice → Manage Voices " +
    "downloads the Enhanced ones; Jarvis picks the better version up on its own.";
}

/** The voices worth offering for a language: its own, then everything else,
 *  since a name that is not in the list at all cannot be chosen back. */
function fillVoiceSelect(id: string, language: "ar" | "en", current: string): void {
  const select = $(id) as HTMLSelectElement;
  const prefix = language === "ar" ? "ar" : "en";

  const matching = installedVoices.filter((voice) => voice.language.startsWith(prefix));
  const names = matching.map((voice) => voice.name);
  // A configured voice that is not installed still has to be selectable, or
  // opening Settings would silently rewrite it to whatever came first.
  if (current !== "" && !names.includes(current)) names.unshift(current);

  select.replaceChildren();
  for (const name of names) {
    const option = document.createElement("option");
    option.value = name;
    const voice = matching.find((entry) => entry.name === name);
    option.textContent =
      voice === undefined ? `${name} (not installed)` : `${name} · ${voice.language}`;
    select.append(option);
  }
  select.value = current;
}

async function loadVoices(): Promise<void> {
  try {
    installedVoices = await window.jarvis.listVoices();
  } catch {
    // Without a listing the selects still hold the configured names; the
    // section degrades to what it was before rather than breaking.
    installedVoices = [];
  }
  renderVoice();
}

function previewVoice(id: string, language: "ar" | "en"): void {
  const name = ($(id) as HTMLSelectElement).value;
  if (name === "") return;
  void window.jarvis.previewVoice(name, language);
}

// ---------------------------------------------------------------- Whisper

function renderWhisper(): void {
  if (draft === undefined) return;
  ($("settings-whisper-binary") as HTMLInputElement).value = draft.whisper.binaryPath;
  ($("settings-whisper-model") as HTMLInputElement).value = draft.whisper.modelPath;
}

// ---------------------------------------------------------- Remote access

/** This machine's addresses, re-read every time Settings opens — a VPN
 *  brought up while Jarvis runs should be in the list the next time. */
let bindChoiceList: BindChoice[] = [];

/** Whether "Other…" is the picked radio. Held apart from the draft: picking
 *  it changes nothing until an address is typed, and the re-render in
 *  between must not snap the selection back to the listed address. */
let otherBindPicked = false;

/** config.ts's DEFAULT_REMOTE.bindAddress, restated: that module pulls in
 *  node:net (isIP) and cannot be imported by value here (no-value-imports),
 *  and the address itself is loopback's own fixed literal, not a value that
 *  could drift out from under a hand-copied string. */
const DEFAULT_BIND_ADDRESS = "127.0.0.1";

let firebaseView: ReturnType<typeof mountFirebaseSettings> | undefined;

/** Phone push (Firebase): mounted once into its section, then asked to redraw. Looked up
 *  without the throwing `$()` — settings.test.ts's harness lays down only the fields it covers. */
function renderRemoteFirebase(): void {
  const root = document.getElementById("settings-remote-firebase");
  if (root === null) return;
  if (firebaseView === undefined) {
    const view = mountFirebaseSettings(root, window.jarvis, () => PRIMARY_LANGUAGE);
    firebaseView = view;
    window.jarvis.onPushFirebaseChanged(() => void view.refresh());
  }
  void firebaseView.refresh();
}

function renderRemote(): void {
  if (draft === undefined) return;
  const remote = draft.remote;
  const language = PRIMARY_LANGUAGE;

  $("settings-remote-title").textContent = MESSAGES.remoteTitle(language);
  // The section nav's own label for this section (board 5) — the section
  // itself is bilingual, so the link pointing at it has to be too. Looked
  // up separately from the throwing `$()` above: settings.test.ts's harness
  // lays down the section's own fields without the nav around them, and
  // that harness's coverage of this section must not need the nav too.
  const navLabel = document.getElementById("settings-nav-remote");
  if (navLabel) navLabel.textContent = MESSAGES.remoteTitle(language);
  $("settings-remote-enabled-label").textContent = MESSAGES.remoteEnabledLabel(language);
  $("settings-remote-reachable-label").textContent = MESSAGES.remoteReachableOn(language);
  $("settings-remote-port-label").textContent = MESSAGES.remotePortLabel(language);
  $("settings-remote-port-note").textContent = MESSAGES.remotePortNote(language);
  $("settings-remote-proxy-label").textContent = MESSAGES.remoteProxyLabel(language);
  $("settings-remote-proxy-note").textContent = MESSAGES.remoteProxyNote(language);
  $("settings-remote-push-label").textContent = MESSAGES.remotePushLabel(language);
  $("settings-remote-push-note").textContent = MESSAGES.remotePushNote(language);
  $("settings-remote-idle-label").textContent = MESSAGES.remoteIdleLabel(language);
  $("settings-remote-idle-note").textContent = MESSAGES.remoteIdleNote(language);
  $("settings-remote-push-projects-label").textContent = MESSAGES.remotePushProjectsLabel(language);
  $("settings-remote-push-projects-note").textContent = MESSAGES.remotePushProjectsNote(language);
  $("settings-remote-web-label").textContent = MESSAGES.remoteWebLabel(language);
  $("settings-remote-web-note").textContent = MESSAGES.remoteWebNote(language);
  ($("settings-remote-web-open") as HTMLButtonElement).textContent =
    MESSAGES.remoteWebOpen(language);
  $("settings-remote-pair-title").textContent = MESSAGES.remotePairTitle(language);
  $("settings-remote-devices-title").textContent = MESSAGES.remoteDevicesTitle(language);
  for (const group of ["reach", "notify", "elsewhere", "more"] as const) {
    $(`settings-remote-group-${group}`).textContent = MESSAGES.remoteGroup(group, language);
  }
  $("settings-remote-warning").textContent = MESSAGES.remoteWarning(language);
  $("settings-remote-no-credential").textContent = MESSAGES.remoteNoCredential(language);
  ($("settings-remote-pair-cancel") as HTMLButtonElement).textContent =
    MESSAGES.remotePairCancel(language);

  ($("settings-remote-enabled") as HTMLInputElement).checked = remote.enabled;
  $("settings-remote-state").textContent = MESSAGES.remoteState(remote.enabled, language);
  ($("settings-remote-port") as HTMLInputElement).value = String(remote.port);
  ($("settings-remote-proxy") as HTMLInputElement).checked = remote.sidecarProxy;
  certBusy = false;
  clearRemoteCertError();
  renderRemoteCertRow();
  renderRemoteFirebase();
  ($("settings-remote-push") as HTMLInputElement).checked = remote.push.enabled;
  ($("settings-remote-idle") as HTMLInputElement).value = String(remote.idleDisableMinutes);
  ($("settings-remote-push-projects") as HTMLInputElement).checked =
    remote.push.includeProjectNames;
  ($("settings-remote-web") as HTMLInputElement).checked = remote.web.enabled;
  $("settings-remote-tailnet-label").textContent = MESSAGES.remoteTailnetLabel(language);
  $("settings-remote-tailnet-note").textContent = MESSAGES.remoteTailnetNote(language);
  $("settings-remote-tailnet-relay-label").textContent = MESSAGES.remoteTailnetRelayLabel(language);
  $("settings-remote-tailnet-relay-note").textContent = MESSAGES.remoteTailnetRelayNote(language);
  $("settings-remote-tailnet-confirm-text").textContent = MESSAGES.remoteTailnetPairAgain(language);
  $("settings-remote-tailnet-confirm-yes").textContent = MESSAGES.remoteTailnetConfirm(language);
  $("settings-remote-tailnet-confirm-no").textContent = MESSAGES.remoteTailnetCancel(language);
  tailnetRelayChoice = remote.tailnet.relay;
  $("settings-remote-tailnet-confirm").hidden = true;
  showTailnetResult(undefined, []);
  renderTailnetSwitch();

  $("settings-remote-new-code").textContent = MESSAGES.remoteNewCode(language);

  renderBindChoices();
  renderRemotePairArea();
  renderPairedDevices();
  renderOwnerAccount();
  renderEnableGate();
}

// ---------------------------------------------------------- Owner account

async function refreshOwnerStatus(): Promise<void> {
  try {
    ownerStatusCache = await window.jarvis.ownerStatus();
  } catch {
    ownerStatusCache = undefined;
  }
}

function ownerHasPassword(): boolean {
  return ownerStatusCache?.hasPassword ?? false;
}

/** The Enable switch can't be turned on until an owner password exists
 *  (Phase 0). It can still be turned *off* — the upgrade case, where the
 *  config already says enabled but no password exists yet, must not leave
 *  the user unable to switch it off. */
function renderEnableGate(): void {
  const toggle = $("settings-remote-enabled") as HTMLInputElement;
  const blocked = !ownerHasPassword();
  toggle.disabled = blocked && !toggle.checked;
  const note = $("settings-remote-enable-blocked");
  note.hidden = !blocked;
  note.textContent = blocked ? MESSAGES.remoteOwnerEnableBlocked(PRIMARY_LANGUAGE) : "";
  renderTailnetSwitch();
}

// ------------------------------------------------------- Tailscale access

/** What the next enable asks for. Never in the draft: Save would write
 *  `remote.tailnet.relay` with no forward behind it. */
let tailnetRelayChoice = false;
/** True while an enable or disable round trip is in flight. */
let tailnetBusy = false;
/** True when a change took but its re-read failed: the draft's `remote` is old
 *  in ways that call cannot know, until a read succeeds. */
let tailnetDraftStale = false;

/** The switch and the relay choice, from the config. Under the same gate as
 *  the Enable switch: not on without an owner password, but always off. The
 *  relay is settled before enabling: while on it is not a live choice. */
function renderTailnetSwitch(): void {
  // The draft's `remote` is out of date until the change answers, and a save
  // would write its address and certificate over the ones the change wrote.
  // saveSettings holds back while either is set; an edit made meanwhile is
  // written as soon as the change has answered.
  if (!tailnetBusy && !tailnetDraftStale) scheduleAutosave();
  if (draft === undefined) return;
  const on = draft.remote.tailnet.enabled;
  const toggle = $("settings-remote-tailnet") as HTMLInputElement;
  toggle.checked = on;
  toggle.disabled = tailnetBusy || (!ownerHasPassword() && !on);
  const relay = $("settings-remote-tailnet-relay") as HTMLInputElement;
  relay.checked = tailnetRelayChoice;
  relay.disabled = tailnetBusy || on;
  // Read when Settings opens, like the rest of the draft.
  const background = $("settings-remote-tailnet-background");
  const backgroundOff = draft.daemon?.enabled !== true;
  background.hidden = !backgroundOff;
  background.textContent = backgroundOff
    ? MESSAGES.remoteTailnetBackgroundOff(PRIMARY_LANGUAGE)
    : "";
}

/** The state line. Only from the bridge's status, never from the draft; a
 *  daemon older than this app reports none. */
function renderTailnetState(status: RemoteStatus): void {
  $("settings-remote-tailnet-state").textContent = MESSAGES.remoteTailnetState(
    status.tailnet ?? { kind: "off" },
    PRIMARY_LANGUAGE,
  );
}

/** The last change's outcome, under the switch. A plain textContent each. */
function showTailnetResult(text: string | undefined, commands: readonly string[]): void {
  const result = $("settings-remote-tailnet-result");
  result.hidden = text === undefined;
  result.textContent = text ?? "";
  const command = $("settings-remote-tailnet-command");
  command.hidden = commands.length === 0;
  command.replaceChildren(
    ...commands.map((line) => {
      const row = document.createElement("div");
      row.textContent = line;
      return row;
    }),
  );
}

/** A paired device stops working when turning this on changes what it knows:
 *  the certificate it pinned (a self-signed one, or none configured so one
 *  is about to be issued), or the address it reaches this machine on. */
function tailnetEnableReplacesPairing(remote: JarvisConfig["remote"]): boolean {
  const status = remoteStatusCache ?? DEFAULT_REMOTE_STATUS;
  if (status.devices.length === 0) return false;
  const pinned =
    status.listening?.certificate.source === "self-signed" ||
    remote.tls.certPath === undefined ||
    remote.tls.keyPath === undefined;
  const nextBind = tailnetRelayChoice
    ? DEFAULT_BIND_ADDRESS
    : primaryBindChoices(bindChoiceList).tailscale?.address;
  return pinned || (nextBind !== undefined && nextBind !== remote.bindAddress);
}

/** Runs one enable or disable. The channel wrote the file, so `remote` is
 *  read back from it; the rest of the draft may hold an edit whose write is
 *  being held back (saveSettings) and stays.
 *  A refusal changed nothing, and the switch redraws from the draft. A failed
 *  read-back changed nothing either, of what the channel already did: the
 *  switch then shows `outcome`, the part of the file this call knows. */
async function changeTailnet(
  run: () => ReturnType<typeof window.jarvis.tailnetDisable>,
  outcome: Partial<JarvisConfig["remote"]["tailnet"]>,
): Promise<void> {
  tailnetBusy = true;
  $("settings-remote-tailnet-confirm").hidden = true;
  showTailnetResult(undefined, []);
  renderTailnetSwitch();
  let result: Awaited<ReturnType<typeof run>>;
  try {
    result = await run();
  } catch (error) {
    console.error(`settings: Tailscale access change failed: ${String(error)}`);
    tailnetBusy = false;
    showTailnetResult(MESSAGES.remoteTailnetFailed(PRIMARY_LANGUAGE), []);
    renderTailnetSwitch();
    return;
  }
  if (!result.ok) {
    tailnetBusy = false;
    showTailnetResult(result.text, result.commands);
    renderTailnetSwitch();
    return;
  }
  const notes: string[] = [];
  if (result.warning !== undefined) notes.push(result.warning);
  if (result.commands.length > 0) {
    notes.push(
      result.restoring === true
        ? MESSAGES.remoteTailnetRestoreLeft(PRIMARY_LANGUAGE)
        : MESSAGES.remoteTailnetForwardLeft(PRIMARY_LANGUAGE),
    );
  }
  try {
    const fresh = await window.jarvis.getSettings();
    tailnetDraftStale = false;
    if (draft !== undefined) draft.remote = fresh.remote;
    if (savedBaseline !== undefined) savedBaseline.remote = structuredClone(fresh.remote);
  } catch (error) {
    console.error(`settings: re-read after a Tailscale access change failed: ${String(error)}`);
    tailnetDraftStale = true;
    notes.push(MESSAGES.remoteTailnetNotRefreshed(PRIMARY_LANGUAGE));
    for (const known of [draft, savedBaseline]) {
      if (known !== undefined) known.remote.tailnet = { ...known.remote.tailnet, ...outcome };
    }
  }
  tailnetBusy = false;
  renderRemote();
  if (notes.length > 0) showTailnetResult(notes.join(" "), result.commands);
}

function wireTailnetSwitch(): void {
  const enable = (): void => {
    const relay = tailnetRelayChoice;
    void changeTailnet(() => window.jarvis.tailnetEnable({ relay }), { enabled: true, relay });
  };
  $("settings-remote-tailnet").addEventListener("change", () => {
    if (draft === undefined || tailnetBusy) return;
    const wanted = ($("settings-remote-tailnet") as HTMLInputElement).checked;
    // Drawn from the answer, not the click: a refusal or a Cancel leaves it.
    renderTailnetSwitch();
    if (!wanted) {
      void changeTailnet(() => window.jarvis.tailnetDisable(), { enabled: false });
    } else if (tailnetEnableReplacesPairing(draft.remote)) {
      showTailnetResult(undefined, []);
      $("settings-remote-tailnet-confirm").hidden = false;
    } else {
      enable();
    }
  });
  $("settings-remote-tailnet-relay").addEventListener("change", () => {
    tailnetRelayChoice = ($("settings-remote-tailnet-relay") as HTMLInputElement).checked;
    // What the warning said was for the other choice.
    $("settings-remote-tailnet-confirm").hidden = true;
  });
  $("settings-remote-tailnet-confirm-yes").addEventListener("click", () => {
    if (!tailnetBusy) enable();
  });
  $("settings-remote-tailnet-confirm-no").addEventListener("click", () => {
    $("settings-remote-tailnet-confirm").hidden = true;
  });
}

function ownerPasswordField(
  id: string,
  label: string,
  autocomplete: "new-password" | "current-password",
): { field: HTMLElement; input: HTMLInputElement } {
  const field = document.createElement("div");
  field.className = "settings-field";
  const labelEl = document.createElement("label");
  labelEl.htmlFor = id;
  labelEl.textContent = label;
  const input = document.createElement("input");
  input.id = id;
  input.type = "password";
  input.autocomplete = autocomplete;
  input.spellcheck = false;
  field.append(labelEl, input);
  return { field, input };
}

function ownerButton(id: string, text: string, className = "settings-add"): HTMLButtonElement {
  const button = document.createElement("button");
  button.id = id;
  button.type = "button";
  button.className = className;
  button.textContent = text;
  button.disabled = ownerBusy;
  return button;
}

/** A remote owner-account change: re-reads the status and redraws only the
 *  passkey list, so a password being typed in the same block survives. */
async function refreshOwnerPasskeys(): Promise<void> {
  await refreshOwnerStatus();
  const list = document.getElementById("settings-remote-owner-passkeys");
  if (list !== null) fillPasskeyList(list);
}

/** Re-reads the owner status and redraws the block and the Enable gate. */
async function afterOwnerChange(): Promise<void> {
  await refreshOwnerStatus();
  ownerBusy = false;
  renderOwnerAccount();
  renderEnableGate();
}

/** Built from scratch on every call; only ever called after an owner
 *  action or on open, never from a remote:update push, so a password being
 *  typed is never wiped by an unrelated status change. Password values are
 *  read only when the button is clicked, and every field is cleared the
 *  moment they have been read. */
function renderOwnerAccount(): void {
  const language = PRIMARY_LANGUAGE;
  const container = $("settings-remote-owner");
  const hasPassword = ownerHasPassword();
  const children: HTMLElement[] = [];

  const title = document.createElement("div");
  title.className = "lbl";
  title.textContent = MESSAGES.remoteOwnerTitle(language);
  const note = document.createElement("div");
  note.className = "settings-note";
  note.textContent = MESSAGES.remoteOwnerNote(language);
  const state = document.createElement("div");
  state.id = "settings-remote-owner-state";
  state.className = hasPassword ? "settings-note" : "settings-note settings-note--warning";
  state.textContent = hasPassword
    ? MESSAGES.remoteOwnerHasPassword(language)
    : MESSAGES.remoteOwnerNoPassword(language);
  children.push(title, note, state);

  if (hasPassword && !ownerFormOpen) {
    const change = ownerButton(
      "settings-remote-owner-change",
      MESSAGES.remoteOwnerChangeButton(language),
    );
    change.addEventListener("click", () => {
      ownerFormOpen = true;
      ownerMessage = undefined;
      renderOwnerAccount();
    });
    children.push(change);
  } else {
    const current = hasPassword
      ? ownerPasswordField(
          "settings-remote-owner-current",
          MESSAGES.remoteOwnerCurrentLabel(language),
          "current-password",
        )
      : undefined;
    const next = ownerPasswordField(
      "settings-remote-owner-new",
      MESSAGES.remoteOwnerNewLabel(language),
      "new-password",
    );
    const confirm = ownerPasswordField(
      "settings-remote-owner-confirm",
      MESSAGES.remoteOwnerConfirmLabel(language),
      "new-password",
    );
    const lengthNote = document.createElement("div");
    lengthNote.className = "settings-note";
    lengthNote.textContent = MESSAGES.remoteOwnerLengthNote(language);
    if (current !== undefined) children.push(current.field);
    children.push(next.field, confirm.field, lengthNote);

    const submit = ownerButton(
      "settings-remote-owner-submit",
      hasPassword
        ? MESSAGES.remoteOwnerChangeButton(language)
        : MESSAGES.remoteOwnerSetButton(language),
      "settings-add settings-add--primary",
    );
    submit.addEventListener("click", () => {
      const currentValue = current?.input.value;
      const nextValue = next.input.value;
      const confirmValue = confirm.input.value;
      if (current !== undefined) current.input.value = "";
      next.input.value = "";
      confirm.input.value = "";
      if (nextValue !== confirmValue) {
        ownerMessage = { text: MESSAGES.remoteOwnerError("mismatch", language), warning: true };
        renderOwnerAccount();
        return;
      }
      ownerBusy = true;
      renderOwnerAccount();
      void window.jarvis
        .setOwnerPassword(currentValue, nextValue)
        .then((result) => {
          if (result.ok) {
            ownerFormOpen = false;
            ownerMessage = { text: MESSAGES.remoteOwnerSaved(language), warning: false };
          } else {
            ownerMessage = {
              text: MESSAGES.remoteOwnerError(result.code, language),
              warning: true,
            };
          }
        })
        .catch(() => {
          ownerMessage = {
            text: MESSAGES.remoteOwnerError("unavailable", language),
            warning: true,
          };
        })
        .finally(() => {
          void afterOwnerChange();
        });
    });
    children.push(submit);

    if (hasPassword) {
      const cancel = ownerButton(
        "settings-remote-owner-cancel",
        MESSAGES.remoteOwnerCancelButton(language),
      );
      cancel.addEventListener("click", () => {
        ownerFormOpen = false;
        ownerMessage = undefined;
        renderOwnerAccount();
      });
      children.push(cancel);
    }
  }

  const message = document.createElement("div");
  message.id = "settings-remote-owner-message";
  message.className =
    ownerMessage?.warning === true ? "settings-note settings-note--warning" : "settings-note";
  message.hidden = ownerMessage === undefined;
  message.textContent = ownerMessage?.text ?? "";
  children.push(message);

  if (hasPassword) {
    const passkeysTitle = document.createElement("div");
    passkeysTitle.className = "lbl";
    passkeysTitle.textContent = MESSAGES.remoteOwnerPasskeysTitle(language);
    const list = document.createElement("div");
    list.id = "settings-remote-owner-passkeys";
    list.className = "settings-rows";
    fillPasskeyList(list);

    const signOut = ownerButton(
      "settings-remote-owner-signout",
      MESSAGES.remoteOwnerSignOutEverywhere(language),
      "settings-add settings-add--danger",
    );
    signOut.addEventListener("click", () => {
      ownerBusy = true;
      renderOwnerAccount();
      void window.jarvis
        .signOutEverywhere()
        .then(() => {
          ownerMessage = { text: MESSAGES.remoteOwnerSignedOut(language), warning: false };
        })
        .catch(() => {
          ownerMessage = {
            text: MESSAGES.remoteOwnerError("unavailable", language),
            warning: true,
          };
        })
        .finally(() => {
          void afterOwnerChange();
        });
    });
    const signOutNote = document.createElement("div");
    signOutNote.className = "settings-note";
    signOutNote.textContent = MESSAGES.remoteOwnerSignOutNote(language);
    children.push(passkeysTitle, list, signOut, signOutNote);
  }

  container.replaceChildren(...children);
}

function fillPasskeyList(list: HTMLElement): void {
  const passkeys = ownerStatusCache?.passkeys ?? [];
  if (passkeys.length === 0) {
    const empty = document.createElement("div");
    empty.className = "settings-note";
    empty.textContent = MESSAGES.remoteOwnerNoPasskeys(PRIMARY_LANGUAGE);
    list.replaceChildren(empty);
  } else {
    list.replaceChildren(...passkeys.map((passkey) => passkeyRow(passkey)));
  }
}

function passkeyRow(passkey: OwnerStatus["passkeys"][number]): HTMLElement {
  const language = PRIMARY_LANGUAGE;
  const row = document.createElement("div");
  row.className = "settings-row";
  const label = document.createElement("bdi");
  label.textContent = passkey.label;
  const added = document.createElement("span");
  added.className = "settings-note";
  added.textContent = MESSAGES.remoteOwnerPasskeyAdded(passkey.createdAt, language);
  const remove = ownerButton(
    `settings-remote-owner-passkey-delete-${passkey.id}`,
    MESSAGES.remoteOwnerPasskeyDelete(language),
    "settings-add settings-add--danger",
  );
  remove.addEventListener("click", () => {
    ownerBusy = true;
    renderOwnerAccount();
    void window.jarvis
      .deletePasskey(passkey.id)
      .then((result) => {
        ownerMessage = result.ok ? undefined : { text: result.text, warning: true };
      })
      .catch(() => {
        ownerMessage = {
          text: MESSAGES.remoteOwnerPasskeyDeleteFailed(language),
          warning: true,
        };
      })
      .finally(() => {
        void afterOwnerChange();
      });
  });
  row.append(label, added, remove);
  return row;
}

/** The 1s countdown on an open pairing window's expiry — at most one timer
 *  running at a time, stopped on any non-open status. */
let expiryTimer: ReturnType<typeof setInterval> | undefined;

function stopExpiryTimer(): void {
  if (expiryTimer !== undefined) clearInterval(expiryTimer);
  expiryTimer = undefined;
}

function updateExpiryText(expiresAt: number): void {
  const seconds = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
  $("settings-remote-pair-expiry").textContent = MESSAGES.remotePairExpires(
    seconds,
    PRIMARY_LANGUAGE,
  );
}

function startExpiryTimer(expiresAt: number): void {
  stopExpiryTimer();
  updateExpiryText(expiresAt);
  expiryTimer = setInterval(() => updateExpiryText(expiresAt), 1000);
}

function renderRemotePairArea(): void {
  const language = PRIMARY_LANGUAGE;
  const status = remoteStatusCache ?? DEFAULT_REMOTE_STATUS;

  const newCode = $("settings-remote-new-code") as HTMLButtonElement;
  newCode.disabled = !(
    status.enabled &&
    status.problem !== "devices-unreadable" &&
    status.problem !== "no-owner-password" &&
    status.problem !== "owner-unreadable" &&
    status.problem !== "sessions-unreadable" &&
    status.pairing.kind === "closed"
  );

  const codeEl = $("settings-remote-pair-code");
  const cancelBtn = $("settings-remote-pair-cancel") as HTMLButtonElement;
  const note = $("settings-remote-pair-note");
  const qrCanvas = $("remote-pair-qr") as HTMLCanvasElement;
  const fingerprintEl = $("settings-remote-pair-fingerprint");

  stopExpiryTimer();

  if (status.pairing.kind === "open") {
    codeEl.textContent = status.pairing.uri;
    startExpiryTimer(status.pairing.expiresAt);
    cancelBtn.hidden = false;
    note.textContent = MESSAGES.remotePairInstructions(language);
    // The QR encodes the same secret-bearing link already shown as text
    // above — drawn only here, only from this remote:update-fed status, and
    // never toDataURL'd, saved or logged (M4 ruling 34's fallback stays the
    // link text, for a QR the phone's camera can't read).
    drawQrOrClear(qrCanvas, status.pairing.uri);
    qrCanvas.hidden = false;
    // Only the tail, never the fingerprint or the secret — see
    // fingerprintTailFromUri's own comment for why it doesn't import the
    // real parser.
    const tail = fingerprintTailFromUri(status.pairing.uri);
    fingerprintEl.textContent =
      tail === undefined ? "" : MESSAGES.remotePairFingerprintTail(tail, language);
  } else {
    codeEl.textContent = "";
    $("settings-remote-pair-expiry").textContent = "";
    cancelBtn.hidden = true;
    qrCanvas.getContext("2d")?.clearRect(0, 0, qrCanvas.width, qrCanvas.height);
    qrCanvas.hidden = true;
    fingerprintEl.textContent = "";
    if (status.pairing.kind === "confirming") {
      const parts = MESSAGES.remotePairWaitingParts(language);
      note.replaceChildren(withNameInBdi(parts.before, status.pairing.deviceName, parts.after));
    } else if (!status.enabled) {
      note.textContent = MESSAGES.remotePairSaveFirst(language);
    } else {
      note.textContent = "";
    }
  }

  const problem = $("settings-remote-problem");
  problem.hidden = status.problem === undefined;
  if (status.problem !== undefined) {
    problem.textContent = MESSAGES.remoteProblem(status.problem, language);
  }

  renderPairReach();
  renderRemoteCertificateNote(status);
  renderRemoteIdleState(status);
  renderRemoteWeb(status);
  renderTailnetState(status);
}

/** Phase 1: browser access's state line, and — only while the web
 *  listener is on — its address as text, the Open button and a QR.
 *  Rendered from `status` only (remote-web.ts), never from the draft: the
 *  switch says what Save will ask for, this says what is running. While a
 *  pairing window is open the address is the browser pairing link, which
 *  carries the pairing secret — same handling as the pairing QR above:
 *  drawn only here, never saved or logged, cleared when the window closes. */
function renderRemoteWeb(status: RemoteStatus): void {
  const language = PRIMARY_LANGUAGE;
  $("settings-remote-web-state").textContent = MESSAGES.remoteWebState(
    remoteWebState(status),
    language,
  );

  const access = $("settings-remote-web-access");
  const urlEl = $("settings-remote-web-url");
  const qr = $("settings-remote-web-qr") as HTMLCanvasElement;
  const qrNote = $("settings-remote-web-qr-note");
  const url = remoteWebUrl(status);
  if (url === undefined) {
    access.hidden = true;
    urlEl.textContent = "";
    qr.getContext("2d")?.clearRect(0, 0, qr.width, qr.height);
    qrNote.textContent = "";
    return;
  }
  access.hidden = false;
  urlEl.textContent = url;
  drawQrOrClear(qr, url);
  qrNote.textContent = MESSAGES.remoteWebQrNote(status.pairing.kind === "open", language);
}

/** Draws `text` as a QR code, or clears the canvas when it cannot be
 *  encoded — never a stale code from an earlier status, and never a throw
 *  out of a status render (the text link beside it still works). Logs only
 *  the failure, never the secret-bearing text. */
function drawQrOrClear(canvas: HTMLCanvasElement, text: string): void {
  try {
    qrToCanvas(canvas, encodeQr(text), QR_MODULE_PX, QR_QUIET_ZONE_MODULES);
  } catch {
    canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
    console.error("settings: the QR code could not be drawn");
  }
}

/** Task 4 rule 4: the bridge's own idle-timer status (RemoteStatus.idle,
 *  M12 Task 1) — rendered from `status` only, same reason
 *  renderRemoteCertificateNote is: what the bridge is doing right now, not
 *  what an unsaved draft asks for.
 *
 *  Ruling 5's draft flip lives here rather than in a separate effect: the
 *  bridge closed its own listener before this status ever arrived (M12
 *  global constraint — "off stays off, and off-by-itself is honest"), so
 *  the panel's job is only to catch the draft and the enabled switch up to
 *  a fact that already happened. It never calls renderSettings() or
 *  renderRemote() — only the two elements it touches directly — so a
 *  status that keeps reporting "disabled" (the record persists until the
 *  next `enabled: true` apply, per bridge.ts) can never loop: the `if
 *  (draft.remote.enabled)` guard makes the second and every later call a
 *  no-op once the draft already agrees. */
function renderRemoteIdleState(status: RemoteStatus): void {
  const language = PRIMARY_LANGUAGE;
  const state = $("settings-remote-idle-state");
  const idle = status.idle;

  if (idle === undefined) {
    state.textContent = "";
    state.hidden = true;
    return;
  }

  if (idle.kind === "armed") {
    state.textContent = MESSAGES.remoteIdleArmed(idle.disableAt, language);
    state.hidden = false;
    return;
  }

  state.textContent = MESSAGES.remoteIdleDisabled(idle.at, idle.afterMinutes, language);
  state.hidden = false;

  if (draft?.remote.enabled) {
    draft.remote.enabled = false;
    ($("settings-remote-enabled") as HTMLInputElement).checked = false;
    $("settings-remote-state").textContent = MESSAGES.remoteState(false, language);
    renderEnableGate();
  }
}

/** Task 4 rule 5: the sidecar proxy's certificate state, under its toggle.
 *  Rendered from `status` only, never from the draft — a config change
 *  the user hasn't saved yet says nothing about what the bridge is
 *  actually serving right now.
 *
 *  `status.listening === undefined` is checked FIRST, before
 *  `sidecarProxy === "needs-certificate"` (review round 1, Important #1):
 *  the bridge reports `needs-certificate` for the whole time the toggle is
 *  on and it simply is not listening yet (disabled, or enabled with zero
 *  paired devices) — bridge.ts's own gate, not only for a live self-signed
 *  or no-SAN certificate. Testing the warning first would assert "the
 *  certificate is self-signed or has no DNS name" about a certificate
 *  nobody is serving. Once `listening` is defined, `needs-certificate`
 *  takes priority over the plain certificate description: it is the more
 *  actionable fact (those tabs are unavailable) and already names the same
 *  certificate problem a self-signed/no-SAN note would. */
function renderRemoteCertificateNote(status: RemoteStatus): void {
  const language = PRIMARY_LANGUAGE;
  const note = $("settings-remote-certificate");

  if (status.listening === undefined) {
    note.textContent = "";
    note.className = "settings-note";
    note.hidden = true;
    return;
  }

  if (status.sidecarProxy === "needs-certificate") {
    note.textContent = MESSAGES.remoteProxyNeedsCertificate(language);
    note.className = "settings-note settings-note--warning";
    note.hidden = false;
    return;
  }

  const { certificate } = status.listening;
  note.textContent =
    certificate.source === "configured" && certificate.hostname !== undefined
      ? MESSAGES.remoteCertificateReal(certificate.hostname, language)
      : MESSAGES.remoteCertificateSelfSigned(language);
  note.className = "settings-note";
  note.hidden = false;
}

// ------------------------------------------------------- Tailscale cert row

// Opened through the existing external-link path (workspace.ts/
// session-view.ts's own openLink handlers): a Workspace tab under the
// reserved personal-browser project, never window.open — the main window's
// webContents denies every window.open/target=_blank outright
// (main.ts's setWindowOpenHandler), so a real anchor or window.open here
// would silently do nothing.
const TAILSCALE_ADMIN_URL = "https://login.tailscale.com/admin/dns";

/** True while a Get/Renew click is in flight — disables the button and
 *  swaps its label, same discipline testAgentRow's "…" state and the
 *  revoke button's disable-for-the-round-trip use elsewhere in this file. */
let certBusy = false;

/** The certificate's own name, read back from the path this module's own
 *  `remote:tailscaleCert` channel writes (tailscale-cert.ts's
 *  `<dir>/tls/<name>.crt`) — undefined for anything else (a hand-configured
 *  path, or no certificate at all), which falls back to showing the raw
 *  path instead. A pure string parse: no filesystem access, so it still
 *  works after Settings has been reopened and the draft is all that is left. */
function tailscaleCertNameFromPath(certPath: string): string | undefined {
  const parts = certPath.split(/[/\\]/);
  const file = parts[parts.length - 1];
  const dir = parts[parts.length - 2];
  if (dir !== "tls" || file === undefined || !file.endsWith(".crt")) return undefined;
  const name = file.slice(0, -".crt".length);
  return name === "" ? undefined : name;
}

/** The status text and Get/Renew button under the sidecar proxy switch,
 *  plus the Tailscale hint beneath it — all read from `draft.remote`, the
 *  same status-not-live-bridge discipline the port/idle/push fields above
 *  already follow (unlike renderRemoteCertificateNote, which describes what
 *  the bridge is actually serving right now). */
function renderRemoteCertRow(): void {
  if (draft === undefined) return;
  const language = PRIMARY_LANGUAGE;
  const { tls, bindAddress } = draft.remote;
  const hasCert = tls.certPath !== undefined && tls.keyPath !== undefined;

  const status = $("settings-remote-cert-status");
  if (!hasCert) {
    status.textContent = MESSAGES.remoteCertNone(language);
  } else {
    const certPath = tls.certPath as string;
    const name = tailscaleCertNameFromPath(certPath);
    status.textContent =
      name !== undefined
        ? MESSAGES.remoteCertNamed(name, language)
        : MESSAGES.remoteCertPath(certPath, language);
  }

  const button = $("settings-remote-cert-button") as HTMLButtonElement;
  button.disabled = certBusy;
  if (!certBusy) {
    button.textContent = hasCert
      ? MESSAGES.remoteCertRenewButton(language)
      : MESSAGES.remoteCertGetButton(language);
  }

  const hint = $("settings-remote-cert-hint");
  const showHint = !hasCert && isMeshAddress(bindAddress);
  hint.hidden = !showHint;
  hint.textContent = showHint ? MESSAGES.remoteCertHint(language) : "";
}

/** Renders `remote:tailscaleCert`'s failure into the error row beneath the
 *  button — a plain sentence for every kind except https-disabled, whose
 *  middle clause becomes a clickable control that opens the Tailscale admin
 *  console the same way every other in-app link does. */
function renderRemoteCertError(
  result: Extract<Awaited<ReturnType<typeof window.jarvis.tailscaleCert>>, { ok: false }>,
): void {
  const language = PRIMARY_LANGUAGE;
  const error = $("settings-remote-cert-error");
  error.hidden = false;

  if (result.kind === "no-tailscale") {
    error.textContent = MESSAGES.remoteCertNoTailscale(language);
    return;
  }
  if (result.kind === "not-connected") {
    error.textContent = MESSAGES.remoteCertNotConnected(language);
    return;
  }
  if (result.kind === "https-disabled") {
    const parts = MESSAGES.remoteCertHttpsDisabled(language);
    const link = document.createElement("button");
    link.type = "button";
    link.className = "settings-link-button";
    link.textContent = parts.link;
    link.addEventListener("click", () => {
      void window.jarvis.openTab(PERSONAL_PROJECT, TAILSCALE_ADMIN_URL);
    });
    error.replaceChildren(
      document.createTextNode(parts.before),
      link,
      document.createTextNode(parts.after),
    );
    return;
  }
  error.textContent = `${MESSAGES.remoteCertFailed(language)} ${result.detail}`;
}

function clearRemoteCertError(): void {
  const error = $("settings-remote-cert-error");
  error.replaceChildren();
  error.hidden = true;
}

/** Round 3: on a first-time setup (remote access off, address still the
 *  config default) the picker proposes the best address rather than making
 *  the user hunt for Tailscale/Wi-Fi behind Advanced… — see
 *  proposedBindAddress for why an enabled loopback bind is left alone.
 *  Called only once per open, right after a fresh bindChoiceList arrives
 *  (see loadBindChoices). Nothing here reaches jarvis.yaml on its own: the
 *  proposal goes into the baseline as well as the draft, so it is not an
 *  edit and does not trigger a write. It is written alongside the next
 *  change the user actually makes — what pressing Save used to do. */
function applyDefaultBindSelection(): void {
  if (draft === undefined || savedBaseline === undefined) return;
  if (draft.remote.bindAddress !== DEFAULT_BIND_ADDRESS) return;
  const proposed = proposedBindAddress(savedBaseline.remote, DEFAULT_BIND_ADDRESS, bindChoiceList);
  if (proposed === undefined) return;
  draft.remote.bindAddress = proposed;
  savedBaseline.remote.bindAddress = proposed;
}

/** What a phone needs before it scans. Read from the address in the code, so it
 *  is right for the listener that is up, not for an address still being saved. */
function renderPairReach(): void {
  const el = $("settings-remote-pair-reach");
  const status = remoteStatusCache ?? DEFAULT_REMOTE_STATUS;
  const host = status.listening?.host ?? draft?.remote.bindAddress;
  el.hidden = !status.enabled || host === undefined;
  if (el.hidden || host === undefined) return;
  const relayed = status.tailnet?.kind === "on";
  const kind =
    relayed || isMeshAddress(host)
      ? "tailscale"
      : host === "::1" || host.startsWith("127.")
        ? "this-machine"
        : "local";
  el.classList.toggle("settings-note--warning", kind === "this-machine");
  el.textContent = MESSAGES.remotePairReach(kind, PRIMARY_LANGUAGE);
}

function renderBindChoices(): void {
  if (draft === undefined) return;
  const address = draft.remote.bindAddress;
  const container = $("settings-remote-choices");
  // Arrow-key navigation drives this group one radio at a time; each change
  // rebuilds it from scratch, so without this the second arrow press has
  // nothing to move because focus already fell to <body>. Scoped to an
  // actual radio (M3 Minor A): `container.contains(activeElement)` used to
  // be true for the "Other…" text field too (it lives inside this same
  // container), which stole focus away from that field back onto a radio
  // the instant it rebuilt — see the sibling check below for that field.
  const activeElement = document.activeElement;
  const hadFocusInGroup =
    activeElement instanceof HTMLInputElement &&
    activeElement.type === "radio" &&
    container.contains(activeElement);
  const hadFocusInOtherField =
    activeElement instanceof HTMLInputElement &&
    activeElement.dataset["field"] === "bindAddress" &&
    container.contains(activeElement);
  container.replaceChildren();

  renderPairReach();
  const { tailscale, wifi, rest } = primaryBindChoices(bindChoiceList);
  const listed = bindChoiceList.some((choice) => choice.address === address);
  const otherChecked = otherBindPicked || !listed;

  const tailscaleChecked =
    !otherChecked && tailscale !== undefined && tailscale.address === address;
  const wifiChecked = !otherChecked && wifi !== undefined && wifi.address === address;

  const tailscaleRadio = bindRadio(
    MESSAGES.remoteTailscaleLabel(PRIMARY_LANGUAGE),
    tailscale?.address ?? "",
    tailscaleChecked,
    () => {
      if (draft === undefined || tailscale === undefined) return;
      otherBindPicked = false;
      draft.remote.bindAddress = tailscale.address;
    },
    { disabled: tailscale === undefined, dataChoice: "tailscale" },
  );
  tailscaleRadio.classList.add("settings-remote-choice--primary");
  container.append(tailscaleRadio);
  if (tailscale === undefined) {
    const missing = document.createElement("div");
    missing.className = "settings-note";
    missing.id = "settings-remote-tailscale-missing";
    missing.textContent = MESSAGES.remoteTailscaleMissing(PRIMARY_LANGUAGE);
    container.append(missing);
  }

  const wifiRadio = bindRadio(
    MESSAGES.remoteWifiLabel(PRIMARY_LANGUAGE),
    wifi?.address ?? "",
    wifiChecked,
    () => {
      if (draft === undefined || wifi === undefined) return;
      otherBindPicked = false;
      draft.remote.bindAddress = wifi.address;
    },
    { disabled: wifi === undefined, dataChoice: "wifi" },
  );
  wifiRadio.classList.add("settings-remote-choice--primary");
  container.append(wifiRadio);

  // Everything else — loopback, IPv6, a second interface, Other… — behind
  // one disclosure, open by itself only when the saved address is one of
  // these rather than a primary: a custom or less-common choice should be
  // visible the moment the panel opens, not hunted for.
  const advanced = document.createElement("details");
  advanced.id = "settings-remote-advanced";
  advanced.className = "settings-remote-advanced";
  advanced.open = !tailscaleChecked && !wifiChecked;
  const summary = document.createElement("summary");
  summary.textContent = MESSAGES.remoteAdvancedLabel(PRIMARY_LANGUAGE);
  advanced.append(summary);

  const advancedBody = document.createElement("div");
  advancedBody.className = "settings-remote-advanced-body";

  for (const choice of rest) {
    advancedBody.append(
      bindRadio(
        bindChoiceCaption(choice, PRIMARY_LANGUAGE),
        choice.address,
        !otherChecked && choice.address === address,
        () => {
          if (draft === undefined) return;
          otherBindPicked = false;
          draft.remote.bindAddress = choice.address;
        },
      ),
    );
  }

  // A plain wrapper, not a <label> around both: the address field must not
  // sit inside a label whose implicit click target is the radio — the same
  // reason the Docker picker keeps its <select> out of one.
  const other = document.createElement("div");
  other.className = "settings-remote-other";
  const otherLabel = bindRadio(
    MESSAGES.remoteOtherAddress(PRIMARY_LANGUAGE),
    "",
    otherChecked,
    () => {
      otherBindPicked = true;
    },
    { dataChoice: "other" },
  );

  const field = document.createElement("input");
  field.type = "text";
  field.className = "mono";
  field.autocomplete = "off";
  field.dataset["field"] = "bindAddress";
  field.placeholder = MESSAGES.remoteOtherPlaceholder(PRIMARY_LANGUAGE);
  // The radio beside it is the only labelled control in this row — its own
  // accessible name is "Other…", not "the address", so this field needs one
  // of its own rather than inheriting the radio's.
  field.setAttribute("aria-label", MESSAGES.remoteOtherAddress(PRIMARY_LANGUAGE));
  // An IP literal reads left-to-right regardless of the panel's own
  // direction, same reason the listed choices' address span gets this below.
  field.dir = "ltr";
  field.value = otherChecked ? address : "";
  field.disabled = !otherChecked;
  field.addEventListener("change", () => {
    if (draft === undefined) return;
    const typed = field.value.trim();
    // An emptied field is not an address, so the last one stands — and the
    // field must show that, the same snap-back the port field does, so the
    // panel never displays an address different from the one it will save.
    // A hostname is committed and refused by Save's one validation pass,
    // with the reason — parseConfig owns the IP-literal rule, not this field.
    if (typed === "") {
      field.value = draft.remote.bindAddress;
      return;
    }
    draft.remote.bindAddress = typed;
    clearSaveStatus();
    renderBindChoices();
  });
  other.append(otherLabel, field);
  advancedBody.append(other);
  advanced.append(advancedBody);
  container.append(advanced);

  if (hadFocusInGroup) {
    container.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.focus();
  } else if (hadFocusInOtherField) {
    field.focus();
  }

  const allNote = $("settings-remote-all-note");
  allNote.textContent = MESSAGES.remoteAllInterfaces(PRIMARY_LANGUAGE);
  allNote.hidden = !isEveryInterfaceAddress(address);

  // The Tailscale hint depends on bindAddress, which this function just
  // possibly changed — kept live as the picker is used, not only at open.
  renderRemoteCertRow();
}

/** One radio in the picker, with its label and (for a listed choice) the
 *  address itself, which is the thing a user actually recognises. `caption`
 *  is a string for a plain label (the two primaries, "Other…") or a Node for
 *  a listed choice in Advanced…, whose caption isolates the OS-given
 *  interface name (bindChoiceCaption). */
function bindRadio(
  caption: string | Node,
  address: string,
  checked: boolean,
  onPick: () => void,
  options?: { disabled?: boolean; dataChoice?: string },
): HTMLElement {
  const label = document.createElement("label");
  label.className = "settings-remote-choice";
  const radio = document.createElement("input");
  radio.type = "radio";
  radio.name = "settings-remote-bind";
  radio.value = address;
  radio.checked = checked;
  radio.disabled = options?.disabled ?? false;
  if (options?.dataChoice !== undefined) radio.dataset["choice"] = options.dataChoice;
  radio.addEventListener("change", () => {
    if (!radio.checked) return;
    onPick();
    clearSaveStatus();
    renderBindChoices();
  });
  const text = document.createElement("span");
  if (typeof caption === "string") text.textContent = caption;
  else text.append(caption);
  label.append(radio, text);
  if (address !== "") {
    const shown = document.createElement("span");
    shown.className = "mono";
    // An IPv6 literal is long and reads left-to-right; without this an
    // Arabic label around it can reorder it visually.
    shown.dir = "ltr";
    shown.textContent = address;
    label.append(shown);
  }
  return label;
}

/** A choice's caption, with its OS-given interface name bidi-isolated: a
 *  Latin adapter name ("vEthernet (WSL)") that ends in digits or punctuation
 *  can otherwise reorder visually inside the Arabic label around it. Built
 *  from `remoteBindChoiceLabel(kind, "", language)` (the name alone) plus the
 *  same " — iface" join messages.ts uses, so the combined text matches
 *  MESSAGES.remoteBindChoiceLabel(kind, iface, language) exactly. */
function bindChoiceCaption(choice: BindChoice, language: "ar" | "en"): Node {
  // remoteBindChoiceLabel ignores iface entirely for "loopback" (always
  // "This machine only"/"هذا الجهاز فقط"), so there is no iface name to
  // isolate — matching that here keeps the reconstructed text identical to
  // calling remoteBindChoiceLabel(kind, iface, language) directly.
  if (choice.kind === "loopback" || choice.iface === "") {
    return document.createTextNode(
      MESSAGES.remoteBindChoiceLabel(choice.kind, choice.iface, language),
    );
  }
  const fragment = document.createDocumentFragment();
  fragment.append(
    document.createTextNode(
      `${isVirtualInterface(choice) ? MESSAGES.remoteVirtualNetwork(language) : MESSAGES.remoteBindChoiceLabel(choice.kind, "", language)} — `,
    ),
  );
  const iface = document.createElement("bdi");
  iface.textContent = choice.iface;
  fragment.append(iface);
  return fragment;
}

/** Devices are milestone 4's devices.json, and deliberately not jarvis.yaml
 *  (a Settings save rewrites that file wholesale) — RemoteStatus.devices is
 *  the only source for this list. */
/** The device being asked about, kept across a status push's re-render. */
let revokeAsking: string | undefined;
/** Said under the list after a revoke: the row itself is gone by then. */
let revokedName: string | undefined;

function renderPairedDevices(): void {
  const status = remoteStatusCache ?? DEFAULT_REMOTE_STATUS;
  const container = $("settings-remote-devices");
  const after: HTMLElement[] = [];
  if (revokedName !== undefined) {
    const note = document.createElement("div");
    note.className = "settings-note settings-note--warning";
    note.setAttribute("role", "status");
    note.textContent = MESSAGES.phoneUi(PRIMARY_LANGUAGE).revoked(revokedName);
    after.push(note);
  }

  if (status.devices.length === 0) {
    const empty = document.createElement("div");
    empty.className = "settings-note";
    empty.textContent = MESSAGES.remoteNoDevices(PRIMARY_LANGUAGE);
    container.replaceChildren(empty, ...after);
    return;
  }

  container.replaceChildren(...status.devices.map((device) => deviceRow(device)), ...after);
}

function deviceRow(device: RemoteDeviceStatus): HTMLElement {
  const language = PRIMARY_LANGUAGE;
  const row = document.createElement("div");
  row.className = "settings-row";

  const name = document.createElement("bdi");
  name.textContent = device.name;
  row.append(name);

  const state = document.createElement("span");
  state.className = "settings-note";
  state.textContent = device.connected
    ? MESSAGES.remoteDeviceConnected(language)
    : device.lastSeenAt !== undefined
      ? MESSAGES.remoteDeviceLastSeen(device.lastSeenAt, language)
      : MESSAGES.remoteDeviceNeverSeen(language);
  row.append(state);

  // Phase 1: which client paired — the browser build or the app.
  const client = document.createElement("span");
  client.className = "settings-note";
  client.textContent = MESSAGES.remoteWebDeviceClient(remoteDeviceClient(device), language);
  row.append(client);

  // Ruling h: a third note, only when this device has actually registered
  // for push — never an empty node for one that hasn't (platform-only,
  // mirroring RemoteDeviceStatus.push; the token itself never reaches here).
  if (device.push !== undefined) {
    const push = document.createElement("span");
    push.className = "settings-note";
    push.textContent = MESSAGES.remoteDevicePush(device.push, language);
    row.append(push);
  }

  const failure = document.createElement("span");
  failure.className = "settings-note settings-note--warning";

  const revoke = document.createElement("button");
  revoke.type = "button";
  // Danger, not the neutral "+ Add" styling every other .settings-add
  // button carries — board 5's PAIRED DEVICES card draws this one outlined
  // in the danger colour, since unlike an add it cannot be undone.
  revoke.className = "settings-add settings-add--danger";
  revoke.textContent = MESSAGES.remoteRevoke(language);
  revoke.addEventListener("click", () => {
    revokeAsking = device.id;
    renderPairedDevices();
  });
  if (revokeAsking === device.id) row.append(revokeConfirm(device, failure), failure);
  else row.append(revoke, failure);

  return row;
}

function revokeConfirm(device: RemoteDeviceStatus, failure: HTMLElement): HTMLElement {
  const language = PRIMARY_LANGUAGE;
  const ui = MESSAGES.phoneUi(language);
  const status = remoteStatusCache ?? DEFAULT_REMOTE_STATUS;
  const box = document.createElement("div");
  box.className = "phone-revoke";
  box.setAttribute("role", "group");

  const lines = [ui.revokeAsk(device.name)];
  if (status.devices.length === 1 && status.tailnet.kind === "off") lines.push(ui.revokeOnlyPhone);
  for (const line of lines) {
    const text = document.createElement("div");
    text.className = "settings-note settings-note--warning";
    text.textContent = line;
    box.append(text);
  }

  const revoke = document.createElement("button");
  revoke.type = "button";
  revoke.className = "settings-add settings-add--danger phone-revoke-yes";
  revoke.textContent = MESSAGES.remoteRevoke(language);
  revoke.addEventListener("click", () => {
    // Disabled for the round trip: a second click before the first
    // resolves would revoke the same device twice (harmless on the bridge
    // side, but a stray double-request over IPC for no reason).
    revoke.disabled = true;
    void window.jarvis
      .revokeRemoteDevice(device.id)
      .then((result) => {
        if (!result.ok) {
          failure.textContent = result.text;
          revoke.disabled = false;
          return;
        }
        // A success re-renders via the next RemoteStatus push (the device
        // drops out of the list), so the button is left disabled rather
        // than re-enabled on a row that is about to disappear.
        revokeAsking = undefined;
        revokedName = device.name;
      })
      .catch((error: unknown) => {
        console.error(`settings: revokeRemoteDevice failed: ${String(error)}`);
        revoke.disabled = false;
      });
  });

  const keep = document.createElement("button");
  keep.type = "button";
  keep.className = "settings-add phone-revoke-keep";
  keep.textContent = ui.revokeKeep;
  keep.addEventListener("click", () => {
    revokeAsking = undefined;
    renderPairedDevices();
  });
  box.append(revoke, keep);
  return box;
}

async function loadBindChoices(): Promise<void> {
  try {
    bindChoiceList = await window.jarvis.remoteBindChoices();
  } catch {
    // Without a listing the configured address still shows, under "Other…":
    // the picker degrades rather than the route breaking.
    bindChoiceList = [];
  }
  applyDefaultBindSelection();
  renderBindChoices();
}

// "Every interface" — the many spellings meaning "listen on all of them",
// which net.isIP accepts (0.0.0.0, ::, ::ffff:0.0.0.0, a fully spelled
// 0:0:0:0:0:0:0:0, and less common ones such as ::0.0.0.0 or
// 0:0:0:0:0:ffff:0.0.0.0 among them). The renderer can't import node:net
// (renderer/no-value-imports.test.ts bars a value import from any workspace
// package that wraps it, and this is Node core besides), so the spellings
// that matter are recognised by hand from a normalised address.
function isEveryInterfaceAddress(address: string): boolean {
  const bare = address.split("%")[0] ?? ""; // a zone id names the interface, not the address
  if (isZeroIPv4(bare)) return true;
  const groups = expandIPv6(bare);
  if (groups === undefined) return false;
  if (groups.every((group) => group === 0)) return true;
  // The IPv4-mapped unspecified address, ::ffff:0.0.0.0 and its equivalent
  // spellings: the mapping marker (0xffff) in group 5 is deliberately
  // non-zero, so it needs its own check rather than falling out of the
  // plain "every group is zero" one above.
  return (
    groups[0] === 0 &&
    groups[1] === 0 &&
    groups[2] === 0 &&
    groups[3] === 0 &&
    groups[4] === 0 &&
    groups[5] === 0xffff &&
    groups[6] === 0 &&
    groups[7] === 0
  );
}

function isZeroIPv4(address: string): boolean {
  const octets = address.split(".");
  return (
    octets.length === 4 && octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) === 0)
  );
}

/** The address's eight 16-bit groups if it is IPv6-shaped, expanding a "::"
 *  run into position and a trailing IPv4-mapped dotted quad (as in
 *  "::ffff:0.0.0.0" or "0:0:0:0:0:0:0.0.0.0") into its two 16-bit halves;
 *  undefined for anything else, including malformed input — this never
 *  throws. Unlike an "is every group zero" check, the IPv4-mapped check
 *  above cares which group is which, so — unlike an earlier version of this
 *  function — the zero-fill for "::" is spliced into its real position,
 *  not merely appended. */
function expandIPv6(address: string): number[] | undefined {
  if (!address.includes(":")) return undefined;
  const halves = address.split("::");
  if (halves.length > 2) return undefined;
  const compressed = halves.length === 2;

  const splitHex = (part: string | undefined): string[] =>
    part === undefined || part === "" ? [] : part.split(":");
  const head = splitHex(halves[0]);
  const tail = splitHex(halves[1]);

  // A mapped IPv4 dotted quad is always the address's final token, so it is
  // the last token of whichever half is written last: tail when compressed
  // (and non-empty), head otherwise.
  const dest = tail.length > 0 ? tail : head;
  const lastToken = dest.at(-1);
  if (lastToken?.includes(".")) {
    const mapped = ipv4ToHextets(lastToken);
    if (mapped === undefined) return undefined;
    dest.splice(dest.length - 1, 1, ...mapped);
  }

  if (![...head, ...tail].every((group) => /^[0-9a-f]{1,4}$/i.test(group))) return undefined;
  const missing = 8 - head.length - tail.length;
  if (compressed ? missing < 1 : missing !== 0) return undefined;
  const zeros = Array<string>(compressed ? missing : 0).fill("0");
  return [...head, ...zeros, ...tail].map((group) => Number.parseInt(group, 16));
}

/** A dotted IPv4 quad's two 16-bit words, or undefined if it is not one. */
function ipv4ToHextets(dotted: string): [string, string] | undefined {
  const octets = dotted.split(".");
  if (
    octets.length !== 4 ||
    !octets.every((part) => /^\d{1,3}$/.test(part) && Number(part) <= 255)
  ) {
    return undefined;
  }
  const [a = 0, b = 0, c = 0, d = 0] = octets.map(Number);
  return [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
}

// --------------------------------------------------------- Save / restart

// These services are constructed at startup. Their running instances cannot
// safely be swapped by mutating the config object, so the restart affordance
// is kept only while one of their inputs actually differs.
const RESTART_KEYS = [
  "brain",
  "voice",
  "whisper",
  "terminal",
  "performance",
  "sessions",
  "headlamp",
] as const;
// Keys inside those sections that apply live (`terminal.fontSize`:
// terminal-font.ts), so changing only them must not ask for a restart.
const LIVE_KEYS: Partial<Record<(typeof RESTART_KEYS)[number], readonly string[]>> = {
  terminal: ["fontSize"],
};

function restartView(config: JarvisConfig, key: (typeof RESTART_KEYS)[number]): unknown {
  const live = LIVE_KEYS[key];
  if (live === undefined) return config[key];
  return Object.fromEntries(Object.entries(config[key]).filter(([name]) => !live.includes(name)));
}

/** Whether what is saved differs, in a startup-only key, from what the
 *  running services were built from. */
function restartRequired(): boolean {
  const running = restartBaseline;
  const saved = savedBaseline;
  if (running === undefined || saved === undefined) return false;
  return RESTART_KEYS.some(
    (key) => JSON.stringify(restartView(running, key)) !== JSON.stringify(restartView(saved, key)),
  );
}

/** `remote` and `daemon` are written by their own channels as well as by a
 *  save (pairing, the Tailscale switch, the background toggle), so a
 *  snapshot's copy of them can be stale. Undo never restores either, and a
 *  change to them alone is not a step Undo goes back to. */
function withoutLiveSections(config: JarvisConfig): string {
  const { remote: _remote, daemon: _daemon, ...rest } = config;
  return JSON.stringify(rest);
}

/** Undo and Restart, from the state above. Restart stays for as long as it
 *  is true, not just until the next edit. */
function renderSaveState(): void {
  const undo = $("settings-undo") as HTMLButtonElement;
  undo.textContent = MESSAGES.settingsUndo(PRIMARY_LANGUAGE);
  undo.disabled = undoStack.length === 0;
  ($("settings-restart") as HTMLElement).hidden = !restartRequired();
}

/** Whether the draft holds a row that still lacks the one thing that makes
 *  it mean something: an agent's command, a project's path, a routing
 *  rule's agent (blank on a new rule, and blanked when its agent is
 *  removed), or a Docker row still carrying the placeholder "+ Add" seeded
 *  it with. */
function hasUnfinishedRow(config: JarvisConfig): boolean {
  if (Object.values(config.registry.agents).some((agent) => agent.command.trim() === "")) {
    return true;
  }
  if (Object.values(config.projects).some((path) => path.trim() === "")) return true;
  if ((config.registry.routing ?? []).some((rule) => rule.agent === "")) return true;
  return Object.values(config.docker).some((entries) =>
    entries.some((entry) => entry.name === entry.container && /^container-\d+$/.test(entry.name)),
  );
}

export async function saveSettings(): Promise<void> {
  if (draft === undefined) return;
  if (savedBaseline !== undefined && JSON.stringify(draft) === JSON.stringify(savedBaseline)) {
    return;
  }
  // A row just added and not filled in yet is not written: an agent with no
  // command or a project with no path would either be refused by the parser
  // or, worse, be applied. Said in the status line, in the ordinary colour —
  // it is a step in progress, not a failure.
  if (hasUnfinishedRow(draft)) {
    const status = $("settings-status");
    status.textContent = MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE);
    status.classList.remove("settings-status--error");
    return;
  }
  // The draft's `remote` is out of date until a Tailscale change answers
  // (busy) or until Settings re-reads the file (stale); writing it would put
  // the old address and certificate back. Busy passes on its own, and
  // renderTailnetSwitch queues the write again when it does. Stale does
  // not, so it is said out loud rather than leaving an edit silently
  // unwritten.
  if (tailnetBusy) return;
  if (tailnetDraftStale) {
    showSettingsError(MESSAGES.settingsSavePaused(PRIMARY_LANGUAGE));
    return;
  }
  if (saveInFlight) {
    saveAgain = true;
    return;
  }
  saveInFlight = true;
  // A copy: the draft can be edited again before this write answers, and
  // the baseline must become exactly what was sent, not what it grew into.
  const sent = structuredClone(draft);
  const before = savedBaseline;
  const wasUndo = undoing;
  undoing = false;
  let result: Awaited<ReturnType<typeof window.jarvis.saveSettings>>;
  try {
    result = await window.jarvis.saveSettings(sent);
  } catch (error: unknown) {
    result = {
      ok: false,
      text: MESSAGES.settingsSaveFailed(PRIMARY_LANGUAGE),
      detail: String(error),
      language: PRIMARY_LANGUAGE,
    };
  }
  saveInFlight = false;
  const status = $("settings-status");
  if (!result.ok) {
    // The draft keeps the edit, so it is still on screen to be corrected;
    // the next change tries the write again.
    status.textContent = `${result.text} ${result.detail}`;
    status.classList.add("settings-status--error");
  } else {
    savedBaseline = sent;
    // compose.ts merges a saved config in place, so collab:projects reflects it at once.
    if (JSON.stringify(sent.projects) !== JSON.stringify(before?.projects)) {
      // Redrawn first: the rows are now saved, which the Tracker button reads.
      renderProjects();
      void projectTrackers?.load();
    }
    if (
      !wasUndo &&
      before !== undefined &&
      withoutLiveSections(before) !== withoutLiveSections(sent)
    ) {
      undoStack.push(before);
    }
    status.textContent = restartRequired()
      ? MESSAGES.settingsSavedRestart(PRIMARY_LANGUAGE)
      : wasUndo
        ? MESSAGES.settingsUndone(PRIMARY_LANGUAGE)
        : MESSAGES.settingsSavedLive(PRIMARY_LANGUAGE);
    status.classList.remove("settings-status--error");
    // Every open terminal, now. The same size as before is a no-op, so saving
    // some other section leaves a session zoom alone.
    setTerminalFontBase(sent.terminal.fontSize);
    window.dispatchEvent(new Event("jarvis:settings-saved"));
  }
  renderSaveState();
  if (saveAgain) {
    saveAgain = false;
    scheduleAutosave();
  }
}

/** Puts back the config as it stood before the last saved change, and
 *  writes it. `remote` and `daemon` stay as they are now (see
 *  withoutLiveSections). */
export function undoSettings(): void {
  if (draft === undefined) return;
  const previous = undoStack.pop();
  if (previous === undefined) return;
  draft = { ...structuredClone(previous), remote: draft.remote, daemon: draft.daemon };
  undoing = true;
  renderSettings();
  renderSaveState();
  scheduleAutosave();
}

export type WelcomeWriteResult = { ok: true; added: string[] } | { ok: false; detail: string };

/** Adds projects for the welcome wizard, through the same settings write
 *  Settings itself uses — the file is read fresh, the new rows go into it, and
 *  it is saved with saveSettings' own validation. The live draft (Settings may
 *  have been open under the wizard) and its baseline get the same rows, so the
 *  next autosave from that draft does not delete what was just added. */
export async function addProjectsFromWelcome(
  picks: readonly { name: string; path: string }[],
): Promise<WelcomeWriteResult> {
  try {
    const fresh = await window.jarvis.getSettings();
    const { projects, added } = withProjects(fresh.projects, picks);
    if (added.length === 0) return { ok: true, added };
    const next = { ...fresh, projects };
    const result = await window.jarvis.saveSettings(next);
    if (!result.ok) return { ok: false, detail: result.detail };
    for (const config of [draft, savedBaseline, restartBaseline]) {
      if (config === undefined) continue;
      for (const name of added) config.projects[name] = projects[name] as string;
      if (config.contexts) config.contexts = projectContexts(config);
    }
    if (draft !== undefined && document.getElementById("settings-projects") !== null)
      renderSettings();
    window.dispatchEvent(new Event("jarvis:settings-saved"));
    return { ok: true, added };
  } catch (error: unknown) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

/** Turns the remote bridge on, for the welcome wizard's Phone step: the same
 *  `remote.enabled` write Settings' Enable switch makes. Never picks an address
 *  — that stays a choice in Settings. */
export async function enableRemoteFromWelcome(): Promise<
  { ok: true } | { ok: false; detail: string }
> {
  try {
    const fresh = await window.jarvis.getSettings();
    if (!fresh.remote.enabled) {
      fresh.remote.enabled = true;
      const result = await window.jarvis.saveSettings(fresh);
      if (!result.ok) return { ok: false, detail: result.detail };
    }
    for (const config of [draft, savedBaseline]) {
      if (config !== undefined) config.remote.enabled = true;
    }
    const toggle = document.getElementById("settings-remote-enabled");
    if (draft !== undefined && toggle instanceof HTMLInputElement) toggle.checked = true;
    return { ok: true };
  } catch (error: unknown) {
    return { ok: false, detail: error instanceof Error ? error.message : String(error) };
  }
}

export async function savePrayerSettings(prayer: JarvisConfig["prayer"]): Promise<void> {
  if (draft === undefined) return;
  draft.prayer = prayer;
  clearSaveStatus();
}

// Wired once, the first time Settings is ever opened — these are static
// single fields and the section's own add buttons, not rebuilt per render
// the way each section's rows are.
function wireStaticFields(): void {
  attachBrowse("settings-brain-cwd", "directory");
  attachBrowse("settings-whisper-binary", "file");
  attachBrowse("settings-whisper-model", "file");
  $("settings-brain-cwd").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.brain.cwd = ($("settings-brain-cwd") as HTMLInputElement).value;
    clearSaveStatus();
  });
  $("settings-brain-prompt").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.brain.systemPrompt = ($("settings-brain-prompt") as HTMLTextAreaElement).value;
    clearSaveStatus();
  });
  $("settings-brain-account").addEventListener("change", () => {
    if (draft === undefined) return;
    const value = ($("settings-brain-account") as HTMLSelectElement).value;
    if (value === "") {
      delete draft.brain.accountId;
      delete draft.brain.configDir;
    } else {
      draft.brain.accountId = value;
      draft.brain.configDir = draft.registry.agents[value]?.configDir;
    }
    clearSaveStatus();
  });

  $("settings-whisper-binary").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.whisper.binaryPath = ($("settings-whisper-binary") as HTMLInputElement).value;
    clearSaveStatus();
  });
  $("settings-whisper-model").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.whisper.modelPath = ($("settings-whisper-model") as HTMLInputElement).value;
    clearSaveStatus();
  });

  $("settings-voice-en").addEventListener("change", () => {
    if (draft === undefined) return;
    const chosen = ($("settings-voice-en") as HTMLSelectElement).value;
    const voice = installedVoices.find((entry) => entry.name === chosen);
    // Choosing a voice is what chooses the engine; there is no second switch
    // to get out of step with the name on screen.
    draft.voice.engine = voice?.engine ?? "say";
    if (draft.voice.engine === "say") draft.voice.englishVoice = chosen;
    clearSaveStatus();
  });
  $("settings-voice-ar").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.voice.arabicVoice = ($("settings-voice-ar") as HTMLSelectElement).value;
    clearSaveStatus();
  });
  $("settings-voice-en-play").addEventListener("click", () =>
    previewVoice("settings-voice-en", "en"),
  );
  $("settings-voice-ar-play").addEventListener("click", () =>
    previewVoice("settings-voice-ar", "ar"),
  );
  $("settings-terminal-font-size").addEventListener("change", () => {
    if (draft === undefined) return;
    const input = $("settings-terminal-font-size") as HTMLInputElement;
    const size = Number(input.value);
    // Out of range, fractional or not a number: put the field back rather
    // than save something config.ts would refuse to load.
    if (input.value.trim() === "" || !isTerminalFontSize(size)) {
      input.value = String(draft.terminal.fontSize);
      return;
    }
    draft.terminal.fontSize = size;
    clearSaveStatus();
  });
  $("settings-allow-popups").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.browser.allowPopups = ($("settings-allow-popups") as HTMLInputElement).checked;
    clearSaveStatus();
  });
  $("settings-terminal-links-internal").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.browser.openTerminalLinksInternally = (
      $("settings-terminal-links-internal") as HTMLInputElement
    ).checked;
    clearSaveStatus();
  });
  $("settings-browser-homepage").addEventListener("change", () => {
    if (draft === undefined) return;
    const value = ($("settings-browser-homepage") as HTMLInputElement).value.trim();
    if (value === "") delete draft.browser.homePage;
    else draft.browser.homePage = value;
    clearSaveStatus();
  });
  const layout = $("settings-workspace-layout") as HTMLSelectElement;
  $("settings-workspace-layout-label").textContent =
    MESSAGES.settingsWorkspaceLayout(PRIMARY_LANGUAGE);
  // Replaced, not appended: initSettings can run again over the same markup.
  layout.replaceChildren(
    ...(["horizontal", "vertical"] as const).map((value) => {
      const option = document.createElement("option");
      option.value = value;
      option.textContent = MESSAGES.settingsWorkspaceLayoutOption(value, PRIMARY_LANGUAGE);
      return option;
    }),
  );
  layout.addEventListener("change", () => {
    if (draft === undefined) return;
    draft.workspace.layout = layout.value as WorkspaceLayout;
    renderTreeScale(draft.workspace);
    clearSaveStatus();
  });
  $("settings-tree-scale-label").textContent = MESSAGES.settingsTreeScale(PRIMARY_LANGUAGE);
  $("settings-tree-scale-note").textContent = MESSAGES.settingsTreeScaleNote(PRIMARY_LANGUAGE);
  $("settings-tree-scale").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.workspace.treeScale = Number(($("settings-tree-scale") as HTMLSelectElement).value);
    clearSaveStatus();
  });
  $("settings-speak-greeting").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.voice.speakGreeting = ($("settings-speak-greeting") as HTMLInputElement).checked;
    clearSaveStatus();
  });
  $("settings-greeting-en").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.voice.greeting.en = ($("settings-greeting-en") as HTMLTextAreaElement).value;
    clearSaveStatus();
  });
  $("settings-greeting-ar").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.voice.greeting.ar = ($("settings-greeting-ar") as HTMLTextAreaElement).value;
    clearSaveStatus();
  });

  $("settings-remote-enabled").addEventListener("change", () => {
    if (draft === undefined) return;
    const toggle = $("settings-remote-enabled") as HTMLInputElement;
    // Belt and braces behind the disabled switch: never turned on without
    // an owner password (Phase 0) — the bridge refuses to listen anyway.
    if (toggle.checked && !ownerHasPassword()) toggle.checked = false;
    draft.remote.enabled = toggle.checked;
    renderEnableGate();
    $("settings-remote-state").textContent = MESSAGES.remoteState(
      draft.remote.enabled,
      PRIMARY_LANGUAGE,
    );
    clearSaveStatus();
  });
  $("settings-remote-port").addEventListener("change", () => {
    if (draft === undefined) return;
    const field = $("settings-remote-port") as HTMLInputElement;
    const typed = field.value.trim();
    const port = Number(typed);
    // A database row's port follows the same rule: a half-typed value is not
    // written into the draft as NaN. A number out of range is committed and
    // refused by Save's validation, which names the allowed range.
    if (typed !== "" && Number.isFinite(port)) draft.remote.port = port;
    field.value = String(draft.remote.port);
    clearSaveStatus();
  });
  $("settings-remote-proxy").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.remote.sidecarProxy = ($("settings-remote-proxy") as HTMLInputElement).checked;
    clearSaveStatus();
  });
  $("settings-remote-cert-button").addEventListener("click", () => {
    if (draft === undefined || certBusy) return;
    const isRenew = draft.remote.tls.certPath !== undefined;
    certBusy = true;
    clearRemoteCertError();
    const button = $("settings-remote-cert-button") as HTMLButtonElement;
    button.disabled = true;
    button.textContent = MESSAGES.remoteCertBusy(isRenew ? "renew" : "get", PRIMARY_LANGUAGE);
    void window.jarvis
      .tailscaleCert()
      .then(async (result) => {
        certBusy = false;
        if (result.ok) {
          // The channel already wrote remote.tls and remote.sidecarProxy
          // to disk (dispatch.ts) — the draft in memory here is now stale
          // for exactly those two fields, so it is replaced wholesale from
          // the file rather than patched, the same freshness rule every
          // other cross-process write in this app (a Settings save itself)
          // already follows.
          draft = await window.jarvis.getSettings();
          savedBaseline = structuredClone(draft);
          renderRemote();
          return;
        }
        renderRemoteCertError(result);
        renderRemoteCertRow();
      })
      .catch((error: unknown) => {
        console.error(`settings: tailscaleCert failed: ${String(error)}`);
        certBusy = false;
        renderRemoteCertRow();
      });
  });
  $("settings-remote-push").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.remote.push.enabled = ($("settings-remote-push") as HTMLInputElement).checked;
    clearSaveStatus();
  });
  $("settings-remote-web").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.remote.web.enabled = ($("settings-remote-web") as HTMLInputElement).checked;
    clearSaveStatus();
  });
  // Opens the system browser, never a window inside Jarvis: main builds
  // the URL from the bridge's own status (dispatch.ts remote:openWebClient),
  // so nothing the renderer holds can pick what gets opened.
  $("settings-remote-web-open").addEventListener("click", () => {
    void window.jarvis.openWebClient().catch((error: unknown) => {
      console.error(`settings: openWebClient failed: ${String(error)}`);
    });
  });
  $("settings-remote-idle").addEventListener("change", () => {
    if (draft === undefined) return;
    const field = $("settings-remote-idle") as HTMLInputElement;
    const typed = field.value.trim();
    const minutes = Number(typed);
    // Same rule as the port field: a half-typed value never becomes NaN in
    // the draft. Range and integer-ness are Save's own validation, whose
    // message names the allowed range (0 to IDLE_DISABLE_MAX_MINUTES).
    if (typed !== "" && Number.isFinite(minutes)) draft.remote.idleDisableMinutes = minutes;
    field.value = String(draft.remote.idleDisableMinutes);
    clearSaveStatus();
  });
  // Ruling b: left enabled even while push itself is off — the note beside
  // it (remotePushProjectsNote) explains that an off setting still means
  // nothing, since no notification is sent for it to affect.
  $("settings-remote-push-projects").addEventListener("change", () => {
    if (draft === undefined) return;
    draft.remote.push.includeProjectNames = (
      $("settings-remote-push-projects") as HTMLInputElement
    ).checked;
    clearSaveStatus();
  });
  $("settings-remote-new-code").addEventListener("click", () => {
    void window.jarvis
      .openRemotePairing()
      .then((result) => {
        if (!result.ok) $("settings-remote-pair-note").textContent = result.text;
      })
      .catch((error: unknown) => {
        console.error(`settings: openRemotePairing failed: ${String(error)}`);
      });
  });
  $("settings-remote-pair-cancel").addEventListener("click", () => {
    void window.jarvis.cancelRemotePairing().catch((error: unknown) => {
      console.error(`settings: cancelRemotePairing failed: ${String(error)}`);
    });
  });
  wireTailnetSwitch();

  $("settings-agent-add").addEventListener("click", () => {
    addAgent();
    clearSaveStatus();
  });
  $("settings-routing-add").addEventListener("click", () => {
    addRoutingRule();
    clearSaveStatus();
  });
  if (!document.getElementById("settings-context-tree"))
    $("settings-project-add").addEventListener("click", () => {
      addProject();
      clearSaveStatus();
    });
  $("settings-database-add").addEventListener("click", () => {
    addConnection();
    clearSaveStatus();
  });
  $("settings-editor-add").addEventListener("click", () => {
    addEditorRoot();
    clearSaveStatus();
  });
  $("settings-docker-add").addEventListener("click", () => {
    addDockerEntry();
    clearSaveStatus();
  });
  $("settings-docker-autopopulate").textContent = MESSAGES.settingsDockerFind(PRIMARY_LANGUAGE);
  $("settings-docker-add").textContent = MESSAGES.settingsDockerAddManually(PRIMARY_LANGUAGE);
  $("settings-docker-autopopulate").addEventListener("click", () => void autopopulateDocker());
  $("settings-chat-add").addEventListener("click", () => {
    addChatEntry();
    clearSaveStatus();
  });

  $("settings-undo").addEventListener("click", () => undoSettings());
  $("settings-restart").addEventListener("click", () => void window.jarvis.restartApp());
}
