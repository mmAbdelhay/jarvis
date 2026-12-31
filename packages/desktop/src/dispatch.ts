// The one place every request handler lives, whatever transport carried it.
//
// main.ts used to hold 101 `ipcMain.handle` registrations, each closing
// over the services it needed. Their argument coercion is the security
// boundary — it is where a renderer's (or, later, a phone's) untyped
// arguments are proven to be the strings, booleans and declared names the
// handlers below expect — and duplicating it for a second transport is the
// most likely place for the remote bridge to grow a hole. So the bodies are
// here, once, keyed by the channel strings from channels.ts, and main.ts
// registers them in a loop. Every check moved verbatim.
//
// `Origin` says who asked. Today it is always the desktop; it earns its
// place in later milestones (audit log, push suppression, proxy URLs).
//
// This file imports nothing from electron and reads nothing from
// process.platform (platform-convention.test.ts). Whatever needs either is
// built in main.ts and handed in through DispatchDeps.
import type { PhoneAlerts } from "./phone-alerts.js";
import { type ClaudeSessionDeps, createClaudeSession } from "./claude-session.js";
import {
  isCallId,
  anchorComments,
  FIX_TEAM_RE,
  formatFeedback,
  canPaste,
  isDue,
  isPriority,
  isSessionState,
  isStatus,
  parseDeviceSignal,
  parseMediaState,
  parseRepairList,
  parseStartRequest,
  PR_MANUAL_STATES,
  ROLES,
  readPrompt,
  type HandleOptions,
  type Role,
  type PlanComment,
  type PrManualState,
  type Session,
  type CollabProject,
  type SessionEditPatch,
  type StreamSnapshot,
  TaskCapError,
  TodoInputError,
  type Turn,
} from "@jarvis/core";
import type { DockerConfig, PlanCommentStore, PlanFiles, SnippetLanguage } from "@jarvis/platform";
import { TODO_LIMITS, type TodoService } from "./todo-service.js";
import type { TrackerHandle } from "./tracker-service.js";
import type { TrackerAiFill } from "./tracker-ai-fill.js";
import { createTrackerHandlers } from "./tracker-ipc.js";
import { exportDefinitions, importDefinitions, remoteTrackerCalls } from "./tracker-remote.js";
import { isWithin } from "@jarvis/platform";
import { randomInt } from "node:crypto";
import type { AgentAttachResult } from "./agent-attach.js";
import type { AgentChatView } from "./agent-chat-doc.js";
import type { AgentCommandResult, AgentModeResult, AgentStopResult } from "./agent-controls.js";
import type { ClaudeTerminal } from "./claude-terminal.js";
import type { DictationFinish, DictationKeep, DictationStart } from "./dictation.js";
import type { AgentCommandInfo, AgentFileHit, AgentOpenFileResult } from "./agent-suggest.js";
import type { AgentAnswerResult, AgentSendResult, AgentView } from "./agent-view.js";
import type { OfficeActivity } from "./office-activity.js";
import type { OfficeScreen } from "./office-screen.js";
import { bracketedSubmit } from "./bracketed.js";
import type { CollabCalls } from "./core/collab-calls.js";
import type { StatusService } from "./core/collab-status.js";
import type { ChatService } from "./core/collab-chat.js";
import type { ActivityFilter, ActivityService } from "./core/collab-activity.js";
import type { PrsService } from "./core/collab-prs.js";
import type { FixRoomApi } from "./core/fix-room-api.js";
import { type TasksService, TaskShareError } from "./core/collab-tasks.js";
import { FILE_MAX_BYTES, type FilesService } from "./core/collab-files.js";
import type { GifSearchResult } from "./core/giphy.js";
import type { CollabService } from "./core/collab-service.js";
import type { CollabNetworkSettings } from "./core/collab-network-settings.js";
import type { Discovery } from "./core/collab-discovery.js";
import type { Coedit } from "./core/collab-coedit.js";
import type { WorkService } from "./core/collab-work.js";
import type { RoomsRemote } from "./core/rooms-remote.js";
import {
  type AttachUploadResult,
  type ClaudeAnswerResult,
  type ClaudeView,
  type PaneAttention,
  DEFAULT_PROJECT_ACCESS,
  type FcmRegistration,
  GITHUB_LOGIN_PATTERN,
  isFileId,
  isPhoneAccessLevel,
  isPrKey,
  isRunnerAccessLevel,
  isSubscriptionKey,
  parseFcmRegistration,
  parsePushRegistration,
  parseSyncBatch,
  MAX_SYNC_BATCH,
  MAX_SYNC_BATCH_BYTES,
  type PushFirebaseOffer,
  type PushRegisterResult,
  type PushRegistration,
  type ProjectAccess,
  type TerminalPaneInfo,
} from "@jarvis/wire";
import {
  bindChoices,
  type InterfaceMap,
  type OwnerStatus,
  type PairingResult,
  type RemoteStatus,
  type SetOwnerPasswordResult,
} from "@jarvis/remote";
import type { InvokeChannel } from "./channels.js";
import type { ReviewService } from "./review-service.js";
import { labelPanes } from "./review-panes.js";
import { isAwakeMode, type KeepAwake } from "./keep-awake.js";
import type { TailnetPeersFinder } from "./tailnet-peers.js";
import type { IpLocateResult } from "./ip-locate.js";
import type { TabHost } from "./core/tab-host.js";
import type { UsageHistory } from "./usage-history.js";
import type { JarvisConfig } from "./config.js";
import type { PeopleChannel } from "./phone-people.js";
import type { MemoriesChannel } from "./phone-memories.js";
import type { OwnTodosChannel } from "./phone-todos.js";
import type { PartsChannel } from "./phone-parts-channels.js";
import type { AppleChannel } from "./apple-device/service.js";
import type { PhoneSetupChannel } from "./phone-setup-service.js";
import type { SecretsChannel } from "./phone-secrets-channels.js";
import { projectAccess } from "./project-access.js";
import type { ProjectCopy } from "./project-copy.js";
import type { PhoneBrowser } from "./phone-browser.js";
import type { SessionCopy } from "./session-copy.js";
import type { WorkChannel } from "./work-move.js";
import {
  DESKTOP_OWNER,
  REMOTE_FOLLOW_TAB_PATTERN,
  type DockerFollowers,
} from "./docker-followers.js";
import {
  isDeclaredContainer,
  type ApiHandlers,
  type BookmarksHandlers,
  type ChatHandlers,
  type ClusterHandlers,
  type createResumeInTerminalHandler,
  type createTranscriptHandler,
  type DatabaseHandlers,
  type DockerHandlers,
  type EditorHandlers,
  type EntryKind,
  type SessionAnswerResult,
  type GitHandlers,
  type GitViewResult,
  type SettingsHandlers,
  type SetupHandlers,
  type TerminalHandlers,
  type TerminalLayoutChange,
  hasControlCharacter,
  type ProjectAccessEntry,
} from "./ipc.js";
import { checkPostText, ROOM_ID } from "./core/rooms-api.js";
import { errorMessage, MESSAGES } from "./messages.js";
import type { Notifier } from "./notify.js";
import { historyPage, parseHistoryPageRequest } from "./history-page.js";
import { remoteWebUrl } from "./remote-web.js";
import type { SettingsWriteResult } from "./settings-io.js";
import type { PushFirebaseSettings } from "./core/push-firebase.js";
import { createTailnetSwitch, type TailnetSwitchControls } from "./tailnet-switch.js";
import type { TailscaleCertResult } from "./tailscale-cert.js";
import { createTerminalFitOverrides, type TerminalFitOverrides } from "./terminal-fit-overrides.js";

export type Origin = { kind: "desktop" } | { kind: "remote"; deviceId: string; deviceName: string };

function gitTargetId(id: unknown, origin: Origin) {
  // Preserve the handlers' own type checks for untrusted input.
  if (typeof id === "string" && id.startsWith("repository:") && origin.kind !== "desktop")
    return "";
  return id as string;
}

export const DESKTOP_ORIGIN: Origin = { kind: "desktop" };

export type Handler = (args: readonly unknown[], origin: Origin) => unknown | Promise<unknown>;

const REMOTE_TAB_TITLE_MAX = 80;

/** A title a remote origin may give a tab. */
function isRemoteTabTitle(title: unknown): title is string {
  return (
    typeof title === "string" &&
    title.trim() !== "" &&
    title.length <= REMOTE_TAB_TITLE_MAX &&
    !hasControlCharacter(title) &&
    // Bidi override and isolate characters would let a title draw as
    // something other than what it says on the laptop's tab strip.
    !/[\u202A-\u202E\u2066-\u2069]/.test(title)
  );
}

/** The most panes a remote device may split a terminal tab into. */
const MAX_PANES_PER_TAB = 8;

/** `{ ok:false, text: MESSAGES.invalidArgument(language), language }`, named
 *  once so a channel that only needs "the argument was the wrong shape"
 *  (remote:revoke) does not repeat that shape inline. */
/** A phone's `terminal:history` limit: a whole number from 1 to 500, 100
 *  when it is not a finite number. The handler would otherwise read
 *  whatever the phone asked for out of the command log. */
function clampHistoryLimit(limit: unknown): number {
  if (typeof limit !== "number" || !Number.isFinite(limit)) return 100;
  return Math.min(500, Math.max(1, Math.floor(limit)));
}

export function invalidArgument(language: "ar" | "en"): GitViewResult<never> {
  return { ok: false, text: MESSAGES.invalidArgument(language), language };
}

/** A remote origin's sidecar publish was refused — logged to the console
 *  the way ipc.ts's reportSidecarFailure logs every other sidecar failure
 *  (the reason is developer detail; the phone only ever gets one of two
 *  bilingual sentences, MESSAGES.sidecarProxyUnavailable's own text). */
function sidecarPublishRefused(
  reason:
    | "off"
    | "needs-certificate"
    | "not-listening"
    | "unknown-device"
    | "locked"
    | "bad-target",
  language: "ar" | "en",
): GitViewResult<never> {
  console.error(`sidecar publish refused: ${reason}`);
  return { ok: false, text: MESSAGES.sidecarProxyUnavailable(reason, language), language };
}

/** The bridge lifecycle's controls, as the dispatch table sees them —
 *  remote-access.ts implements this; dispatch.ts only names the shape so it
 *  never has to import remote-access.ts (which imports DispatchTable from
 *  here, and a cycle back would make the two files' build order undefined). */
export type RemoteControls = {
  status(): RemoteStatus;
  openPairing(): Promise<PairingResult>;
  cancelPairing(): void;
  decidePairing(requestId: string, approve: boolean): boolean;
  revoke(deviceId: string): Promise<boolean>;
  /** Phase 0: the owner account, desktop-only. */
  ownerStatus(): OwnerStatus;
  setOwnerPassword(current: string | undefined, next: string): Promise<SetOwnerPasswordResult>;
  deletePasskey(credentialId: string): Promise<boolean>;
  signOutEverywhere(): Promise<void>;
  /** M10 Task 4: stores this device's Expo push registration — always the
   *  authenticated origin's own `deviceId`, never one carried in `args`. */
  registerPush(deviceId: string, registration: PushRegistration): Promise<PushRegisterResult>;
  /** Clears this device's own registration; ignored either way (unregister
   *  is not a thing a phone can fail at from where it stands). */
  unregisterPush(deviceId: string): Promise<void>;
  /** phone-push: a phone's own Firebase registration, and what it is told about the laptop's
   *  Firebase project (the client options only). */
  registerFcm(deviceId: string, registration: FcmRegistration): Promise<PushRegisterResult>;
  pushFirebaseOffer(): PushFirebaseOffer;
};

/** Task 4: how a remote origin's `editor:open`/`database:open`/
 *  `cluster:open` turns a manager's loopback URL into the `/s/<handle>/…`
 *  proxy URL a phone is allowed to see — the sidecar's own port and any
 *  credential never leave this process either way. remote-access.ts
 *  implements `publish` (it owns the bridge); dispatch.ts only names the
 *  shape, the same reason RemoteControls above is named rather than
 *  imported (a cycle back through remote-access.ts otherwise). */
export type SidecarPublisher = {
  publish(
    deviceId: string,
    target: {
      kind: "editor" | "database" | "cluster";
      url: string;
      basicAuth?: { login: string; password: string };
    },
  ):
    | { ok: true; url: string }
    | {
        ok: false;
        reason:
          | "off"
          | "needs-certificate"
          | "not-listening"
          | "unknown-device"
          | "locked"
          | "bad-target";
      };
};

/** The handlers that hold a BrowserWindow, the screen, a native dialog, a
 *  native menu, a hosted page's WebContentsView (view-reconciler.ts), or
 *  (plans:openLink, Task 8) the OS's own browser via Electron's `shell`.
 *  They can never run for a phone, nor in a headless core, so they never
 *  enter the table — desktop-only.ts registers them in the Electron host. */
export type ElectronBoundChannel =
  | "workspace:bounds"
  | "workspace:devtoolsBounds"
  | "workspace:devtoolsDockMenu"
  | "workspace:tabMenu"
  | "workspace:newTabMenu"
  | "workspace:back"
  | "workspace:forward"
  | "workspace:reload"
  | "workspace:devtools"
  | "workspace:devtoolsDock"
  | "workspace:visible"
  | "workspace:hideAll"
  | "workspace:pip"
  | "dialog:pickFiles"
  // The welcome screen's project finder: main reads the home folder (projects-scan.ts).
  | "projects:scan"
  // B1: the native picker for a file to send; it hands the renderer a handle, not a path.
  | "files:pick"
  | "plans:openLink"
  // The updater: downloads, swaps and quits this app (updater.ts).
  | "update:check"
  | "update:download"
  | "update:cancel"
  | "update:counts"
  | "update:install"
  | "update:setBetas"
  // Task 23: where the core runs is the host's to decide — these start,
  // stop and replace the core itself (daemon/mode.ts).
  | "background:status"
  | "background:setEnabled"
  | "background:restart"
  | "background:stopNow"
  // B2: the camera/microphone arm and the screen picker (call-media.ts).
  | "call:armMedia"
  | "chat:armClip"
  | "chat:viewing"
  | "collab:testNotification"
  | "call:screenSources"
  | "call:pickScreen"
  | "call:captionModelStatus"
  | "call:captionModelDownload"
  | "call:captionModelCancel"
  | "call:captionModelDelete"
  | "call:translateCaption"
  // Tailnet machines: the machine views are this window's own
  // (machine-views.ts).
  | "machine:show"
  | "machine:showLocal"
  | "machine:bounds"
  | "machine:close"
  // Pop-outs: windows of this host (popout.ts).
  | "popout:open"
  | "popout:return"
  | "popout:focus"
  | "popout:list"
  | "popout:showMain"
  | "popout:employeeMenu"
  | "popout:ready"
  | "popout:state"
  | "popout:handedOver"
  | "popout:take"
  // The Office's still of a hosted page (view-reconciler.ts's capture).
  | "office:pageShot"
  // The topbar screenshot button (screenshot.ts).
  | "screenshot:menu"
  | "screenshot:save"
  // My GitHub photo: main fetches and caches it (collab-avatar.ts).
  | "collab:myAvatar"
  | "collab:avatarFor"
  // Tracker P4: the approval a notification click left in main (tracker-alerts.ts).
  | "tracker:takeOpenApproval";

export type TableChannel = Exclude<InvokeChannel, ElectronBoundChannel>;

/** Total: a channel added to channels.ts without an entry here — or an
 *  entry here for a channel that does not exist — is a tsc error. */
export type DispatchTable = Readonly<Record<TableChannel, Handler>>;

export type DispatchDeps = {
  setup: Pick<SetupHandlers, "check" | "install">;
  // Promise<unknown>, not Promise<void>: Orchestrator.handle resolves with
  // the Turn it produced, which input:send has always discarded (only
  // awaited, never returned) — but the dep's declared type still has to
  // accept the real method's return type, not narrow it away.
  orchestrator: {
    handle(text: string, language: "ar" | "en", options?: HandleOptions): Promise<unknown>;
    // Backs turns:list (ruling 10): a phone recovers a reply it missed
    // while disconnected by pulling the last TURNS_LIST_MAX turns rather
    // than replaying a push it never received.
    transcript(): Turn[];
    // I2: the desktop's confirm button for an action the brain asked the person to confirm.
    confirm(id: string, language: "ar" | "en"): Promise<unknown>;
  };
  sessionStore: { history(): unknown; edit(id: string, patch: SessionEditPatch): void };
  // Bug 5's fallback lookup (ip-locate.ts), built in main.ts around the
  // platform's global fetch — the same seam favicon-fetch.ts and the
  // Expo push sender already use rather than @jarvis/platform's apiFetch
  // or undici directly.
  ipLocate: { lookup(): Promise<IpLocateResult> };
  sessions: {
    log(sessionId: string): string;
    write(sessionId: string, data: string): void;
    resize(sessionId: string, cols: number, rows: number): void;
    snapshot(sessionId: string): StreamSnapshot;
    // Jarvis's own sessions plus whatever the last process scan found
    // running outside it (main.ts merges the two) — see sessions:refresh.
    list(): Session[];
    // Bug 7: whether SessionManager itself currently owns `id` — reads the
    // live map straight from SessionManager.get, never sessionStore, since
    // an id present here is exactly the "the pty still observes this
    // session's state directly" case "history:edit" must refuse a state
    // edit for.
    get(id: string): { id: string } | undefined;
  };
  // Backfills any new transcripts and re-scans the process table
  // (process-scan.ts) for agents Jarvis did not start, updates the merged
  // list `sessions.list()` returns, and broadcasts "sessions:update" with
  // it — main.ts coalesces concurrent calls into one in-flight scan.
  refreshSessions(): Promise<{ jarvis: number; external: number; importedTranscripts: number }>;
  sessionTranscript: ReturnType<typeof createTranscriptHandler>;
  sessionResume: ReturnType<typeof createResumeInTerminalHandler>;
  repositories?: ReturnType<typeof import("./repository-tools.js").createRepositoryTools>;
  claudeTerminal: ClaudeTerminal;
  voice: { setTarget(sessionId: string | undefined): void };
  git: Pick<
    GitHandlers,
    | "changes"
    | "fileDiff"
    | "setStaged"
    | "commit"
    | "branches"
    | "switchBranch"
    | "pull"
    | "push"
    | "pullRequest"
    | "worktree"
    | "mergeWorktree"
    | "removeWorktree"
  >;
  /** The core's tab state (core/tab-host.ts). What only a hosted page's
   *  view can do — back, reload, DevTools, visibility — is not here: those
   *  channels are Electron-bound (desktop-only.ts). */
  workspace: Pick<
    TabHost,
    | "open"
    | "close"
    | "activate"
    | "rename"
    | "move"
    | "navigate"
    | "openDocker"
    | "openRoom"
    | "patchTerminal"
    | "openApi"
    | "openDebug"
    | "state"
  >;
  terminal: TerminalHandlers;
  // The phone's Fit toggle (terminal-fit-overrides.ts): which desktop-sized
  // panes a phone has fitted. Passed in so the host can give a fitted pane
  // back on that device's disconnect; made here when it is not.
  fitOverrides?: TerminalFitOverrides;
  // terminal:attach's backlog read; not part of TerminalHandlers because it
  // reads the shell manager directly rather than going through terminal.ts.
  // `write` backs plans:send (Task 5): the same ShellManager.write path
  // terminal:input uses. plans:send finds a pane (and whether it has
  // exited) through `panes()`, already declared below — never a separate
  // `has`, which does not distinguish a live pane from an exited one still
  // holding its retained log (ruling 12).
  shells: {
    log(paneKey: string): string;
    snapshot(paneKey: string): StreamSnapshot;
    panes(): readonly TerminalPaneInfo[];
    write(paneKey: string, data: string): void;
  };
  followers: DockerFollowers;
  editor: EditorHandlers;
  database: DatabaseHandlers;
  cluster: ClusterHandlers;
  chat: ChatHandlers;
  docker: DockerHandlers;
  // config.projects — membership checks only.
  projects: Record<string, unknown>;
  // registry.list() (bug 7's "history:edit"), narrowed to the one check
  // that handler needs — a live accessor rather than a snapshot, since the
  // registry can be replaced (Settings save) after this table is built.
  agents: { ids(): readonly string[] };
  // For isDeclaredContainer.
  dockerConfig: DockerConfig;
  language: "ar" | "en";
  api: ApiHandlers;
  voices: {
    /** The installed system voices plus the Piper ones. Built in main.ts
     *  because which source to ask is a process.platform question. */
    list(): Promise<unknown>;
    /** Speaks a sample through the same engine the app uses. Built in
     *  main.ts because MacSpeech/PiperSpeech selection reads the platform. */
    preview(name: string, language: "ar" | "en"): void;
  };
  bookmarks: BookmarksHandlers;
  settings: SettingsHandlers;
  providers: { refreshCapacity(options: { force: boolean }): Promise<unknown> };
  // usage:history — usage-history.ts's builder over what is already kept.
  usageHistory: () => UsageHistory;
  // startVoice / stopVoice from main.ts — the one voice implementation the
  // hotkey and the mic button both drive.
  voiceControl: { start(): void; stop(): void };
  // For dialog:readJson (desktop-only by policy; its body still moves).
  readFile: (path: string) => Promise<string>;
  // For remote:readJsonUpload (M9 Task 3) — file-upload.ts's own store,
  // narrowed to the one method this channel needs. `deviceId` is always the
  // authenticated origin's, never a value from `args`.
  uploads: {
    readJson(deviceId: string, fileId: string): Promise<GitViewResult<unknown>>;
    /** files:offerUpload: the staged bytes of one of this device's own uploads. */
    resolve(
      deviceId: string,
      fileId: string,
    ): Promise<{ bytes: Uint8Array; name: string; contentType: string } | undefined>;
    release(deviceId: string, fileId: string): Promise<void>;
  };
  // os.networkInterfaces, injected: reading the host belongs to main.ts, and
  // injected it makes remote:bindChoices a table test over a fake map.
  networkInterfaces: () => InterfaceMap;
  // remote-access.ts's createRemoteAccess() — the bridge lifecycle's own
  // controls, called only from this window's own ipcMain loop (every
  // remote:* channel below is desktop-only by policy).
  remote: RemoteControls;
  // remote-access.ts's own publishSidecar, bound — the only door a remote
  // origin's editor:open/database:open/cluster:open have onto the proxy.
  sidecars: SidecarPublisher;
  // notify.ts's own commandFinished — terminal:commandFinished's only
  // consumer. Narrowed to the one method this channel needs.
  notifier: Pick<Notifier, "commandFinished">;
  /** Settings → Phone push: the user's Firebase project (desktop-only channels). */
  pushFirebase: PushFirebaseSettings;
  // tailscale-cert.ts's obtainCertificate, bound to main.ts's real
  // exec/fs/homedir/platform — the one call remote:tailscaleCert needs
  // before it writes anything.
  tailscaleCert: { obtain(): Promise<TailscaleCertResult> };
  // The same serialized writeConfig closure Settings' own save and
  // remote-idle.ts's onIdleDisabled use (main.ts) — never a second writer
  // to jarvis.yaml. remote:tailscaleCert uses the updater form so its
  // write is pinned to whatever `current.remote` already holds on disk,
  // the same discipline disableRemoteOnDisk follows.
  writeConfig(update: (current: JarvisConfig) => JarvisConfig): Promise<SettingsWriteResult>;
  // The "Tailscale access" switch's reach beyond this table, from compose.ts.
  tailnet: TailnetSwitchControls;
  // Task 5 (plan panel): the one PlanFiles and one PlanCommentStore
  // instance for the whole app — Tasks 3 and 4's own factories, built once
  // in main.ts and handed in here, the same "exactly one instance" rule
  // bookmarks' store and the api store already follow.
  plans: {
    files: PlanFiles;
    comments: PlanCommentStore;
    // The calling pane's own Claude transcript (claude-view.ts's
    // transcriptOf), so each tab's session plan is its own session's.
    paneTranscript?(paneKey: string): Promise<string | null | undefined>;
    // plans:list's own `cwd` argument: true only for a path that is both
    // absolute and, right now, an existing directory — the check that
    // decides whether to trust the caller's cwd or fall back to the
    // pane's own recorded start directory (deps.terminal.paneStartDir).
    // Injected, like `readFile` above, so this file does no I/O of its
    // own and stays testable without a real filesystem.
    isDirectory(path: string): Promise<boolean>;
    // Every configured project's own directory (config.projects' values,
    // read live so a Settings save is picked up on the next call) — the
    // other half of plans:list's own `cwd` containment check
    // (resolvePlansCwd): a candidate must be, or live under, either the
    // calling pane's own start directory or one of these, or it is
    // refused. Without this a remote caller could hand plans:list any
    // existing absolute directory on the host and have it probed for
    // `docs/superpowers/{specs,plans}` — this is what stops that.
    projectRoots(): readonly string[];
  };
  // Phase 1: Electron's shell.openExternal — the system browser, never a
  // window inside Jarvis. Only remote:openWebClient calls it, with a URL
  // built from the bridge's own status.
  openExternal(url: string): Promise<void>;
  // collab-service.ts — the owner's GitHub identity, invites and contacts.
  // Sign-in, invites, roles, remove and block are desktop-only by policy; status, contacts,
  // requests, presence and invite preview/accept are also a paired phone's (remote-policy.ts).
  collab: CollabService;
  // Settings → Collaboration (collab-network-settings.ts): method, relay setup, GitHub app.
  collabNetwork: CollabNetworkSettings;
  // "Let people find me on GitHub" and Add person → From GitHub (collab-discovery.ts).
  discovery: Discovery;
  // Jarvis projects with their git-remote key (collab:projects).
  collabProjects(): Promise<CollabProject[]>;
  // rooms-remote.ts: room status, join/leave and messages (A1 Task 6).
  rooms: RoomsRemote;
  /** PR fix rooms (fix-room-api.ts). Absent: the fixroom:* channels and `{ fix }` reads refuse. */
  fixRoom?: FixRoomApi;
  // collab-coedit.ts: live co-editing sessions (B4).
  coedit: Pick<Coedit, "status" | "start" | "invite" | "kick" | "end" | "join" | "leave" | "open">;
  // collab-work.ts: B3 cards, approvals, replies, edits and shares.
  work: WorkService;
  /** Calls (B2): the daemon's signaling relay. */
  calls: CollabCalls;
  /** Caption translation for a phone (call-translate.ts); absent: call:translate answers unavailable. */
  captionTranslate?: (input: unknown) => Promise<unknown>;
  /** Presence statuses (collab-status.ts). Absent: status:* refuses. */
  status?: StatusService;
  // collab-chat.ts / collab-files.ts: people chat and file transfer (B1).
  peopleChat: ChatService;
  /** PR review threads (collab-prs.ts). Absent: the prTrack / prSetState channels refuse. */
  peoplePrs?: PrsService;
  /** Shared task threads (collab-tasks.ts). Absent: chat:taskThreads is empty. */
  peopleTasks?: Pick<TasksService, "list">;
  /** The Activity log (collab-activity.ts). Absent: the log is empty and marking is a no-op. */
  activity?: ActivityService;
  peopleFiles: FilesService;
  /** GIFs in chat (giphy.ts): search with the user's key, GIF images as data: URLs. The key
   *  itself never leaves the core: clients only learn whether one is set. */
  chatGifs?: {
    configured(): boolean;
    search(input: { query: string; offset?: number }): Promise<GifSearchResult>;
    media(url: string): Promise<string | undefined>;
    setKey(key: string | null): Promise<boolean>;
  };
  /** Chat notification preferences (collab.messagePreviews, collab.notificationSounds). */
  chatPrefs?: {
    previews(): boolean;
    sounds(): boolean;
    images?(): boolean;
    volume?(): number;
    timeFormat?(): "auto" | "12h" | "24h";
    set(input: {
      previews?: boolean;
      sounds?: boolean;
      images?: boolean;
      volume?: number;
      timeFormat?: "auto" | "12h" | "24h";
    }): Promise<boolean>;
  };
  /** The Inbox's dismissed missed calls (a call preference; history keeps the calls). */
  /** The phone-photo service (phone-photo.ts); absent in a host with no network layer. */
  photos?: {
    get(
      login: string,
      have: string | undefined,
      force?: boolean,
    ): Promise<{ rev: string; data?: string } | null>;
  };
  inboxDismissed?: { list(): string[]; add(key: string): string[] };
  /** "Notify me when @login is online" (compose's online watch). */
  notifyOnline?(login: string, on: boolean): boolean;
  // Reviews (Task 10): review-service.ts's createReviewService, built once
  // in compose.ts. Narrowed to the calls the reviews:* channels make —
  // never onChanged/onNotify (compose.ts wires those to the broadcaster
  // and the notifier) nor dispose.
  reviews: Pick<
    ReviewService,
    | "paneStateOf"
    | "notePaste"
    | "status"
    | "list"
    | "thread"
    | "prUrl"
    | "reply"
    | "link"
    | "pause"
    | "requeue"
    | "deliverNow"
    | "sendReview"
    | "postSummary"
    | "cancelInstruction"
    | "submitReview"
    | "resolveThread"
    | "checkout"
    | "sendFindings"
    | "pollNow"
  >;
  // Todos: todo-service.ts's createTodoService, built once in compose.ts.
  // Narrowed to the calls the todos:* channels make — never onChanged
  // (compose.ts wires it to the broadcaster), ensureProjectLists or dispose.
  todos: Pick<
    TodoService,
    | "snapshot"
    | "detail"
    | "createList"
    | "renameList"
    | "deleteList"
    | "quickAdd"
    | "addPoint"
    | "updatePoint"
    | "deletePoint"
    | "addComment"
    | "sync"
    | "editComment"
    | "deleteComment"
    | "link"
    | "unlink"
    | "pointsForSession"
    | "share"
    | "assign"
    | "makeOwner"
    | "unshare"
    | "fromMessage"
    | "shareTargets"
    | "syncReport"
  >;
  // Tracker (Task 9): tracker-service.ts's openTrackerService handle, built
  // once in compose.ts. Narrowed to the service and the scheduler's refresh —
  // never onChanged (compose.ts wires it to the broadcaster) nor dispose.
  tracker: Pick<TrackerHandle, "service" | "refresh" | "ghStatus">;
  /** Fill with AI (tracker:aiFill* channels); absent, they answer a refusal. */
  trackerAiFill?: TrackerAiFill;
  // Keep awake (Task 18): keep-awake.ts's createKeepAwake, built once in
  // compose.ts — narrowed to the two calls its channels make.
  awake: Pick<KeepAwake, "status" | "set">;
  // Tailnet machines: tailnet-peers.ts's createTailnetPeers, built once in
  // compose.ts. Never throws; failures are its `state`.
  tailnetPeers: Pick<TailnetPeersFinder, "list">;
  // The browser in the phone's own Linux; absent on every other machine.
  phoneBrowser?: Pick<
    PhoneBrowser,
    | "open"
    | "frame"
    | "navigate"
    | "history"
    | "tab"
    | "tap"
    | "scroll"
    | "text"
    | "key"
    | "dialog"
    | "files"
    | "upload"
    | "keep"
    | "stop"
    | "clear"
  >;
  // Copying projects and conversations between the two cores (built in compose.ts).
  projectCopy: ProjectCopy;
  sessionCopy: SessionCopy;
  /** The `people:*` channels (phone-people.ts). */
  people: Record<PeopleChannel, Handler>;
  /** Alerts for This phone's app while it is locked (phone-alerts.ts). */
  alerts?: Pick<PhoneAlerts, "issue" | "revoke">;
  /** The `secrets:*` channels (phone-secrets-channels.ts). */
  secrets: Record<SecretsChannel, Handler>;
  /** The `memories:*` channels (phone-memories.ts). */
  memories: Record<MemoriesChannel, Handler>;
  /** The `ownTodos:*` channels (phone-todos.ts). */
  ownTodos: Record<OwnTodosChannel, Handler>;
  /** The `move:*` channels (work-move.ts). */
  move: Record<WorkChannel, Handler>;
  /** The `parts:*` channels (phone-parts-channels.ts). */
  parts: Record<PartsChannel, Handler>;
  /** The `apple:*` channels (apple-device/service.ts). */
  apple: Record<AppleChannel, Handler>;
  /** The `phoneSetup:*` channels (phone-setup-service.ts). */
  phoneSetup: Record<PhoneSetupChannel, Handler>;
  // The live `access:` section: a saved change shows on the next access:list.
  accessConfig: () => JarvisConfig["access"];
  /** Copying Tracker workspace definitions to the phone's own core. Absent: refused. */
  trackerCopy?: { isPhone: boolean; originOf: (path: string) => Promise<string | undefined> };
  /** "Fix with Claude": everything but the terminal it may open. */
  claudeSession?: Omit<ClaudeSessionDeps, "open">;
  // The phone's chat view of a pane (claude-view.ts's handlers, built in
  // compose.ts). Both validate their own arguments.
  paneAttention: { list(): PaneAttention[] };
  claudeView: {
    view(paneKey: unknown): Promise<ClaudeView>;
    answer(paneKey: unknown, index: unknown, label: unknown, digest?: unknown): ClaudeAnswerResult;
  };
  // The desktop's Chat view of a pane running any agent (agent-view.ts's
  // handlers, built in compose.ts). Desktop-only channels; each validates
  // its own arguments.
  agentView: {
    view(paneKey: unknown): Promise<AgentView>;
    answer(paneKey: unknown, index: unknown, label: unknown): AgentAnswerResult;
    send(paneKey: unknown, text: unknown): Promise<AgentSendResult>;
  };
  // The chat redesign's document and controls (agent-chat-doc.ts,
  // agent-controls.ts, agent-suggest.ts, agent-attach.ts; built in
  // compose.ts). Desktop-only channels; each validates its own arguments.
  agentChat: {
    chat(paneKey: unknown, request?: unknown): Promise<AgentChatView>;
    stop(paneKey: unknown): Promise<AgentStopResult>;
    mode(paneKey: unknown, mode: unknown): Promise<AgentModeResult>;
    command(paneKey: unknown, command: unknown): Promise<AgentCommandResult>;
    commands(paneKey: unknown): Promise<{ commands: AgentCommandInfo[] }>;
    files(paneKey: unknown, query: unknown): Promise<{ files: AgentFileHit[] }>;
    attach(paneKey: unknown, file: unknown): Promise<AgentAttachResult>;
    openFile(paneKey: unknown, path: unknown): Promise<AgentOpenFileResult>;
  };
  // Dictation into the chat composer (dictation.ts, built in compose.ts).
  // Desktop-only channels; each validates its own arguments.
  dictation: {
    start(paneKey: unknown): Promise<DictationStart>;
    keep(id: unknown): DictationKeep;
    finish(id: unknown): Promise<DictationFinish>;
    cancel(id: unknown): { ok: boolean };
  };
  // The Office's watcher and window-viewing keys (office-activity.ts, built
  // in compose.ts). Desktop-only channels.
  office: {
    read(): Promise<OfficeActivity>;
    setViewing(keys: unknown): void;
    /** office:screen: what a terminal or session shows now (office-screen.ts). */
    screen(target: unknown): OfficeScreen;
  };
  // pane-attach.ts's createPaneAttach, built in compose.ts over the same
  // upload store remote:uploadFile stages into. `deviceId` is always the
  // authenticated origin's, never a value from `args`.
  attachUpload: {
    attach(deviceId: string, paneKey: unknown, fileId: unknown): Promise<AttachUploadResult>;
  };
  // Tells the laptop's own window (and any phone watching the tab) that a
  // remote device split or closed a pane. compose.ts sends it as the
  // `terminal:layout` push.
  terminalLayout: { announce(change: TerminalLayoutChange): void };
};

/** access:set's second argument: `phone` and/or `runner`, nothing else. */
function accessPatch(value: unknown): Partial<ProjectAccess> {
  const invalid = () => new Error("access:set: invalid values");
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw invalid();
  const patch: Partial<ProjectAccess> = {};
  for (const [key, level] of Object.entries(value)) {
    if (key === "phone" && isPhoneAccessLevel(level)) patch.phone = level;
    else if (key === "runner" && isRunnerAccessLevel(level)) patch.runner = level;
    else throw invalid();
  }
  if (Object.keys(patch).length === 0) throw invalid();
  return patch;
}

/** awake:set's argument: an object with `mode` and/or `simulateInput` and
 *  nothing else. Anything else — idleSeconds included, which only Settings'
 *  own save writes — is refused, never stripped. */
function awakePatch(value: unknown): { mode?: "off" | "on" | "agents"; simulateInput?: boolean } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error("awake:set: invalid patch");
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length === 0 || keys.some((key) => key !== "mode" && key !== "simulateInput")) {
    throw new Error("awake:set: invalid patch");
  }
  const patch: { mode?: "off" | "on" | "agents"; simulateInput?: boolean } = {};
  if ("mode" in record) {
    if (!isAwakeMode(record["mode"])) throw new Error("awake:set: invalid patch");
    patch.mode = record["mode"];
  }
  if ("simulateInput" in record) {
    if (typeof record["simulateInput"] !== "boolean") throw new Error("awake:set: invalid patch");
    patch.simulateInput = record["simulateInput"];
  }
  return patch;
}

/** A terminal/session pty resize dimension: a plain positive integer, no
 *  larger than a real terminal could ever be. Rejects NaN, Infinity, a
 *  float, zero, a negative, and anything absurd (a phone or a compromised
 *  renderer asking for a 10,000-row pty). */
function isDimension(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 1000;
}

/** turns:list returns at most this many, the most recent — same rationale
 *  as RECENT_TURNS_PER_DEVICE elsewhere: a phone reconnecting after a long
 *  gap gets a bounded catch-up, not the whole session's history. */
export const TURNS_LIST_MAX = 50;
const CONFIRM_ID_MAX = 64;

/** What `chat:prefs` returns: the notification and time-format preferences as they stand. */
function currentChatPrefs(deps: DispatchDeps): {
  previews: boolean;
  sounds: boolean;
  images: boolean;
  volume: number;
  timeFormat: "auto" | "12h" | "24h";
} {
  return {
    previews: deps.chatPrefs?.previews() ?? true,
    sounds: deps.chatPrefs?.sounds() ?? true,
    images: deps.chatPrefs?.images?.() ?? true,
    volume: deps.chatPrefs?.volume?.() ?? 80,
    timeFormat: deps.chatPrefs?.timeFormat?.() ?? "auto",
  };
}

/** A required string field of a collab:* payload. */
function collabString(input: unknown, field: string): string {
  const value = (input as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== "string" || value === "") throw new Error(`${field} must be a string`);
  return value;
}

const COEDIT_MAX_START_FILES = 64;
const COEDIT_MAX_PATH_CHARS = 4096;

/** coedit:start's `files`: "open" (the files open in the editor) or a short list of paths. The
 *  coedit module re-validates each path (shape, git-ignore, realpath containment). */
function coeditFiles(input: unknown): string[] | "open" {
  const v = (input as Record<string, unknown> | null | undefined)?.["files"];
  if (v === "open") return "open";
  if (
    !Array.isArray(v) ||
    v.length > COEDIT_MAX_START_FILES ||
    !v.every((f) => typeof f === "string" && f !== "" && f.length <= COEDIT_MAX_PATH_CHARS)
  ) {
    throw new Error('files must be "open" or a list of paths');
  }
  return [...(v as string[])];
}

/** The call origin of a paired phone (collab-calls keys call ownership by it). */
export const remoteCallOrigin = (deviceId: string): string => `remote:${deviceId}`;

/** The device a call request came from; collab-calls lets only that device signal. */
function needStatus(deps: DispatchDeps): StatusService {
  if (deps.status === undefined) throw new Error("Statuses are not available");
  return deps.status;
}

function callOrigin(origin: Origin): string {
  return origin.kind === "remote" ? remoteCallOrigin(origin.deviceId) : "desktop";
}

function callId(input: unknown): string {
  const id = (input as Record<string, unknown> | null | undefined)?.["call"];
  if (!isCallId(id)) throw new Error("call must be a call id");
  return id;
}

/** A required boolean field. */
function boolField(input: unknown, field: string): boolean {
  const value = (input as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== "boolean") throw new Error(`${field} must be true or false`);
  return value;
}

/** A required string field of at most `max` characters (the service checks the content). */
function cappedString(input: unknown, field: string, max: number): string {
  const value = (input as Record<string, unknown> | null | undefined)?.[field];
  if (typeof value !== "string" || value.length > max) throw new Error(`${field} must be a string`);
  return value;
}

/** An optional string field of a chat:/files: payload: absent, or a non-empty string. */
function optionalString(input: unknown, field: string): string | undefined {
  const value = (input as Record<string, unknown> | null | undefined)?.[field];
  if (value === undefined) return undefined;
  if (typeof value !== "string" || value === "") throw new Error(`${field} must be a string`);
  return value;
}

const FIX_REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
const FIX_MEMBERS_MAX = 20;
const FIX_WORKTREE_MAX = 200;
const FIX_BRIEF_MAX = 8000;

/** A fix team name (`j-` + 12 hex), checked before it reaches any service. */
function fixTeam(input: unknown): string {
  const team = collabString(input, "team");
  if (!FIX_TEAM_RE.test(team)) throw new Error("Invalid fix room");
  return team;
}

/** `{ fix: team }` in place of projectKey/host on rooms:messages, :tasks and :post. */
function roomsFix(input: unknown): string | undefined {
  const fix = (input as Record<string, unknown> | null | undefined)?.["fix"];
  if (fix === undefined) return undefined;
  if (typeof fix !== "string" || !FIX_TEAM_RE.test(fix)) throw new Error("Invalid fix room");
  return fix;
}

/** The fix service, for a channel that is the laptop's own: a phone is refused here as well as by the policy. */
function fixRoomFor(deps: DispatchDeps, origin: Origin): FixRoomApi {
  if (origin.kind === "remote") throw new Error("This is the laptop's own action");
  return fixRoomOf(deps);
}

function fixRoomOf(deps: DispatchDeps): FixRoomApi {
  if (deps.fixRoom === undefined) throw new Error("PR fix rooms are not available");
  return deps.fixRoom;
}

/** The logins a members list names: at most FIX_MEMBERS_MAX non-empty strings. */
function fixMembers(input: unknown): string[] {
  const members = (input as Record<string, unknown> | null | undefined)?.["members"];
  if (
    !Array.isArray(members) ||
    members.length > FIX_MEMBERS_MAX ||
    !members.every((m) => typeof m === "string" && m !== "" && m.length <= 64)
  ) {
    throw new Error("members must be a list of logins");
  }
  return members as string[];
}

/** connect's target: an existing session id, or a new one (account, worktree, brief). */
function fixTarget(input: unknown): Parameters<FixRoomApi["connect"]>[1] {
  const t = (input as Record<string, unknown> | null | undefined)?.["target"];
  const o = (typeof t === "object" && t !== null ? t : {}) as Record<string, unknown>;
  const str = (field: string, max: number): string => {
    const v = o[field];
    if (typeof v !== "string" || v === "" || v.length > max) throw new Error(`${field} is invalid`);
    return v;
  };
  if (o["kind"] === "existing") return { kind: "existing", sessionId: str("sessionId", 100) };
  if (o["kind"] === "new") {
    return {
      kind: "new",
      agentId: str("agentId", 100),
      worktree: str("worktree", FIX_WORKTREE_MAX),
      brief: str("brief", FIX_BRIEF_MAX),
    };
  }
  throw new Error("target.kind must be existing or new");
}

/** An optional rooms `host`: absent, or a non-empty string. */
function roomsHost(input: unknown): string | undefined {
  const host = (input as Record<string, unknown> | null | undefined)?.["host"];
  if (host !== undefined && (typeof host !== "string" || host === "")) {
    throw new Error("host must be a string");
  }
  return host;
}

function roomsRoomId(input: unknown): string {
  const roomId = collabString(input, "roomId");
  if (!ROOM_ID.test(roomId)) throw new Error("Invalid room id");
  return roomId;
}

/** Cap on any `path`/`blockId`/comment-id string argument a plans:* channel
 *  accepts, checked at the handler boundary before any of it is used — the
 *  defence-in-depth re-check remote-policy.ts's own plans entries call for,
 *  same discipline as every other remote-reachable argument in this file.
 *  Comfortably above any real path or markdown block id; a caller sending
 *  more is refused, never truncated. */
const MAX_PLAN_ARG_CHARS = 4096;

/** Cap on `source` in plans:writeBlock, checked here in addition to (never
 *  instead of) `PlanFiles.writeBlock`'s own MAX_PLAN_BYTES check —
 *  @jarvis/platform's plans.ts enforces the same 1 MiB bound on the file
 *  this becomes, so a source this large is refused before it is even
 *  handed to the write queue. */
const MAX_PLAN_SOURCE_BYTES = 1024 * 1024;

/** Caps on the todos:* arguments — the same ones core's validators apply,
 *  checked here first so a refusal names the argument. */
const TODO_ID_MAX = TODO_LIMITS.id;
const TODO_TITLE_MAX = TODO_LIMITS.title;
const TODO_NOTES_MAX = 20_000;
const TODO_COMMENT_MAX = TODO_LIMITS.comment;
const TODO_LIST_NAME_MAX = 80;
const TODO_QUICK_ADD_MAX = TODO_LIMITS.quickAdd;

/** A todos:* argument that is a non-empty string (after trim) of at most
 *  `max` characters; `empty` lets it be blank (notes). */
function todoText(
  channel: string,
  name: string,
  value: unknown,
  max: number,
  empty = false,
): string {
  if (typeof value !== "string" || value.length > max || (!empty && value.trim() === "")) {
    throw new Error(`${channel}: invalid ${name}`);
  }
  return value;
}

function todoId(channel: string, name: string, value: unknown): string {
  return todoText(channel, name, value, TODO_ID_MAX);
}

/** `null` and absent both mean "not given" over the wire. */
function todoOptional<T>(value: unknown, check: (v: unknown) => T): T | undefined {
  return value === undefined || value === null ? undefined : check(value);
}

function todoRecord(channel: string, name: string, value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${channel}: invalid ${name}`);
  }
  return value as Record<string, unknown>;
}

function todoPriority(channel: string, value: unknown): 1 | 2 | 3 {
  if (!isPriority(value)) throw new Error(`${channel}: invalid priority`);
  return value;
}

/** A `tags` argument: a list of at most 10 non-empty strings, each short
 *  enough (in code points) to be a "+word" tag. The store checks each word's
 *  characters. */
function todoTags(channel: string, value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length > 10 ||
    !value.every((t) => typeof t === "string" && t.length >= 1 && [...t].length <= 33)
  ) {
    throw new Error(`${channel}: invalid tags`);
  }
  return value as string[];
}

/** An optional agent vendor: absent stays absent, anything else must be one
 *  of the three providers. */
function todoVendor(
  channel: string,
  name: string,
  value: unknown,
): "anthropic" | "github" | "openai" | undefined {
  if (value === undefined) return undefined;
  if (value !== "anthropic" && value !== "github" && value !== "openai") {
    throw new Error(`${channel}: invalid ${name}`);
  }
  return value;
}

/** A shared-task action's refusal: the same thrown Error the other todos handlers raise, with the
 *  reason code (TaskShareError / TaskCapError) in the message and on `.reason` for the UI to map. */
function refuseShare<T>(channel: string, run: () => Promise<T> | T): Promise<T> {
  return Promise.resolve()
    .then(run)
    .catch((e: unknown) => {
      if (e instanceof TaskShareError || e instanceof TaskCapError) {
        throw Object.assign(new Error(`${channel}: ${e.reason}`), { reason: e.reason });
      }
      if (e instanceof TodoInputError) throw new Error(`${channel}: ${e.message}`);
      throw e;
    });
}

function todoDue(channel: string, value: unknown): string {
  if (!isDue(value)) throw new Error(`${channel}: invalid due`);
  return value;
}

/** todos:updatePoint's patch: only known keys; a key set to `null` clears
 *  that field (JSON has no undefined), which the store reads as `undefined`. */
function todoPatch(channel: string, value: unknown): Record<string, unknown> {
  const raw = todoRecord(channel, "patch", value);
  const patch: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(raw)) {
    const clears = v === null;
    switch (key) {
      case "title":
        patch[key] = todoText(channel, "title", v, TODO_TITLE_MAX);
        break;
      case "notes":
        patch[key] = clears ? undefined : todoText(channel, "notes", v, TODO_NOTES_MAX, true);
        break;
      case "priority":
        patch[key] = todoPriority(channel, v);
        break;
      case "status":
        if (!isStatus(v)) throw new Error(`${channel}: invalid status`);
        patch[key] = v;
        break;
      case "due":
        patch[key] = clears ? undefined : todoDue(channel, v);
        break;
      case "remindAt":
        if (!clears && (typeof v !== "number" || !Number.isFinite(v))) {
          throw new Error(`${channel}: invalid remindAt`);
        }
        patch[key] = clears ? undefined : v;
        break;
      case "listId":
        patch[key] = todoId(channel, "listId", v);
        break;
      case "tags":
        patch[key] = todoTags(channel, v);
        break;
      case "agentAccount": {
        if (clears) {
          patch[key] = undefined;
          break;
        }
        const account = todoRecord(channel, "agentAccount", v);
        const agentId = todoText(channel, "agentAccount", account.agentId, TODO_ID_MAX);
        const vendor = todoVendor(channel, "agentAccount", account.vendor);
        patch[key] = vendor === undefined ? { agentId } : { agentId, vendor };
        break;
      }
      default:
        throw new Error(`${channel}: invalid patch`);
    }
  }
  return patch;
}

/** todos:sync's batch. The events stay unread here: the sync planner judges each one. */
function todoSyncBatch(value: unknown): { log: string; events: unknown[] } {
  const batch = parseSyncBatch(value);
  if (batch === undefined) throw new Error("todos:sync: invalid batch");
  if (
    batch.events.length > MAX_SYNC_BATCH ||
    Buffer.byteLength(JSON.stringify(batch)) > MAX_SYNC_BATCH_BYTES
  ) {
    throw new Error("todos:sync: batch too large");
  }
  return batch;
}

/** Who wrote a comment: this laptop's user ("me"), or the paired phone's name. */
function todoAuthor(origin: Origin): string {
  return origin.kind === "remote" ? origin.deviceName : "me";
}

/** Cap on a reviews:reply body — GitHub's own comment limit. A caller
 *  sending more is refused, never truncated. */
export const MAX_REVIEW_BODY_CHARS = 65_536;

/** A GitHub comment id as the store keeps it: decimal digits only, so it
 *  can never smuggle a path segment into a `gh api` route. */
const REVIEW_COMMENT_ID = /^\d{1,20}$/;

/** A GraphQL review-thread node id; it is only ever a `-f` variable, never query text. */
const REVIEW_THREAD_ID = /^[A-Za-z0-9_=-]{1,100}$/;

/** A waiting instruction's id: `review:` or `summary:` plus a PR key. */
const INSTRUCTION_ID = /^(review|summary):[\w.-]+\/[\w.-]+#\d+$/;

/** A reviews:* `prKey`: @jarvis/wire's own `owner/name#N` check (the one
 *  a push's `pr` passes), plus no owner or name made only of dots — `..`
 *  is never a GitHub name, and the key ends up in a `gh api` route. The
 *  phone's reviews-store.ts applies the same extra rule. */
function isReviewKey(value: unknown): value is string {
  return isPrKey(value) && !/(^|\/)\.+(\/|#)/.test(value);
}

/**
 * plans:list's own `cwd` argument: used only when it is a string, at most
 * MAX_PLAN_ARG_CHARS long, equal to or inside either the calling pane's
 * own recorded start directory or one of the app's configured project
 * roots, and — per `isDirectory` — names a directory that exists right
 * now. The containment check runs before `isDirectory`'s own `stat`, so a
 * candidate outside both never reaches the filesystem at all: a remote
 * caller cannot use this argument to probe for the existence of an
 * arbitrary directory elsewhere on the host.
 *
 * Anything that fails any of those falls back to `paneKey`'s own recorded
 * start directory, and a `paneKey` this process never started falls back
 * to `undefined`, the same "list what the agent-only directories hold"
 * default `PlanFiles.list` already gives an unrooted caller.
 */
async function resolvePlansCwd(
  candidate: unknown,
  paneKey: string,
  terminal: Pick<TerminalHandlers, "paneStartDir">,
  isDirectory: (path: string) => Promise<boolean>,
  projectRoots: readonly string[],
): Promise<string | undefined> {
  const startDir = terminal.paneStartDir(paneKey);
  if (typeof candidate === "string" && candidate.length <= MAX_PLAN_ARG_CHARS) {
    const withinKnownRoot =
      (startDir !== undefined && isWithin(candidate, startDir)) ||
      projectRoots.some((root) => isWithin(candidate, root));
    if (withinKnownRoot && (await isDirectory(candidate))) return candidate;
  }
  return startDir;
}

/** The most base64 one `files:offerData` call may carry: well under the 16 MiB control frame. */
export const OFFER_DATA_CHUNK_BASE64 = 12 * 1024 * 1024;

export function createDispatchTable(deps: DispatchDeps): DispatchTable {
  /** Chunks of files being pasted or dropped, by conversation and upload id. */
  const offerParts = new Map<string, { chunks: Buffer[]; size: number; at: number }>();
  // Reviews: every argument a reviews:* channel takes, proven here before
  // the service sees it. A refusal throws (plans:addComment's style) —
  // these channels' own return types have no failure shape to carry one.
  function reviewKey(channel: string, value: unknown): string {
    if (!isReviewKey(value)) throw new Error(`${channel}: invalid prKey`);
    return value;
  }
  function livePane(channel: string, value: unknown): string {
    const pane =
      typeof value === "string"
        ? deps.shells.panes().find((candidate) => candidate.paneKey === value)
        : undefined;
    if (pane === undefined || pane.exited) throw new Error(`${channel}: invalid paneKey`);
    return pane.paneKey;
  }

  /** Every configured project with its effective access, read live. */
  function accessList(): ProjectAccessEntry[] {
    const access = deps.accessConfig();
    return Object.keys(deps.projects).map((project) => ({
      project,
      ...projectAccess({ access }, project),
    }));
  }

  // Only the app paired with the phone's own core: never this machine's window, and a laptop
  // has no such browser to lend a phone. The service checks every argument.
  const phoneBrowser =
    (name: keyof NonNullable<DispatchDeps["phoneBrowser"]>): Handler =>
    (args, origin) => {
      const service = deps.phoneBrowser;
      if (service === undefined || origin.kind !== "remote") {
        return { ok: false, reason: "not-available" };
      }
      const call = service[name] as (...values: readonly unknown[]) => unknown;
      return call(...args);
    };

  // Tracker: every tracker:* argument is parsed with the core zod schemas in
  // tracker-ipc.ts, and every answer is a TrackerResult — a refusal is data,
  // never a throw. Each entry below passes on exactly its own arguments.
  const tracker = createTrackerHandlers(deps.tracker, deps.trackerAiFill);
  const phoneTracker = remoteTrackerCalls(tracker);
  const trackerResult = async <T>(work: () => Promise<T>) => {
    try {
      return { ok: true as const, value: await work() };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false as const, error: { kind: "other" as const, message } };
    }
  };

  const tailnetSwitch = createTailnetSwitch({
    language: deps.language,
    hasOwnerPassword: () => deps.remote.ownerStatus().hasPassword,
    obtainCertificate: () => deps.tailscaleCert.obtain(),
    writeConfig: deps.writeConfig,
    controls: deps.tailnet,
  });

  const {
    setup,
    orchestrator,
    sessionStore,
    sessions,
    git,
    workspace,
    editor,
    database,
    cluster,
    chat,
    docker,
    api,
    terminal,
    bookmarks,
    settings,
  } = deps;
  // Bug 8: the desktop owns a pane/session's terminal size once it has set
  // one. A phone's `terminal:resize`/`session:resize` otherwise resizes the
  // one shared pty to phone width, squeezing the desktop's own view of it —
  // remembering which ids the desktop itself has already sized is what lets
  // a remote resize keep applying only to a pane/session opened solely from
  // the phone (never sized by the desktop). "Desktop" vs "remote" comes
  // from `origin`, which the dispatch path derives itself and a payload
  // cannot spoof — never a flag read out of `args`.
  // Panes live in `fitOverrides` instead — the same ownership, plus the
  // desktop's size and the phone Fit that may be holding the pane.
  const fitOverrides =
    deps.fitOverrides ??
    createTerminalFitOverrides({
      resize: (paneKey, cols, rows) => deps.terminal.resize(paneKey, cols, rows),
    });
  const desktopSizedSessions = new Set<string>();
  return {
    "setup:check": () => setup.check(),
    "setup:install": ([id]) => setup.install(id),
    // Refuses anything that is not already the shape orchestrator.handle
    // wants (ruling 29): a phone speaks JSON over the wire, so `text` and
    // `language` are exactly as untrusted as any other remote argument, and
    // "close enough" (a number, a third locale) must never reach the brain.
    "input:send": async ([text, language], origin) => {
      if (typeof text !== "string" || (language !== "ar" && language !== "en")) return;
      // Ruling 5: a remote-origin turn never speaks on the laptop — the
      // same leak input:send had before muting was per-turn rather than a
      // global flag. The desktop path calls handle with exactly its
      // original two arguments, unchanged.
      // C1: and it is marked remote, so the brain's room tools that change who may reach this
      // laptop refuse it and it can never confirm a pending action.
      if (origin.kind === "remote") {
        await orchestrator.handle(text, language, {
          speakAloud: false,
          origin: "remote",
          device: origin.deviceId,
        });
      } else {
        await orchestrator.handle(text, language);
      }
    },
    // Read-only recovery for a phone that missed a turn:new push while
    // disconnected (ruling 10). Ignores its args like sessions:list above;
    // the renderer never calls this — it already gets turn:new live.
    "turns:list": () => orchestrator.transcript().slice(-TURNS_LIST_MAX),
    // Desktop-only (I2): confirms the brain's pending action by the id its turn carried.
    "brain:confirm": async ([id, language]) => {
      if (typeof id !== "string" || id.length > CONFIRM_ID_MAX) return;
      if (language !== "ar" && language !== "en") return;
      await orchestrator.confirm(id, language);
    },
    // Pulled on demand when the renderer's history panel opens, not
    // pushed — there is no live subscriber to keep in sync for a past-
    // sessions view, only a snapshot to render once per open.
    // No argument: the whole list, as the desktop renderer reads it. A page
    // request (history-page.ts) answers one page — a malformed one is
    // treated as no request, never as an error.
    "history:list": ([page]) => {
      const request = parseHistoryPageRequest(page);
      const all = sessionStore.history();
      // The store's rows are Sessions (session-store.ts parses each one);
      // the seam is typed loosely so test fakes can stay partial.
      return request === undefined || !Array.isArray(all)
        ? all
        : historyPage(all as Session[], request);
    },
    // Bug 5: ignores its args, same as sessions:list/sessions:refresh above
    // — the only "argument" is which laptop clicked "Use my location".
    "prayer:locateIp": () => deps.ipLocate.lookup(),
    // Bug 7 ("edit any session record"): validates each field present in
    // `patch` and forwards only those to sessionStore.edit — see
    // SessionEditPatch's own doc for why a key absent from `patch` must
    // never reach the store as an explicit clear.
    "history:edit": ([id, patch]) => {
      if (typeof id !== "string" || id === "") return invalidArgument(deps.language);
      if (typeof patch !== "object" || patch === null || Array.isArray(patch)) {
        return invalidArgument(deps.language);
      }
      const raw = patch as Record<string, unknown>;
      const edited: SessionEditPatch = {};
      for (const key of ["summary", "project", "agentId", "model", "state"] as const) {
        if (!(key in raw)) continue;
        const value = raw[key];
        // `project` alone accepts `null` — the UI's explicit "No project"
        // choice (see SessionEditPatch's own doc) — every other field is
        // string-only, "" meaning "clear this override".
        if (key === "project") {
          if (value !== null && typeof value !== "string") return invalidArgument(deps.language);
          if (value !== null && value !== "" && deps.projects[value] === undefined) {
            return {
              ok: false,
              text: MESSAGES.unknownProject(deps.language),
              language: deps.language,
            };
          }
          edited.project = value;
          continue;
        }
        if (typeof value !== "string") return invalidArgument(deps.language);
        if (key === "state") {
          if (value !== "" && !isSessionState(value)) return invalidArgument(deps.language);
          // SessionManager owns state for a session it is currently
          // running (the pty observes it directly) — an edit must not
          // race that, even though the same call may still rename it,
          // move it to another project, or change its agent/model.
          if (value !== "" && deps.sessions.get(id) !== undefined) {
            return {
              ok: false,
              text: MESSAGES.cannotEditLiveSessionState(deps.language),
              language: deps.language,
            };
          }
          edited.state = value as SessionEditPatch["state"];
          continue;
        }
        if (key === "agentId") {
          if (value !== "" && !deps.agents.ids().includes(value)) {
            return {
              ok: false,
              text: MESSAGES.unknownAgent(deps.language),
              language: deps.language,
            };
          }
          edited.agentId = value;
          continue;
        }
        if (key === "summary") edited.summary = value;
        if (key === "model") edited.model = value;
      }
      deps.sessionStore.edit(id, edited);
      return { ok: true, value: null };
    },
    // The live session list, pullable (M7 ruling 10): the same Session[]
    // "sessions:update" pushes. Ignores its args — no filtering, no
    // projection, no argument coercion, so nothing arrives that could name
    // a path. The renderer never calls this; it already gets the push.
    "sessions:list": () => sessions.list(),
    // Rate-limited like every other remote call by connection.ts's own
    // per-connection limiter — nothing extra here. Ignores its args, same
    // as sessions:list above.
    "sessions:refresh": () => deps.refreshSessions(),
    // The Session view's backlog. Like history:list this is pulled on
    // demand rather than pushed: everything printed *after* the view opens
    // arrives on the "session:output" channel instead. The renderer only
    // ever names a session id — it can never ask for output from a process
    // Jarvis did not itself start.
    "session:log": ([sessionId]) => (typeof sessionId === "string" ? sessions.log(sessionId) : ""),
    // Ruling 10's client rule (M7): subscribe to session:output first, then
    // call this. Same shape and empty-cursor default as terminal:snapshot,
    // below.
    "session:snapshot": ([sessionId]) =>
      typeof sessionId === "string" ? sessions.snapshot(sessionId) : { text: "", end: 0 },
    // The table receives args only, so there is no event to pass by
    // mistake — the bug ipc.test.ts used to grep for.
    "session:transcript": ([sessionId]) => deps.sessionTranscript(sessionId),
    "session:resume": ([sessionId, selectedProject]) =>
      deps.sessionResume(sessionId, selectedProject),
    // Keystrokes into a session's pty. Validated rather than trusted: the
    // renderer names a session id, never a process — the main process owns
    // that mapping, so a compromised renderer can only ever type into a
    // session Jarvis itself started.
    "session:input": ([sessionId, data]) => {
      if (typeof sessionId !== "string" || typeof data !== "string") return;
      sessions.write(sessionId, data);
    },
    "session:prompt": ([sessionId]) =>
      typeof sessionId === "string" ? (readPrompt(sessions.log(sessionId)) ?? null) : null,
    // Read again at the moment of answering, never trusted from the call:
    // the prompt shown a minute ago may have been answered in the terminal
    // or replaced by another, and keys meant for one must never land in
    // the other. The caller names the option by index *and* label, and both
    // have to match what is on screen now.
    "session:answer": ([sessionId, index, label]): SessionAnswerResult => {
      if (typeof sessionId !== "string") return { ok: false, reason: "gone" };
      const prompt = readPrompt(sessions.log(sessionId));
      if (prompt === undefined) return { ok: false, reason: "gone" };
      const option = typeof index === "number" ? prompt.options[index] : undefined;
      if (option === undefined || option.label !== label) return { ok: false, reason: "changed" };
      sessions.write(sessionId, option.keys);
      return { ok: true };
    },
    // Where a spoken utterance goes. Normally the brain, which decides what
    // to do with it; but while a session's terminal is open, speaking is
    // meant to talk to THAT agent — the same thing as typing into it — so
    // the renderer names the session it is showing and the transcript is
    // typed there instead. Cleared (undefined) whenever the view is left.
    "voice:target": ([sessionId]) => {
      deps.voice.setTarget(typeof sessionId === "string" ? sessionId : undefined);
    },
    "session:resize": ([sessionId, cols, rows], origin) => {
      if (typeof sessionId !== "string") return;
      if (!isDimension(cols) || !isDimension(rows)) return;
      if (origin.kind === "remote") {
        // The desktop already claimed this session's size — a remote
        // resize is dropped rather than shrinking the pty to phone width.
        if (desktopSizedSessions.has(sessionId)) return;
      } else {
        desktopSizedSessions.add(sessionId);
      }
      sessions.resize(sessionId, cols, rows);
    },
    "git:changes": ([sessionId], origin) => git.changes(gitTargetId(sessionId, origin)),
    "git:diff": ([sessionId, path], origin) =>
      git.fileDiff(gitTargetId(sessionId, origin), path as string),
    "git:setStaged": ([sessionId, path, staged], origin) =>
      git.setStaged(gitTargetId(sessionId, origin), path as string, staged as boolean),
    "git:commit": ([sessionId, message], origin) =>
      git.commit(gitTargetId(sessionId, origin), message as string),
    "git:branches": ([sessionId], origin) => git.branches(gitTargetId(sessionId, origin)),
    "git:switchBranch": ([sessionId, name, create], origin) =>
      git.switchBranch(gitTargetId(sessionId, origin), name as string, create as boolean),
    "git:pull": ([sessionId], origin) => git.pull(gitTargetId(sessionId, origin)),
    "git:push": ([sessionId], origin) => git.push(gitTargetId(sessionId, origin)),
    "git:pullRequest": ([sessionId], origin) => git.pullRequest(gitTargetId(sessionId, origin)),
    "git:worktree": ([sessionId], origin) => git.worktree(gitTargetId(sessionId, origin)),
    "git:mergeWorktree": ([sessionId], origin) => git.mergeWorktree(gitTargetId(sessionId, origin)),
    "git:removeWorktree": ([sessionId], origin) =>
      git.removeWorktree(gitTargetId(sessionId, origin)),
    // Every argument here crosses an untyped IPC boundary. workspace.open
    // and .navigate go into normalizeInput either way, but a non-string
    // still must not reach it as if it were one.
    "workspace:open": ([project, input, kind, detail]) => {
      if (typeof project !== "string" || typeof input !== "string") return;
      // A debug tab (debug-bridge.ts). workspace:open is desktop-only, so a
      // phone can never ask for one.
      if (kind === "debug") {
        workspace.openDebug(project, input);
        return;
      }
      workspace.open(
        project,
        input,
        kind === "editor" || kind === "database" || kind === "cluster" ? kind : "web",
        typeof detail === "string" ? detail : undefined,
      );
    },
    "workspace:close": ([id], origin) => {
      if (typeof id !== "string") {
        if (origin.kind === "remote") throw new Error("workspace:close: invalid tab id");
        return;
      }
      // A remote origin may only close a tab that exists: the id comes off
      // the wire, and the reaping below acts on a shell and a follower by id.
      if (origin.kind === "remote" && !workspace.state().tabs.some((tab) => tab.id === id)) {
        throw new Error("workspace:close: unknown tab");
      }
      // A terminal tab's shell and a Docker tab's `docker logs -f` are both
      // child processes of their own; closing the tab has to reap them.
      // Either call on a tab that has neither is a no-op, so this needs no
      // test of the tab's kind. The renderer unfollows too when it notices
      // the tab go away, but a guarantee about a live child process must not
      // rest on the renderer alone. The follower owner here is always the
      // desktop's own — never a phone's follower, which docker:unfollow
      // reaps instead — even when a phone asked for the close.
      deps.terminal.close(id);
      deps.followers.unfollow(id, DESKTOP_OWNER);
      workspace.close(id);
      // Bug 8: a closed tab's id is free to be a fresh pane again (a new
      // tab can reuse workspace ids over a long session) — forgetting it
      // here is what lets that fresh pane start unowned rather than
      // inheriting a stale "the desktop already sized this" from the tab
      // that used to have this id.
      fitOverrides.forget(id);
    },
    "workspace:activate": ([id]) => {
      if (typeof id === "string") workspace.activate(id);
    },
    "workspace:rename": ([id, title], origin) => {
      if (origin.kind === "remote") {
        // A phone-supplied title is shown on the laptop's own tab strip:
        // bound it the way the phone's own prompt does (80 characters, no
        // control characters, not blank) rather than trusting the client.
        if (typeof id !== "string" || !isRemoteTabTitle(title)) {
          throw new Error("workspace:rename: invalid argument");
        }
        // Same as close: the id must name a tab that exists.
        if (!workspace.state().tabs.some((tab) => tab.id === id)) {
          throw new Error("workspace:rename: unknown tab");
        }
        workspace.rename(id, title);
        return;
      }
      if (typeof id === "string" && typeof title === "string") workspace.rename(id, title);
    },
    "workspace:ui": ([id, ui]) => {
      if (typeof id !== "string" || typeof ui !== "object" || ui === null) return;
      const { explorerOpen, explorerOpenVertical, planOpen } = ui as {
        explorerOpen?: unknown;
        explorerOpenVertical?: unknown;
        planOpen?: unknown;
      };
      workspace.patchTerminal(id, {
        ...(typeof explorerOpen === "boolean" ? { explorerOpen } : {}),
        ...(typeof explorerOpenVertical === "boolean" ? { explorerOpenVertical } : {}),
        ...(typeof planOpen === "boolean" ? { planOpen } : {}),
      });
    },
    "workspace:move": ([id, targetId, after]) => {
      if (typeof id === "string" && typeof targetId === "string" && typeof after === "boolean") {
        workspace.move(id, targetId, after);
      }
    },
    "workspace:navigate": ([id, input]) => {
      if (typeof id === "string" && typeof input === "string") workspace.navigate(id, input);
    },
    "workspace:snapshot": () => workspace.state(),
    "terminal:panes": (args) => {
      if (args.length !== 1) return [];
      const [tabId] = args;
      if (typeof tabId !== "string") return [];
      const tab = workspace.state().tabs.find((candidate) => candidate.id === tabId);
      if (tab?.kind !== "terminal") return [];
      const splitPrefix = `${tabId}:`;
      return deps.shells
        .panes()
        .filter((pane) => pane.paneKey === tabId || pane.paneKey.startsWith(splitPrefix));
    },
    "editor:open": ([project, root, file], origin) => {
      const p = typeof project === "string" ? project : "";
      // Absent means the project directory itself; anything that is not a
      // string is not a root name and must not be treated as one.
      const r = typeof root === "string" ? root : undefined;
      // A file is checked by editor.open itself (resolveWithin, inside the
      // project); a value that is not a string is refused here, never
      // coerced into "no file".
      if (file !== undefined && typeof file !== "string") return invalidArgument(deps.language);
      if (origin.kind !== "remote") return editor.open(p, r, file);
      // Task 4 rule 2: a remote origin never sees the manager's own
      // loopback URL — only the `/s/<handle>/…` proxy URL deps.sidecars
      // publishes it under, or the reason the phone stays without one.
      return (async () => {
        const result = await editor.open(p, r, file);
        if (!result.ok) return result;
        const published = deps.sidecars.publish(origin.deviceId, {
          kind: "editor",
          url: result.value,
        });
        if (!published.ok) return sidecarPublishRefused(published.reason, deps.language);
        return { ok: true, value: published.url };
      })();
    },
    "editor:roots": ([project]) => editor.roots(typeof project === "string" ? project : ""),
    "database:open": ([project], origin) => {
      const p = typeof project === "string" ? project : "";
      if (origin.kind !== "remote") {
        // M4: the desktop-origin reply carries only the URL — no consumer
        // reads the DbGate login/password here; Electron's own `login`
        // event (dbgate-login.ts) answers the challenge instead.
        return (async () => {
          const result = await database.open(p);
          return result.ok ? { ok: true, value: { url: result.value.url } } : result;
        })();
      }
      // Task 4 rule 2: the phone gets only `{ url }` — never the DbGate
      // login/password the desktop path returns, which stays on the laptop
      // and is instead injected server-side as basic auth (ruling 3).
      return (async () => {
        const result = await database.open(p);
        if (!result.ok) return result;
        const published = deps.sidecars.publish(origin.deviceId, {
          kind: "database",
          url: result.value.url,
          basicAuth: { login: result.value.login, password: result.value.password },
        });
        if (!published.ok) return sidecarPublishRefused(published.reason, deps.language);
        return { ok: true, value: { url: published.url } };
      })();
    },
    "cluster:open": ([project, clusterName, background], origin) => {
      const p = typeof project === "string" ? project : "";
      const c = typeof clusterName === "string" ? clusterName : "";
      if (origin.kind !== "remote") {
        return cluster.open(p, c, {
          // Anything that is not the literal true is a click: the flag only
          // ever removes capability (no login terminal, no MFA push), so
          // the safe reading of a malformed one is the one that asks for
          // less.
          background: background === true,
        });
      }
      // Ruling 6: a remote origin always forces { background: true }, no
      // matter what the phone sent — cluster:open is remote-legal only
      // because a remote call can never start a login terminal or trigger
      // an MFA push on the laptop.
      return (async () => {
        const result = await cluster.open(p, c, { background: true });
        if (!result.ok) return result;
        const published = deps.sidecars.publish(origin.deviceId, {
          kind: "cluster",
          url: result.value,
        });
        if (!published.ok) return sidecarPublishRefused(published.reason, deps.language);
        return { ok: true, value: published.url };
      })();
    },
    "cluster:names": ([project]) => cluster.names(typeof project === "string" ? project : ""),
    "chat:open": ([project, name]) =>
      chat.open(typeof project === "string" ? project : "", typeof name === "string" ? name : ""),
    "chat:names": ([project]) => chat.names(typeof project === "string" ? project : ""),
    "claude:names": () => deps.claudeTerminal.names(),
    "repository:tools": ([input], origin) =>
      origin.kind === "desktop" && deps.repositories
        ? deps.repositories.run(input)
        : invalidArgument(deps.language),
    "claude:open": ([project, name]) => deps.claudeTerminal.open(project, name),
    // Whether a project already has a Docker tab is the renderer's business,
    // exactly as it is for the API tab.
    "docker:open": ([project]) => {
      if (typeof project !== "string" || deps.projects[project] === undefined) {
        return {
          ok: false,
          text: MESSAGES.unknownProject(deps.language),
          language: deps.language,
        };
      }
      workspace.openDocker(project);
      return { ok: true, value: undefined };
    },
    "room:open": ([project]) => {
      if (typeof project !== "string" || deps.projects[project] === undefined) {
        return {
          ok: false,
          text: MESSAGES.unknownProject(deps.language),
          language: deps.language,
        };
      }
      workspace.openRoom(project);
      return { ok: true, value: undefined };
    },
    "docker:names": ([project]) => docker.names(project as string),
    "docker:view": ([project]) => docker.view(project as string),
    "docker:containers": () => docker.containers(),
    "docker:start": ([project, container]) => docker.start(project as string, container as string),
    "docker:stop": ([project, container]) => docker.stop(project as string, container as string),
    "docker:restart": ([project, container]) =>
      docker.restart(project as string, container as string),
    "docker:composeUp": ([project]) => docker.composeUp(project as string),
    "docker:composeDown": ([project]) => docker.composeDown(project as string),
    "docker:shell": ([project, container], origin) => {
      // The handler checks project membership and the declared container;
      // a remote caller's arguments are typed here first so nothing but two
      // strings ever reaches it.
      if (
        origin.kind === "remote" &&
        (typeof project !== "string" || typeof container !== "string")
      ) {
        return invalidArgument(deps.language);
      }
      return docker.shell(project as string, container as string);
    },
    "docker:follow": ([tabId, project, container], origin) => {
      if (
        typeof tabId !== "string" ||
        typeof project !== "string" ||
        typeof container !== "string"
      ) {
        return {
          ok: false,
          text: MESSAGES.unknownProject(deps.language),
          language: deps.language,
        };
      }
      // The same check the Docker handlers apply — membership and name
      // grammar both, from the one shared helper — so `follow` is not the
      // one door into Docker that enforces a weaker rule than the rest.
      if (!isDeclaredContainer(deps.dockerConfig[project], container)) {
        return {
          ok: false,
          text: MESSAGES.dockerUnknownContainer(deps.language),
          language: deps.language,
        };
      }
      const owner = origin.kind === "remote" ? origin.deviceId : DESKTOP_OWNER;
      // A phone's own tab ids always look like `remote-<id>`; anything else
      // from a remote origin is not a tab that device could have opened.
      if (origin.kind === "remote" && !REMOTE_FOLLOW_TAB_PATTERN.test(tabId)) {
        return invalidArgument(deps.language);
      }
      const result = deps.followers.follow(tabId, container, owner);
      if (result === "owned-elsewhere") return invalidArgument(deps.language);
      if (result === "limit") {
        return {
          ok: false,
          text: MESSAGES.dockerFollowLimit(deps.language),
          language: deps.language,
        };
      }
      return { ok: true, value: undefined };
    },
    "docker:unfollow": ([tabId], origin) => {
      if (typeof tabId !== "string") return;
      deps.followers.unfollow(tabId, origin.kind === "remote" ? origin.deviceId : DESKTOP_OWNER);
    },
    // Opening the tab is the core's job (its TabHost holds the tabs); deciding
    // whether one already exists is the renderer's, exactly as it is for the
    // Editor and Database buttons.
    "api:open": ([project]) => {
      if (typeof project !== "string" || deps.projects[project] === undefined) {
        return {
          ok: false,
          text: MESSAGES.unknownProject(deps.language),
          language: deps.language,
        };
      }
      workspace.openApi(project);
      return { ok: true, value: undefined };
    },
    "api:collections": ([project]) => api.collections(project as string),
    "api:tree": ([project, path]) => api.tree(project as string, path as string),
    "api:request": ([project, path]) => api.request(project as string, path as string),
    "api:save": ([project, path, json], origin) =>
      origin.kind === "remote"
        ? api.save(project as string, path as string, json as Record<string, unknown>, {
            deviceId: origin.deviceId,
          })
        : api.save(project as string, path as string, json as Record<string, unknown>),
    "api:send": ([project, request, variables], origin) =>
      origin.kind === "remote"
        ? api.send(
            project as string,
            request as Record<string, unknown>,
            variables as Record<string, string>,
            { deviceId: origin.deviceId },
          )
        : api.send(
            project as string,
            request as Record<string, unknown>,
            variables as Record<string, string>,
          ),
    // The sample is spoken through the same MacSpeech the app uses, so a
    // preview sounds exactly like the thing being chosen — including the
    // Enhanced upgrade, which is the whole point of listening first.
    "voice:list": () => deps.voices.list(),
    "voice:preview": ([name, language]) => {
      if (typeof name !== "string" || name.trim() === "") return;
      deps.voices.preview(name, language === "ar" ? "ar" : "en");
    },
    "api:history": ([p]) => api.history(p as string),
    "api:clearHistory": ([p]) => api.clearHistory(p as string),
    "api:cookies": ([p]) => api.cookies(p as string),
    "api:clearCookies": ([p]) => api.clearCookies(p as string),
    "api:removeCookie": ([p, n, d, path]) =>
      api.removeCookie(p as string, n as string, d as string, path as string),
    "api:settings": ([p]) => api.settings(p as string),
    "api:saveSettings": ([p, settings]) => api.saveSettings(p as string, settings as never),
    "dialog:readJson": async ([path]) => {
      if (typeof path !== "string") {
        return {
          ok: false,
          text: MESSAGES.invalidArgument(deps.language),
          language: deps.language,
        };
      }
      try {
        return { ok: true, value: JSON.parse(await deps.readFile(path)) };
      } catch (error) {
        return { ok: false, text: errorMessage(error), language: deps.language };
      }
    },
    // The phone's own path to "a JSON file the user picked" — decodes a
    // file this same device already staged with remote:uploadFile
    // (file-upload.ts owns the bounds: size, JSON depth/node count, no
    // dangerous key). Refuses a desktop origin outright: dispatch.ts's own
    // table is reachable from the renderer's ordinary ipcMain loop
    // regardless of CHANNEL_POLICY (that table only gates the remote
    // bridge), so this channel must reject non-remote origins itself rather
    // than rely on policy alone — and the owner is always the authenticated
    // Origin's own deviceId, never a value from `args`.
    "remote:readJsonUpload": ([fileId], origin) => {
      if (origin.kind !== "remote" || typeof fileId !== "string" || !isFileId(fileId)) {
        return invalidArgument(deps.language);
      }
      return deps.uploads.readJson(origin.deviceId, fileId);
    },
    "api:curl": ([p, request, variables, language]) =>
      api.curl(
        p as string,
        request as Record<string, unknown>,
        variables as Record<string, string>,
        language as SnippetLanguage,
      ),
    "api:createRequest": ([p, folder, name, seq]) =>
      api.createRequest(p as string, folder as string, name as string, seq as number),
    "api:createFolder": ([p, parent, name]) =>
      api.createFolder(p as string, parent as string, name as string),
    "api:rename": ([p, path, name, folder]) =>
      api.renameEntry(p as string, path as string, name as string, folder === true),
    "api:delete": ([p, path]) => api.deleteEntry(p as string, path as string),
    "api:createCollection": ([p, name]) => api.createCollection(p as string, name as string),
    "api:saveEnvironment": ([p, path, name, vars]) =>
      api.saveEnvironment(p as string, path as string, name as string, vars as never[]),
    // `remote` (M9 Task 3) gates the bounded-import guard — see ipc.ts's
    // importPostman for what it does with it — and comes only from the
    // authenticated Origin, never anything in `args`.
    "api:importPostman": ([p, name, collection], origin) =>
      api.importPostman(p as string, name as string, collection, origin.kind === "remote"),
    // Remote (remote-policy.ts): a phone may open a new terminal tab, but
    // only in a project this laptop actually declared — `directory` (the
    // session-resume override) is a desktop-only concern, so a remote call
    // is refused unless it sent exactly the one argument, membership-checked
    // the same way docker:open/api:open check `deps.projects`. A desktop
    // origin is unchanged: any non-string project still coerces to "".
    "terminal:open": (args, origin) => {
      const [project] = args;
      if (origin.kind === "remote") {
        if (
          args.length !== 1 ||
          typeof project !== "string" ||
          deps.projects[project] === undefined
        ) {
          return {
            ok: false,
            text: MESSAGES.unknownProject(deps.language),
            language: deps.language,
          };
        }
        return terminal.open(project);
      }
      return terminal.open(typeof project === "string" ? project : "");
    },
    // The renderer's xterm for this tab is ready: hand over what the shell has
    // printed so far. Streaming is already wired at composition time, so this
    // subscribes nothing and may be called again for a second viewer.
    "terminal:attach": ([paneKey]) => (typeof paneKey === "string" ? deps.shells.log(paneKey) : ""),
    // Ruling 10's client rule (M7): subscribe to terminal:data first, then
    // call this — `text` is `terminal:attach`'s own backlog, `end` is the
    // true UTF-16 count emitted so far, which a client uses to drop any
    // push it already covers. An unknown/non-string pane answers the same
    // empty cursor ShellManager.snapshot returns for one it has never seen.
    "terminal:snapshot": ([paneKey]) =>
      typeof paneKey === "string" ? deps.shells.snapshot(paneKey) : { text: "", end: 0 },
    // The phone's chat view of a pane running Claude Code, and its
    // prompt answers — read again from the screen at the moment of the
    // tap, never trusted from the call (session:answer's rule).
    "terminal:attention": () => deps.paneAttention.list(),
    "terminal:claudeView": ([paneKey]) => deps.claudeView.view(paneKey),
    "terminal:answer": ([paneKey, index, label, ...digest]) =>
      deps.claudeView.answer(paneKey, index, label, ...digest.slice(0, 1)),
    "terminal:agentView": ([paneKey]) => deps.agentView.view(paneKey),
    "terminal:agentAnswer": ([paneKey, index, label]) =>
      deps.agentView.answer(paneKey, index, label),
    "terminal:agentSend": ([paneKey, text]) => deps.agentView.send(paneKey, text),
    "terminal:agentChat": ([paneKey, request]) => deps.agentChat.chat(paneKey, request),
    "terminal:agentStop": ([paneKey]) => deps.agentChat.stop(paneKey),
    "terminal:agentMode": ([paneKey, mode]) => deps.agentChat.mode(paneKey, mode),
    "terminal:agentCommand": ([paneKey, command]) => deps.agentChat.command(paneKey, command),
    "terminal:agentCommands": ([paneKey]) => deps.agentChat.commands(paneKey),
    "terminal:agentFiles": ([paneKey, query]) => deps.agentChat.files(paneKey, query),
    "terminal:agentAttach": ([paneKey, file]) => deps.agentChat.attach(paneKey, file),
    "terminal:agentOpenFile": ([paneKey, path]) => deps.agentChat.openFile(paneKey, path),
    "terminal:dictateStart": ([paneKey]) => deps.dictation.start(paneKey),
    "terminal:dictateKeep": ([id]) => deps.dictation.keep(id),
    "terminal:dictateFinish": ([id]) => deps.dictation.finish(id),
    "terminal:dictateCancel": ([id]) => deps.dictation.cancel(id),
    "office:activity": () => deps.office.read(),
    "office:screen": ([target]) => deps.office.screen(target),
    "office:viewing": ([keys]) => {
      deps.office.setViewing(keys);
    },
    // A file this same device staged with remote:uploadFile, copied into
    // the pane's project. Like remote:readJsonUpload, a desktop origin is
    // refused here, not by policy alone, and the owner is always the
    // authenticated origin's own deviceId.
    "terminal:attachUpload": (
      [paneKey, fileId],
      origin,
    ): Promise<AttachUploadResult> | AttachUploadResult => {
      if (origin.kind !== "remote") {
        return { ok: false, error: MESSAGES.fileUploadFailed(deps.language) };
      }
      return deps.attachUpload.attach(origin.deviceId, paneKey, fileId);
    },
    // A tab's second (and third…) shell, and the one kill that is not the
    // tab's own — see TerminalHandlers.split/closePane.
    "terminal:split": ([tabId, paneId], origin) => {
      if (origin.kind !== "remote") {
        terminal.split(tabId as string, paneId as string);
        return undefined;
      }
      // A remote device never picks the pane id: it becomes part of a shell
      // key and a leaf key on the laptop, so the host makes one.
      if (typeof tabId !== "string") return invalidArgument(deps.language);
      const tab = workspace.state().tabs.find((candidate) => candidate.id === tabId);
      if (tab?.kind !== "terminal") return invalidArgument(deps.language);
      const prefix = `${tabId}:`;
      const count = deps.shells
        .panes()
        .filter((pane) => pane.paneKey === tabId || pane.paneKey.startsWith(prefix)).length;
      if (count >= MAX_PANES_PER_TAB) {
        return { ok: false, text: MESSAGES.tooManyPanes(deps.language), language: deps.language };
      }
      const newPaneId = `p${Array.from({ length: 8 }, () => randomInt(36).toString(36)).join("")}`;
      const paneKey = `${tabId}:${newPaneId}`;
      terminal.split(tabId, newPaneId);
      // A tab with no known directory starts nothing; announcing it would
      // leave the laptop with a leaf that has no shell behind it.
      if (!deps.shells.panes().some((pane) => pane.paneKey === paneKey)) {
        return { ok: false, text: MESSAGES.splitFailed(deps.language), language: deps.language };
      }
      deps.terminalLayout.announce({ tabId, change: "split", paneKey });
      return { ok: true, value: paneKey };
    },
    "terminal:closePane": ([paneKey], origin) => {
      if (origin.kind === "remote") {
        // Only "<tabId>:<paneId>" of a live pane of an existing terminal
        // tab. A bare tab id would kill the tab's own shell, which is the
        // tab's business (workspace:close), not a pane's.
        if (typeof paneKey !== "string") return invalidArgument(deps.language);
        const colon = paneKey.indexOf(":");
        if (colon <= 0 || colon === paneKey.length - 1) return invalidArgument(deps.language);
        const tabId = paneKey.slice(0, colon);
        const tab = workspace.state().tabs.find((candidate) => candidate.id === tabId);
        if (tab?.kind !== "terminal") return invalidArgument(deps.language);
        if (!deps.shells.panes().some((pane) => pane.paneKey === paneKey)) {
          return invalidArgument(deps.language);
        }
        terminal.closePane(paneKey);
        fitOverrides.forget(paneKey);
        deps.terminalLayout.announce({ tabId, change: "close", paneKey });
        return { ok: true, value: undefined };
      }
      terminal.closePane(paneKey as string);
      // Bug 8: same reasoning as workspace:close above, for a split's own
      // pane key rather than its tab's.
      fitOverrides.forget(paneKey as string);
      return undefined;
    },
    "terminal:suggest": ([paneKey, input, path], origin) =>
      terminal.suggest(
        paneKey as string,
        input as string,
        path as string | undefined,
        origin.kind === "remote",
      ),
    "terminal:history": ([paneKey, limit], origin) =>
      terminal.history(
        paneKey as string,
        origin.kind === "remote" ? clampHistoryLimit(limit) : (limit as number),
      ),
    "terminal:listDir": ([paneKey, path]) => terminal.listDir(paneKey as string, path as string),
    "terminal:openFile": ([paneKey, path]) => terminal.openFile(paneKey as string, path as string),
    "terminal:openFolder": ([paneKey, path]) =>
      terminal.openFolder(paneKey as string, path as string),
    "terminal:createEntry": ([paneKey, parentPath, name, kind], origin) => {
      // The handler's own checks (project root containment, a plain new
      // name) stay; a remote caller's arguments are typed first.
      if (
        origin.kind === "remote" &&
        (typeof paneKey !== "string" ||
          typeof parentPath !== "string" ||
          typeof name !== "string" ||
          (kind !== "file" && kind !== "directory"))
      ) {
        return { ok: false, reason: "failed" };
      }
      return terminal.createEntry(
        paneKey as string,
        parentPath as string,
        name as string,
        kind as EntryKind,
      );
    },
    "terminal:renameEntry": ([paneKey, path, newName]) =>
      terminal.renameEntry(paneKey as string, path as string, newName as string),
    "terminal:trashEntry": ([paneKey, path]) =>
      terminal.trashEntry(paneKey as string, path as string),
    "terminal:input": ([tabId, data]) => {
      terminal.input(tabId as string, data as string);
    },
    "terminal:resize": ([tabId, cols, rows, mode], origin) => {
      if (typeof tabId !== "string") return;
      if (!isDimension(cols) || !isDimension(rows)) return;
      if (origin.kind === "remote") {
        // The phone's Fit toggle: "fit" takes a desktop-sized pane's size
        // outright; "restore" gives the desktop's back (or nothing, if the
        // desktop resized the pane meanwhile) and answers with the size the
        // pty has from the desktop's side, so the phone renders at that.
        if (mode === "restore") {
          const desktop = fitOverrides.restore(tabId);
          if (desktop !== undefined) return desktop;
          terminal.resize(tabId, cols, rows);
          return { cols, rows };
        }
        if (mode === "fit" && fitOverrides.fit(tabId, origin.deviceId, { cols, rows })) return;
        // The desktop already claimed this pane's size — see the comment
        // by `fitOverrides`'s declaration (bug 8).
        if (fitOverrides.isDesktopSized(tabId)) return;
      } else {
        fitOverrides.desktopResized(tabId, { cols, rows });
      }
      terminal.resize(tabId, cols, rows);
    },
    "terminal:settings": () => terminal.settings(),
    "terminal:workflows": ([project]) =>
      terminal.workflows(typeof project === "string" ? project : ""),
    "terminal:ai": ([kind, text]) =>
      terminal.terminalAi(kind as "generate" | "explain", text as string),
    "terminal:chips": ([paneKey, path]) =>
      // `path` is the renderer's live OSC 7 directory, passed through
      // untyped exactly like every other argument on this boundary —
      // chips() decides what to believe about it (see liveCwd).
      terminal.chips(paneKey as string, path as string | undefined),
    "bookmarks:list": ([project]) => bookmarks.list(typeof project === "string" ? project : ""),
    "bookmarks:add": ([project, bookmark]) =>
      bookmarks.add(typeof project === "string" ? project : "", bookmark as never),
    "bookmarks:remove": ([project, url]) =>
      bookmarks.remove(
        typeof project === "string" ? project : "",
        typeof url === "string" ? url : "",
      ),
    "bookmarks:setPinned": ([project, url, pinned]) =>
      bookmarks.setPinned(project as string, url as string, pinned as boolean),
    "bookmarks:rename": ([project, url, title]) =>
      bookmarks.rename(project as string, url as string, title as string),
    "bookmarks:reorder": ([project, urls]) =>
      bookmarks.reorder(project as string, urls as string[]),
    "settings:read": () => settings.read(),
    // A phone saves the whole draft, with one exception: `remote` (the
    // bridge and its tailnet switch) and `daemon` on disk never change from
    // a phone. settings.saveFromRemote validates the draft and writes it as
    // an update of the file as it is then, keeping those two sections from
    // that file, so a laptop-side change made between the phone's read and
    // this write is never undone. The desktop path is unchanged and never
    // calls settings.read() (see settings:read).
    "settings:save": async ([draft], origin) => {
      if (origin.kind !== "remote") return settings.save(draft);
      if (typeof draft !== "object" || draft === null || Array.isArray(draft)) {
        return invalidArgument(deps.language);
      }
      return settings.saveFromRemote(draft);
    },
    // A phone sends an agent id, never a command: the host runs only the
    // command the on-disk registry holds under that id.
    "settings:testAgent": async ([agent], origin) => {
      if (origin.kind !== "remote") return settings.testAgent(agent);
      if (typeof agent !== "string") return invalidArgument(deps.language);
      return (await settings.testAgentById(agent)) ?? invalidArgument(deps.language);
    },
    "settings:restart": () => settings.restart(),
    "projects:list": () => Object.keys(deps.projects),
    // Settings' address picker. Takes no arguments, so there is nothing to
    // coerce; the policy, not this body, is what keeps a phone out.
    "remote:bindChoices": () => bindChoices(deps.networkInterfaces()),
    "collab:status": async (_args, origin) => {
      const status = await deps.collab.status();
      // A phone is never shown the owner's device-flow code or URL.
      return origin.kind === "remote" && status.state === "signing-in"
        ? { state: "signing-in" }
        : status;
    },
    "collab:signIn": () => deps.collab.signIn(),
    "collab:cancelSignIn": () => deps.collab.cancelSignIn(),
    "collab:signOut": () => deps.collab.signOut(),
    "collab:createInvite": async ([opts]) => {
      const ttlDays = (opts as { ttlDays?: unknown } | null | undefined)?.ttlDays;
      if (ttlDays !== undefined && (typeof ttlDays !== "number" || !Number.isFinite(ttlDays))) {
        throw new Error("ttlDays must be a number");
      }
      return deps.collab.createInvite(ttlDays === undefined ? {} : { ttlDays });
    },
    "collab:previewInvite": async ([input]) =>
      deps.collab.previewInvite({ uri: collabString(input, "uri") }),
    "collab:acceptInvite": async ([input]) =>
      deps.collab.acceptInvite({ uri: collabString(input, "uri") }),
    "collab:contacts": () => deps.collab.contacts(),
    "collab:setRole": async ([input]) => {
      const role = (input as { role?: unknown } | null | undefined)?.role;
      if (role !== null && !ROLES.includes(role as Role)) throw new Error("Invalid role");
      return deps.collab.setRole({
        login: collabString(input, "login"),
        projectId: collabString(input, "projectId"),
        role: role as Role | null,
      });
    },
    "collab:projects": () => deps.collabProjects(),
    "collab:removeContact": async ([input]) =>
      deps.collab.removeContact({ login: collabString(input, "login") }),
    "collab:block": async ([input]) => deps.collab.block({ login: collabString(input, "login") }),
    "collab:unblock": async ([input]) =>
      deps.collab.unblock({ login: collabString(input, "login") }),
    "collab:requests": () => deps.collab.requests(),
    "collab:approve": async ([input]) =>
      deps.collab.approve({ login: collabString(input, "login") }),
    "collab:decline": async ([input]) =>
      deps.collab.decline({ login: collabString(input, "login") }),
    "collab:presence": () => deps.collab.presence(),
    // Beta 2: Settings → Collaboration. The module validates its own input; the access key is
    // handed to the Cloudflare service and dropped.
    "collab:network": () => deps.collabNetwork.info(),
    "collab:setNetwork": ([input]) => deps.collabNetwork.setNetwork(input),
    "collab:cloudflareSetup": ([input]) => deps.collabNetwork.cloudflareSetup(input),
    "collab:cloudflareChoose": async ([input]) => deps.collabNetwork.cloudflareChooseAccount(input),
    "collab:cloudflareRetest": () => deps.collabNetwork.cloudflareRetest(),
    "collab:cloudflareRemove": ([input]) => deps.collabNetwork.cloudflareRemove(input),
    "collab:testRelay": ([input]) => deps.collabNetwork.testRelay(input),
    "collab:setClientId": ([input]) => deps.collabNetwork.setGithubClientId(input),
    "collab:setGuard": ([input]) => deps.collabNetwork.setAllowGuard(input),
    "collab:discovery": () => deps.discovery.status(),
    "collab:setDiscoverable": async ([input]) => {
      const on = (input as { on?: unknown } | null | undefined)?.on;
      if (typeof on !== "boolean") throw new Error("on must be a boolean");
      return deps.discovery.setDiscoverable(on);
    },
    "collab:discoveryAllow": () => deps.discovery.allow(),
    "collab:discoveryCancel": () => deps.discovery.cancelAllow(),
    "collab:discoveryUpdate": () => deps.discovery.reconcile(true),
    "collab:githubPeople": async ([input]) => {
      const refresh = (input as { refresh?: unknown } | null | undefined)?.refresh;
      if (refresh !== undefined && typeof refresh !== "boolean") {
        throw new Error("refresh must be a boolean");
      }
      return deps.discovery.people(refresh ? { refresh: true } : {});
    },
    "collab:githubConnect": async ([input]) => {
      const login = collabString(input, "login");
      if (!GITHUB_LOGIN_PATTERN.test(login)) throw new Error("Invalid login");
      return deps.discovery.connect(login);
    },
    "rooms:list": () => {
      deps.rooms.refreshIndex();
      return deps.rooms.list();
    },
    "rooms:join": async ([input]) =>
      deps.rooms.join({
        projectKey: collabString(input, "projectKey"),
        host: collabString(input, "host"),
      }),
    "rooms:leave": async ([input]) =>
      deps.rooms.leave({
        projectKey: collabString(input, "projectKey"),
        host: collabString(input, "host"),
      }),
    "rooms:messages": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const since = o["since"];
      if (since !== undefined && (typeof since !== "number" || !Number.isSafeInteger(since))) {
        throw new Error("since must be an integer");
      }
      // A fix room reads through the fix join, never through a project room.
      const fix = roomsFix(input);
      if (fix !== undefined) {
        return fixRoomOf(deps).messages({ team: fix, ...(since === undefined ? {} : { since }) });
      }
      const host = o["host"];
      if (host !== undefined && (typeof host !== "string" || host === "")) {
        throw new Error("host must be a string");
      }
      return deps.rooms.messages({
        projectKey: collabString(input, "projectKey"),
        roomId: collabString(input, "roomId"),
        ...(host === undefined ? {} : { host }),
        ...(since === undefined ? {} : { since }),
      });
    },
    "coedit:status": () => deps.coedit.status(),
    "coedit:start": async ([input]) =>
      deps.coedit.start({ project: collabString(input, "project"), files: coeditFiles(input) }),
    "coedit:invite": async ([input]) =>
      deps.coedit.invite({ sid: collabString(input, "sid"), login: collabString(input, "login") }),
    "coedit:kick": async ([input]) =>
      deps.coedit.kick({ sid: collabString(input, "sid"), login: collabString(input, "login") }),
    "coedit:end": async ([input]) => deps.coedit.end({ sid: collabString(input, "sid") }),
    "coedit:join": async ([input]) => deps.coedit.join({ sid: collabString(input, "sid") }),
    "coedit:leave": async ([input]) => deps.coedit.leave({ sid: collabString(input, "sid") }),
    // The coedit module opens only a file the session shares, under its own project root.
    "coedit:open": async ([input]) => {
      const file = collabString(input, "file");
      if (file.length > COEDIT_MAX_PATH_CHARS) throw new Error("file is too long");
      return deps.coedit.open({ sid: collabString(input, "sid"), file });
    },
    // B3. The work service validates every field itself; the one rule that depends on who is
    // calling is here: editing a diff before applying it is desktop-only.
    "work:cards": () => deps.work.snapshot(),
    "work:approve": async ([input], origin) => {
      const edited = (input as Record<string, unknown> | null | undefined)?.["editedDiff"];
      if (origin.kind === "remote" && edited !== undefined) {
        throw new Error("editing a diff is desktop-only");
      }
      return deps.work.approve(input, { remote: origin.kind === "remote" });
    },
    "work:reject": ([input]) => deps.work.reject(input),
    "work:sendReply": ([input]) => deps.work.sendReply(input),
    "work:refreshReply": ([input]) => deps.work.refreshReply(input),
    "work:sendMessage": ([input]) => deps.work.sendMessage(input),
    "work:request": ([input]) => deps.work.request(input),
    "work:proposeEdit": ([input]) => deps.work.proposeEdit(input),
    "work:shareStart": ([input]) => deps.work.shareStart(input),
    "work:shareStop": ([input]) => deps.work.shareStop(input),
    "work:viewing": ([input]) => deps.work.viewing(input),
    "work:body": ([input]) => deps.work.body(input),
    "call:start": async ([input], origin) => {
      const req = parseStartRequest(input);
      if (!req) throw new Error("Invalid call");
      // v1: a phone calls one person; group calls start on the desktop.
      if (origin.kind === "remote" && req.logins.length > 1) {
        throw new Error("Group calls start on the desktop");
      }
      return deps.calls.start(callOrigin(origin), req);
    },
    "call:accept": async ([input], origin) => deps.calls.accept(callOrigin(origin), callId(input)),
    "call:decline": async ([input], origin) =>
      deps.calls.decline(callOrigin(origin), callId(input)),
    "call:hangup": async ([input], origin) => deps.calls.hangup(callOrigin(origin), callId(input)),
    "call:signal": async ([input], origin) => {
      const sess = (input as Record<string, unknown> | null | undefined)?.["sess"];
      const payload = parseDeviceSignal((input as Record<string, unknown> | null)?.["payload"]);
      if (!isCallId(sess) || !payload) throw new Error("Invalid signal");
      return deps.calls.signal(callOrigin(origin), callId(input), sess, payload);
    },
    "call:state": async ([input], origin) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const media = parseMediaState({ mic: o["mic"], cam: o["cam"], screen: o["screen"] });
      // Optional `repair`: the members whose pair this device missed (see CollabCalls.state).
      const repair = o["repair"] === undefined ? undefined : parseRepairList(o["repair"]);
      const keys = Object.keys(o).length - (o["repair"] === undefined ? 0 : 1);
      if (!media || keys !== 4 || (o["repair"] !== undefined && !repair)) {
        throw new Error("Invalid state");
      }
      return deps.calls.state(callOrigin(origin), callId(input), media, repair);
    },
    // Beta 2: moving a live call between my own devices (core/collab/call-handoff.ts).
    "call:handoff": async ([input], origin) =>
      deps.calls.handoff(callOrigin(origin), callId(input)),
    "call:handoffDone": async ([input], origin) => {
      const ok = (input as Record<string, unknown> | null | undefined)?.["ok"];
      if (typeof ok !== "boolean") throw new Error("ok must be a boolean");
      return deps.calls.handoffDone(callOrigin(origin), callId(input), ok);
    },
    "call:moveRequest": async ([input], origin) =>
      deps.calls.moveRequest(callOrigin(origin), callId(input)),
    "call:status": () => deps.calls.status(),
    "call:translate": async ([input]) =>
      deps.captionTranslate !== undefined
        ? deps.captionTranslate(input)
        : { ok: false, reason: "unavailable" },
    "call:setDnd": async ([input]) => {
      const on = (input as Record<string, unknown> | null | undefined)?.["on"];
      if (typeof on !== "boolean") throw new Error("on must be a boolean");
      const out = deps.calls.setDnd(on);
      // The DND switch is a shortcut for the Do not disturb status: contacts see the change.
      deps.status?.refresh();
      return out;
    },
    "status:get": () => needStatus(deps).get(),
    "status:set": ([input]) => {
      const s = needStatus(deps);
      if ((input as Record<string, unknown> | null | undefined)?.["reset"] === true) {
        return s.reset();
      }
      return s.set(input);
    },
    "status:activity": ([input]) => {
      needStatus(deps).activity(input);
    },
    "chat:list": () => deps.peopleChat.list(),
    "chat:messages": async ([input]) => {
      const limit = (input as Record<string, unknown> | null | undefined)?.["limit"];
      if (
        limit !== undefined &&
        (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
      ) {
        throw new Error("limit must be a positive integer");
      }
      const thread = optionalString(input, "thread");
      return deps.peopleChat.messages({
        conv: collabString(input, "conv"),
        ...(limit === undefined ? {} : { limit }),
        ...(thread === undefined ? {} : { thread }),
      });
    },
    "chat:threads": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const limit = o["limit"];
      if (
        limit !== undefined &&
        (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
      ) {
        throw new Error("limit must be a positive integer");
      }
      const conv = optionalString(input, "conv");
      return deps.peopleChat.threads({
        ...(conv === undefined ? {} : { conv }),
        ...(limit === undefined ? {} : { limit }),
      });
    },
    "chat:send": async ([input]) => {
      const conv = optionalString(input, "conv");
      const to = optionalString(input, "to");
      if ((conv === undefined) === (to === undefined)) throw new Error("conv or to is required");
      const text = (input as Record<string, unknown>)["text"];
      if (typeof text !== "string") throw new Error("text must be a string");
      const thread = optionalString(input, "thread");
      return deps.peopleChat.send({
        ...(conv === undefined ? {} : { conv }),
        ...(to === undefined ? {} : { to }),
        text,
        ...(thread === undefined ? {} : { thread }),
      });
    },
    // Beta 6: a chat message that mentions @x-agent is also a Request to x (their agent), on
    // one of the projects x granted. The message goes out as typed; the request carries its
    // text without the mention, and the message id so the reviewed reply lands in this chat.
    // x must be in the conversation; in a group only x's agent is asked. Text only (no diff).
    "chat:sendToAgent": async ([input]) => {
      const conv = optionalString(input, "conv");
      const to = optionalString(input, "to");
      if ((conv === undefined) === (to === undefined)) throw new Error("conv or to is required");
      const o = input as Record<string, unknown>;
      const text = o["text"];
      const agent = o["agent"];
      const project = o["project"];
      if (typeof text !== "string") throw new Error("text must be a string");
      if (typeof agent !== "string" || !/^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/i.test(agent)) {
        throw new Error("agent must be a login");
      }
      if (typeof project !== "string") throw new Error("project must be a string");
      const login = agent.toLowerCase();
      const member =
        to !== undefined
          ? to.toLowerCase() === login
          : (deps.peopleChat.list().find((c) => c.id === conv)?.members ?? []).some(
              (m) => m.toLowerCase() === login,
            );
      if (!member) return { ok: false as const, reason: "not-in-chat" };
      const mention = new RegExp(`@${login}-agent(?![A-Za-z0-9-])`, "gi");
      const ask = text
        .replace(mention, " ")
        .replace(/[ \t]+/g, " ")
        .trim();
      if (ask === "") return { ok: false as const, reason: "empty" };
      const sent = await deps.peopleChat.send({
        ...(conv === undefined ? {} : { conv }),
        ...(to === undefined ? {} : { to }),
        text,
      });
      const request = await deps.work.request({
        login,
        project,
        text: ask,
        chat: { conv: sent.conv, msg: sent.id },
      });
      return { ok: true as const, conv: sent.conv, id: sent.id, request };
    },
    // Beta 2 (Slack-style chat): ops on existing messages; the service checks ids, authorship
    // and content, these only the shapes.
    "chat:react": async ([input]) =>
      deps.peopleChat.react({
        conv: collabString(input, "conv"),
        id: collabString(input, "id"),
        emoji: cappedString(input, "emoji", 64),
        on: boolField(input, "on"),
      }),
    "chat:edit": async ([input]) =>
      deps.peopleChat.edit({
        conv: collabString(input, "conv"),
        id: collabString(input, "id"),
        text: cappedString(input, "text", 64 * 1024),
      }),
    "chat:delete": async ([input]) =>
      deps.peopleChat.remove({ conv: collabString(input, "conv"), id: collabString(input, "id") }),
    "chat:pin": async ([input]) =>
      deps.peopleChat.pin({
        conv: collabString(input, "conv"),
        id: collabString(input, "id"),
        on: boolField(input, "on"),
      }),
    "chat:typing": async ([input]) => {
      const thread = optionalString(input, "thread");
      return deps.peopleChat.typing({
        conv: collabString(input, "conv"),
        ...(thread === undefined ? {} : { thread }),
      });
    },
    "chat:markUnread": async ([input]) =>
      deps.peopleChat.markUnread({
        conv: collabString(input, "conv"),
        id: collabString(input, "id"),
      }),
    "chat:schedule": async ([input]) => {
      const conv = optionalString(input, "conv");
      const to = optionalString(input, "to");
      if ((conv === undefined) === (to === undefined)) throw new Error("conv or to is required");
      const o = (input ?? {}) as Record<string, unknown>;
      const sendAt = o["sendAt"];
      if (sendAt !== undefined && (typeof sendAt !== "number" || !Number.isSafeInteger(sendAt))) {
        throw new Error("sendAt must be a time");
      }
      const whenOnline = o["whenOnline"];
      if (whenOnline !== undefined && whenOnline !== true)
        throw new Error("whenOnline must be true");
      const thread = optionalString(input, "thread");
      return deps.peopleChat.schedule({
        ...(conv === undefined ? {} : { conv }),
        ...(to === undefined ? {} : { to }),
        text: cappedString(input, "text", 64 * 1024),
        ...(thread === undefined ? {} : { thread }),
        ...(sendAt === undefined ? {} : { sendAt }),
        ...(whenOnline === true ? { whenOnline } : {}),
      });
    },
    "chat:scheduled": async ([input]) =>
      deps.peopleChat.scheduledList({ conv: collabString(input, "conv") }),
    "chat:cancelScheduled": async ([input]) =>
      deps.peopleChat.cancelScheduled({ sid: collabString(input, "sid") }),
    "chat:gifStatus": async () => ({ configured: deps.chatGifs?.configured() ?? false }),
    "chat:prefs": async () => currentChatPrefs(deps),
    "chat:setPrefs": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const next: {
        previews?: boolean;
        sounds?: boolean;
        images?: boolean;
        volume?: number;
        timeFormat?: "auto" | "12h" | "24h";
      } = {};
      for (const k of ["previews", "sounds", "images"] as const) {
        if (o[k] === undefined) continue;
        if (typeof o[k] !== "boolean") throw new Error(`${k} must be true or false`);
        next[k] = o[k];
      }
      if (o["volume"] !== undefined) {
        const v = o["volume"];
        if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 100) {
          throw new Error("volume must be a whole number from 0 to 100");
        }
        next.volume = v;
      }
      if (o["timeFormat"] !== undefined) {
        const f = o["timeFormat"];
        if (f !== "auto" && f !== "12h" && f !== "24h") {
          throw new Error("timeFormat must be auto, 12h or 24h");
        }
        next.timeFormat = f;
      }
      const ok = (await deps.chatPrefs?.set(next).catch(() => false)) ?? false;
      return { ok, ...currentChatPrefs(deps) };
    },
    "collab:photo": async ([input]) => {
      const login = cappedString(input, "login", 39);
      const have = (input as Record<string, unknown> | null)?.["have"];
      if (have !== undefined && (typeof have !== "string" || have.length > 32)) {
        throw new Error("have must be a short string");
      }
      // The phone re-asking after a failure: skips the backoff (at most once a minute a photo).
      const force = (input as Record<string, unknown> | null)?.["force"] === true;
      return (await deps.photos?.get(login, have, force)) ?? null;
    },
    "inbox:dismissedCalls": async () => deps.inboxDismissed?.list() ?? [],
    "inbox:dismissCall": async ([input]) => {
      const key = cappedString(input, "key", 100);
      if (!/^[a-z0-9-]{1,39}:[A-Za-z0-9_-]{1,64}$/.test(key))
        throw new Error("key must be a call key");
      // Dismissing a missed call also reads its Activity line, so the badges clear.
      deps.activity?.readCalls({ login: key.slice(0, key.indexOf(":")) });
      return deps.inboxDismissed?.add(key) ?? [];
    },
    "chat:offlineCall": async ([input]) => {
      const kind = (input as Record<string, unknown> | null | undefined)?.["kind"];
      if (kind !== "audio" && kind !== "video") throw new Error("kind must be audio or video");
      return deps.peopleChat.offlineCall({ to: collabString(input, "to"), kind });
    },
    "collab:notifyOnline": async ([input]) => ({
      on: deps.notifyOnline?.(collabString(input, "login"), boolField(input, "on")) ?? false,
    }),
    "chat:gifSearch": async ([input]) => {
      if (!deps.chatGifs) return { ok: false, reason: "failed" };
      const o = (input ?? {}) as Record<string, unknown>;
      const offset = o["offset"];
      return deps.chatGifs.search({
        query: cappedString(input, "query", 200),
        ...(typeof offset === "number" ? { offset } : {}),
      });
    },
    "chat:gifMedia": async ([input]) =>
      deps.chatGifs?.media(cappedString(input, "url", 600)) ?? undefined,
    "collab:setGiphyKey": async ([input]) => {
      const key = (input as Record<string, unknown> | null | undefined)?.["key"];
      if (key !== null && (typeof key !== "string" || key.length > 200)) {
        throw new Error("key must be a string or null");
      }
      const trimmed = typeof key === "string" ? key.trim() : null;
      const ok =
        (await deps.chatGifs?.setKey(trimmed === "" ? null : trimmed).catch(() => false)) ?? false;
      return { ok, configured: deps.chatGifs?.configured() ?? false };
    },
    "chat:markRead": async ([input]) => {
      const scope = (input as Record<string, unknown> | undefined)?.["scope"];
      if (scope !== undefined && scope !== "main") throw new Error("scope must be main");
      // The chat service reads the conversation's Activity lines with its read mark.
      return deps.peopleChat.markRead({
        conv: collabString(input, "conv"),
        ...(scope === "main" ? { scope: "main" as const } : {}),
      });
    },
    "chat:markThreadsRead": async ([input]) => {
      const conv = (input as Record<string, unknown> | undefined)?.["conv"];
      return deps.peopleChat.markThreadsRead(
        conv === undefined ? {} : { conv: collabString(input, "conv") },
      );
    },
    "collab:activity": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const filter = o["filter"];
      if (
        filter !== undefined &&
        !(["all", "unread", "mention", "thread", "pr", "task", "call"] as unknown[]).includes(
          filter,
        )
      ) {
        throw new Error("filter must be all, unread, mention, thread, pr, task or call");
      }
      const limit = o["limit"];
      if (
        limit !== undefined &&
        (typeof limit !== "number" || !Number.isSafeInteger(limit) || limit < 1)
      ) {
        throw new Error("limit must be a positive integer");
      }
      const before = optionalString(input, "before");
      return (
        deps.activity?.list({
          ...(filter === undefined ? {} : { filter: filter as ActivityFilter }),
          ...(limit === undefined ? {} : { limit }),
          ...(before === undefined ? {} : { before }),
        }) ?? { entries: [], unread: 0, extra: 0 }
      );
    },
    "collab:activityRead": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      if (o["all"] === true) deps.activity?.markRead({ all: true });
      else if (o["id"] !== undefined) deps.activity?.markRead({ id: collabString(input, "id") });
      else {
        // A thread (or a conversation's main chat, `thread` ""): opening it reads its lines even
        // when it has no unread message (a PR turn found by polling).
        const thread = o["thread"];
        if (thread !== undefined && typeof thread !== "string") throw new Error("bad thread");
        deps.activity?.readConversation({
          conv: collabString(input, "conv"),
          ...(thread === undefined ? {} : { thread }),
        });
      }
      return { unread: deps.activity?.unread() ?? 0 };
    },
    "chat:prThreads": async ([input]) => {
      const filter = (input as Record<string, unknown> | undefined)?.["filter"];
      if (
        filter !== undefined &&
        filter !== "all" &&
        filter !== "me" &&
        filter !== "them" &&
        filter !== "done"
      ) {
        throw new Error("filter must be all, me, them or done");
      }
      return deps.peopleChat.prThreads(filter === undefined ? {} : { filter });
    },
    "chat:taskThreads": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const filter = o["filter"];
      if (filter !== undefined && filter !== "me" && filter !== "them" && filter !== "done") {
        throw new Error("filter must be me, them or done");
      }
      const limit = o["limit"];
      if (
        limit !== undefined &&
        (typeof limit !== "number" || !Number.isInteger(limit) || limit < 1)
      ) {
        throw new Error("limit must be a positive whole number");
      }
      const views = deps.peopleTasks?.list(filter) ?? [];
      return views.slice(0, Math.min(limit ?? 100, 500));
    },
    "chat:prTrack": async ([input]) => {
      const on = (input as Record<string, unknown> | undefined)?.["on"];
      if (typeof on !== "boolean") throw new Error("on must be true or false");
      const prs = deps.peoplePrs;
      if (prs === undefined) throw new Error("PR review threads are not available");
      return prs.track({
        conv: collabString(input, "conv"),
        root: collabString(input, "root"),
        on,
      });
    },
    "chat:prSetState": async ([input], origin) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const state = o["state"];
      if (typeof state !== "string" || !(PR_MANUAL_STATES as readonly string[]).includes(state)) {
        throw new Error("state must be one of the PR states");
      }
      const onGithub = o["onGithub"];
      if (onGithub !== undefined && typeof onGithub !== "boolean") {
        throw new Error("onGithub must be true or false");
      }
      const prs = deps.peoplePrs;
      if (prs === undefined) throw new Error("PR review threads are not available");
      return prs.setState({
        conv: collabString(input, "conv"),
        root: collabString(input, "root"),
        state: state as PrManualState,
        // `gh` is the laptop's own sign-in: a phone only posts markers.
        ...(onGithub === true && origin.kind !== "remote" ? { onGithub } : {}),
      });
    },
    "chat:markThreadRead": async ([input]) =>
      deps.peopleChat.markThreadRead({
        conv: collabString(input, "conv"),
        root: collabString(input, "root"),
      }),
    "chat:createGroup": async ([input]) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const members = o["members"];
      if (
        !Array.isArray(members) ||
        members.length > 4 ||
        !members.every((m) => typeof m === "string" && m !== "")
      ) {
        throw new Error("members must be a list of logins");
      }
      const title = o["title"];
      if (title !== undefined && typeof title !== "string")
        throw new Error("title must be a string");
      return deps.peopleChat.createGroup({
        members: members as string[],
        ...(title === undefined ? {} : { title }),
      });
    },
    "files:offer": async ([input]) => {
      const thread = optionalString(input, "thread");
      return deps.peopleFiles.offer({
        conv: collabString(input, "conv"),
        path: collabString(input, "path"),
        ...(thread === undefined ? {} : { thread }),
      });
    },
    "files:offerClip": async ([input]) => {
      const kind = (input as Record<string, unknown> | null | undefined)?.["kind"];
      if (kind !== "voice" && kind !== "video") throw new Error("kind must be voice or video");
      const thread = optionalString(input, "thread");
      return deps.peopleFiles.offerClip({
        conv: collabString(input, "conv"),
        kind,
        data: cappedString(input, "data", 16 * 1024 * 1024),
        ...(thread === undefined ? {} : { thread }),
      });
    },
    // A file pasted into, or dropped on, the desktop composer: its bytes as base64 (never a
    // path), held to the same 25 MiB as a picked file before they are decoded.
    // One request is one control frame (16 MiB with jarvisd on), so a call carries at most
    // OFFER_DATA_CHUNK_BASE64 of base64; a bigger file arrives as `part` chunks in order (the
    // caller's `id`, its `index`, and `last`) and is offered when the last one lands.
    "files:offerData": async ([input]) => {
      const conv = collabString(input, "conv");
      const name = cappedString(input, "name", 255);
      const thread = optionalString(input, "thread");
      const data = cappedString(input, "data", OFFER_DATA_CHUNK_BASE64);
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4 !== 0) {
        throw new Error("data must be base64");
      }
      let bytes = Buffer.from(data, "base64");
      const part = (input as Record<string, unknown>)["part"];
      if (part !== undefined) {
        const p = (part ?? {}) as Record<string, unknown>;
        const id =
          typeof p["id"] === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p["id"]) ? p["id"] : "";
        const index = p["index"];
        if (id === "" || typeof index !== "number" || !Number.isSafeInteger(index) || index < 0) {
          throw new Error("part must have an id and an index");
        }
        const now = Date.now();
        for (const [k, v] of offerParts) if (now - v.at > 120_000) offerParts.delete(k);
        const key = `${conv}\n${id}`;
        const held = offerParts.get(key) ?? { chunks: [], size: 0, at: now };
        if (index !== held.chunks.length || offerParts.size > 8) {
          offerParts.delete(key);
          throw new Error("chunks must arrive in order");
        }
        if (held.size + bytes.byteLength > FILE_MAX_BYTES) {
          offerParts.delete(key);
          throw new Error("Files are limited to 25 MiB");
        }
        held.chunks.push(bytes);
        held.size += bytes.byteLength;
        held.at = now;
        if (p["last"] !== true) {
          offerParts.set(key, held);
          return { xfers: [] as string[] };
        }
        offerParts.delete(key);
        bytes = Buffer.concat(held.chunks);
      }
      if (bytes.byteLength < 1 || bytes.byteLength > FILE_MAX_BYTES) {
        throw new Error("Files are limited to 25 MiB");
      }
      return deps.peopleFiles.offerBytes({
        conv,
        name,
        bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
        ...(thread === undefined ? {} : { thread }),
      });
    },
    "files:media": async ([input], origin) => {
      const o = (input ?? {}) as Record<string, unknown>;
      const num = (k: string): number | undefined =>
        typeof o[k] === "number" && Number.isSafeInteger(o[k]) && (o[k] as number) >= 0
          ? (o[k] as number)
          : undefined;
      const offset = num("offset");
      const length = num("length");
      return deps.peopleFiles.media({
        xfer: collabString(input, "xfer"),
        ...(offset === undefined ? {} : { offset }),
        // A phone's reply is one bridge frame (1 MiB): it always reads a range.
        ...(length === undefined && origin.kind !== "remote"
          ? {}
          : { length: length ?? 512 * 1024 }),
      });
    },
    // A phone's photo, file or voice note, staged on this laptop with remote:uploadFile, sent
    // into a conversation. The staged id must be this very device's (the owner is the
    // authenticated origin's deviceId, never a value from args); a desktop origin is refused
    // because it has files:offer. The staged copy is released once it is sent.
    "files:offerUpload": async ([input], origin) => {
      if (origin.kind !== "remote") throw new Error("files:offerUpload is for a paired phone");
      const o = (input ?? {}) as Record<string, unknown>;
      const uploadId = o["uploadId"];
      if (typeof uploadId !== "string" || !isFileId(uploadId))
        throw new Error("uploadId is invalid");
      if (o["voice"] !== undefined && typeof o["voice"] !== "boolean") {
        throw new Error("voice must be true or false");
      }
      const thread = optionalString(input, "thread");
      const staged = await deps.uploads.resolve(origin.deviceId, uploadId);
      if (staged === undefined) throw new Error("That upload is gone");
      try {
        return await deps.peopleFiles.offerBytes({
          conv: collabString(input, "conv"),
          name: staged.name,
          bytes: staged.bytes,
          ...(o["voice"] === true ? { voice: true } : {}),
          ...(thread === undefined ? {} : { thread }),
        });
      } finally {
        await deps.uploads.release(origin.deviceId, uploadId).catch(() => undefined);
      }
    },
    "files:accept": async ([input]) =>
      deps.peopleFiles.accept({ xfer: collabString(input, "xfer") }),
    "files:decline": async ([input]) =>
      deps.peopleFiles.decline({ xfer: collabString(input, "xfer") }),
    "files:list": async ([input]) => {
      const conv = optionalString(input, "conv");
      return deps.peopleFiles.list(conv === undefined ? {} : { conv });
    },
    "rooms:create": async ([input]) =>
      deps.rooms.create({
        projectKey: collabString(input, "projectKey"),
        title: collabString(input, "title"),
      }),
    "rooms:post": async ([input]) => {
      const fix = roomsFix(input);
      if (fix !== undefined) {
        return fixRoomOf(deps).post({
          team: fix,
          text: checkPostText((input as Record<string, unknown> | undefined)?.["text"]),
        });
      }
      const host = roomsHost(input);
      return deps.rooms.post({
        projectKey: collabString(input, "projectKey"),
        roomId: roomsRoomId(input),
        text: checkPostText((input as Record<string, unknown> | undefined)?.["text"]),
        ...(host === undefined ? {} : { host }),
      });
    },
    "rooms:tasks": async ([input]) => {
      const fix = roomsFix(input);
      if (fix !== undefined) return fixRoomOf(deps).tasks({ team: fix });
      const host = roomsHost(input);
      return deps.rooms.tasks({
        projectKey: collabString(input, "projectKey"),
        roomId: roomsRoomId(input),
        ...(host === undefined ? {} : { host }),
      });
    },
    // PR fix rooms. Eight are the laptop's own (refused for a phone here as well as by the
    // policy); pending and decidePush are the two a paired phone may use.
    "fixroom:openOptions": async ([input], origin) =>
      fixRoomFor(deps, origin).openOptions({
        conv: collabString(input, "conv"),
        root: collabString(input, "root"),
      }),
    "fixroom:open": async ([input], origin) =>
      fixRoomFor(deps, origin).open({
        conv: collabString(input, "conv"),
        root: collabString(input, "root"),
        members: fixMembers(input),
      }),
    "fixroom:setMembers": async ([input], origin) =>
      fixRoomFor(deps, origin).setMembers({ team: fixTeam(input), members: fixMembers(input) }),
    "fixroom:join": async ([input], origin) =>
      fixRoomFor(deps, origin).join({ team: fixTeam(input) }),
    "fixroom:decline": async ([input], origin) => {
      fixRoomFor(deps, origin).decline({ team: fixTeam(input) });
    },
    "fixroom:connectOptions": async ([input], origin) =>
      fixRoomFor(deps, origin).connectOptions(fixTeam(input)),
    "fixroom:connect": async ([input], origin) =>
      fixRoomFor(deps, origin).connect(fixTeam(input), fixTarget(input)),
    "fixroom:disconnect": async ([input], origin) =>
      fixRoomFor(deps, origin).disconnect(collabString(input, "sessionId")),
    "fixroom:pending": async () => fixRoomOf(deps).pending(),
    "fixroom:decidePush": async ([input]) => {
      const id = collabString(input, "id");
      if (!FIX_REQUEST_ID.test(id)) throw new Error("Invalid request");
      const push = (input as Record<string, unknown>)["push"];
      if (typeof push !== "boolean") throw new Error("push must be true or false");
      return fixRoomOf(deps).decidePush({ id, push });
    },
    "remote:status": () => deps.remote.status(),
    "remote:pair": async () => {
      const result = await deps.remote.openPairing();
      if (result === "opened") return { ok: true, value: undefined };
      if (result === "disabled") {
        return {
          ok: false,
          text: MESSAGES.remotePairingDisabled(deps.language),
          language: deps.language,
        };
      }
      const { problem } = deps.remote.status();
      return {
        ok: false,
        text:
          problem === undefined
            ? MESSAGES.remotePairingUnavailable(deps.language)
            : MESSAGES.remoteProblem(problem, deps.language),
        language: deps.language,
      };
    },
    "remote:cancelPair": () => deps.remote.cancelPairing(),
    // Ignored unless both arguments are already the shape the confirmation
    // dialog can only ever produce — a phone cannot reach this channel at
    // all (desktop-only), but the coercion stays exactly as strict as every
    // other boundary here. The result says whether the decision reached a
    // live request: the jarvisd CLI reports "approved" only then (a y/N
    // answered after the request expired lands on nothing).
    "remote:decidePair": ([requestId, approve]) => {
      if (typeof requestId !== "string" || typeof approve !== "boolean") return false;
      return deps.remote.decidePairing(requestId, approve);
    },
    "remote:revoke": async ([deviceId]) => {
      if (typeof deviceId !== "string") return invalidArgument(deps.language);
      const ok = await deps.remote.revoke(deviceId);
      if (!ok) {
        return {
          ok: false,
          text: MESSAGES.remoteRevokeFailed(deps.language),
          language: deps.language,
        };
      }
      return { ok: true, value: undefined };
    },
    // Phase 0, owner login: desktop-only (remote-policy.ts), and each
    // mutating one refuses a remote origin again here, belt and braces —
    // the owner account is never changed from a paired device.
    "remote:ownerStatus": () => deps.remote.ownerStatus(),
    "remote:setOwnerPassword": ([current, next], origin) => {
      const refused: SetOwnerPasswordResult = { ok: false, code: "unavailable" };
      if (origin.kind === "remote") return refused;
      // `undefined` may arrive as `null` across IPC; either means "none".
      const currentValue = current === null || current === undefined ? undefined : current;
      if (
        (currentValue !== undefined && typeof currentValue !== "string") ||
        typeof next !== "string"
      ) {
        return refused;
      }
      return deps.remote.setOwnerPassword(currentValue, next);
    },
    "remote:deletePasskey": async ([credentialId], origin) => {
      if (origin.kind === "remote" || typeof credentialId !== "string") {
        return invalidArgument(deps.language);
      }
      const ok = await deps.remote.deletePasskey(credentialId);
      if (!ok) {
        return {
          ok: false,
          text: MESSAGES.remoteOwnerPasskeyDeleteFailed(deps.language),
          language: deps.language,
        };
      }
      return { ok: true, value: undefined };
    },
    "remote:signOutEverywhere": async (_args, origin) => {
      if (origin.kind === "remote") return;
      await deps.remote.signOutEverywhere();
    },
    // Phase 1: desktop-only (remote-policy.ts), refused here again. Any
    // argument is ignored: the URL comes only from the bridge's status, and
    // remoteWebUrl only ever builds an https URL from the web origin.
    "remote:openWebClient": async (_args, origin) => {
      if (origin.kind === "remote") return false;
      const url = remoteWebUrl(deps.remote.status());
      if (url === undefined || !url.startsWith("https://")) return false;
      await deps.openExternal(url);
      return true;
    },
    // M10 Task 4: a phone's own Expo push registration. Remote only
    // (remote-policy.ts) — a desktop origin is refused outright, belt and
    // braces, and never touches the store either way.
    "remote:registerPush": ([registration], origin) => {
      if (origin.kind !== "remote") {
        return {
          registered: false as const,
          text: MESSAGES.invalidArgument(deps.language),
          language: deps.language,
        };
      }
      const parsed = parsePushRegistration(registration);
      if (parsed === undefined) {
        return {
          registered: false as const,
          text: MESSAGES.pushRegisterInvalid(deps.language),
          language: deps.language,
        };
      }
      // The authenticated origin's own deviceId — never anything the
      // registration object itself carries (a `deviceId` key on it, if a
      // phone sent one, is dropped by parsePushRegistration already).
      return deps.remote.registerPush(origin.deviceId, parsed);
    },
    "remote:unregisterPush": (_args, origin) => {
      if (origin.kind !== "remote") return undefined;
      return deps.remote.unregisterPush(origin.deviceId);
    },
    // phone-push: a phone asks how to push. Remote only; the answer is the client options of
    // the laptop's Firebase project (or none) — the service account never leaves the laptop.
    "remote:pushFirebase": (_args, origin) => {
      if (origin.kind !== "remote") return { kind: "none" as const };
      return deps.remote.pushFirebaseOffer();
    },
    // The phone's own Firebase token and push key. Same rules as registerPush: the
    // authenticated origin's deviceId alone, and every field checked against the wire
    // patterns first (a bad value would make the devices file unparseable on the next load).
    "remote:registerFcm": ([registration], origin) => {
      if (origin.kind !== "remote") {
        return {
          registered: false as const,
          text: MESSAGES.invalidArgument(deps.language),
          language: deps.language,
        };
      }
      const parsed = parseFcmRegistration(registration);
      if (parsed === undefined) {
        return {
          registered: false as const,
          text: MESSAGES.pushRegisterInvalid(deps.language),
          language: deps.language,
        };
      }
      return deps.remote.registerFcm(origin.deviceId, parsed);
    },
    // Desktop-only (remote-policy.ts), refused again here: they read or change the
    // service-account key's home, which no phone may touch.
    "remote:firebaseInfo": (_args, origin) => {
      if (origin.kind === "remote") return undefined;
      return deps.pushFirebase.info();
    },
    "remote:firebaseSave": ([input], origin) => {
      if (origin.kind === "remote") return undefined;
      return deps.pushFirebase.save(input);
    },
    "remote:firebaseTest": (_args, origin) => {
      if (origin.kind === "remote") return undefined;
      return deps.pushFirebase.test();
    },
    "remote:firebaseRemove": (_args, origin) => {
      if (origin.kind === "remote") return undefined;
      return deps.pushFirebase.remove();
    },
    // Desktop-only (remote-policy.ts); refused again here, belt and braces.
    // Carries no command text — only the duration and exit status the
    // renderer's own pane already decided crossed its notifyAfterSeconds
    // threshold.
    "terminal:commandFinished": ([paneKey, seconds, ok], origin) => {
      if (origin.kind === "remote") return undefined;
      if (
        !isSubscriptionKey(paneKey) ||
        typeof seconds !== "number" ||
        !Number.isInteger(seconds) ||
        seconds < 0 ||
        seconds > 86_400 ||
        typeof ok !== "boolean"
      ) {
        return undefined;
      }
      deps.notifier.commandFinished(paneKey, seconds, ok);
    },
    // The only user-triggered call in the app that spends money: one billed
    // query per readable account. `force: true` (the desktop button)
    // deliberately *bypasses* ProviderMonitor's own minimum interval — that
    // is what "Refresh now" means — coalescing (Task 8) with another
    // in-flight forced call is the only throttle left in effect there. A
    // remote origin (I5) gets `force: false` instead: a phone gets whatever
    // the monitor's own minimum-interval throttle already governs, the
    // same as an unforced desktop refresh, rather than a bypass a phone
    // could hold down to run up a bill unattended. A direct forward either
    // way — no wrapping try/catch, no re-implemented throttle or dedup —
    // so this handler never rejects on a normal per-account failure.
    "providers:refresh": (_args, origin) =>
      deps.providers.refreshCapacity({ force: origin.kind !== "remote" }),
    "usage:history": () => deps.usageHistory(),
    // M-b: the renderer's mic button drives the exact same start/stop path
    // as the global hotkey, so voice has one implementation no matter which
    // control triggers it — never a second, unwired-looking "click to talk"
    // affordance beside the real hotkey-driven one.
    "voice:start": () => deps.voiceControl.start(),
    "voice:stop": () => deps.voiceControl.stop(),
    // Desktop-only (remote-policy.ts). One call gets the certificate
    // (findTailscaleCli → tailnetName → issueCertificate, composed in
    // tailscale-cert.ts's obtainCertificate); on success this then writes
    // remote.tls.certPath/keyPath and remote.sidecarProxy: true through
    // the same serialized writeConfig queue Settings' own save uses,
    // pinned to whatever else is already on disk. A failed write is
    // reported the same shape as any other failure (`kind: "failed"`) —
    // the certificate itself was still obtained, but nothing is served
    // from it until a save succeeds, and Settings has no separate "cert
    // issued but not saved" state to show.
    "remote:tailscaleCert": async () => {
      const result = await deps.tailscaleCert.obtain();
      if (!result.ok) return result;
      const write = await deps.writeConfig((current) => ({
        ...current,
        remote: {
          ...current.remote,
          sidecarProxy: true,
          tls: { certPath: result.certPath, keyPath: result.keyPath },
        },
      }));
      if (!write.ok) {
        return { ok: false as const, kind: "failed" as const, detail: write.detail };
      }
      return result;
    },
    // Desktop-only (remote-policy.ts), refused here again, belt and braces.
    "remote:tailnetEnable": async ([options], origin) => {
      const relay = (options as { relay?: unknown } | null | undefined)?.relay;
      if (origin.kind === "remote" || typeof relay !== "boolean") {
        return { ...invalidArgument(deps.language), commands: [] };
      }
      return tailnetSwitch.enable(relay);
    },
    "remote:tailnetDisable": async (_args, origin) => {
      if (origin.kind === "remote") return { ...invalidArgument(deps.language), commands: [] };
      return tailnetSwitch.disable();
    },

    // Task 5 (plan panel): main's own read/write/comment surface for a
    // plan file, remote-legal end to end (remote-policy.ts). Every `path`/
    // `blockId`/comment-id argument is capped at MAX_PLAN_ARG_CHARS and
    // every `path` is re-checked with `PlanFiles.isAllowed` here, in
    // addition to (never instead of) the checks `read`/`writeBlock`
    // already do internally — defence for a remote caller, the same
    // posture every other path-bearing channel in this file takes.
    "plans:list": async ([paneKeyArg, cwdArg]) => {
      const paneKey =
        typeof paneKeyArg === "string" && paneKeyArg.length <= MAX_PLAN_ARG_CHARS ? paneKeyArg : "";
      const cwd = await resolvePlansCwd(
        cwdArg,
        paneKey,
        deps.terminal,
        deps.plans.isDirectory,
        deps.plans.projectRoots(),
      );
      const transcript = paneKey === "" ? undefined : await deps.plans.paneTranscript?.(paneKey);
      return deps.plans.files.list(cwd, transcript);
    },

    "plans:read": async ([pathArg]) => {
      if (typeof pathArg !== "string" || pathArg.length > MAX_PLAN_ARG_CHARS) {
        return { ok: false, reason: "forbidden" };
      }
      if (!(await deps.plans.files.isAllowed(pathArg))) return { ok: false, reason: "forbidden" };
      return deps.plans.files.read(pathArg);
    },

    "plans:writeBlock": async ([pathArg, blockIdArg, sourceArg, baseMtimeArg]) => {
      if (typeof pathArg !== "string" || pathArg.length > MAX_PLAN_ARG_CHARS) {
        return { ok: false, reason: "forbidden" };
      }
      if (typeof blockIdArg !== "string" || blockIdArg.length > MAX_PLAN_ARG_CHARS) {
        return { ok: false, reason: "forbidden" };
      }
      if (typeof sourceArg !== "string") return { ok: false, reason: "forbidden" };
      if (Buffer.byteLength(sourceArg, "utf8") > MAX_PLAN_SOURCE_BYTES) {
        return { ok: false, reason: "too-large" };
      }
      if (typeof baseMtimeArg !== "number" || !Number.isFinite(baseMtimeArg)) {
        return { ok: false, reason: "forbidden" };
      }
      if (!(await deps.plans.files.isAllowed(pathArg))) return { ok: false, reason: "forbidden" };
      // A block's id is a hash of its own content, so every successful edit
      // gives it a new id — without this, every comment filed against the
      // block would come back orphaned (or re-anchored only by its quote)
      // right after its author's own save. The replaced block's start line
      // is read before the write (writeBlock itself refuses unless the file
      // still has `baseMtimeMs`, so this read describes the same content
      // whenever its mtime matches), and the comments move to whichever new
      // block starts on that same line.
      const before = await deps.plans.files.read(pathArg);
      const replaced =
        before.ok && before.value.mtimeMs === baseMtimeArg
          ? before.value.blocks.find((block) => block.id === blockIdArg)
          : undefined;
      const result = await deps.plans.files.writeBlock(
        pathArg,
        blockIdArg,
        sourceArg,
        baseMtimeArg,
      );
      if (result.ok && replaced !== undefined) {
        const successor = result.value.blocks.find((block) => block.start === replaced.start);
        if (successor !== undefined && successor.id !== replaced.id) {
          try {
            await deps.plans.comments.updateBlockIds(pathArg, replaced.id, successor.id);
          } catch (error) {
            // The write itself landed; failing to re-point comments only
            // leaves them to the quote fallback, never a failed save.
            console.error(`plans:writeBlock: re-pointing comments failed: ${errorMessage(error)}`);
          }
        }
      }
      return result;
    },

    // Computed fresh every call, never cached: `anchorComments` needs the
    // plan's *current* blocks. Two different kinds of "can't read this
    // path" are handled differently, deliberately:
    //  - Not `isAllowed` at all (outside the allowed plan directories, or
    //    simply not a path this process ever accepted) — the security
    //    boundary every other path-bearing channel enforces. Nothing
    //    stored under that path is shown, ever: `[]`, the same as if
    //    nothing had ever been commented there.
    //  - `isAllowed` but `read` still fails for some other reason (the
    //    file was deleted, is temporarily too large, an IO error) —
    //    `blocks` is just [] in that case, which `anchorComments` already
    //    turns into every stored comment coming back `orphaned` rather
    //    than dropped. This is graceful degradation for an allowed path
    //    whose file merely is not there right now, not a security gate,
    //    so it never empties the result the way the first case does.
    // A store read that throws (a corrupt-beyond-repair file, an IO
    // error) is mapped to "no stored comments" rather than left to reject
    // this call — plans:comments has no failure shape of its own to
    // report it through, and an empty result is exactly what a caller
    // already treats "nothing on file" as.
    "plans:comments": async ([pathArg]) => {
      if (typeof pathArg !== "string" || pathArg.length > MAX_PLAN_ARG_CHARS) return [];
      if (!(await deps.plans.files.isAllowed(pathArg))) return [];
      let stored: PlanComment[];
      try {
        stored = await deps.plans.comments.list(pathArg);
      } catch (error) {
        console.error(`plans:comments: comment store read failed: ${errorMessage(error)}`);
        stored = [];
      }
      const read = await deps.plans.files.read(pathArg);
      const blocks = read.ok ? read.value.blocks : [];
      return anchorComments(stored, blocks);
    },

    // No failure shape of its own (`Promise<PlanComment>`) — an invalid
    // argument or a store validation failure (an empty or 4000+ character
    // body) is a thrown/rejected promise, exactly the way every ordinary
    // JS/Electron IPC failure already reaches a caller; nothing here
    // catches it into some invented "ok: false" shape the type does not
    // have room for.
    "plans:addComment": async ([pathArg, blockIdArg, quoteArg, bodyArg]) => {
      if (typeof pathArg !== "string" || pathArg.length > MAX_PLAN_ARG_CHARS) {
        throw new Error("plans:addComment: invalid path");
      }
      if (typeof blockIdArg !== "string" || blockIdArg.length > MAX_PLAN_ARG_CHARS) {
        throw new Error("plans:addComment: invalid blockId");
      }
      if (typeof quoteArg !== "string" || typeof bodyArg !== "string") {
        throw new Error("plans:addComment: invalid comment text");
      }
      // Re-checked here the same as every other path-bearing channel
      // (defence for a remote caller): a comment is never filed against a
      // path outside the allowed plan directories, even though nothing
      // downstream of `comments.add` would itself read that path from
      // disk. Same rejection style as the type/length checks above — this
      // channel has no failure shape of its own to return one through.
      if (!(await deps.plans.files.isAllowed(pathArg))) {
        throw new Error("plans:addComment: path not allowed");
      }
      return deps.plans.comments.add({
        path: pathArg,
        blockId: blockIdArg,
        quote: quoteArg,
        body: bodyArg,
      });
    },

    // `undefined` already means "no such comment" in this return type, so
    // a store throw (an invalid body) is caught and mapped onto that same
    // value rather than rejecting — unlike addComment, there is a value
    // here that already means "nothing happened".
    "plans:updateComment": async ([idArg, bodyArg]) => {
      if (typeof idArg !== "string" || idArg.length > MAX_PLAN_ARG_CHARS) return undefined;
      if (typeof bodyArg !== "string") return undefined;
      try {
        return await deps.plans.comments.update(idArg, bodyArg);
      } catch (error) {
        console.error(`plans:updateComment failed: ${errorMessage(error)}`);
        return undefined;
      }
    },

    // `false` already means "no such comment" here, the same reasoning
    // updateComment's `undefined` follows.
    "plans:deleteComment": async ([idArg]) => {
      if (typeof idArg !== "string" || idArg.length > MAX_PLAN_ARG_CHARS) return false;
      try {
        return await deps.plans.comments.remove(idArg);
      } catch (error) {
        console.error(`plans:deleteComment failed: ${errorMessage(error)}`);
        return false;
      }
    },

    // Loads the named comments still on `path` (an id for another file, or
    // one already deleted, is dropped silently — "unknown ids ignored");
    // none left is "no-comments" before anything else is even attempted.
    // `path` is re-checked with isAllowed the same as read/writeBlock; the
    // pane is checked only once there is something worth writing to it,
    // so an unknown pane with no selected comments still answers
    // "no-comments", not "no-pane" — the more specific reason of the two.
    "plans:send": async ([paneKeyArg, pathArg, idsArg, forceArg]) => {
      if (typeof paneKeyArg !== "string" || paneKeyArg.length > MAX_PLAN_ARG_CHARS) {
        return { ok: false, reason: "no-pane" };
      }
      if (typeof pathArg !== "string" || pathArg.length > MAX_PLAN_ARG_CHARS) {
        return { ok: false, reason: "forbidden" };
      }
      if (!Array.isArray(idsArg)) return { ok: false, reason: "no-comments" };
      const ids = idsArg.filter(
        (id): id is string => typeof id === "string" && id.length <= MAX_PLAN_ARG_CHARS,
      );
      if (!(await deps.plans.files.isAllowed(pathArg))) return { ok: false, reason: "forbidden" };

      let stored: PlanComment[];
      try {
        stored = await deps.plans.comments.list(pathArg);
      } catch (error) {
        console.error(`plans:send: comment store read failed: ${errorMessage(error)}`);
        stored = [];
      }
      const wanted = new Set(ids);
      const selected = stored.filter((comment) => wanted.has(comment.id));
      if (selected.length === 0) return { ok: false, reason: "no-comments" };

      // Not just "does this process know the pane" — ShellManager keeps a
      // pane's retained log around after its shell exits (ruling 12), so
      // an exited pane is still "known" and a write to it would silently
      // no-op, leaving `markSent` called for a comment nothing actually
      // delivered. `panes()` carries the live/exited distinction `has`
      // alone does not.
      const pane = deps.shells.panes().find((candidate) => candidate.paneKey === paneKeyArg);
      // Not a terminal pane: a session's own screen sends to the session
      // itself, the same input path session:input writes through — but
      // only while SessionManager still owns it, so a finished session is
      // "no pane" exactly as an exited shell is.
      const sessionTarget =
        pane === undefined && sessions.get(paneKeyArg) !== undefined ? paneKeyArg : undefined;
      if ((pane === undefined || pane.exited) && sessionTarget === undefined) {
        return { ok: false, reason: "no-pane" };
      }

      const read = await deps.plans.files.read(pathArg);
      const blocks = read.ok ? read.value.blocks : [];
      // Anchored (and so numbered) against every comment on the plan, the
      // same list plans:comments numbers the user's own pins from — then
      // narrowed to the selection, so "3." in the message is pin 3.
      const anchored = anchorComments(stored, blocks).filter((comment) => wanted.has(comment.id));
      // Never throws here: `selected` (and so `anchored`) is already
      // proven non-empty above, and formatFeedback only ever throws on an
      // empty comment list.
      const feedback = formatFeedback(pathArg, anchored);

      if (sessionTarget === undefined) {
        // Use the service's fresh process scan and idle/typing/hold state.
        // Plan comments are explicitly selected, so they need no review batching delay.
        const state = await deps.reviews.paneStateOf(paneKeyArg);
        const agentPresent = state.agentPresent ?? state.hasAgent;
        if (!agentPresent) return { ok: false, reason: "no-agent" };
        // Vendors without idle markers retain the pre-gate plan send behavior.
        if (state.idleSupported !== false) {
          const delivery = canPaste({ ...state, hasAgent: agentPresent }, forceArg === true);
          if (delivery !== "send") {
            return {
              ok: false,
              reason:
                delivery === "approval-prompt"
                  ? "approval"
                  : delivery === "no-agent"
                    ? "no-agent"
                    : "busy",
            };
          }
        }
      }

      // The same path terminal:input writes through — ShellManager.write —
      // so a plan comment lands in the pane exactly as if the user had
      // pasted it themselves.
      if (sessionTarget !== undefined) sessions.write(sessionTarget, bracketedSubmit(feedback));
      else {
        deps.shells.write(paneKeyArg, bracketedSubmit(feedback));
        deps.reviews.notePaste(paneKeyArg);
      }
      try {
        await deps.plans.comments.markSent(selected.map((comment) => comment.id));
      } catch (error) {
        // The message is already in the pane; a store failure here is
        // logged, never surfaced as a send failure the caller would
        // reasonably read as "nothing was sent".
        console.error(`plans:send: markSent failed: ${errorMessage(error)}`);
      }
      return { ok: true, sent: selected.length };
    },

    "reviews:status": () => deps.reviews.status(),
    "reviews:list": () => deps.reviews.list(),
    // `undefined` already means "no such PR", so a malformed key answers
    // that rather than throwing.
    "reviews:thread": async ([keyArg]) =>
      isReviewKey(keyArg) ? deps.reviews.thread(keyArg) : undefined,
    "reviews:reply": async ([keyArg, bodyArg, inReplyToArg]) => {
      const key = reviewKey("reviews:reply", keyArg);
      if (
        typeof bodyArg !== "string" ||
        bodyArg.trim() === "" ||
        bodyArg.length > MAX_REVIEW_BODY_CHARS
      ) {
        throw new Error("reviews:reply: invalid body");
      }
      if (
        inReplyToArg !== undefined &&
        (typeof inReplyToArg !== "string" || !REVIEW_COMMENT_ID.test(inReplyToArg))
      ) {
        throw new Error("reviews:reply: invalid inReplyTo");
      }
      return deps.reviews.reply(key, bodyArg, inReplyToArg);
    },
    "reviews:link": async ([keyArg, paneArg]) => {
      const key = reviewKey("reviews:link", keyArg);
      const pane = paneArg === null ? null : livePane("reviews:link", paneArg);
      return deps.reviews.link(key, pane);
    },
    "reviews:pause": async ([paneArg, pausedArg]) => {
      const pane = livePane("reviews:pause", paneArg);
      if (typeof pausedArg !== "boolean") throw new Error("reviews:pause: invalid paused");
      return deps.reviews.pause(pane, pausedArg);
    },
    "reviews:deliverNow": async ([keyArg]) =>
      deps.reviews.deliverNow(reviewKey("reviews:deliverNow", keyArg)),
    "reviews:sendReview": async ([keyArg, paneArg]) => {
      const key = reviewKey("reviews:sendReview", keyArg);
      return deps.reviews.sendReview(key, livePane("reviews:sendReview", paneArg));
    },
    "reviews:postSummary": async ([keyArg]) =>
      deps.reviews.postSummary(reviewKey("reviews:postSummary", keyArg)),
    "reviews:pollNow": async () => {
      const outcome = await deps.reviews.pollNow({ manual: true });
      // `retryAt` is the laptop's clock; a phone with a different clock needs the wait itself.
      return outcome.ran
        ? outcome
        : { ...outcome, retryInMs: Math.max(0, outcome.retryAt - Date.now()) };
    },
    "reviews:panes": () => {
      const live = deps.shells.panes().filter((pane) => !pane.exited);
      return labelPanes(
        workspace.state().tabs,
        (tabId) =>
          live.filter((pane) => pane.paneKey === tabId || pane.paneKey.startsWith(`${tabId}:`)),
        MESSAGES.reviewsPaneFallback(deps.language),
      );
    },
    // `false` already means "nothing was requeued".
    "reviews:requeue": async ([keyArg, idArg]) => {
      if (!isReviewKey(keyArg)) return false;
      if (typeof idArg !== "string" || !REVIEW_COMMENT_ID.test(idArg)) return false;
      return deps.reviews.requeue(keyArg, idArg);
    },
    "reviews:cancelInstruction": async ([keyArg, idArg]) => {
      const key = reviewKey("reviews:cancelInstruction", keyArg);
      if (
        typeof idArg !== "string" ||
        idArg.length > 160 ||
        !INSTRUCTION_ID.test(idArg) ||
        /(^|[:/])\.+(\/|#)/.test(idArg)
      ) {
        throw new Error("reviews:cancelInstruction: invalid id");
      }
      return deps.reviews.cancelInstruction(key, idArg);
    },
    // GitHub writes on the user's behalf: remote-mutate, like chat:prSetState. The desktop and the
    // phone both confirm first; these checks are the boundary either way.
    "reviews:submitReview": async ([keyArg, kindArg, bodyArg]) => {
      const key = reviewKey("reviews:submitReview", keyArg);
      if (kindArg !== "approve" && kindArg !== "request-changes") {
        throw new Error("reviews:submitReview: invalid kind");
      }
      if (
        typeof bodyArg !== "string" ||
        bodyArg.length > MAX_REVIEW_BODY_CHARS ||
        (kindArg === "request-changes" && bodyArg.trim() === "")
      ) {
        throw new Error("reviews:submitReview: invalid body");
      }
      return deps.reviews.submitReview(key, kindArg, bodyArg);
    },
    "reviews:resolveThread": async ([keyArg, idArg, resolvedArg]) => {
      const key = reviewKey("reviews:resolveThread", keyArg);
      if (typeof idArg !== "string" || !REVIEW_THREAD_ID.test(idArg)) {
        throw new Error("reviews:resolveThread: invalid threadId");
      }
      if (typeof resolvedArg !== "boolean")
        throw new Error("reviews:resolveThread: invalid resolved");
      return deps.reviews.resolveThread(key, idArg, resolvedArg);
    },
    "reviews:checkout": async ([keyArg]) =>
      deps.reviews.checkout(reviewKey("reviews:checkout", keyArg)),
    // An empty id list means "the default set", which the service picks under the trust rule.
    // Desktop-only by policy and refused again here by origin (the table does not enforce policy):
    // it posts PR comment text into a fix room as the user. The service re-checks that the team is
    // this PR's own room and builds the text itself from the stored comments.
    "reviews:sendFindings": async ([keyArg, teamArg, idsArg], origin) => {
      if (origin.kind === "remote") throw new Error("This is the laptop's own action");
      const key = reviewKey("reviews:sendFindings", keyArg);
      if (typeof teamArg !== "string" || !FIX_TEAM_RE.test(teamArg)) {
        throw new Error("reviews:sendFindings: invalid team");
      }
      if (
        !Array.isArray(idsArg) ||
        idsArg.length > 200 ||
        !idsArg.every((id) => typeof id === "string" && REVIEW_COMMENT_ID.test(id))
      ) {
        throw new Error("reviews:sendFindings: invalid ids");
      }
      return deps.reviews.sendFindings(key, teamArg, idsArg as string[]);
    },
    // Desktop-only by policy. The URL comes from the poller's own record
    // of the PR, never the caller, and only a github.com one is opened —
    // the service knows no other (GHE) host to allow.
    "reviews:openOnGithub": async ([keyArg]) => {
      const key = reviewKey("reviews:openOnGithub", keyArg);
      const url = deps.reviews.prUrl(key);
      if (url === undefined || !url.startsWith("https://github.com/")) {
        throw new Error("reviews:openOnGithub: no GitHub URL for this pull request");
      }
      await deps.openExternal(url);
    },

    "tracker:getSettings": () => tracker.getSettings(),
    "tracker:updateSettings": ([partial]) => tracker.updateSettings(partial),
    "tracker:listAccountProfiles": () => tracker.listAccountProfiles(),
    "tracker:findAccountProfile": ([label]) => tracker.findAccountProfile(label),
    "tracker:addAccountProfile": ([input], origin) =>
      (origin.kind === "remote" ? phoneTracker : tracker).addAccountProfile(input),
    "tracker:updateAccountProfile": ([id, changes]) => tracker.updateAccountProfile(id, changes),
    "tracker:removeAccountProfile": ([id]) => tracker.removeAccountProfile(id),
    "tracker:listGhAccounts": () => tracker.listGhAccounts(),
    "tracker:setProfileToken": ([id, token]) => tracker.setProfileToken(id, token),
    "tracker:clearProfileToken": ([id]) => tracker.clearProfileToken(id),
    "tracker:hasProfileToken": ([id]) => tracker.hasProfileToken(id),
    "tracker:checkRepositoryAccess": ([id]) => tracker.checkRepositoryAccess(id),
    "tracker:getRepositoryAccessCheck": ([id]) => tracker.getRepositoryAccessCheck(id),
    "tracker:failingChecks": ([id, number]) => tracker.failingChecks(id, number),
    "tracker:rerunFailedChecks": ([id, number]) => tracker.rerunFailedChecks(id, number),
    "claudeSession:open": ([repository]) => {
      if (deps.claudeSession === undefined) return { ok: false, reason: "failed" };
      return createClaudeSession({
        ...deps.claudeSession,
        open: async (project) => {
          const opened = await terminal.open(project);
          if (!opened.ok) throw new Error(opened.text);
          return opened.value;
        },
      })(repository);
    },
    "tracker:disableRepository": ([id]) => tracker.disableRepository(id),
    "tracker:listRepositories": () => tracker.listRepositories(),
    "tracker:findRepository": ([reference]) => tracker.findRepository(reference),
    "tracker:addRepository": ([input]) => tracker.addRepository(input),
    "tracker:updateRepository": ([id, changes]) => tracker.updateRepository(id, changes),
    "tracker:setRepositoryEnvironments": ([id, mapping]) =>
      tracker.setRepositoryEnvironments(id, mapping),
    "tracker:removeRepository": ([id]) => tracker.removeRepository(id),
    "tracker:getMirrorStatus": ([id]) => tracker.getMirrorStatus(id),
    "tracker:listRepositoryBranches": ([id]) => tracker.listRepositoryBranches(id),
    "tracker:inspectGitHubRepository": ([input]) => tracker.inspectGitHubRepository(input),
    "tracker:getSyncStatus": ([id]) => tracker.getSyncStatus(id),
    "tracker:getAllSyncStatus": () => tracker.getAllSyncStatus(),
    "tracker:listPullRequests": ([id, filter]) => tracker.listPullRequests(id, filter),
    "tracker:listWorkspaces": () => tracker.listWorkspaces(),
    "tracker:getDefaultWorkspaceId": () => tracker.getDefaultWorkspaceId(),
    "tracker:createWorkspace": ([name]) => tracker.createWorkspace(name),
    "tracker:renameWorkspace": ([id, name]) => tracker.renameWorkspace(id, name),
    "tracker:getWorkspaceContents": ([id]) => tracker.getWorkspaceContents(id),
    "tracker:deleteWorkspace": ([id]) => tracker.deleteWorkspace(id),
    "tracker:linkWorkspaceProject": ([id, projectKey]) =>
      tracker.linkWorkspaceProject(id, projectKey),
    "tracker:setUpProjectTracker": ([input]) => tracker.setUpProjectTracker(input),
    "tracker:applyTrackerDrafts": ([drafts]) => tracker.applyTrackerDrafts(drafts),
    "tracker:aiFillProjects": () => tracker.aiFillProjects(),
    "tracker:aiFillDraft": ([input]) => tracker.aiFillDraft(input),
    "tracker:aiFillRevise": ([input]) => tracker.aiFillRevise(input),
    "tracker:aiFillCancel": ([flowId]) => tracker.aiFillCancel(flowId),
    "tracker:ghStatus": () => tracker.ghStatus(),
    "tracker:exportDefinitions": () =>
      trackerResult(async () => {
        const copy = deps.trackerCopy;
        if (copy === undefined || copy.isPhone) throw new Error("Copy from the laptop.");
        return exportDefinitions({
          service: deps.tracker.service,
          config: () => ({
            projects: deps.projects as Record<string, string>,
            access: deps.accessConfig(),
          }),
          originOf: copy.originOf,
        });
      }),
    "tracker:importDefinitions": ([definitions], origin) =>
      trackerResult(async () => {
        if (deps.trackerCopy?.isPhone !== true || origin.kind !== "remote") {
          throw new Error("Only this phone's own Jarvis takes a copy.");
        }
        return importDefinitions(deps.tracker.service, definitions, deps.language);
      }),
    "tracker:resolveWorkspace": ([scope]) => tracker.resolveWorkspace(scope),
    "tracker:listEnvironments": ([workspaceId]) => tracker.listEnvironments(workspaceId),
    "tracker:updateEnvironments": ([list, workspaceId]) =>
      tracker.updateEnvironments(list, workspaceId),
    "tracker:renameEnvironment": ([from, to, workspaceId]) =>
      tracker.renameEnvironment(from, to, workspaceId),
    "tracker:listTrackedBranches": ([id, options]) => tracker.listTrackedBranches(id, options),
    "tracker:getChangeSet": ([id, branch]) => tracker.getChangeSet(id, branch),
    "tracker:getBranchPresence": ([id, branch, environment]) =>
      tracker.getBranchPresence(id, branch, environment),
    "tracker:getChangeSetWithPresence": ([id, branch, environment]) =>
      tracker.getChangeSetWithPresence(id, branch, environment),
    "tracker:listFeatures": ([filter]) => tracker.listFeatures(filter),
    "tracker:getFeature": ([reference]) => tracker.getFeature(reference),
    "tracker:findFeature": ([reference, scope]) => tracker.findFeature(reference, scope),
    "tracker:getFeatureWorkspace": ([reference]) => tracker.getFeatureWorkspace(reference),
    "tracker:listUnassigned": ([scope]) => tracker.listUnassigned(scope),
    "tracker:listSuggestions": ([filter]) => tracker.listSuggestions(filter),
    "tracker:createFeature": ([input]) => tracker.createFeature(input),
    "tracker:updateFeature": ([reference, edit]) => tracker.updateFeature(reference, edit),
    "tracker:link": ([member, feature, role, options]) =>
      tracker.link(member, feature, role, options),
    "tracker:unlink": ([member, feature]) => tracker.unlink(member, feature),
    "tracker:acceptSuggestion": ([id]) => tracker.acceptSuggestion(id),
    "tracker:dismissSuggestion": ([id]) => tracker.dismissSuggestion(id),
    "tracker:archiveFeature": ([reference]) => tracker.archiveFeature(reference),
    "tracker:getMatrix": ([filter]) => tracker.getMatrix(filter),
    "tracker:getMatrixSnapshot": ([filter]) => tracker.getMatrixSnapshot(filter),
    "tracker:getFeatureStatus": ([reference]) => tracker.getFeatureStatus(reference),
    "tracker:listNeedsAttention": ([scope]) => tracker.listNeedsAttention(scope),
    "tracker:countNeedsAttention": () => tracker.countNeedsAttention(),
    "tracker:listCleanup": ([filter]) => tracker.listCleanup(filter),
    "tracker:compareEnvironments": ([environmentA, environmentB, filter]) =>
      tracker.compareEnvironments(environmentA, environmentB, filter),
    "tracker:setHold": ([reference, environment, note]) =>
      tracker.setHold(reference, environment, note),
    "tracker:releaseHold": ([reference, environment]) =>
      tracker.releaseHold(reference, environment),
    // P4: one call per channel; tracker-ipc.ts asks as the user whatever the renderer sends.
    "tracker:listActions": ([state]) => tracker.listActions(state),
    "tracker:getAction": ([actionId]) => tracker.getAction(actionId),
    "tracker:getPlan": ([planId]) => tracker.getPlan(planId),
    "tracker:planAction": ([kind, target], origin) =>
      (origin.kind === "remote" ? phoneTracker : tracker).planAction(kind, target),
    "tracker:confirmPlan": ([planId, count], origin) =>
      origin.kind === "remote"
        ? phoneTracker.confirmPlan(planId)
        : tracker.confirmPlan(planId, count),
    "tracker:approveAction": ([actionId]) => tracker.approveAction(actionId),
    "tracker:overrideGuard": ([actionId]) => tracker.overrideGuard(actionId),
    "tracker:rejectAction": ([actionId]) => tracker.rejectAction(actionId),
    "tracker:listActionConflicts": ([actionId]) => tracker.listActionConflicts(actionId),
    "tracker:listConflictDetails": ([actionId]) => tracker.listConflictDetails(actionId),
    "tracker:abortConflict": ([actionId, repositoryId]) =>
      tracker.abortConflict(actionId, repositoryId),
    "tracker:listActivity": ([since]) => tracker.listActivity(since),
    "tracker:getApprovalOverrides": () => tracker.getApprovalOverrides(),
    "tracker:updateApprovalOverrides": ([update]) => tracker.updateApprovalOverrides(update),
    "tracker:checkBranchDeletions": ([repository]) => tracker.checkBranchDeletions(repository),
    "tracker:listDeletedBranches": ([repository]) => tracker.listDeletedBranches(repository),
    "tracker:refresh": () => tracker.refresh(),

    "todos:snapshot": () => deps.todos.snapshot(),
    "todos:detail": ([idArg]) => deps.todos.detail(todoId("todos:detail", "id", idArg)),
    "todos:createList": ([nameArg]) =>
      deps.todos.createList(todoText("todos:createList", "name", nameArg, TODO_LIST_NAME_MAX)),
    "todos:renameList": ([idArg, nameArg]) =>
      deps.todos.renameList(
        todoId("todos:renameList", "id", idArg),
        todoText("todos:renameList", "name", nameArg, TODO_LIST_NAME_MAX),
      ),
    "todos:deleteList": ([idArg]) => deps.todos.deleteList(todoId("todos:deleteList", "id", idArg)),
    "todos:quickAdd": ([textArg, listIdArg]) =>
      deps.todos.quickAdd(
        todoText("todos:quickAdd", "text", textArg, TODO_QUICK_ADD_MAX),
        todoOptional(listIdArg, (v) => todoId("todos:quickAdd", "listId", v)),
      ),
    "todos:addPoint": ([inputArg]) => {
      const input = todoRecord("todos:addPoint", "input", inputArg);
      const parentId = todoOptional(input.parentId, (v) => todoId("todos:addPoint", "parentId", v));
      const priority = todoOptional(input.priority, (v) => todoPriority("todos:addPoint", v));
      const due = todoOptional(input.due, (v) => todoDue("todos:addPoint", v));
      const notes = todoOptional(input.notes, (v) =>
        todoText("todos:addPoint", "notes", v, TODO_NOTES_MAX, true),
      );
      const tags = todoOptional(input.tags, (v) => todoTags("todos:addPoint", v));
      return deps.todos.addPoint({
        listId: todoId("todos:addPoint", "listId", input.listId),
        title: todoText("todos:addPoint", "title", input.title, TODO_TITLE_MAX),
        ...(parentId !== undefined ? { parentId } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(due !== undefined ? { due } : {}),
        ...(notes !== undefined ? { notes } : {}),
        ...(tags !== undefined ? { tags } : {}),
      });
    },
    "todos:updatePoint": ([idArg, patchArg]) =>
      deps.todos.updatePoint(
        todoId("todos:updatePoint", "id", idArg),
        todoPatch("todos:updatePoint", patchArg) as never,
      ),
    "todos:deletePoint": ([idArg]) =>
      deps.todos.deletePoint(todoId("todos:deletePoint", "id", idArg)),
    "todos:addComment": ([idArg, textArg], origin) =>
      deps.todos.addComment(
        todoId("todos:addComment", "id", idArg),
        todoAuthor(origin),
        todoText("todos:addComment", "text", textArg, TODO_COMMENT_MAX),
      ),
    "todos:editComment": ([idArg, textArg]) =>
      deps.todos.editComment(
        todoId("todos:editComment", "id", idArg),
        todoText("todos:editComment", "text", textArg, TODO_COMMENT_MAX),
      ),
    "todos:deleteComment": ([idArg]) =>
      deps.todos.deleteComment(todoId("todos:deleteComment", "id", idArg)),
    "todos:syncReport": (_args, origin) => {
      if (origin.kind === "remote") throw new Error("todos:syncReport: only on this machine");
      return deps.todos.syncReport();
    },
    "todos:sync": ([batchArg], origin) => {
      // The device is whoever signed in; nothing in the batch can name another.
      if (origin.kind !== "remote") throw new Error("todos:sync: only from a paired phone");
      return deps.todos.sync(
        { id: origin.deviceId, name: origin.deviceName },
        todoSyncBatch(batchArg),
      );
    },
    "todos:link": ([inputArg]) => {
      const input = todoRecord("todos:link", "input", inputArg);
      const vendor = todoVendor("todos:link", "vendor", input.vendor);
      return deps.todos.link({
        pointId: todoId("todos:link", "pointId", input.pointId),
        sessionId: todoId("todos:link", "sessionId", input.sessionId),
        agentId: todoId("todos:link", "agentId", input.agentId),
        ...(vendor !== undefined ? { vendor } : {}),
      });
    },
    "todos:unlink": ([pointIdArg, sessionIdArg]) =>
      deps.todos.unlink(
        todoId("todos:unlink", "pointId", pointIdArg),
        todoId("todos:unlink", "sessionId", sessionIdArg),
      ),
    "todos:pointsForSession": ([sessionIdArg]) =>
      deps.todos.pointsForSession(todoId("todos:pointsForSession", "sessionId", sessionIdArg)),

    "todos:share": ([inputArg]) => {
      const input = todoRecord("todos:share", "input", inputArg);
      const assignee = todoOptional(input.assignee, (v) => todoId("todos:share", "assignee", v));
      if (input.owner !== "me" && input.owner !== "assignee") {
        throw new Error("todos:share: invalid owner");
      }
      const owner: "me" | "assignee" = input.owner;
      if (input.confirmDeep !== undefined && typeof input.confirmDeep !== "boolean") {
        throw new Error("todos:share: invalid confirmDeep");
      }
      const args = {
        pointId: todoId("todos:share", "pointId", input.pointId),
        conv: todoId("todos:share", "conv", input.conv),
        ...(assignee !== undefined ? { assignee } : {}),
        owner,
        ...(input.confirmDeep !== undefined ? { confirmDeep: input.confirmDeep } : {}),
      };
      return refuseShare("todos:share", () => deps.todos.share(args));
    },
    "todos:assign": ([inputArg]) => {
      const input = todoRecord("todos:assign", "input", inputArg);
      const pointId = todoId("todos:assign", "pointId", input.pointId);
      const assignee =
        input.assignee === null ? null : todoId("todos:assign", "assignee", input.assignee);
      return refuseShare("todos:assign", async () => {
        await deps.todos.assign({ pointId, assignee });
        return { ok: true as const };
      });
    },
    "todos:makeOwner": ([inputArg]) => {
      const input = todoRecord("todos:makeOwner", "input", inputArg);
      const pointId = todoId("todos:makeOwner", "pointId", input.pointId);
      const login = todoId("todos:makeOwner", "login", input.login);
      return refuseShare("todos:makeOwner", async () => {
        await deps.todos.makeOwner({ pointId, login });
        return { ok: true as const };
      });
    },
    "todos:unshare": ([inputArg]) => {
      const input = todoRecord("todos:unshare", "input", inputArg);
      const pointId = todoId("todos:unshare", "pointId", input.pointId);
      return refuseShare("todos:unshare", async () => {
        await deps.todos.unshare({ pointId });
        return { ok: true as const };
      });
    },
    "todos:fromMessage": ([inputArg]) => {
      const input = todoRecord("todos:fromMessage", "input", inputArg);
      const conv = todoId("todos:fromMessage", "conv", input.conv);
      const messageId = todoId("todos:fromMessage", "messageId", input.messageId);
      const listId = todoOptional(input.listId, (v) => todoId("todos:fromMessage", "listId", v));
      return refuseShare("todos:fromMessage", () =>
        deps.todos.fromMessage(conv, messageId, listId),
      );
    },
    "todos:shareTargets": ([inputArg]) => {
      const input = todoRecord("todos:shareTargets", "input", inputArg);
      const pointId = todoId("todos:shareTargets", "pointId", input.pointId);
      return refuseShare("todos:shareTargets", () => deps.todos.shareTargets(pointId));
    },

    "awake:status": () => deps.awake.status(),
    "awake:set": async ([patchArg]) => deps.awake.set(awakePatch(patchArg)),

    "tailnet:peers": () => deps.tailnetPeers.list(),

    "phoneBrowser:open": phoneBrowser("open"),
    "phoneBrowser:frame": phoneBrowser("frame"),
    "phoneBrowser:navigate": phoneBrowser("navigate"),
    "phoneBrowser:history": phoneBrowser("history"),
    "phoneBrowser:tab": phoneBrowser("tab"),
    "phoneBrowser:tap": phoneBrowser("tap"),
    "phoneBrowser:scroll": phoneBrowser("scroll"),
    "phoneBrowser:text": phoneBrowser("text"),
    "phoneBrowser:key": phoneBrowser("key"),
    "phoneBrowser:dialog": phoneBrowser("dialog"),
    "phoneBrowser:files": phoneBrowser("files"),
    "phoneBrowser:upload": phoneBrowser("upload"),
    "phoneBrowser:keep": phoneBrowser("keep"),
    "phoneBrowser:stop": phoneBrowser("stop"),
    "phoneBrowser:clear": phoneBrowser("clear"),

    ...deps.people,
    // Only the signed-in app over the bridge: the grant is bound to that paired device.
    "alerts:issue": async (_args, origin) =>
      origin.kind === "remote" && deps.alerts
        ? deps.alerts.issue(origin.deviceId)
        : { ok: false, error: "not-this-phone" },
    "alerts:revoke": async (_args, origin) => {
      if (origin.kind === "remote") await deps.alerts?.revoke(origin.deviceId);
    },
    ...deps.secrets,
    ...deps.memories,
    ...deps.ownTodos,
    ...deps.move,
    ...deps.parts,
    ...deps.apple,
    ...deps.phoneSetup,
    "access:list": () => accessList(),
    // Desktop-only (remote-policy.ts), refused here again, belt and braces.
    "access:set": async ([projectArg, valuesArg], origin) => {
      if (origin.kind === "remote") throw new Error("access:set: only on this machine");
      if (typeof projectArg !== "string" || !Object.hasOwn(deps.projects, projectArg)) {
        throw new Error("access:set: invalid project");
      }
      const patch = accessPatch(valuesArg);
      const write = await deps.writeConfig((current) => {
        const next = { ...projectAccess(current, projectArg), ...patch };
        const others = Object.entries(current.access ?? {}).filter(([name]) => name !== projectArg);
        // An entry saying only the defaults is left out of the file.
        const isDefaultEntry =
          next.phone === DEFAULT_PROJECT_ACCESS.phone &&
          next.runner === DEFAULT_PROJECT_ACCESS.runner;
        return {
          ...current,
          access: Object.fromEntries(isDefaultEntry ? others : [...others, [projectArg, next]]),
        };
      });
      if (!write.ok) throw new Error(`access:set: save failed: ${write.detail}`);
      return accessList();
    },

    // Every argument is checked in the service; refusals come back as data.
    "copy:info": ([project], origin) => deps.projectCopy.info(origin, project),
    "copy:offer": ([project, options], origin) => deps.projectCopy.offer(origin, project, options),
    "copy:read": ([offerId, offset], origin) => deps.projectCopy.read(origin, offerId, offset),
    "copy:close": ([offerId], origin) => deps.projectCopy.close(origin, offerId),
    "copy:receiveBegin": ([input], origin) => deps.projectCopy.receiveBegin(origin, input),
    "copy:receiveAppend": ([receiveId, offset, data], origin) =>
      deps.projectCopy.receiveAppend(origin, receiveId, offset, data),
    "copy:receiveFinish": ([receiveId], origin) =>
      deps.projectCopy.receiveFinish(origin, receiveId),
    "copy:receiveCancel": ([receiveId], origin) =>
      deps.projectCopy.receiveCancel(origin, receiveId),
    "copy:arrived": ([project], origin) => deps.projectCopy.arrived(origin, project),
    "copy:fileDiff": ([project, from, branch, path], origin) =>
      deps.projectCopy.fileDiff(origin, project, from, branch, path),
    "copy:take": ([project, input], origin) => deps.projectCopy.take(origin, project, input),
    "copy:discard": ([project, from, branch], origin) =>
      deps.projectCopy.discard(origin, project, from, branch),
    "copy:confirm": ([project, shas], origin) => deps.projectCopy.confirm(origin, project, shas),
    "copy:remove": ([project, confirm], origin) =>
      deps.projectCopy.remove(origin, project, confirm),
    "copy:agents": (_args, origin) => deps.projectCopy.agents(origin),
    "copy:accounts": (_args, origin) => deps.projectCopy.accounts(origin),
    "copy:setAccount": ([project, login], origin) =>
      deps.projectCopy.setAccount(origin, project, login),
    "sessionCopy:list": ([project], origin) => deps.sessionCopy.list(origin, project),
    "sessionCopy:offer": ([project, sessionId, options], origin) =>
      deps.sessionCopy.offer(origin, project, sessionId, options),
    "sessionCopy:read": ([offerId, offset], origin) =>
      deps.sessionCopy.read(origin, offerId, offset),
    "sessionCopy:close": ([offerId], origin) => deps.sessionCopy.close(origin, offerId),
    "sessionCopy:receiveBegin": ([input], origin) => deps.sessionCopy.receiveBegin(origin, input),
    "sessionCopy:receiveAppend": ([receiveId, offset, data], origin) =>
      deps.sessionCopy.receiveAppend(origin, receiveId, offset, data),
    "sessionCopy:receiveFinish": ([receiveId], origin) =>
      deps.sessionCopy.receiveFinish(origin, receiveId),
    "sessionCopy:receiveCancel": ([receiveId], origin) =>
      deps.sessionCopy.receiveCancel(origin, receiveId),
  } satisfies Record<TableChannel, Handler>;
}
