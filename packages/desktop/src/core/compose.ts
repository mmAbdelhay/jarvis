// The core: everything Jarvis is except Electron's own chrome.
//
// Phase 2 runs this in two hosts. Today it is Electron main, in-process;
// later it is also `jarvisd`, under plain Node. So this file, and every
// local file it reaches, imports nothing from electron
// (core/no-electron.test.ts) and reads no process.platform
// (platform-convention.test.ts). Whatever needs either — the window, its
// hosted views, OS notifications, the system browser, relaunching the app —
// is the desktop app's, which attaches it as a DesktopHost (core/host-link.ts)
// through CoreClient (core/core-client.ts) once its window exists.
//
// The body is main.ts's old app.whenReady() composition, moved verbatim and
// in the same order: what started there at a given point still starts at
// that point, and stop() releases children in the order the old
// releaseChildren did.
import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  watch as watchFs,
  writeFileSync,
} from "node:fs";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  lstat,
  open,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, hostname, networkInterfaces, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  createRepositoryTools,
  configuredRepositories,
  checkoutPath,
} from "../repository-tools.js";
import { gitSession } from "../git-session.js";
import { createNodePhoneBrowser } from "../phone-browser-node.js";
import { type CopyContext, createExclusive } from "../copy-common.js";
import { createTransfers } from "../copy-transfers.js";
import { createPhoneAlerts } from "../phone-alerts.js";
import { createPhonePeople, type PhonePeople } from "../phone-people.js";
import { createMemoriesHandlers } from "../phone-memories.js";
import { projectAccess } from "../project-access.js";
import { createOwnTodosHandlers, wipeSyncedTodos } from "../phone-todos.js";
import { createPluginInstaller } from "../phone-setup-plugins.js";
import { createCableUsb, type CableUsb } from "../phone-cable/usb.js";
import { createImageBuilder } from "../phone-image/build.js";
import { createAppFile } from "../apple-device/app-file.js";
import { runTool } from "../apple-device/run.js";
import { bothWays, createAppleLink } from "../apple-device/link.js";
import { createAppleDevices } from "../apple-device/service.js";
import { createPhoneSetup } from "../phone-setup-service.js";
import { createPartsHandlers } from "../phone-parts-channels.js";
import { createPartsChoices } from "../phone-parts-choices.js";
import { createPartsInstaller } from "../phone-parts-install.js";
import { createSecretsHandlers } from "../phone-secrets-channels.js";
import { readPhoneEnv } from "../phone-secrets-env.js";
import { runQuietly } from "../phone-secrets-run.js";
import { createSecretsSource } from "../phone-secrets-source.js";
import { createSecretsStore } from "../phone-secrets-store.js";
import { phoneAccounts } from "../phone-setup-accounts.js";
import { createProjectCopy } from "../project-copy.js";
import { createSessionCopy } from "../session-copy.js";
import { createWorkHandlers, type WorkAgent } from "../work-move.js";
import { createWorkStore } from "../work-store.js";
import { machineName as readMachineName, plainName } from "../machine-name.js";
import { createBroadcaster, type Broadcaster, type PushSink } from "../broadcast.js";
import { createHostLink, type DesktopHost } from "./host-link.js";
import { faviconIntake, type FaviconIntake } from "./favicon-intake.js";
import { createDispatchTable, type DispatchTable, remoteCallOrigin } from "../dispatch.js";
import { type AvatarFetch, createAvatarCache } from "../collab-avatar.js";
import { createPhonePhotos } from "../phone-photo.js";
import { withCollabAudit } from "../collab-audit.js";
import { createCaptionTranslator } from "../call-translate.js";
import { createClaudeTerminal } from "../claude-terminal.js";
import { createCollabCalls } from "./collab-calls.js";
import { createStatusService, type StatusService } from "./collab-status.js";
import { type ChatService, createChatService } from "./collab-chat.js";
import { createPrsService, type PrsService } from "./collab-prs.js";
import { createTasksService, type TasksService, whenTasksUnavailable } from "./collab-tasks.js";
import { createFilesService, type FilesService } from "./collab-files.js";
import { createGiphy, validGiphyKey } from "./giphy.js";
import { type ChatNotifyKind, chatNotification } from "./chat-notify.js";
import {
  type ActivityInput,
  activityOfAlert,
  chatActivity,
  createActivityService,
} from "./collab-activity.js";
import { alertPolicy, type CollabAlert, createOnlineWatch, pushKindOf } from "./collab-alerts.js";
import { createCollabService, randomInviteNonce } from "./collab-service.js";
import { createDiscovery, type Discovery } from "./collab-discovery.js";
import {
  agentConfigDir,
  createRoomsAgents,
  guardMarked,
  guardPresent,
  markGuardSession,
  markRoomCallers,
  sweepRoomConfigs,
  type RoomsAgents,
} from "./rooms-agents.js";
import { createFixGuard, defaultScriptDir } from "./fix-guard.js";
import { createFixPush, type FixPush } from "./fix-push.js";
import { createFixRoomApi, type FixRoomApi } from "./fix-room-api.js";
import { createFixRoomsService, type FixRoomAlert, type FixRoomsService } from "./fix-rooms.js";
import { fixRoomAlertParts, fixRoomUpdate } from "./fix-notify.js";
import { spawnOptions } from "./fix-spawn.js";
import { createFixSessions, type FixSessions } from "./fix-sessions.js";
import { createRoomsApi } from "./rooms-api.js";
import { createRoomsHost, loadPartylineBundle } from "./rooms-host.js";
import { createRoomsMember } from "./rooms-member.js";
import { createRoomsRemote, type RoomsRemote } from "./rooms-remote.js";
import { applyContactDiff } from "./collab-apply.js";
import { createWorkService } from "./collab-work.js";
import { claudeProjectsDir, isClaudeAgent, readSessionTurns } from "./collab-work-transcript.js";
import { createRoomsTunnelHost } from "./rooms-tunnel-host.js";
import { createCoedit } from "./collab-coedit.js";
import { buildUsageHistory, CAPACITY_WINDOW_MS } from "../usage-history.js";
import { TabHost } from "./tab-host.js";
import { handleUtterance, type UtteranceDeps } from "../voice-turn.js";
import { createBlobTable } from "../remote-blob.js";
import { createFileUploadHandler, createFileUploadStore } from "../file-upload.js";
import { createApiExecutor } from "../api-executor.js";
import {
  createVoiceUploadHandler,
  TRANSCODE_TIMEOUT_MS,
  TRANSCRIBE_TIMEOUT_MS,
  type VoiceUploadDeps,
} from "../voice-upload.js";
import { createAuditLog, createBridge, PUSH_TTL_SECONDS } from "@jarvis/remote";
import { createFileSecretStore } from "@jarvis/platform/tracker";
import type { FcmKind } from "@jarvis/wire";
import { createCallAlerts } from "./call-alerts.js";
import { createFirebaseStore, createPushFirebaseSettings } from "./push-firebase.js";
import {
  buildWebManifest,
  createSidecarProxy,
  listenTls,
  listenWeb,
  loadCertificate,
  nodeFs,
  nodeTimers,
} from "@jarvis/remote/listen";
import {
  createPhoneSidecars,
  phoneDatabases,
  phoneDbEnv,
  seedEditorSettings,
} from "./phone-sidecars.js";
import { createRemoteAccess, type PushExtras, type RemoteAccess } from "../remote-access.js";
import { createWebManifestLoader, nodeWebExportFs } from "../web-export.js";
import { disableRemoteOnDisk } from "../remote-idle.js";
import {
  certificateExpiry,
  obtainCertificate,
  findTailscaleCli,
  readTailscaleIps,
  tailnetName,
  tailscaleCliEnv,
  type TailscaleCertDeps,
} from "../tailscale-cert.js";
import { createTailnetPeers, probePeerFile } from "../tailnet-peers.js";
import { disableRelay, enableRelay, readServeStatus, restoreForward } from "../tailnet-guard.js";
import { applyRemoteFromFile, createRemoteTailnetGuard } from "../tailnet-guard-wiring.js";
import { createNotifier } from "../notify.js";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { tailscalePortOf } from "./collab-relays.js";
import { createTailscaleRelay, type TailscaleRelayHandle } from "./tailscale-relay.js";
import {
  removeCloudflareRelay,
  rendezvousProbe,
  setupCloudflareRelay,
  testRelayConnection,
} from "./cloudflare-relay.js";
import {
  type CloudflareMeta,
  createCollabNetworkSettings,
  type PendingRelay,
} from "./collab-network-settings.js";
import { createReviewService } from "../review-service.js";
import { openTodoService } from "../todo-service.js";
import { openTrackerService } from "../tracker-service.js";
import { createTrackerAiFill } from "../tracker-ai-fill.js";
import { createTrackerActionEvents } from "../tracker-action-events.js";
import {
  createKeepAwake,
  IDLE_TIME_COMMAND,
  parseHidIdleSeconds,
  PRESS_SHIFT_COMMAND,
  type KeepAwake,
} from "../keep-awake.js";
import { createSessionTabNamer } from "../session-tab-name.js";
import { createPrTabNamer } from "../pr-tab-namer.js";
import { createChildTracker } from "../child-tracker.js";
import { createDockerFollowers } from "../docker-followers.js";
import { createSetupHandlers } from "../ipc.js";
import { createBrainRooms, lateBrainRooms } from "./rooms-brain.js";
import {
  AgentRegistry,
  attachmentLine,
  ChangeTracker,
  Orchestrator,
  ProviderMonitor,
  ProviderStatusStore,
  recordCapacityHistory,
  SessionManager,
  greetingText,
  projectKeyFromRemote,
  scanDirtyProjects,
  type BrainRooms,
  type CollabProject,
  createReviewPoller,
  DEFAULT_REVIEWS_CONFIG,
} from "@jarvis/core";
import type { Session as CoreSession, TabKind, WorkspaceTab } from "@jarvis/core";
import {
  audioPlayer,
  MacSpeech,
  WindowsSpeech,
  windowsPowerShellPath,
  onPath,
  PiperSpeech,
  RoutedSpeech,
  silentSpeech,
  createBookmarkStore,
  createBrain,
  createCapacityReader,
  createCodeServerExtensionInstaller,
  createCodeServerManager,
  codeServerKey,
  createDbGateManager,
  type DbGateManager,
  createFaviconStore,
  createFsImportDeps,
  readFileTail,
  CHAT_TAIL_BYTES,
  createGitProvider,
  gitIsIgnored,
  gitOriginUrl,
  startCoeditSocket,
  createGitRemoteOps,
  githubTokenEnv,
  createSqliteUsageStore,
  createGitWorktrees,
  createHeadlampManager,
  defaultHeadlampBinary,
  defaultHistoryPath,
  installShellIntegration,
  isBash,
  isPowerShell,
  parseBashHistory,
  parsePowerShellHistory,
  parseZshHistory,
  createKubeContextLister,
  createMetricsReader,
  createPlanCommentStore,
  createPlanFiles,
  createPtySpawner,
  createRealCodeServerSpawner,
  createRealDockerClient,
  createRealShellSpawner,
  shellCommand,
  createSessionImporter,
  listAgentProcesses,
  parseLsofCwd,
  createGhPrState,
  createGhReviews,
  createReviewStore,
  resolveProject,
  transcriptsForProcesses,
  createShellManager,
  createCollection,
  createFolder,
  apiFetch,
  apiMultipart,
  createApiStore,
  createAwsSessionChecker,
  createAwsSessionPoller,
  createRequest,
  deleteEntry,
  dispatcherFor,
  evaluateAssertions,
  fetchOAuth2Token,
  runScript,
  truncateBody,
  listCollections,
  postmanToRequests,
  readCollection,
  readRequest,
  renameFolder,
  renameRequest,
  sendRequest,
  toSnippet,
  writeEnvironment,
  writeImported,
  writeRequest,
  createRealDbGateSpawner,
  createRealHeadlampSpawner,
  createSqliteSessionStore,
  defaultSpeechRunner,
  listInstalledVoices,
  listWindowsVoices,
  defaultVoiceLister,
  loginShellPath,
  randomPassword,
  findFreePort,
  createCodeServerPortStore,
  isPortFree,
  readStatusPage,
  resolveRealZdotdir,
  runCommand,
  runCommandWithLimits,
  transcodeToWhisperWavCommand,
  transcribe,
  waitUntilReady,
  withLocalBin,
  writeAtomically,
  claudeOneShot,
  createGithubClient,
  createSqliteCollabStore,
  probeRelayChallenge,
  writePrivateFileAtomic,
  isWithin,
  sessionFromTranscript,
} from "@jarvis/platform";
import {
  buildWiring,
  createApiHandlers,
  createBookmarksHandlers,
  createChatHandlers,
  createClusterHandlers,
  createDatabaseHandlers,
  createDockerHandlers,
  createEditorHandlers,
  createTerminalHandlers,
  createTranscriptHandler,
  createResumeInTerminalHandler,
  resumeCommandFor,
  createGitHandlers,
  createSettingsHandlers,
  PROVIDER_HEALTH_INTERVAL_MS,
  resolveWithin,
  showEditorTab,
  withOpenFilePayload,
} from "../ipc.js";
import { createSidecarReaper } from "../sidecar-reaper.js";
import { createTerminalFacts } from "./terminal-facts.js";
import {
  activateWhenLocked,
  createStartTimeReader,
  createWorkspaceLock,
  releaseWorkspaceLock,
} from "./workspace-lock.js";
import {
  createNodeWorkspaceFs,
  createWorkspaceSaver,
  restoreWorkspace,
} from "./workspace-persist.js";
import { locateByIp } from "../ip-locate.js";
import {
  createCompletionSource,
  createDirectoryLister,
  createFileReader,
} from "../completion-source.js";
import {
  DEFAULT_AWAKE,
  DEFAULT_CONFIG_PATH,
  DEFAULT_GITHUB_CLIENT_ID,
  DEFAULT_SOUND_VOLUME,
  DEFAULT_TERMINAL,
  collabGithubClientId,
  mergeConfigInPlace,
  rendezvousWsUrl,
  providerAgentListsEqual,
  defaultSessionsScanPath,
  defaultWorkflowsDir,
  effectiveWebPort,
  ensureConfigFile,
  loadConfig,
  type JarvisConfig,
} from "../config.js";
import { connectionsForEnvironment } from "../project-context.js";
import { parseScan, serializeScan } from "../session-scan-cache.js";
import { LOGIN_TERMINAL_DETAIL } from "../login-terminal.js";
import { serialize } from "../serialize.js";
import { validateDraft, writeSettingsFile } from "../settings-io.js";
import { writeDaemonEnabled } from "../daemon/config-file.js";
import { errorMessage, MESSAGES, PRIMARY_LANGUAGE } from "../messages.js";
import { createPaneScreens } from "../pane-screen.js";
import { createPaneClaudeLookup } from "../pane-claude-session.js";
import {
  createPaneAgentLookup,
  listCodexRollouts,
  parseChildPids,
  parseLsofFileNames,
} from "../pane-agent-session.js";
import { createPaneAttach, createPaneAttachCwd } from "../pane-attach.js";
import { createAgentAttach } from "../agent-attach.js";
import { createAgentChatHandlers } from "../agent-chat-doc.js";
import { createAgentControls } from "../agent-controls.js";
import { createAgentSuggest } from "../agent-suggest.js";
import { createAgentViewHandlers } from "../agent-view.js";
import { createOfficeActivity, createOfficeViewing } from "../office-activity.js";
import { createOfficeScreen } from "../office-screen.js";
import { createClaudeViewHandlers, createClaudeViewNotifier } from "../claude-view.js";
import { createPaneAttention } from "../pane-attention.js";
import { createDictation, createDictationRecorder, WhisperMissingError } from "../dictation.js";
import { createMicGuard } from "../mic-guard.js";
import { createRecorderDeps, Recorder } from "../recorder.js";
import { capacityReport, startupReport } from "../startup.js";
import { createTerminalFitOverrides } from "../terminal-fit-overrides.js";

/** The `performance:` section states its timeouts in minutes, because that is
 *  the unit anybody reasons about "leave a tab alone for a while" in. Every
 *  consumer wants milliseconds. */
const MINUTE_MS = 60_000;

/** How often the idle sweeps run. Both are cheap — one walks the tab list,
 *  the other a map of at most a handful of child processes — so a minute is
 *  frequent enough to be responsive and rare enough to be invisible. It also
 *  bounds how far past its timeout anything can live: a tab set to suspend
 *  after fifteen minutes goes at fifteen, plus up to one. */
const SWEEP_INTERVAL_MS = 60_000;
/** How long shutdown() waits for killed Terminal shells to exit. */
const SHELL_EXIT_WAIT_MS = 3_000;

/** setTimeout that rejects as soon as `signal` aborts (the GitHub client
 *  maps the rejection to its own "aborted" error). */
function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("aborted"));
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("aborted"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** How long the chip row's runtime probe waits for `node -v` before giving
 *  up on it. A hung shim (a broken version manager, a stalled
 *  network-mounted directory) must resolve `undefined`, not leave chips()
 *  pending forever — an absent chip beats one that never appears. */
const NODE_VERSION_PROBE_TIMEOUT_MS = 2000;

/**
 * `node -v` run inside `cwd` — the chip row's runtime probe. Spawned with
 * an explicit `cwd` rather than through the shared `runCommand` (which has
 * no cwd of its own and would report this process's own directory for
 * every pane): a version manager whose `node` shim reads the directory
 * (Volta, an `.nvmrc`-aware wrapper) only answers correctly when the
 * working directory it sees is the pane's, not Jarvis's. Resolves
 * `undefined` on a non-zero exit, any spawn failure, or a timeout — never
 * an error surfaced in a terminal, and never a promise left pending.
 */
function nodeVersionIn(cwd: string): Promise<string | undefined> {
  return new Promise((resolvePromise) => {
    let settled = false;
    const finish = (result: string | undefined) => {
      if (settled) return;
      settled = true;
      resolvePromise(result);
    };

    try {
      const child = spawn("node", ["-v"], { cwd, stdio: ["ignore", "pipe", "ignore"] });
      const timer = setTimeout(() => {
        // Kill it rather than leave it running unattended: a stuck probe
        // is not this pane's business to keep alive once it has stopped
        // being worth waiting for.
        child.kill();
        finish(undefined);
      }, NODE_VERSION_PROBE_TIMEOUT_MS);

      let stdout = "";
      child.stdout.on("data", (data: Buffer) => {
        stdout += data.toString();
      });
      child.on("error", () => {
        clearTimeout(timer);
        finish(undefined);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        finish(code === 0 ? stdout.trim() : undefined);
      });
    } catch {
      finish(undefined);
    }
  });
}

/** What a voice preview says. The greeting itself, so the sample is the
 *  sentence the user will actually hear every morning rather than a neutral
 *  line that hides how the voice handles it. */
/** How the Piper engine appears in the voice picker. */
const PIPER_VOICE = "Alan (neural)";
/** And its Arabic model, which off darwin is the only Arabic voice there is.
 *  Named for the picker the same way — the user is choosing a voice, not an
 *  engine. */
const PIPER_ARABIC_VOICE = "Kareem (neural)";

const VOICE_SAMPLE = {
  en: "Good evening sir, how can I help you today?",
  ar: "مساء الخير يا سيدي، كيف أقدر أساعدك اليوم؟",
};

export type CoreDeps = {
  /** process.platform, read once at the edge (platform-convention.test.ts). */
  platform: NodeJS.Platform;
  /** Where the browser client's web export lives. Read lazily, once. */
  webExportDir(): string;
  /** The partyline rooms host bundle (partylineBundlePath). Absent: rooms are off. */
  partylineBundle?(): string;
  /** The jarvis-coedit .vsix (coeditExtensionPath), installed into code-server on first start. */
  coeditExtension?(): string;
  /** The bundled Cloudflare relay Worker (relayWorkerPath). Absent: relay setup is off. */
  relayWorker?(): string;
  /** The folder with the phone image's recipes (phoneRecipesPath). Absent: none can be built. */
  phoneRecipes?(): string;
  /** This Jarvis's version, whose iPhone and iPad app is installed. Absent: none is offered. */
  version?(): string;
};

/** What createCore builds. The Electron host never holds this directly: it
 *  is wrapped by inProcessCoreClient (core-client.ts), the same CoreClient a
 *  socket adapter implements. */
export type Core = {
  /** The embedded Tailscale relay: Settings awaits ensure() before setNetwork({network: "tailscale"}). */
  tailscaleRelay: TailscaleRelayHandle;
  /** Whether this launch created jarvis.yaml — the first-run setup screen. */
  firstRun: boolean;
  /** The settings the desktop app's own Electron objects read, live. */
  hostConfig(): { allowPopups: boolean; suspendTabsAfterMs: number };
  /** Every request handler, keyed by channel. */
  dispatch: DispatchTable;
  broadcast: Broadcaster;
  /** The Workspace's tab state. */
  tabs: TabHost;
  /** Where hosted pages' favicons land, as base64 (favicon-intake.ts) — the
   *  cache bookmarks read. */
  favicons: FaviconIntake;
  /** Hands the core a desktop app's window, pages and OS services. Returns
   *  the detach. */
  attachHost(host: DesktopHost): () => void;
  /** Every push for the attached app's renderer, in order. */
  onPush(listener: PushSink): () => void;
  /** Push-to-talk: the hotkeys and the mic button drive the same pair. */
  voiceControl: { start(): void; stop(): void };
  /** DbGate's BASIC_AUTH answer, for Electron's login challenge. */
  dbgateCredentialFor: DbGateManager["credentialFor"];
  /** Starts the remote bridge's lifecycle. Fired and forgotten. */
  startRemote(): void;
  /** Applies the file's `remote:` section to the bridge again — after the
   *  app's own in-process core let go of the ports jarvisd's bridge could
   *  not take at its start (Task 23's switch to the daemon). */
  reapplyRemote(): Promise<void>;
  /** Writes `daemon.enabled` through the core's own serialized config
   *  writer — the Settings toggle's write, in whichever core is live. */
  setDaemonEnabled(enabled: boolean): Promise<void>;
  /** Task 23's turn-on, before jarvisd's core opens the Tracker's store:
   *  this core's Tracker stops taking actions and waits (bounded) for the
   *  running ones, which jarvisd would otherwise fail at its open. */
  pauseTrackerActions(): Promise<void>;
  /** The turn-on failed: this core's Tracker takes actions again. */
  resumeTrackerActions(): void;
  /** The greeting, the startup health line and the capacity report —
   *  once the window has loaded. */
  announceStartup(): Promise<void>;
  /** Releases every child this process started. Idempotent. */
  stop(): void;
  /** The daemon's graceful stop: the remote bridge (and its web listener)
   *  is stopped and awaited first, so no remote client acts on a sidecar or
   *  a terminal mid-teardown; then stop() releases the sidecars and, after
   *  them, the ptys, in releaseChildren's order; then the bridge's and the
   *  uploads' own stops are awaited, and the Terminal shells' exits (for at
   *  most SHELL_EXIT_WAIT_MS); last, the session store is closed.
   *  Idempotent, like stop(). */
  shutdown(options?: { processExiting?: boolean }): Promise<void>;
};

/** writeConfig's third input: the background toggle's one key. */
type DaemonToggle = { daemonEnabled: boolean };

function isDaemonToggle(input: unknown): input is DaemonToggle {
  return (
    typeof input === "object" &&
    input !== null &&
    typeof (input as { daemonEnabled?: unknown }).daemonEnabled === "boolean"
  );
}

export async function createCore(deps: CoreDeps): Promise<Core> {
  const { platform } = deps;
  // First run on a machine writes the file it is about to read. Without
  // this, loadConfig throws ENOENT and main.ts's startup handler turns it
  // into "Jarvis failed to start" — which is what every
  // downloaded build did, on every machine but the one it was built on.
  // Whether this launch created the config file. The first-run setup screen
  // opens for it — and for a missing required prerequisite, which is the
  // other way a machine can have nothing to run an agent with.
  const firstRun = await ensureConfigFile(DEFAULT_CONFIG_PATH);
  const config = await loadConfig();
  const registry = new AgentRegistry(config.registry);

  const providerStore = new ProviderStatusStore(registry.list());
  // Every capacity reading the panel shows, kept for the Dashboard's
  // history chart. Its own table in sessions.db (usage-store.ts).
  const usageStore = createSqliteUsageStore(config.sessionsDbPath);
  recordCapacityHistory(providerStore, usageStore);
  // agentEnv is declared here, ahead of the capacity reader that closes
  // over it; the comment explaining it sits with the health check below,
  // which is what it was first built for.
  let agentEnv: NodeJS.ProcessEnv = withLocalBin(process.env, platform, homedir());
  const agentEnvReady = loginShellPath(process.env, platform)
    .then((path) => {
      if (path !== undefined) {
        agentEnv = withLocalBin({ ...process.env, PATH: path }, platform, homedir());
      }
    })
    .catch(() => undefined);
  // jarvisd in the phone's own Linux: `jarvis-phone run` sets this.
  const isPhone = process.env["JARVIS_PHONE"] === "1";
  // Only there: elsewhere the phoneBrowser:* channels answer "not available".
  const phoneBrowser = isPhone
    ? createNodePhoneBrowser(
        homedir(),
        () => config.projects,
        (request) => broadcast.send("phone:openRequest", request),
      )
    : undefined;
  // Editor and database pages for the app on this phone, in place of the bridge's https proxy.
  const phoneSidecars = isPhone
    ? await createPhoneSidecars({ log: (line) => console.error(line) })
    : undefined;
  // Under proot a first start of code-server or DbGate takes far longer than on a laptop.
  const sidecarReady = isPhone ? (url: string) => waitUntilReady(url, 90_000) : waitUntilReady;
  // Free, all three sources — a snapshot file, Codex's own logs, one `gh`
  // call — never a billed query; see capacity-reader.ts. `gh` runs with
  // agentEnv (the login-shell PATH), so the first refresh waits for it.
  const readCapacity = createCapacityReader({
    run: (command, args) => runCommand(command, args, agentEnv),
    platform,
  });
  const providers = new ProviderMonitor({
    agents: registry.list(),
    store: providerStore,
    readCapacity,
    readHealth: (vendor) => readStatusPage(vendor),
  });

  // Started, never awaited — ruling R35: nothing that touches the network
  // may sit between app-ready and the window existing. The health poll is
  // free, and so is the capacity refresh now (a snapshot file per account);
  // it still happens once here, at launch, and on the panel's refresh
  // button. There is no capacity interval anywhere in this file.
  void providers.refreshHealth();
  const capacityPromise = agentEnvReady
    .then(() => providers.refreshCapacity())
    .catch((error) => {
      console.error(`Provider capacity refresh failed: ${errorMessage(error)}`);
    });

  // Started, not awaited: the health probe (bounded per-agent in
  // @jarvis/core, but still a network of spawned processes) must never
  // hold up the window appearing. The `.catch` is attached immediately —
  // not after some later `await` — so that if this promise settles after
  // the outer try/catch has already run dialog.showErrorBox/app.quit()
  // for an unrelated startup failure, it cannot surface as an unhandled
  // rejection; checkAgent itself never rejects, so this is a safety net.
  // An agent's command is resolved on PATH, and a GUI app's PATH is
  // /usr/bin:/bin:/usr/sbin:/sbin — not where Homebrew or npm put
  // `claude`. Left inherited, every agent was reported broken here and no
  // session could start, in installed builds only; from a terminal it all
  // worked, which is exactly why it hid for so long.
  //
  // Started, never awaited: asking a login shell for its PATH costs a
  // shell start, and a heavy .zshrc between app-ready and the window is
  // its own regression (ruling R35). Both readers below take the answer
  // late — the spawner when somebody starts a session, the health check
  // by awaiting this promise, which it can afford because its own line is
  // already deferred behind the greeting.
  // ~/.local/bin on both branches: it is where the prerequisites screen
  // links what it installs, and macOS's PATH does not carry it even in a
  // login shell — so without this the app cannot find a tool it installed
  // itself a minute earlier. See withLocalBin.

  const reportPromise = agentEnvReady
    .then(() => startupReport(registry, (command, args) => runCommand(command, args, agentEnv)))
    .catch((error) => {
      console.error(`Startup health check failed: ${errorMessage(error)}`);
      return { healthy: [], broken: [], message: "" };
    });
  // Beside jarvis.yaml, created (directory included) on first use — see
  // config.ts's defaultSessionsDbPath() note. SessionManager upserts a
  // row into this store on every state transition it already emits a
  // change event for, so history persistence needs no separate polling.
  const sessionStore = createSqliteSessionStore(config.sessionsDbPath);
  // A pty, not pipes: an interactive coding agent checks whether stdin is
  // a TTY and, finding a pipe, exits after three seconds having decided it
  // was handed a single non-interactive prompt. See createPtySpawner.
  // Set once the rooms host exists (further down); the spawner reads it at spawn time.
  let roomsAgents: RoomsAgents | undefined;
  // On the phone, terminals and agents also get the variables sent from the laptop.
  const spawnEnv = (): NodeJS.ProcessEnv =>
    isPhone ? { ...agentEnv, ...readPhoneEnv(homedir()) } : agentEnv;
  // Set once the fix-room services exist (further down); unset, no session gets fix args.
  let fixSessionsRef: FixSessions | undefined;
  let fixRoomsRef: FixRoomsService | undefined;
  let fixRoomApiRef: FixRoomApi | undefined;
  let fixPushRef: FixPush | undefined;
  const sessions = new SessionManager(
    createPtySpawner(spawnEnv, {
      // A session connected to a fix room also gets its own guard settings and room config;
      // every other session spawns exactly as before (fix-spawn.ts).
      ...spawnOptions(
        () => roomsAgents,
        () => fixSessionsRef,
      ),
    }),
    sessionStore,
  );

  // Sessions Jarvis did not spawn — the ones started by typing an agent
  // into a terminal, which on this machine outnumber the recorded ones
  // twenty to one — exist only as JSONL transcripts on disk. The importer
  // reads them into the same table. The two writers converge on one row
  // per session rather than fighting, because agents are now spawned with
  // --session-id (pty.ts) and so write their transcripts under the id
  // SessionManager already minted.
  const sessionImporter = createSessionImporter({
    ...createFsImportDeps(),
    now: () => Date.now(),
    store: sessionStore,
    // Read per file rather than captured once: a session can start
    // between two files, and the importer must never write live state
    // for one SessionManager is running.
    ownedIds: () => new Set(sessions.list().map((session) => session.id)),
    get agents() {
      return registry.list();
    },
    // Where an agent that names no configDir is looked for — which is
    // every agent in the config Jarvis writes on first run.
    home: homedir(),
    projects: config.projects,
    // Excluded by path: these are the brain talking to itself, and
    // imported they would outnumber real sessions two to one.
    brainCwd: config.brain.cwd,
    importWindowDays: config.sessions.importWindowDays,
    log: (message) => console.log(message),
  });
  // Started, not awaited — the same reasoning as the health probe above:
  // a scan of the transcript directories must never hold up the window
  // appearing, and the .catch is attached immediately so a late failure
  // cannot surface as an unhandled rejection.
  void sessionImporter
    .start()
    .then((imported) => {
      if (imported > 0) console.log(`Imported ${imported} session transcripts.`);
    })
    .catch((error) => {
      console.error(`Session import failed: ${errorMessage(error)}`);
    });
  // What plays a synthesised WAV. Probed once here rather than per
  // utterance — see audioPlayer.
  const player = audioPlayer(platform, (command) => onPath(command, process.env));

  // The operating system's own voices, where it has any. On darwin they are
  // the fallback for anything Piper is not speaking, and on Windows the
  // same: System.Speech is present on every install. Linux has neither —
  // no voice engine ships on every machine — and constructing something
  // there would only produce a speech object whose every utterance rejects.
  //
  // That rejection was not theoretical: with Piper absent, the greeting hit
  // `say`, and announceSpeaking awaited a promise nobody caught.
  const voices = {
    arabicVoice: config.voice.arabicVoice,
    englishVoice: config.voice.englishVoice,
  };
  const systemSpeech =
    platform === "darwin"
      ? new MacSpeech(voices, defaultSpeechRunner, defaultVoiceLister)
      : platform === "win32"
        ? new WindowsSpeech(voices, defaultSpeechRunner, windowsPowerShellPath(process.env))
        : undefined;

  // Piper only if it is actually installed. Configured-but-absent must fall
  // back rather than leave the app silent: the model is a 60MB download the
  // user may not have made yet, and being mute is a worse failure than
  // sounding synthetic.
  const piperReady =
    config.voice.engine === "piper" &&
    existsSync(config.voice.piperBinary) &&
    existsSync(config.voice.piperModel);
  if (config.voice.engine === "piper" && !piperReady) {
    console.log(
      `Piper is configured but not installed (${config.voice.piperBinary}, ${config.voice.piperModel})` +
        `${systemSpeech === undefined ? " — nothing else here can speak." : " — using the system voices."}`,
    );
  }

  // Arabic. A Piper model speaks one language, so the Arabic voice is its
  // own model — and on a platform with no system voices it is the only
  // thing that can say an Arabic sentence at all.
  const arabicPiperReady =
    existsSync(config.voice.piperBinary) && existsSync(config.voice.piperArabicModel);
  const arabicSpeech =
    systemSpeech ??
    (arabicPiperReady
      ? new PiperSpeech({
          binary: config.voice.piperBinary,
          model: config.voice.piperArabicModel,
          player,
        })
      : silentSpeech(() => {
          // Never silence with no explanation: the feature says why rather
          // than appearing broken.
          //
          // Which explanation depends on what is actually missing. With
          // Piper installed and only the Arabic model absent, the Arabic
          // model is the thing to go and get. With Piper absent entirely
          // this object is the whole of speech — English included — and
          // naming the Arabic model would send the user to fix something
          // that is not the problem.
          const piperInstalled = existsSync(config.voice.piperBinary);
          broadcast.send("turn:new", {
            role: "assistant",
            text: piperInstalled
              ? MESSAGES.arabicVoiceUnavailable(PRIMARY_LANGUAGE)
              : MESSAGES.noVoiceInstalled(PRIMARY_LANGUAGE),
            language: PRIMARY_LANGUAGE,
            at: Date.now(),
          });
        }));

  /**
   * Speaks, and tells the renderer while it is happening.
   *
   * The Dashboard's presence indicator reports what Jarvis is doing, and
   * "speaking" is the one state the renderer cannot work out for itself:
   * the text arrives as a turn, but how long it takes to say is known only
   * here. Announced around every utterance rather than guessed from the
   * length of the text.
   */
  const announceSpeaking = async (text: string, language: "ar" | "en"): Promise<void> => {
    broadcast.send("voice:speaking", true);
    try {
      await speech.speak(text, language);
    } catch (error) {
      // A voice that cannot speak is not a reason to take the process down.
      // Every caller of this is fire-and-forget — the greeting, a reply, a
      // capacity report — so a rejection here reached nobody's catch and
      // surfaced as an UnhandledPromiseRejectionWarning, which under
      // --unhandled-rejections=strict would be a crash. The turn is already
      // on screen; only the audio is missing, and that is what is logged.
      console.error(`Speech failed (${language}): ${errorMessage(error)}`);
    } finally {
      broadcast.send("voice:speaking", false);
    }
  };

  const speech = piperReady
    ? new RoutedSpeech(
        new PiperSpeech({
          binary: config.voice.piperBinary,
          model: config.voice.piperModel,
          player,
        }),
        arabicSpeech,
      )
    : (systemSpeech ?? arabicSpeech);
  const git = createGitProvider();
  const changeTracker = new ChangeTracker({ git, sessions });

  // Started here, awaited only once the window has loaded: the greeting
  // wants it, and nothing else does, so it runs alongside window creation
  // instead of in front of it.
  //
  // Its own provider, with a 3s timeout rather than the default 30s. A
  // project that cannot be read that fast is simply left out of the
  // greeting — the alternative is a greeting held back half a minute by
  // one unresponsive repository, which is a worse answer than an
  // incomplete one.
  const dirtyProjects = scanDirtyProjects(config.projects, createGitProvider(3_000)).catch(
    (error) => {
      console.error(`Launch scan failed: ${errorMessage(error)}`);
      return [];
    },
  );
  // A session starting/finishing/dying re-triggers a refresh too, but
  // that subscription lives in buildWiring's onSessionsChange handler
  // below (ruling P16: this used to be subscribed here *and* there —
  // every session transition fired two refreshes, and this copy was
  // never unsubscribed, unlike wiring's own teardown in `stop()`). Only
  // the initial refresh, before wiring exists, stays here.
  void changeTracker.refresh();

  // Task 16's writer: every refresh (the initial one above, wiring's
  // per-session-change and 5s-interval refreshes below, and the ones
  // git:setStaged/git:commit trigger through createGitHandlers) ends
  // here, recording each session's counts against its own row so
  // history keeps them after the session and its live ChangeTracker
  // entry are gone (P21). A session reaching "done"/"dead" itself fires
  // a sessions:update, which wiring's onSessionsChange handler turns
  // into an immediate (not merely the next 5s tick) refreshChanges()
  // call — so the counts persisted here for a session that just ended
  // are its last *live* snapshot, taken right as it tore down, not a
  // stale interval sample.
  changeTracker.onChange((changes) => {
    for (const entry of changes) {
      sessionStore.updateGit(entry.sessionId, {
        branch: entry.branch,
        insertions: entry.insertions,
        deletions: entry.deletions,
        changedFiles: entry.files,
      });
    }
  });

  // Shared with the terminal's two AI actions below (TerminalHandlerDeps.brain)
  // — one brain, one account attribution, rather than a second SDK session
  // with its own onUsage wiring.
  const brain = createBrain({
    ...config.brain,
    onUsage: (agentId, reading) => providers.recordPiggyback(agentId, reading),
  });

  // The room tools reach the rooms service, which is built far below (after collab).
  let brainRooms: BrainRooms | undefined;
  // Worktrees live beside sessions.db, under the config directory —
  // outside every repository, so none shows up in a main checkout's
  // Changes view. Wired even when the mode is off: a session the user
  // explicitly asks to isolate still gets one, and the Changes view needs
  // these to merge one back or remove it.
  const sessionWorktrees = createGitWorktrees({
    root: join(dirname(config.sessionsDbPath), "worktrees"),
  });
  const orchestrator = new Orchestrator({
    brain,
    registry,
    sessions,
    git,
    changes: () => changeTracker.snapshot(),
    speak: (text, language) => announceSpeaking(text, language),
    projects: config.projects,
    worktrees: { mode: config.sessions.worktrees ?? "off", ops: sessionWorktrees },
    providers: {
      snapshot: () => providers.snapshot(),
      refresh: () => providers.refreshCapacity({ force: true }),
    },
    rooms: lateBrainRooms(() => brainRooms),
  });
  const favicons = createFaviconStore(join(homedir(), ".config/jarvis/favicons"));

  // Rebuilding a suspended tab is not always just reloading its URL. A
  // hosted app's sidecar may have been stopped underneath it by the reaper
  // below and will come back on a different free port, so the address it
  // was suspended holding points at nothing. Only the handler that owns
  // that manager can say where it went.
  //
  // Assigned rather than passed, because every one of those handlers is
  // built from `workspace` and so cannot exist before it. TabHost only
  // ever calls this from a click, long after startup has finished.
  let resumeHostedApp: ((tab: WorkspaceTab) => Promise<string | undefined>) | undefined;

  // The Workspace's tabs — the core's own state, which the phone reads and
  // opens terminals in as much as the desktop does (core/tab-host.ts).
  const workspace = new TabHost({
    resumeUrl: (tab) =>
      resumeHostedApp === undefined ? Promise.resolve(undefined) : resumeHostedApp(tab),
  });

  // The desktop app's end: its window's state, its pages and its OS
  // services. The app attaches itself through CoreClient once its window
  // exists; until then — and for good, in a headless daemon — `host`
  // answers for an app that is not there (host-link.ts).
  const hostLink = createHostLink();
  const host = hostLink.host;

  // Asked once, at startup: every sidecar below is a binary resolved on
  // PATH — `code-server`, `dbgate-serve`, `docker`, and the exec
  // credential plugin a kubeconfig names (aws, gcloud, kubelogin). A GUI
  // app's PATH is `/usr/bin:/bin:/usr/sbin:/sbin`, so none of them are
  // findable in an installed build; from a terminal they all are, which
  // is why this only ever broke for the packaged app. Undefined when the
  // shell could not be asked, in which case the inherited environment
  // stands — right for a Jarvis launched from a terminal.
  // The same lookup the agents above started; awaited here because the
  // sidecars are wired now and want a concrete environment.
  await agentEnvReady;
  // A getter, never `agentEnv` itself.
  //
  // agentEnv starts as process.env and is replaced when loginShellPath()
  // answers — which happens after startup, deliberately, because asking
  // costs a login shell and a heavy profile would sit between app-ready and
  // the window. Capturing the value here captured whatever was there before
  // that answer arrived, which for a launcher-started app is a PATH with no
  // Homebrew, npm, nvm or ~/.local/bin in it. Every sidecar below then
  // resolved its binary against that stripped-down PATH for the rest of the
  // session, and the Editor, Database, Cluster and Docker tabs failed with
  // "could not open" on a machine where the binary was installed and on
  // PATH in every terminal.
  //
  // It was a race, which is why it looked intermittent: the same build
  // worked when launched from a terminal (whose PATH is already the user's)
  // and failed from a desktop launcher. createPtySpawner has taken a getter
  // for exactly this reason since it was written; these did not.
  const env = (): NodeJS.ProcessEnv => agentEnv;

  // One code-server process per project, started lazily the first time
  // its editor is opened. Jarvis-managed profile directories, separate
  // from anywhere the user's own VS Code (if any) keeps its own settings.
  const codeServerRoot = join(homedir(), ".config/jarvis/code-server");
  if (isPhone) seedEditorSettings(join(codeServerRoot, "user-data"));
  const codeServer = createCodeServerManager({
    spawn: createRealCodeServerSpawner(
      env,
      platform,
      phoneSidecars && { hashedPassword: phoneSidecars.editorSecret },
    ),
    findFreePort,
    waitUntilReady: sidecarReady,
    userDataDir: join(codeServerRoot, "user-data"),
    extensionsDir: join(codeServerRoot, "extensions"),
    prepare: createCodeServerExtensionInstaller(env, platform, {
      vsix: () => deps.coeditExtension?.(),
      userDataDir: join(codeServerRoot, "user-data"),
      extensionsDir: join(codeServerRoot, "extensions"),
      log: (line) => console.error(`[coedit] ${line}`),
    }),
    // Each editor root goes back to the port it had, because code-server
    // keeps workspace trust, layout and open tabs per browser origin, and
    // the port is part of the origin. See CodeServerPortStore.
    portMemory: {
      store: createCodeServerPortStore(join(codeServerRoot, "ports.json")),
      isPortFree,
    },
  });
  const editor = createEditorHandlers({
    codeServer,
    projects: config.projects,
    editors: config.editors,
    repositoryRoots: (key) =>
      configuredRepositories(config, key).map((r) => ({
        name: r.name,
        path: () => checkoutPath(r.path),
      })),
    realPath: (path) => realpathSync(path),
    language: PRIMARY_LANGUAGE,
  });

  // One DbGate process per project, on the same terms as code-server:
  // started lazily, reused, killed on quit. Each gets its own workspace
  // directory so a project's saved connections stay its own, and the
  // connections declared in jarvis.yaml are seeded into it at spawn.
  const dbgateRoot = join(homedir(), ".config/jarvis/dbgate");
  const dbgate = createDbGateManager({
    spawn: createRealDbGateSpawner(env, platform),
    findFreePort,
    waitUntilReady: sidecarReady,
    ensureDir: async (path) => {
      await mkdir(path, { recursive: true });
    },
    workspaceRoot: dbgateRoot,
    connectionsFor: (project) =>
      connectionsForEnvironment(config, project) ?? (isPhone ? phoneDatabases(existsSync) : []),
    // Not the getter above: this one is read for `passwordEnv` lookups, not
    // to resolve a binary, and the variables it reads are the same in both.
    // Only PATH is late.
    env: isPhone ? phoneDbEnv(process.env) : process.env,
    randomPassword,
  });
  // The first-run prerequisites screen. `env` is the getter for the same
  // reason the sidecars take one: the login shell's PATH arrives after
  // startup, and checking against the pre-answer environment would report
  // every tool missing and offer to install what is already there.
  const setup = createSetupHandlers({
    platform,
    arch: process.arch,
    env,
    home: homedir(),
    fileExists: (path) => existsSync(path),
    onOutput: (output) => broadcast.local("setup:output", output),
    installDeps: (onOutput, signal) => ({
      onOutput,
      home: homedir(),
      run: (command, args, emit) =>
        new Promise<number>((resolve) => {
          const child = spawn(command, [...args], {
            stdio: ["ignore", "pipe", "pipe"],
            env: env(),
          });
          for (const stream of [child.stdout, child.stderr]) {
            stream?.setEncoding("utf8");
            stream?.on("data", (chunk: string) => emit(chunk));
          }
          // A missing binary arrives as an async "error", not a throw.
          child.on("error", (error) => {
            emit(`${error.message}\n`);
            resolve(1);
          });
          child.on("close", (code) => resolve(code ?? 1));
          // The watchdog gave up on it: stop the process, not just the wait.
          signal.addEventListener("abort", () => child.kill(), { once: true });
        }),
      download: async (url, dest) => {
        await mkdir(dirname(dest), { recursive: true });
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`${url} returned ${response.status}`);
        await writeFile(dest, Buffer.from(await response.arrayBuffer()));
      },
      extract: async (url, dest) => {
        await mkdir(dest, { recursive: true });
        const archive = join(dest, basename(new URL(url).pathname));
        const response = await fetch(url, { signal });
        if (!response.ok) throw new Error(`${url} returned ${response.status}`);
        await writeFile(archive, Buffer.from(await response.arrayBuffer()));
        // tar is on every macOS and Linux, and on Windows since 1803.
        await new Promise<void>((resolve, reject) => {
          const child = spawn("tar", ["-xf", archive, "-C", dest], { stdio: "ignore" });
          child.on("error", reject);
          child.on("close", (code) =>
            code === 0 ? resolve() : reject(new Error(`tar exited with code ${code}`)),
          );
        });
        await rm(archive, { force: true });
        // Where the contents actually landed, which is what this is
        // documented to return. Every piper release is a tarball with one
        // top-level `piper/` directory, so the binary sits at
        // dest/piper/piper; returning dest linked the *directory* into
        // ~/.local/bin, where it existed, read as installed, and could not
        // be run.
        const entries = await readdir(dest, { withFileTypes: true });
        const only =
          entries.length === 1 && entries[0]?.isDirectory() === true ? entries[0].name : undefined;
        return only === undefined ? dest : join(dest, only);
      },
      link: async (from, to) => {
        await mkdir(dirname(to), { recursive: true });
        await rm(to, { force: true });
        await symlink(from, to);
      },
      locate: async (command) => {
        const { code, stdout } = await runCommand("sh", ["-lc", `command -v ${command}`], env());
        const found = stdout.trim();
        return code === 0 && found !== "" ? found : undefined;
      },
    }),
  });
  const database = createDatabaseHandlers({
    dbgate,
    projects: config.projects,
    language: PRIMARY_LANGUAGE,
  });

  const headlamp = createHeadlampManager({
    spawn: createRealHeadlampSpawner(env, undefined, platform),
    findFreePort,
    waitUntilReady,
    listContexts: createKubeContextLister(join(homedir(), ".kube/config")),
    clusters: config.clusters,
    // The per-OS default lives here rather than in config.ts: resolving it
    // there would mean config parsing reading process.platform, and every
    // headlamp assertion in its tests would then hold only on the OS the
    // test happened to run on.
    binary: config.headlamp.binary ?? defaultHeadlampBinary(platform, process.env),
    kubeconfigPath: join(homedir(), ".kube/config"),
  });
  const checkAwsSession = createAwsSessionChecker(env);
  const awaitAwsSession = createAwsSessionPoller(checkAwsSession);
  // Same reasoning as headlamp above: `docker` lives wherever the login
  // shell's PATH puts it (Homebrew, OrbStack, Docker Desktop's shim), not
  // wherever a GUI-launched process's PATH puts it.
  const dockerClient = createRealDockerClient(env, platform);

  // Terminal autocomplete's shell integration, installed before the first
  // shell can be started. It writes a Jarvis-owned wrapper — a ZDOTDIR
  // directory for zsh, an rcfile for bash — whose contents chain to the
  // user's real dotfiles; ~/.zshrc, ~/.profile and friends are read and
  // never modified. Undefined means no integration — disabled, a shell
  // neither wrapper knows, or unwritable — and the terminal then behaves
  // exactly as it did before this feature existed.
  const completionEnabled = config.terminal.completion.enabled;
  // On Windows `$SHELL` is either absent or an MSYS path that ConPTY cannot
  // start, so the shell the tab will really run is the one shellCommand
  // picks — and the integration has to be chosen for *that*, not for a
  // variable this process happened to inherit.
  const shell = platform === "win32" ? shellCommand(process.env, platform) : process.env["SHELL"];
  const zdotdir = join(homedir(), ".config/jarvis/zdotdir");
  const bashDir = join(homedir(), ".config/jarvis/bash");
  const powerShellDir = join(homedir(), ".config/jarvis/powershell");
  await mkdir(zdotdir, { recursive: true }).catch(() => undefined);
  await mkdir(bashDir, { recursive: true }).catch(() => undefined);
  await mkdir(powerShellDir, { recursive: true }).catch(() => undefined);
  await mkdir(dirname(config.terminal.completion.commandLogPath), { recursive: true }).catch(
    () => undefined,
  );
  const installedIntegration = await installShellIntegration({
    shell,
    enabled: completionEnabled,
    zdotdirDir: zdotdir,
    bashDir,
    powerShellDir,
    realZdotdir: resolveRealZdotdir(process.env, zdotdir, homedir()),
    home: homedir(),
    write: (path, contents) => writeFile(path, contents, "utf8"),
  });

  // One login shell per Terminal tab, under a real pty. Unlike the editor
  // and the database this hosts no page and opens no port: the tab has no
  // view at all, and its screen is drawn by the renderer's own xterm.
  const shells = createShellManager({
    spawn: createRealShellSpawner(
      isPhone ? () => ({ ...process.env, ...readPhoneEnv(homedir()) }) : process.env,
      {
        ...(installedIntegration ?? {}),
        // Only worth writing when a wrapper that reads it is installed.
        commandLog:
          installedIntegration === undefined
            ? undefined
            : config.terminal.completion.commandLogPath,
      },
      platform,
    ),
  });

  // Subscribed once here rather than inside terminal:attach, because a
  // subscription created per attach can only ever have one subscriber —
  // see the ShellManager change. Every pane's output flows whether or not
  // anything has asked for a backlog.
  shells.onOutput(({ paneKey, chunk, offset }) =>
    broadcast.send("terminal:data", { paneKey, chunk, offset }),
  );
  shells.onShellExit(({ paneKey, code }) => broadcast.send("terminal:exit", { paneKey, code }));
  // Every pane's output rendered as its screen, for the Reviews idle reader
  // (Claude Code's raw redraw stream is not readable as lines).
  const paneScreens = createPaneScreens(shells);

  // The history file, and the parser that matches it.
  //
  // config.ts defaults this to zsh's HISTFILE and knows nothing about the
  // host — deliberately, so its tests hold on both platforms. Comparing
  // against DEFAULT_TERMINAL is how a caller tells "the user never wrote
  // this key" from "the user wrote it and it happens to match", which is
  // exactly what that export exists for. Only the former is overridden: a
  // path the user actually chose is theirs.
  //
  // The parser has to follow the file. zsh's reads a bash history without
  // failing and silently drops every timestamp, taking the recency half of
  // the ranking with it.
  const historyPath =
    config.terminal.completion.historyPath === DEFAULT_TERMINAL.completion.historyPath
      ? defaultHistoryPath(shell, homedir(), process.env)
      : config.terminal.completion.historyPath;

  const completionSource = createCompletionSource({
    readHistory: createFileReader(historyPath),
    parseHistory: isPowerShell(shell)
      ? parsePowerShellHistory
      : isBash(shell)
        ? parseBashHistory
        : parseZshHistory,
    readCommandLog: createFileReader(config.terminal.completion.commandLogPath),
    listDirectory: createDirectoryLister(),
    now: () => Date.now(),
  });
  // The API tab. Requests are issued from here, in the main process, which
  // is what makes CORS irrelevant — see http-runner.ts.
  const apiStore = createApiStore(join(homedir(), ".config/jarvis/api.json"));

  /** Drives an OAuth2 authorization-code redirect through a Workspace tab:
   *  the app already has a browser, and sending the user to their system
   *  browser to copy a code back by hand would be the worse product.
   *  Desktop-only: api-executor.ts never calls this for a remote origin. */
  function authorizeInWorkspace(project: string, url: string, redirectUri = ""): Promise<string> {
    return workspace.openForResult(project, url, redirectUri);
  }

  // One send, with everything a request can ask for around it: the
  // project's cookie jar and network settings, its pre-request and
  // post-response scripts, and an OAuth2 token when the request wants one.
  // Assembled here rather than inside http-runner.ts because every piece of
  // it is a policy decision — which jar, whose settings, whether scripts
  // run — and the runner's job is only to make the call.
  //
  // The decision itself (api-executor.ts, Important 2/review) is unit-
  // tested on its own with every one of these deps as a spy; this is only
  // the wiring, built from state that only exists once Electron is up.
  const sendApiRequest = createApiExecutor({
    apiFetch,
    now: () => Date.now(),
    runScript,
    fetchOAuth2Token,
    sendRequest,
    readFile: (path: string) => readFile(path),
    multipart: apiMultipart,
    dispatcherFor,
    uploads: { resolve: (deviceId, uploadId) => uploadStore.resolve(deviceId, uploadId) },
    authorizeInWorkspace: (project, url, redirectUri) =>
      authorizeInWorkspace(project, url, redirectUri),
    store: {
      read: (project) => apiStore.read(project),
      saveCookies: (project, cookies) => apiStore.saveCookies(project, cookies),
    },
  });

  const api = createApiHandlers({
    listCollections,
    readCollection,
    readRequest,
    writeRequest,
    sendRequest: (request, variables, project, remote) =>
      sendApiRequest(request, variables, project, remote),
    evaluateAssertions,
    toSnippet,
    createRequest,
    createFolder,
    renameRequest,
    renameFolder,
    deleteEntry,
    createCollection,
    writeEnvironment,
    postmanToRequests,
    writeImported,
    truncateBody,
    store: apiStore,
    projects: config.projects,
    language: PRIMARY_LANGUAGE,
    realPath: (path) => realpathSync(path),
  });

  const terminal = createTerminalHandlers({
    rootForTab: (id, cwd) => {
      const name = workspace
        .state()
        .tabs.find((tab) => tab.id === id && tab.kind === "terminal")?.project;
      if (!name || !Object.hasOwn(config.projects, name)) return;
      const repositories = configuredRepositories(config, name);
      if (!repositories.length)
        return config.projects[name] === cwd ? { name, dir: cwd } : undefined;
      const repo = repositories.find((r) => checkoutPath(r.path) === cwd);
      return repo ? { name, dir: cwd, detail: repo.name } : undefined;
    },
    shells,
    openTerminalTab: (project, label) => workspace.openTerminal(project, label),
    setTabCwd: (tabId, cwd) => workspace.patchTerminal(tabId, { cwd }),
    projects: config.projects,
    language: PRIMARY_LANGUAGE,
    completion: { source: completionSource, enabled: completionEnabled },
    terminal: config.terminal,
    terminalScrollback: config.performance.terminalScrollback,
    // The file sidebar's disk access. Immediate children only, and
    // realpath is what the containment check compares against — see
    // resolveWithin.
    files: {
      readDir: (path) =>
        readdirSync(path, { withFileTypes: true }).map((entry) => ({
          name: entry.name,
          directory: entry.isDirectory(),
        })),
      realPath: (path) => realpathSync(path),
      exists: (path) => {
        try {
          lstatSync(path);
          return true;
        } catch {
          return false;
        }
      },
      makeDir: (path) => mkdirSync(path),
      makeFile: (path) => writeFileSync(path, "", { flag: "wx" }),
      rename: (from, to) => renameSync(from, to),
      // The OS trash is the desktop app's to reach (Electron's shell), so
      // it goes out through the host — which a headless daemon forwards to
      // the app that asked, and refuses when no app is attached.
      trash: (path) => host.trashItem(path),
    },
    // The file sidebar's route into the Editor tab — see
    // TerminalHandlerDeps.editor. `open` is codeServer.open bound
    // directly rather than routed through createEditorHandlers' named
    // roots: openFile's folder is a per-file directory, already proven
    // inside the project by resolveWithin, not one of the project's
    // declared `editors:` roots.
    editor: {
      open: (projectPath, folderPath) => codeServer.open(projectPath, folderPath),
      // Reuses an already-open tab at the same (project, detail) rather
      // than opening a new one every click — TabHost's MAX_TABS cap
      // would otherwise silently evict a user's other hosted tabs (a
      // DbGate tab with an unsaved query, say) as a side effect of
      // browsing the file tree. Reuse means navigating that tab to the
      // new URL — a real reload, since `payload` is only honoured at
      // page load — so opening a second file loses whatever the tab's
      // own browser session held that code-server's server-side state
      // did not. The decision itself lives in showEditorTab, where it
      // has a test; this is only the wiring.
      openTab: (project, url, detail) =>
        showEditorTab(
          {
            tabs: () => workspace.state().tabs,
            navigate: (id, target) => workspace.navigate(id, target),
            activate: (id) => workspace.activate(id),
            open: (name, target, tabDetail) => workspace.open(name, target, "editor", tabDetail),
          },
          project,
          url,
          detail,
        ),
    },
    workflows: {
      readDir: (path) => readdirSync(path),
      readFile: (path) => readFileSync(path, "utf8"),
      config: config.workflows,
      defaultDir: defaultWorkflowsDir(),
    },
    // The two AI actions' only route to the brain — see
    // TerminalHandlerDeps.brain's own note on why nothing else in ipc.ts
    // calls it.
    brain,
    // The chip row's git half — the same GitProvider the Changes view
    // uses, not a second git integration.
    git,
    // The chip row's runtime half. Gated on a `package.json` existing so
    // a directory with none is never spawned into for nothing; a
    // non-zero exit or a throw is `undefined`, same as every other
    // chip-data failure — never surfaced as an error in a terminal.
    runtimeVersion: (cwd) =>
      existsSync(join(cwd, "package.json")) ? nodeVersionIn(cwd) : Promise.resolve(undefined),
  });

  // Constructed here, not beside headlamp above, because opening the
  // AWS login terminal needs a live tab and shell to type the login
  // command into. terminal.open itself doesn't hand back a tab id (there
  // is no caller today that needs one), so openTerminal reaches for the
  // same workspace.openTerminal + shells.start pairing terminal.open uses
  // internally; sendInput reuses terminal.input as-is, since that already
  // has the exact right shape.
  const cluster = createClusterHandlers({
    headlamp,
    projects: config.projects,
    clusters: config.clusters,
    readKubeconfig: async () => {
      try {
        return await readFile(join(homedir(), ".kube/config"), "utf8");
      } catch {
        return "";
      }
    },
    checkAwsSession,
    awaitAwsSession,
    openTerminal: (project: string, cwd: string) => {
      // Marked as the login terminal, which is what tells the renderer to
      // draw it without blocks — see LOGIN_TERMINAL_DETAIL.
      const tabId = workspace.openTerminal(project, LOGIN_TERMINAL_DETAIL);
      workspace.patchTerminal(tabId, { cwd });
      // The tab exists before the shell does. If the pty never starts, the
      // caller reports a failure and the tab would otherwise be left behind
      // empty — a terminal with nothing in it and no explanation, next to a
      // message about the cluster browser.
      try {
        shells.start(tabId, cwd);
      } catch (error) {
        workspace.close(tabId);
        throw error;
      }
      return tabId;
    },
    sendInput: (tabId: string, data: string) => terminal.input(tabId, data),
    language: PRIMARY_LANGUAGE,
  });

  // Nothing to inject but the config itself: a chat tab is a hosted page
  // with no server behind it, so there is no manager to build, nothing to
  // kill on quit, and no side effect for a test to fake.
  const chat = createChatHandlers({
    projects: config.projects,
    chat: config.chat,
    language: PRIMARY_LANGUAGE,
  });

  // Same openTerminal/sendInput pairing as cluster above, copied rather
  // than shared: the two are wired to different handler sets and keeping
  // each construction self-contained is worth the few duplicated lines.
  const docker = createDockerHandlers({
    docker: dockerClient,
    projects: config.projects,
    containers: config.docker,
    openTerminal: (project: string, cwd: string) => {
      const tabId = workspace.openTerminal(project);
      workspace.patchTerminal(tabId, { cwd });
      try {
        shells.start(tabId, cwd);
      } catch (error) {
        workspace.close(tabId);
        throw error;
      }
      return tabId;
    },
    sendInput: (tabId: string, data: string) => terminal.input(tabId, data),
    language: PRIMARY_LANGUAGE,
  });
  const bookmarks = createBookmarksHandlers({
    store: createBookmarkStore(join(homedir(), ".config/jarvis/bookmarks.json")),
    favicons,
    requestFavicon: (project, url) => host.requestFavicon(project, url),
    language: PRIMARY_LANGUAGE,
    projects: config.projects,
  });

  // The one way out to a client. Centralising also fixes a real latent bug:
  // of the direct sends this replaces, only the docker:log one checked
  // isDestroyed(), so every other push would throw on a window that had
  // gone away. The guard now lives in one place and applies to all of them.
  const broadcast = createBroadcaster({
    toRenderer: hostLink.toClients,
  });

  // Task 5 (plan panel): the one PlanFiles and one PlanCommentStore
  // instance for the whole app — dispatch.ts's own `plans` dep group
  // requires exactly one of each. `agents` is a live accessor, not a
  // snapshot, the same reason dispatch.ts's own `agents.ids()` is one
  // (registry.replace() on a Settings save can swap the registry after
  // this is built). The comment store's file sits beside bookmarks.json,
  // under the same ~/.config/jarvis/ tree every other small JSON store
  // in this app already uses.
  const planFiles = createPlanFiles({ agents: () => registry.list(), home: homedir() });
  const planComments = createPlanCommentStore(join(homedir(), ".config/jarvis/plan-comments.json"));

  // Task 5: started once, here — `cwds()` is read fresh on every
  // reconcile (plans.ts's own watch()), so an opened or closed terminal
  // tab changes which `docs/superpowers/{specs,plans}` directories are
  // watched without this ever being re-armed. The push reaches the
  // remote bridge too: REMOTE_PUSH_POLICY (remote-push-policy.ts)
  // classifies "plans:changed" as an ordinary reliable channel, and
  // broadcast.send already fans out to every sink remote-access.ts adds.
  const stopPlanWatch = planFiles.watch(
    (path) => broadcast.send("plans:changed", path),
    () => terminal.paneStartDirs(),
  );

  // Reviews (Task 9): PR review comments pasted into the agent session
  // already running in a linked Terminal pane, only when it is idle. `gh`
  // runs with the login-shell PATH (agentEnv) and never prompts.
  // Every gh child is tracked: shutdown kills and awaits them, because on
  // Windows a `gh repo view` still running in a project directory holds
  // that directory open after the core has stopped.
  const ghChildren = createChildTracker();
  const runGh = async (
    args: string[],
    cwd: string,
    input?: string,
  ): Promise<{ code: number; stdout: string; stderr: string }> => {
    // Awaited only on the phone: the laptop's gh still starts at once.
    const account = isPhone ? await githubTokenEnv(cwd, agentEnv) : {};
    return new Promise((resolvePromise, reject) => {
      const child = spawn("gh", args, {
        cwd,
        env: { ...agentEnv, ...account, GH_PROMPT_DISABLED: "1" },
        stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
      if (!ghChildren.track(child)) {
        reject(new Error("gh: core is shutting down"));
        return;
      }
      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("gh timed out"));
      }, 60_000);
      child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
        stdout += chunk;
      });
      child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
        stderr += chunk;
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        resolvePromise({ code: code ?? 1, stdout, stderr });
      });
      if (input !== undefined) child.stdin?.end(input);
    });
  };
  // One GitHub rate-limit gate for Reviews and PR review threads (both go through `gh`).
  let ghBlockedUntil = 0;
  const ghGate = {
    blockedUntil: () => ghBlockedUntil,
    block: (until: number) => {
      // Never longer than an hour, whatever a Retry-After says.
      ghBlockedUntil = Math.max(ghBlockedUntil, Math.min(until, Date.now() + 3_600_000));
    },
  };

  // Todos: ~/.config/jarvis/todos.db. A list per configured project, kept in
  // step with the config at start and on every Settings save.
  // A bad todos.db leaves Todos unavailable; it never stops the core starting.
  const todos = openTodoService({
    dbPath: join(homedir(), ".config/jarvis/todos.db"),
    projects: Object.keys(config.projects),
    // The one "known sessions" list: live and external first, so a live
    // session's state wins over its history row.
    sessions: () => [...mergedSessions(), ...sessionStore.history()],
  });
  // Tracker: ~/.config/jarvis/tracker/ (tracker.db, mirrors, secrets.json).
  // Like Todos, a store that won't open leaves the Tracker unavailable and
  // the core starting. Its sync scheduler runs here, so jarvisd keeps
  // syncing with no window; idle until the first repo exists (D8). Like the
  // Reviews poller, it runs in whichever core is live: only one is, bar the
  // seconds of a hand-over to jarvisd, where WAL and the busy timeout cover
  // the two stores and the leaving core's shutdown stops its scheduler.
  const tracker = await openTrackerService({
    platform,
    home: homedir(),
    // The login-shell PATH, final here: agentEnvReady was awaited above. Without it a
    // Dock-launched app cannot find Homebrew's gh.
    baseEnvironment: agentEnv,
    githubHttps: isPhone,
  });
  // Fill with AI (Settings → Tracker): one brain per flow, same account attribution as the
  // orchestrator's brain above. Reached through the dispatch deps (`trackerAiFill`).
  const trackerAiFill = createTrackerAiFill({
    projects: () => config.projects,
    originOf: (path) => gitOriginUrl(path),
    tracker: tracker.service,
    brainFactory: (systemPrompt) =>
      createBrain({
        ...config.brain,
        systemPrompt,
        onUsage: (agentId, reading) => providers.recordPiggyback(agentId, reading),
      }),
  });
  const reviewStore = createReviewStore(
    join(homedir(), ".config/jarvis/reviews.json"),
    Date.now,
    undefined,
    platform,
  );
  const reviews = createReviewService({
    postToFixRoom: async (team, text) => {
      if (fixRoomApiRef === undefined) throw new Error("PR fix rooms are not available");
      await fixRoomApiRef.post({ team, text });
    },
    prThreads: () =>
      (peoplePrs?.list("all") ?? []).map(({ conv, root, view }) => ({
        conv,
        root,
        repo: view.repo,
        number: view.number,
        status: view.status ?? "none",
        turn: view.turn,
        fixRoom: view.fixRoom && { team: view.fixRoom.team, state: view.fixRoom.state },
        ...(view.canOpenFixRoom === false ? { canOpenFixRoom: false as const } : {}),
      })),
    shells,
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    terminal,
    branchOf: async (cwd) => {
      const outcome = await git.changes(cwd);
      return outcome.ok ? outcome.value.branch : undefined;
    },
    gh: createGhReviews({ gh: (args, cwd) => runGh(args, cwd), stdinGh: runGh }),
    store: reviewStore,
    // A fresh scan every time — never refreshSessions()'s cached result,
    // which only refreshes when a window asks (spec §4.3 rule 2).
    scanAgents: () =>
      listAgentProcesses({
        exec: (command, args) => runCommand(command, args),
        platform,
        agents: registry.list(),
        ownedPids: () => sessions.ownedPids(),
        jarvisPid: process.pid,
        terminalShells: () => shells.shellPids(),
        claimsPid: (agentId, pid) => sessionImporter.claimsPid(agentId, pid),
        now: () => Date.now(),
      }),
    agents: () => registry.list(),
    config: () => config.reviews ?? DEFAULT_REVIEWS_CONFIG,
    projectDirs: () => Object.values(config.projects),
    projects: () => config.projects,
    openTerminal: (project) => {
      const opened = terminal.open(project);
      return opened.ok ? { ok: true, value: opened.value } : { ok: false };
    },
    createPoller: (options) => createReviewPoller({ ...options, gate: ghGate }),
    now: () => Date.now(),
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
  });

  // A PR an agent opens in a Terminal pane (its URL in the pane's output)
  // names the tab "PR #N · title" and links the pane in Reviews. Ahead of
  // the session namer below, which leaves such a tab alone unless the user
  // named the session with /rename: that name wins, in either order.
  const prTabNamer = createPrTabNamer({
    shells,
    tabs: workspace,
    reviews,
    paneRepo: (paneKey) => reviews.repoOfPane(paneKey),
    // Asked only once gh has answered, long after the namer below exists.
    isUserNamedPane: (paneKey) => sessionTabNamer.isUserNamedPane(paneKey),
    prInfo: async (repo, number) => {
      const out = await runGh(
        ["pr", "view", String(number), "--repo", repo, "--json", "title,state,createdAt,url"],
        homedir(),
      );
      if (out.code !== 0) return undefined;
      const pr = JSON.parse(out.stdout) as {
        title?: string;
        state?: string;
        createdAt?: string;
        url?: string;
      };
      // GitHub's own casing for the repository, from its canonical URL.
      const canonical = /github\.com\/([^/]+\/[^/]+)\/pull\//.exec(pr.url ?? "")?.[1];
      const createdAt = Date.parse(pr.createdAt ?? "");
      if (Number.isNaN(createdAt)) return undefined;
      return {
        repo: canonical ?? repo,
        number,
        title: pr.title ?? "",
        state: pr.state ?? "",
        createdAt,
      };
    },
    hasManualLink: async (key) => {
      const wanted = key.toLowerCase();
      for (const linked of (await reviewStore.manualLinks()).keys()) {
        if (linked.toLowerCase() === wanted) return true;
      }
      return false;
    },
    reviewsConfig: () => config.reviews ?? DEFAULT_REVIEWS_CONFIG,
    now: () => Date.now(),
  });
  prTabNamer.start();

  // Task 16: a Terminal tab follows the name of the Claude session in it
  // (Claude's topic name or a /rename), read from Claude Code's own
  // sessions/<pid>.json; the pane comes from the same fresh process scan.
  const importFs = createFsImportDeps();
  const sessionTabNamer = createSessionTabNamer({
    shells,
    tabs: workspace,
    scanAgents: () =>
      listAgentProcesses({
        exec: (command, args) => runCommand(command, args),
        platform,
        agents: registry.list(),
        ownedPids: () => sessions.ownedPids(),
        jarvisPid: process.pid,
        terminalShells: () => shells.shellPids(),
        claimsPid: (agentId, pid) => sessionImporter.claimsPid(agentId, pid),
        now: () => Date.now(),
      }),
    agents: () => registry.list(),
    home: homedir(),
    readFile: (path) => importFs.readHead(path),
    listTranscripts: (dir) => importFs.listFiles(dir, "claude"),
    readTail: (path) => readFileTail(path, 256 * 1024),
    readHead: (path) => importFs.readHead(path),
    now: () => Date.now(),
    watch: (dir, onChange) => {
      const watcher = watchFs(dir, () => onChange());
      // A watch that fails later (directory removed) costs live updates only;
      // the 10 s re-check still runs.
      watcher.on("error", () => watcher.close());
      return watcher;
    },
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    interval: (fn, ms) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
    isPrNamedTab: (tabId) => prTabNamer.isPrNamedTab(tabId),
    // A PR the user asked about in the session's prompt names the tab too.
    onPromptPr: (paneKey, ref, opts) => prTabNamer.fromPrompt(paneKey, ref, opts),
    statFile: async (path) => {
      const info = await stat(path);
      return { size: info.size, mtime: info.mtimeMs };
    },
  });
  sessionTabNamer.start();

  // Sessions the process scan (process-scan.ts) found running outside
  // Jarvis, keyed by "ext-<pid>" — rebuilt wholesale on every
  // refreshSessions() call, never written to sessionStore (session-
  // import.ts's own discipline: nothing here can prove a process is
  // still alive between one scan and the next, so this is scan-fresh
  // state, not a persisted claim). It is, however, cached to disk (see
  // sessionScanPath below) purely so the user's last scan still shows at
  // the next launch instead of going blank until the next refresh.
  let externalSessions = new Map<string, CoreSession>();

  // Beside jarvis.yaml — see config.ts's defaultSessionsScanPath().
  const sessionScanPath = defaultSessionsScanPath();

  // Loaded before the window can be asked for "sessions:list"/pushed a
  // "sessions:update" (both wired further down, and the startup scan
  // below is fired but not awaited): the last scan's rows appear
  // immediately, exactly as they were, rather than the card going blank
  // until this launch's own scan finishes. Unreadable for any reason —
  // missing (first run, or nothing ever scanned yet), malformed, a
  // permission problem — is treated as "nothing cached", same discipline
  // ensureConfigFile() uses for jarvis.yaml itself: never an error the
  // user sees.
  try {
    const cached = parseScan(await readFile(sessionScanPath, "utf8"));
    externalSessions = new Map(cached.map((row) => [row.id, row]));
  } catch {
    externalSessions = new Map();
  }

  /** Jarvis's own live sessions plus the last scan's external ones — the
   *  one list "sessions:list" and "sessions:update" both show. */
  function mergedSessions(): CoreSession[] {
    return [...sessions.list(), ...externalSessions.values()];
  }

  // Temp file + rename: a reader (the load above, on the next launch)
  // never sees a half-written file, whichever of the two processes gets
  // there first. Failures are logged and swallowed — a scan the user
  // triggered must still resolve, and a Dashboard refresh must still
  // finish, even on a read-only or full disk.
  async function persistSessionScan(): Promise<void> {
    const text = serializeScan([...externalSessions.values()]);
    const tmpPath = `${sessionScanPath}.${process.pid}.tmp`;
    try {
      await mkdir(dirname(sessionScanPath), { recursive: true });
      await writeFile(tmpPath, text, "utf8");
      await rename(tmpPath, sessionScanPath);
    } catch (error) {
      console.error(`Writing cached session scan failed: ${errorMessage(error)}`);
      await rm(tmpPath, { force: true }).catch(() => undefined);
    }
  }

  // Coalesced: a scan mid-flight is shared with any call that arrives
  // while it runs, rather than starting a second `ps`/`lsof` pass —
  // Task 3's "a scan must not run concurrently".
  let sessionRefreshInFlight:
    | Promise<{ jarvis: number; external: number; importedTranscripts: number }>
    | undefined;

  async function refreshSessions(): Promise<{
    jarvis: number;
    external: number;
    importedTranscripts: number;
  }> {
    if (sessionRefreshInFlight !== undefined) return sessionRefreshInFlight;
    const run = (async () => {
      const importedTranscripts = await sessionImporter.backfill();

      const processes = await listAgentProcesses({
        exec: (command, args) => runCommand(command, args),
        platform,
        agents: registry.list(),
        // Never double-count a pty child SessionManager is already
        // running as also "running outside Jarvis".
        ownedPids: () => sessions.ownedPids(),
        jarvisPid: process.pid,
        // An agent typed into a Terminal pane runs under that pane's shell
        // — reported, tagged with the pane, rather than dropped with the
        // rest of this process's own tree.
        terminalShells: () => shells.shellPids(),
        claimsPid: (agentId, pid) => sessionImporter.claimsPid(agentId, pid),
        now: () => Date.now(),
      });

      // Sessions Jarvis itself ran — live, or recorded without an imported
      // transcript (an imported row always carries transcriptPath) — whose
      // transcripts sit in the same directories and are never a scanned
      // process's own.
      const jarvisIds = new Set([
        ...sessions.list().map((session) => session.id),
        ...sessionStore
          .history()
          .filter((session) => session.transcriptPath === undefined)
          .map((session) => session.id),
      ]);
      const transcripts = await transcriptsForProcesses(processes, {
        byPid: (agentId, pid) => sessionImporter.transcriptForPid(agentId, pid),
        latestInDir: (agentId, cwd) => sessionImporter.latestTranscriptFor(agentId, cwd, jarvisIds),
      });

      const next = new Map<string, CoreSession>();
      for (const found of processes) {
        const match = transcripts.get(found.pid);
        const transcript = match?.transcript ?? null;
        const id = `ext-${found.pid}`;
        next.set(id, {
          id,
          project: resolveProject(found.cwd ?? "", config.projects),
          projectPath: found.cwd ?? "",
          agentId: found.agentId,
          state: "running",
          summary:
            transcript !== null
              ? transcript.session.summary
              : found.terminalPaneKey !== undefined
                ? MESSAGES.sessionRunningInJarvisTerminal(PRIMARY_LANGUAGE)
                : MESSAGES.sessionRunningOutsideJarvis(PRIMARY_LANGUAGE),
          startedAt: found.startedAt,
          lastActivityAt: transcript?.session.lastActivityAt ?? Date.now(),
          ...(transcript === null || match === undefined
            ? {}
            : { transcriptPath: transcript.path, transcriptBy: match.by }),
          origin: "external",
          pid: found.pid,
          ...(found.terminalPaneKey === undefined
            ? {}
            : { terminalPaneKey: found.terminalPaneKey }),
        });
      }
      externalSessions = next;
      broadcast.send("sessions:update", mergedSessions());
      await persistSessionScan();

      return {
        jarvis: sessions.list().length,
        external: externalSessions.size,
        importedTranscripts,
      };
    })();
    sessionRefreshInFlight = run;
    try {
      return await run;
    } finally {
      sessionRefreshInFlight = undefined;
    }
  }

  // No scan at startup any more: the user asked for the sessions table to
  // show the last scan, unchanged, until they press Refresh — and the
  // cached rows loaded above are exactly that. A startup scan here used
  // to overwrite them seconds after launch (and drop any process that had
  // ended meanwhile). The importer's own start() above still backfills
  // transcripts; only the process discovery is on demand now.

  // The remote bridge. File-mode enforcement (0600/0700 under
  // ~/.config/jarvis/remote/) is skipped only on win32, read from the
  // injected `platform` like everything else in this file
  // (platform-convention.test.ts).
  const remoteEnforceFileModes = platform !== "win32";
  const remoteDir = join(homedir(), ".config/jarvis/remote");

  // Private per-device file staging (M9 Task 3) — a paired phone's
  // remote:uploadFile and remote:readJsonUpload alike, under the same
  // ~/.config/jarvis/remote/ tree the bridge's own TLS material lives in.
  // Declared before remoteAccess/dispatch below: both close over it
  // (onDeviceRevoked and the uploads dep, respectively).
  const uploadStore = createFileUploadStore({
    now: Date.now,
    randomId: () => randomBytes(16).toString("hex"),
    baseDir: join(remoteDir, "uploads"),
    language: PRIMARY_LANGUAGE,
    // A revoke or a staged file is routine (info); only failures are errors.
    log: (line) => console.log(line),
    logFailure: (line) => console.error(line),
  });

  // Declared before remoteAccess itself: both createSettingsHandlers
  // below and the bridge's own onIdleDisabled callback (in
  // createRemoteAccess's deps, right below) close over this one
  // `writeConfig` instance, so a Settings save and an idle auto-disable
  // can never interleave their writes to jarvis.yaml — M12 Task 2's rule
  // that the disk write goes through "the same serialized writeConfig
  // closure Settings uses", never a second writer. `remoteAccess` is
  // assigned a few lines down; `applyFromDisk` only reads it once
  // actually invoked (after a successful write, always later), by which
  // time it is always assigned — never referenced synchronously before
  // that.
  let remoteAccess: RemoteAccess;
  // Keep awake: built below, once the shells and the broadcaster exist; a
  // successful save re-applies it (Settings may have changed `awake:`).
  let keepAwake: KeepAwake | undefined;

  // I2: a second, dedicated queue for the re-read-and-apply-to-the-bridge
  // that follows a successful save. Kept separate from the write queue
  // below (rather than awaited inside it) so a save's own promise still
  // resolves as soon as the write lands — Settings does not wait on the
  // bridge to catch up — while still guaranteeing every apply() this
  // produces runs in the same order the writes that triggered them did.
  // Each queued turn reads the file fresh *when it runs*, not when it was
  // enqueued, so two fast saves (On, then Off) can never apply out of
  // order and leave the bridge listening: whichever apply runs last
  // always reads whatever is on disk last, and the queue is what makes
  // "last to run" mean "last enqueued", never "whichever read finished
  // first".
  const applyFromDisk = serialize(async () => {
    const next = await loadConfig(DEFAULT_CONFIG_PATH);
    await applyRemoteFromFile(config.remote, remoteAccess, tailnetGuard, next.remote);
  });

  // After a successful write, the file on disk is the only source of
  // truth for `remote:` (settings:save already pins a remote-origin
  // draft's own `remote` key to it — dispatch.ts) — so this re-reads
  // the file rather than trusting `draft.remote`, and applies whatever
  // that read finds to the live bridge, via the queued applyFromDisk
  // above. A rejected re-read (or a rejected apply) is logged, never
  // thrown: the save itself already succeeded, and a phone or the
  // laptop's own Settings panel is not left hanging on the bridge
  // catching up.
  // Serialised (I2): two overlapping saves must never interleave their
  // own read-then-write, or one can silently undo the other (e.g. the
  // user turning the bridge off while a stale draft is mid-write).
  //
  // Also accepts an updater — `(current) => draft` — for a caller that
  // must read before it writes, remote-idle.ts above all (M12 Task 12
  // minor): the read happens right here, inside this same serialized
  // call, so nothing queued behind it can land between the read and the
  // write the way a bare outside `readConfig()` followed by a
  // separately-queued `writeConfig(draft)` could. An updater that hands
  // back the exact `current` object it was given — remote-idle.ts's own
  // "already off" no-op — skips the disk write (and the re-apply below)
  // entirely.
  /** The work service, once created (config saves re-send the contacts' grants). */
  let workRef: { refreshGrants(): Promise<void> } | undefined;
  const writeConfig = serialize(
    async (input: JarvisConfig | ((current: JarvisConfig) => JarvisConfig) | DaemonToggle) => {
      // Task 23: Settings' background toggle, in this same queue — the
      // one key a settings save never writes (settings-io.ts keeps the
      // file's own), edited in place in the file.
      if (isDaemonToggle(input)) {
        await writeDaemonEnabled(DEFAULT_CONFIG_PATH, input.daemonEnabled, {
          readFile: (path) => readFile(path, "utf8"),
          writeFile: (path, text) => writeAtomically(path, text),
        });
        config.daemon = { enabled: input.daemonEnabled };
        return { ok: true as const };
      }
      let draft: JarvisConfig;
      if (typeof input === "function") {
        const current = await loadConfig(DEFAULT_CONFIG_PATH);
        draft = input(current);
        if (draft === current) return { ok: true as const };
      } else {
        draft = input;
      }
      // An updater started from the file just above, so whatever it says of
      // `remote.tailnet` is not stale. A draft is whatever Settings last read.
      const result = await writeSettingsFile(DEFAULT_CONFIG_PATH, draft, {
        writesTailnet: typeof input === "function",
        writesCollab: typeof input === "function",
        writesFirebase: typeof input === "function",
        writesAccess: typeof input === "function",
        writesSecrets: typeof input === "function",
      });
      if (result.ok) {
        // Keep the same object identities held by already-running handlers.
        // Reads on their next operation see the saved values immediately.
        const next = await loadConfig(DEFAULT_CONFIG_PATH);
        const previousAgents = registry.list();
        mergeConfigInPlace(
          config as unknown as Record<string, unknown>,
          next as unknown as Record<string, unknown>,
        );
        registry.replace(next.registry);
        // The settings file is already written: a failing Todos db must not
        // turn this save into a reported failure.
        try {
          todos.ensureProjectLists(Object.keys(config.projects));
        } catch (error) {
          console.error(`todos: could not sync project lists: ${String(error)}`);
        }
        keepAwake?.refresh();
        const nextAgents = registry.list();
        if (!providerAgentListsEqual(previousAgents, nextAgents)) {
          providers.replaceAgents(nextAgents);
        }
        // I4: a removed project or agent (or one that no longer carries the guard) keeps no
        // room MCP config with a member token in it.
        // A renamed or removed project: contacts learn the new names (work grants).
        void workRef?.refreshGrants().catch(() => undefined);
        void roomsAgents?.retain(Object.values(config.projects)).catch((error: unknown) => {
          console.error(`[rooms] cleanup after save failed: ${errorMessage(error)}`);
        });
        // A removed project's room members (project and fix teams) lose their tokens.
        void roomsHost.reconcile().catch((error: unknown) => {
          console.error(`[rooms] reconcile after save failed: ${errorMessage(error)}`);
        });
        void applyFromDisk().catch((error: unknown) => {
          console.error(`remote bridge: apply after save failed: ${errorMessage(error)}`);
        });
      }
      return result;
    },
  );

  // What This phone still tells its app while it is locked. Never listens on a laptop.
  const phoneAlerts = createPhoneAlerts({
    isPhone,
    file: join(homedir(), ".config/jarvis/phone-alerts.json"),
    nameOf: (login) => collabStore.contact(login)?.name,
    status: () => statusRef?.get().mine.chosen,
    previews: () => config.collab?.messagePreviews !== false,
    details: () => remoteAccess.pushSettings().includeProjectNames,
    decline: (deviceId, call) => {
      void calls.decline(remoteCallOrigin(deviceId), call);
    },
    log: (line) => console.error(line),
  });
  remoteAccess = createRemoteAccess({
    isPhone,
    table: () => dispatch,
    blobs: () => blobTable,
    broadcast,
    language: PRIMARY_LANGUAGE,
    createBridge,
    logInfo: (line) => console.log(line),
    io: {
      dir: remoteDir,
      fs: nodeFs,
      random: randomBytes,
      now: Date.now,
      timers: nodeTimers,
      listen: listenTls,
      loadCertificate: (config) =>
        loadCertificate(config, {
          fs: nodeFs,
          dir: remoteDir,
          random: randomBytes,
          now: Date.now,
          enforceFileModes: remoteEnforceFileModes,
        }),
      createProxy: (registry) =>
        createSidecarProxy({ registry, log: (line) => console.error(line) }),
      // Phase 1: the browser client's own listener, behind the bridge's
      // web gate. The export is read once, lazily (web-export.ts).
      listenWeb,
      loadWebManifest: createWebManifestLoader({
        dir: () => deps.webExportDir(),
        fs: nodeWebExportFs,
        build: buildWebManifest,
      }),
      enforceFileModes: remoteEnforceFileModes,
      hostname: () => hostname(),
      log: (line) => console.error(line),
    },
    // Backs remoteKeyAuthorizer's pane/session checks. `followers` is
    // declared further down (it needs `dockerClient` and `broadcast`,
    // both already in scope here) — safe to reference from these
    // closures because neither runs until a real subscribe/disconnect
    // happens, well after the whole window's setup has finished.
    streams: {
      hasPane: (paneKey) => shells.has(paneKey),
      hasSession: (sessionId) => sessions.get(sessionId) !== undefined,
      followerOwner: (tabId) => followers.ownerOf(tabId),
    },
    // A disconnected device's Docker followers are dead weight — nobody
    // is left to receive their docker:log pushes — so its cap is
    // reclaimed the same way its terminal/session subscriptions already
    // are (remote-access.ts's own per-device cleanup).
    onDeviceDisconnected: (deviceId) => {
      followers.unfollowOwnedBy(deviceId);
      // A phone that drops off with Fit on gives the desktop its size back.
      fitOverrides.deviceDisconnected(deviceId);
      // B2: a silent phone that was sharing its screen is only kept alive by its bridge socket.
      calls.ownerDisconnected(remoteCallOrigin(deviceId));
    },
    // B2: a locked connection no longer vouches for a silent screen-sharing phone.
    onDeviceLocked: (deviceId) => {
      calls.ownerLocked(remoteCallOrigin(deviceId));
      phoneSidecars?.revoke(deviceId);
    },
    // M9 Task 3: a revoked device's staged files and quota reservation
    // are reclaimed here — never on a plain disconnect, which leaves them
    // for their own TTL so an explicit retry still finds them.
    onSignedOut: (deviceId) => {
      void phoneAlerts.revoke(deviceId);
      phoneSidecars?.revoke(deviceId);
    },
    onDeviceRevoked: (deviceId) => {
      void phoneAlerts.revoke(deviceId);
      void uploadStore.revoke(deviceId);
      phoneSidecars?.revoke(deviceId);
      phonePeopleRef?.deviceRevoked(deviceId);
      void todos.forgetSyncDevice(deviceId).catch((error: unknown) => {
        console.error(`todos: could not forget a removed phone's sync state: ${String(error)}`);
      });
    },
    // M12 Task 2: the bridge's own idle timer fired — nothing a phone
    // can send reaches this path, only the bridge's own timer callback.
    // Fire-and-forget: disableRemoteOnDisk never throws, so this
    // callback itself can never throw a rejection (with a filesystem
    // path in its message or otherwise) into the bridge's own
    // onIdleDisabled try/catch.
    onIdleDisabled: () => {
      void disableRemoteOnDisk({
        writeConfig,
        log: (line) => console.error(line),
      });
    },
    // The bridge's own Expo push sender (M10 Task 4) uses the platform's
    // global fetch — the same one api-executor.ts already relies on
    // existing — never `@jarvis/platform`'s apiFetch or undici directly.
    fetch: (url, init) => fetch(url, init),
    // Phase 0: a global login lockout or a reused refresh token.
    showNotification: (title, body) => host.showNotification(title, body),
    // A join comes from the bridge's listener, which starts after the
    // notifier below exists.
    onDeviceJoined: () => notifier.deviceJoined(),
  });

  // phone-push: the user's own Firebase project. The service-account key lives only in this
  // 0600 secret file and in the sender's memory; jarvis.yaml gets the non-secret summary.
  const firebaseStore = createFirebaseStore({
    secrets: createFileSecretStore(join(remoteDir, "push-secrets.json"), { platform }),
    writeSummary: (summary) =>
      writeConfig((current) => {
        const { firebase: _previous, ...push } = current.remote.push;
        return {
          ...current,
          remote: {
            ...current.remote,
            push: summary === undefined ? push : { ...push, firebase: summary },
          },
        };
      }),
    summary: () => config.remote.push.firebase,
  });
  const pushFirebase = createPushFirebaseSettings({
    store: firebaseStore,
    remote: remoteAccess,
    changed: () => broadcast.send("remote:pushFirebaseChanged", null),
    lastAuthFailed: () => remoteAccess.fcmAuthFailed(),
  });

  // M10 Task 4: built right after remoteAccess and before wiring.start(),
  // so no session change or turn produced from here on can slip past the
  // notifier the way an early turn once slipped past wiring (see the
  // comment above wiring.start() itself). `context()` is read fresh on
  // every decision — remoteAccess.pushSettings()/pushTargets()/
  // watchingDevices always answer the *current* state, never one
  // captured here.
  const notifier = createNotifier({
    sessions,
    onTurn: (cb) => orchestrator.onTurn(cb),
    context: () => ({
      ...remoteAccess.pushSettings(),
      focused: host.isFocused(),
      targets: remoteAccess.pushTargets(),
      watching: remoteAccess.watchingDevices,
    }),
    send: (messages) => remoteAccess.sendPush(messages),
    asking: (project, account) => phoneAlerts.asking(project, account),
    // M12 Task 3, rule 9: every queued push gets one audit line, via the
    // same bridge recordPushQueued already reaches for a mutating call —
    // never the token, the title, the body or the project.
    audit: (entries) => {
      for (const e of entries) remoteAccess.recordPushQueued(e.deviceId, e.kind);
    },
    now: Date.now,
    timers: nodeTimers,
    log: (line) => console.error(line),
  });

  // Reviews (Task 10): the service's change notices reach the renderer and,
  // via REMOTE_PUSH_POLICY's reliable "reviews:changed", a paired phone;
  // its notify events go through the same notifier (focus, watching and
  // coalescing rules, audit) every other push kind does. Both listeners
  // are cleared by reviews.dispose() at shutdown.
  reviews.onChanged((prKey) => broadcast.send("reviews:changed", prKey));
  todos.onChanged(() => broadcast.send("todos:changed", null));
  tracker.onChanged(() => broadcast.send("tracker:changed", null));
  trackerAiFill.onEvent((event) => broadcast.send("tracker:aiFillEvent", event));
  // Tracker P4 (D13): each action's stored change reaches the window (tracker:actionChanged), and
  // each event that needs the user (an approval request, a run finished, failed or stopped on a
  // conflict) is a desktop notification: local to the attached app, which shows it natively
  // (main's tracker-alerts.ts, like collab:alert). Not the phone notifier: a push kind would touch
  // @jarvis/wire's PUSH_KINDS and the mobile app, and the Tracker is desktop-only (D10).
  const trackerActions = createTrackerActionEvents({
    service: tracker.service,
    changed: (change) => broadcast.send("tracker:actionChanged", change),
    alert: (alert) => broadcast.local("tracker:alert", alert),
    onError: (error) => console.error(`tracker: action alert failed: ${errorMessage(error)}`),
  });
  tracker.onActionEvent((event) => trackerActions.handle(event));
  reviews.onNotify((event) => notifier.review(event));

  // Keep awake (Task 18): the core decides when the machine must stay
  // awake; the attached app holds the OS stay-awake (host.setStayAwake).
  // The fallback's idle clock and its Shift press are macOS commands run
  // with execFile semantics and a timeout — there is no electron here, so
  // no powerMonitor.
  const AWAKE_COMMAND_LIMITS = { timeoutMs: 5_000, maxOutputBytes: 256 * 1024 };
  keepAwake = createKeepAwake({
    config: () => config.awake ?? DEFAULT_AWAKE,
    saveConfig: async (patch) => {
      const result = await writeConfig((current) => ({
        ...current,
        awake: { ...(current.awake ?? DEFAULT_AWAKE), ...patch },
      }));
      if (!result.ok) throw new Error(`awake: save failed: ${result.detail}`);
    },
    setBlocker: (on) => host.setStayAwake(on),
    platform,
    shells,
    scanAgents: () =>
      listAgentProcesses({
        exec: (command, args) => runCommand(command, args),
        platform,
        agents: registry.list(),
        ownedPids: () => sessions.ownedPids(),
        jarvisPid: process.pid,
        terminalShells: () => shells.shellPids(),
        claimsPid: (agentId, pid) => sessionImporter.claimsPid(agentId, pid),
        now: () => Date.now(),
      }),
    idleSeconds: async () => {
      const result = await runCommandWithLimits(
        IDLE_TIME_COMMAND.file,
        [...IDLE_TIME_COMMAND.args],
        AWAKE_COMMAND_LIMITS,
      );
      const seconds = result.code === 0 ? parseHidIdleSeconds(result.stdout) : undefined;
      if (seconds === undefined) throw new Error("awake: no idle time from ioreg");
      return seconds;
    },
    pressShift: async () => {
      const result = await runCommandWithLimits(
        PRESS_SHIFT_COMMAND.file,
        [...PRESS_SHIFT_COMMAND.args],
        AWAKE_COMMAND_LIMITS,
      );
      if (result.timedOut || result.code !== 0) {
        throw new Error(`osascript exited ${result.code}: ${result.stderr.trim().slice(0, 200)}`);
      }
    },
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    interval: (fn, ms) => {
      const timer = setInterval(fn, ms);
      timer.unref();
      return () => clearInterval(timer);
    },
  });
  const awake = keepAwake;
  awake.onChanged((status) => broadcast.send("awake:changed", status));
  awake.start();

  const settings = createSettingsHandlers({
    readConfig: () => loadConfig(DEFAULT_CONFIG_PATH),
    // The same hoisted writeConfig instance createRemoteAccess's own
    // onIdleDisabled callback uses above — never a second writer to
    // jarvis.yaml. After a successful write, the file on disk is the
    // only source of truth for `remote:` (a remote-origin settings:save
    // keeps `remote` and `daemon` from that file — ipc.ts saveFromRemote) — so
    // writeConfig re-reads the file rather than trusting `draft.remote`,
    // and applies whatever that read finds to the live bridge, via the
    // queued applyFromDisk above it. A rejected re-read (or a rejected
    // apply) is logged, never thrown: the save itself already succeeded,
    // and a phone or the laptop's own Settings panel is not left hanging
    // on the bridge catching up.
    writeConfig,
    validateDraft,
    run: runCommand,
    // A restart the user did not ask for is the wrong kind of "helpful"
    // — this only ever fires from the renderer's own Restart button
    // click, or a paired device's, after a save has already succeeded. A
    // restart nothing would bring back reports "no-service" to the asker.
    restart: () => host.restart(),
    language: PRIMARY_LANGUAGE,
  });

  // Important 4: wiring is built and started here — before ipcMain
  // handlers are registered, before the recorder/hotkeys exist, and
  // before the window ever loads a page a user could interact with — so
  // no turn produced between now and the (slow, up-to-5s) startup health
  // report can ever be dropped. Previously wiring.start() (where
  // orchestrator.onTurn / sessions.onChange are first subscribed) ran
  // only after `await reportPromise`, so a turn handled during that
  // window was spoken by TTS but never reached "turn:new" — gone, with
  // no replay.
  const wiring = buildWiring({
    send: broadcast.send,
    readMetrics: createMetricsReader(),
    intervalMs: 2000,
    // Merged, so a Jarvis session's own state change does not push a
    // Jarvis-only list and drop every external row until the next
    // explicit sessions:refresh.
    onSessionsChange: (cb) => sessions.onChange(() => cb(mergedSessions())),
    onTurn: (cb) => orchestrator.onTurn(cb),
    onChangeCounts: (cb) => changeTracker.onChange(cb),
    onSessionOutput: (cb) => sessions.onOutput(cb),
    refreshChanges: () => changeTracker.refresh(),
    // Slower than the 2s metrics tick: a git status on a large repository
    // is far more expensive than reading /proc-equivalent counters, and
    // change counts do not need second-level freshness.
    changesIntervalMs: 5000,
    onProvidersChange: (cb) => providers.onChange(cb),
    onWorkspaceChange: (cb) => workspace.onChange(cb),
    refreshHealth: () => providers.refreshHealth(),
    healthIntervalMs: PROVIDER_HEALTH_INTERVAL_MS,
    // Minimised, or behind the screen lock. Not `isVisible()` alone: a
    // full-screen window on a background Space still reports visible, and
    // refreshChanges spawns two git processes per repo every tick. A
    // hidden window still wakes for a paired phone actually subscribed to
    // this specific push — a phone watching metrics should not have to
    // wait for the laptop's own window to be on screen too.
    isAwake: (channel) => host.isAwake() || remoteAccess.hasSubscriber(channel),
  });
  wiring.start();

  // Where a suspended hosted-app tab should be rebuilt — see the
  // declaration of resumeHostedApp above the TabHost. Every branch goes
  // through the same handler the tab's own button uses, so "reuse if
  // running, start if not" is decided in exactly one place.
  resumeHostedApp = async (tab) => {
    switch (tab.kind) {
      case "editor": {
        const result = await editor.open(tab.project, tab.detail);
        return result.ok ? result.value : undefined;
      }
      case "database": {
        const result = await database.open(tab.project);
        return result.ok ? result.value.url : undefined;
      }
      case "cluster": {
        if (tab.detail === undefined) return undefined;
        // `background: true` because this resume is a consequence of Jarvis
        // reclaiming memory, not of anybody asking to sign in. A foreground
        // call may start a real `saml2aws` in a terminal tab and push MFA
        // to the user's phone; clicking a tab you already had open is not
        // consent to that. With the session gone the tab reloads its stored
        // URL and says so, and the Cluster button is right there.
        const result = await cluster.open(tab.project, tab.detail, { background: true });
        return result.ok ? result.value : undefined;
      }
      default:
        // A web or chat tab is its URL and nothing else.
        return undefined;
    }
  };

  /** Projects whose `kind` tab is open and not suspended. DbGate and
   *  Headlamp both key by project name, so this is their whole answer. */
  const neededProjects = (kind: TabKind): Set<string> =>
    new Set(
      workspace
        .state()
        .tabs.filter((tab) => tab.kind === kind && !tab.suspended)
        .map((tab) => tab.project),
    );

  /** code-server keys by the (project, folder) pair rather than by project,
   *  so a project with two editor roots has two processes and only one of
   *  them may still be needed. `detail` is the root's declared name, and
   *  resolving it exactly as createEditorHandlers does is what keeps this
   *  in step with what was actually started — codeServerKey is shared for
   *  the same reason. */
  const neededEditorKeys = (): Set<string> => {
    const keys = new Set<string>();
    for (const tab of workspace.state().tabs) {
      if (tab.kind !== "editor" || tab.suspended) continue;
      const projectPath = config.projects[tab.project];
      if (projectPath === undefined) continue;
      if (tab.detail === undefined) {
        keys.add(codeServerKey(projectPath, projectPath));
        continue;
      }
      const root = config.editors[tab.project]?.find((entry) => entry.name === tab.detail);
      if (root !== undefined) keys.add(codeServerKey(projectPath, join(projectPath, root.path)));
    }
    return keys;
  };

  const sidecarIdleMs = config.performance.stopSidecarsAfterMinutes * MINUTE_MS;
  const editorReaper = createSidecarReaper({
    runningKeys: () => codeServer.runningKeys(),
    stop: (key) => codeServer.stop(key),
    now: Date.now,
    idleMs: sidecarIdleMs,
  });
  const databaseReaper = createSidecarReaper({
    runningKeys: () => dbgate.runningKeys(),
    stop: (key) => dbgate.stop(key),
    now: Date.now,
    idleMs: sidecarIdleMs,
  });
  const clusterReaper = createSidecarReaper({
    runningKeys: () => headlamp.runningKeys(),
    stop: (key) => headlamp.stop(key),
    now: Date.now,
    idleMs: sidecarIdleMs,
  });

  // The order matters: sweepIdle runs first, so a tab suspended on this
  // very tick is already out of `needed` when the reapers read it, and its
  // sidecar starts its own grace period from here rather than a minute
  // later.
  const sweepTimer = setInterval(() => {
    host.sweepIdleViews();
    // A page opened from the app on this phone has no tab here; its live connection keeps it.
    editorReaper.sweep(
      phoneSidecars?.busy("editor") ? new Set(codeServer.runningKeys()) : neededEditorKeys(),
    );
    databaseReaper.sweep(
      phoneSidecars?.busy("database") ? new Set(dbgate.runningKeys()) : neededProjects("database"),
    );
    clusterReaper.sweep(neededProjects("cluster"));
  }, SWEEP_INTERVAL_MS);

  // Every child this process started, released exactly once.
  //
  // Hung off more than the window's "closed" event on purpose. Each of
  // these children outlives its parent on POSIX — there is no
  // PDEATHSIG on macOS — so anything that ends the main process without
  // closing the window leaks them, and they are long-lived servers, not
  // one-shot commands. Ctrl+C in the terminal that ran `pnpm start` is
  // the case that actually bit: it left three headlamp-server processes
  // alive at once, each holding a port and a kubeconfig exec plugin.
  // Idempotent because the paths below overlap on a clean quit.
  let released = false;
  // Stopped once, whichever of releaseChildren and shutdown gets there
  // first; both see the same promise. Never rejects: a failure is logged.
  let remoteStopped: Promise<void> | undefined;
  const stopRemote = (): Promise<void> => {
    remoteStopped ??= remoteAccess
      .stop()
      .catch((error: unknown) =>
        console.error(`remote bridge: stop failed: ${errorMessage(error)}`),
      );
    return remoteStopped;
  };
  let uploadsStopped: Promise<void> = Promise.resolve();
  let shellsStopped: Promise<void> = Promise.resolve();
  // The tab namer's in-flight check and the Reviews gh children, awaited
  // (bounded) by shutdown() like the shells.
  let tabNamesStopped: Promise<void> = Promise.resolve();
  let ghStopped: Promise<void> = Promise.resolve();
  // The Tracker's running sync cycle, then its store's close; awaited (bounded) the same way.
  let trackerStopped: Promise<void> = Promise.resolve();
  // Set by shutdown({ processExiting: false }): the app's own core stopping
  // while the process lives on, its tabs handed to the daemon.
  let handingOver = false;
  const releaseChildren = (): void => {
    if (released) return;
    released = true;
    // Each step is guarded so that one that throws — destroying a
    // WebContentsView from a signal handler is the plausible one — does
    // not strand every child after it. A leaked process is worse than a
    // logged error.
    const safely = (what: string, release: () => void): void => {
      try {
        release();
      } catch (error) {
        console.error(`[shutdown] ${what} failed: ${errorMessage(error)}`);
      }
    };
    // First, before anything below changes what the tabs look like: the
    // state a restart restores is the one the user left.
    safely("workspace state", () => {
      stopWaitingForWorkspace();
      workspaceSaver.flushSync();
      workspaceSaver.dispose();
      clearInterval(workspaceSaveTimer);
    });
    safely("wiring", () => wiring.stop());
    // Before the bridge it reports to.
    safely("tailnet guard", () => tailnetGuard.stop());
    // The bridge's own listener and its sockets — stop() removes the push
    // sink too (remote-access.ts), so a relaunch never double-sends.
    //
    // `void`, not `await`: releaseChildren() itself is synchronous, called
    // from three unawaitable places (window "closed", app "will-quit",
    // and a signal handler that calls process.exit() right after it) —
    // making it async would need "will-quit" to event.preventDefault()
    // and re-quit once every safely() step's promise settles, which the
    // signal-handler path can't do at all (there is no listener to
    // prevent-default there; the process is exiting on its own). So
    // remoteAccess.stop()'s final audit line (and any other in-flight
    // config/devices write bridge.stop() awaits) may not finish flushing
    // to disk before the process actually exits on a fast quit — a real,
    // accepted gap (M4 final review, minor), not one this fix wave closes.
    safely("remote bridge", () => {
      void stopRemote();
    });
    // Clears the notifier's own quiet timers and unsubscribes from
    // sessions/onTurn — otherwise both outlive the window they were
    // watching for.
    safely("notifier", () => notifier.dispose());
    safely("pane attention", () => paneAttention.dispose());
    // M9 Task 3: invalidates every staged device's generation before best-
    // effort disk cleanup, same fire-and-forget treatment as the bridge's
    // own stop() above — a fast quit may not see this finish flushing
    // either, and that is the same accepted gap.
    safely("uploads", () => {
      uploadsStopped = uploadStore
        .stop()
        .catch((error: unknown) => console.error(`uploads: stop failed: ${errorMessage(error)}`));
    });
    // The idle sweeps. A live interval keeps the event loop open, so a
    // quit that got this far would otherwise sit there ticking.
    safely("idle sweeps", () => clearInterval(sweepTimer));
    // Each hosted view is a live Chromium process; they do not go away
    // with the window on their own.
    safely("hosted views", () => host.destroyViews());
    // Each open editor is a live code-server child process, same reasoning.
    safely("code-server", () => codeServer.stopAll());
    // And each open Database tab is a live dbgate-serve child process.
    safely("dbgate", () => dbgate.stopAll());
    safely("phone sidecars", () => void phoneSidecars?.close());
    // And each open Cluster tab is a live headlamp-server child process.
    safely("headlamp-server", () => headlamp.stopAll());
    // Before the shells' last output and the Reviews service go: it renames
    // tabs and links panes from that output.
    safely("pr tab names", () => prTabNamer.stop());
    // And each open Terminal tab is a live shell.
    // shutdown() awaits their exits: a live shell holds its cwd.
    safely("shells", () => {
      shellsStopped = shells.stopAll();
    });
    // And the importer holds an fs watch per transcript directory.
    safely("session importer", () => sessionImporter.stop());
    // The review poller's timer and the delivery timers.
    safely("reviews", () => reviews.dispose());
    // Nothing more reaches the window or a notification about actions, then the
    // Tracker refuses new actions, the sync scheduler stops (a running cycle is
    // aborted between steps and waited for) beside the running actions, and
    // tracker.db closes. dispose() never rejects.
    safely("tracker actions", () => trackerActions.dispose());
    safely("tracker", () => {
      trackerStopped = tracker.dispose();
    });
    safely("todos", () => todos.dispose());
    // Releases the stay-awake and the fallback's timers.
    safely("keep awake", () => awake.dispose());
    // Its gh children: after dispose, so nothing spawns another.
    safely("gh", () => {
      ghStopped = ghChildren.stopAll();
    });
    // The sessions-directory watches and the tab-name re-check timer.
    safely("session tab names", () => {
      tabNamesStopped = sessionTabNamer.stop();
    });
    // The saved tabs pass to the next core only once this one's shells (and
    // the Claude sessions in them) have exited, bounded: the flush above
    // already wrote what the next core will restore. A hard exit leaves a
    // lock whose owner is gone, which the next core takes over.
    safely("workspace lock", () => {
      const bound = new Promise<void>((resolve) => {
        setTimeout(resolve, SHELL_EXIT_WAIT_MS).unref();
      });
      void releaseWorkspaceLock({
        lock: workspaceLock,
        processExiting: !handingOver,
        shellsGone: shellsStopped,
        bound,
      });
    });
    // The chat view's transcript watches and its pending pushes.
    safely("claude view", () => claudeViewNotifier.stop());
    safely("office", () => {
      officeWatcher.stop();
      for (const stopFeed of stopOfficeFeeds) stopFeed();
    });
    // One headless terminal per pane that printed.
    safely("pane screens", () => paneScreens.dispose());
    // A recording started but never stopped holds ffmpeg — and the
    // microphone — open indefinitely.
    safely("recorder", () => recorder.abort());
    safely("phone browser", () => phoneBrowser?.kill());
    // Dictation's own recording, and its private temp directory.
    safely("dictation", () => dictation.dispose());
    // Sessions still "starting"/"running"/"waiting" never reach
    // SessionManager#update's endedAt-setting branch on their own once
    // the window is gone, so their history() rows would stay wrong
    // forever, sorted to the very top (most-recently-active first).
    // kill() is the same path a user-initiated stop takes, so it
    // persists an endedAt-bearing row through the normal #persist choke
    // point — and it releases the agent process, which is the reason
    // this belongs here rather than only in "will-quit".
    safely("sessions", () => {
      for (const session of sessions.list()) {
        if (session.state === "done" || session.state === "dead") continue;
        sessions.kill(session.id);
      }
    });
    // Each followed container log is a live `docker logs -f` child.
    safely("docker logs", () => followers.closeAll());
    // Task 5: the plan directories' fs.watch handles and their rescan
    // interval — same reasoning as "session importer" above.
    safely("plan watcher", () => stopPlanWatch());
  };

  // A session started in a terminal has no pty backlog — only the
  // transcript the importer recorded a path to. Without this the session
  // view opened blank for all 89 imported sessions. External rows are
  // included here (never in sessionResume just below): opening a
  // transcript is read-only, exactly what "outside Jarvis" is still
  // allowed to do.
  const sessionTranscript = createTranscriptHandler({
    history: () => [...sessionStore.history(), ...externalSessions.values()],
    readFile: (path) => readFile(path, "utf8"),
  });

  // Continuing a past session in a Workspace Terminal tab: Jarvis opens
  // the tab in the directory the session ran in and types the resume
  // command. The agent then runs as an ordinary terminal process that
  // Jarvis does not own — a real shell, at the cost of no live state.
  //
  // `history` deliberately excludes externalSessions (unlike
  // sessionTranscript above): an "ext-<pid>" id is not a real transcript
  // id `--resume` understands, and a row already running outside Jarvis
  // has no business being typed into a second time — resuming it here
  // would fail unhelpfully at best. history().find() finding nothing for
  // such an id is exactly cannotResumeSession's refusal path.
  const sessionResume = createResumeInTerminalHandler({
    history: () => sessionStore.history(),
    // Which shell the tab will type this into — the only thing about the
    // line that differs by platform — the injected one, read once in
    // main.ts.
    shell: platform === "win32" ? "powershell" : "posix",
    // Live: a project copied to the phone can bring a new agent.
    get agents() {
      return Object.fromEntries(registry.list().map((agent) => [agent.id, agent]));
    },
    projects: config.projects,
    directoryExists: async (path: string) => {
      try {
        return (await stat(path)).isDirectory();
      } catch {
        return false;
      }
    },
    // Through the terminal handlers, never around them: they are what
    // registers a tab's directory for path completion and history
    // affinity, so a resumed terminal is a terminal like any other.
    openTerminal: (project: string, cwd: string) => {
      const opened = terminal.open(project, cwd);
      if (!opened.ok) throw new Error(opened.text);
      return opened.value;
    },
    sendInput: (tabId: string, data: string) => terminal.input(tabId, data),
    language: PRIMARY_LANGUAGE,
  });

  const repositories = createRepositoryTools({
    config,
    agents: () => registry.list(),
    sessions,
    history: () => sessionStore.history(),
    worktrees: sessionWorktrees,
    git,
    terminal,
    language: PRIMARY_LANGUAGE,
  });
  const claudeTerminal = createClaudeTerminal({
    shell: platform === "win32" ? "powershell" : "posix",
    agents: () => registry.list(),
    openTerminal: (project) => terminal.open(project),
    sendInput: (tabId, data) => terminal.input(tabId, data),
    language: PRIMARY_LANGUAGE,
  });

  // The main process owns the sessionId -> projectPath mapping, so a
  // compromised renderer can request git data only for a repo a real
  // session is already running against, never an arbitrary path — see
  // createGitHandlers' own doc comment.
  const gitHandlers = createGitHandlers({
    git,
    // Pull, push and `gh` run with agentEnv, the login-shell PATH, read
    // per call because it is resolved after startup.
    remote: createGitRemoteOps({
      env: () => agentEnv,
      // The per-project GitHub account is a setting of the phone's core.
      ...(isPhone ? { ghEnv: (cwd: string) => githubTokenEnv(cwd, agentEnv) } : {}),
    }),
    worktrees: sessionWorktrees,
    sessions: {
      get: (id) =>
        id.startsWith("repository:")
          ? repositories.gitTarget(id)
          : gitSession(id, (own) => sessions.get(own), externalSessions, config.projects),
    },
    language: PRIMARY_LANGUAGE,
    refresh: () => changeTracker.refresh(),
  });

  // See docker-followers.ts for why there is one `docker logs -f` per tab.
  const followers = createDockerFollowers({
    follow: (container, onChunk) => dockerClient.follow(container, onChunk),
    send: (tabId, chunk) => broadcast.send("docker:log", { tabId, chunk }),
  });

  async function listVoices() {
    // Each platform's own source of system voices, and nothing where there
    // is none: asking `say -v '?'` on Linux spawns a binary that is not
    // there, waits for it to fail, and returns the same empty list this
    // does immediately.
    const installed =
      platform === "darwin"
        ? await listInstalledVoices()
        : platform === "win32"
          ? await listWindowsVoices(windowsPowerShellPath(process.env))
          : [];
    // Piper is offered beside the system voices rather than in a separate
    // control: from where the user stands it is simply the best-sounding
    // English voice on the list.
    const system = installed.map((voice) => ({ ...voice, engine: "say" as const }));
    const piperVoices = [
      ...(piperReady
        ? [{ name: PIPER_VOICE, language: "en_GB", upgraded: true, engine: "piper" as const }]
        : []),
      // Arabic is only ever a Piper model off darwin — there is no `say` to
      // name a system voice with, so without this the Arabic picker would
      // be an empty control on a bilingual app.
      ...(arabicPiperReady && platform !== "darwin"
        ? [
            {
              name: PIPER_ARABIC_VOICE,
              language: "ar_JO",
              upgraded: true,
              engine: "piper" as const,
            },
          ]
        : []),
    ];
    return [...piperVoices, ...system];
  }
  // The sample is spoken through the same MacSpeech the app uses, so a
  // preview sounds exactly like the thing being chosen — including the
  // Enhanced upgrade, which is the whole point of listening first.
  function previewVoice(name: string, language: "ar" | "en"): void {
    const spoken = language === "ar" ? VOICE_SAMPLE.ar : VOICE_SAMPLE.en;
    // PIPER_VOICE is not a `say` voice, so a preview of it has to go through
    // Piper — otherwise the button would demo a different voice than the one
    // being chosen, which is the one thing a preview must not do.
    const preview =
      name === PIPER_VOICE && piperReady
        ? new PiperSpeech({
            binary: config.voice.piperBinary,
            model: config.voice.piperModel,
            player,
          })
        : name === PIPER_ARABIC_VOICE && arabicPiperReady
          ? new PiperSpeech({
              binary: config.voice.piperBinary,
              model: config.voice.piperArabicModel,
              player,
            })
          : platform === "darwin"
            ? new MacSpeech({ arabicVoice: name, englishVoice: name }, defaultSpeechRunner)
            : undefined;
    // Off darwin there is no `say` to preview a named system voice with,
    // and the Settings panel does not offer that list there — see
    // renderer/settings.ts.
    void preview?.speak(spoken, language).catch(() => undefined);
  }

  // The env is a getter: agentEnv gains the login-shell PATH after startup, and
  // a launchd daemon's own PATH has no ffmpeg on it.
  const recorder = new Recorder(createRecorderDeps(platform, () => agentEnv));

  // The chat composer's dictation (dictation.ts). It shares the microphone
  // with the voice turn: each refuses while the other records.
  const DICTATION_TRANSCRIBE_MS = 180_000;
  // One microphone: whichever of voice and dictation holds it, the other waits.
  const micGuard = createMicGuard({
    dictationActive: () => dictation.active(),
    voiceRecording: () => recorder.isRecording(),
    startRecording: () => recorder.start(),
    announce: (listening) => broadcast.send("voice:listening", listening),
  });
  const dictation = createDictation({
    makeRecorder: async () => {
      await agentEnvReady;
      return createDictationRecorder({
        recorder: createRecorderDeps(platform, () => agentEnv),
        makeDir: async () => {
          const dir = await mkdtemp(join(tmpdir(), "jarvis-dictation-"));
          await chmod(dir, 0o700);
          return dir;
        },
        removeDir: (dir) => rm(dir, { recursive: true, force: true }),
      });
    },
    transcribe: async (wavPath) => {
      // Whisper or its model not being there is its own answer, not a failure.
      const { binaryPath, modelPath } = config.whisper;
      try {
        if (isAbsolute(binaryPath)) await access(binaryPath);
        await access(modelPath);
      } catch {
        throw new WhisperMissingError();
      }
      try {
        return await transcribe(wavPath, config.whisper, (command, args) =>
          limitedWhisperRunner(command, args, DICTATION_TRANSCRIBE_MS),
        );
      } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT")
          throw new WhisperMissingError();
        throw error;
      }
    },
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    busy: () => micGuard.voiceHoldsMicrophone(),
    hostsAgent: async (paneKey) => {
      try {
        if (!agentSessions.live(paneKey)) return false;
        return (await agentSessions.session(paneKey, true)) !== undefined;
      } catch {
        return false;
      }
    },
    log: (token) => console.warn(`[dictation] ${token}`),
  });

  function startVoice(): void {
    micGuard.startVoice();
  }

  // Alt+Space / Alt+Shift+Space is a press-to-start / press-to-stop-and-send
  // pair, not a genuine toggle on one key: macOS reserves plain toggling of
  // a single combo for other system uses, and a distinct stop key also
  // means "stop without holding" is unambiguous to the user. The mic
  // button in the renderer drives the same pair through voice:start /
  // voice:stop IPC calls below, so voice has exactly one implementation
  // regardless of which control triggers it.
  function stopVoice(): void {
    // The mic button already guards this on the renderer's own
    // `isListening` flag; Alt+Shift+Space has no such guard, so a stop
    // with nothing active (e.g. the hotkey fired twice) must be a
    // silent no-op rather than falling through to recorder.stop()'s
    // "Not recording" throw, which processVoiceTurn's catch renders to
    // the user as a spurious "تعذر تسجيل الصوت: Not recording" turn.
    if (!recorder.isRecording()) return;

    broadcast.send("voice:listening", false);

    // Important 6: the whole turn — recorder stop, transcription, and
    // orchestrator dispatch — is wrapped in one promise chain with a
    // top-level `.catch`. Previously this was `void (async () => {...})()`
    // with a try/finally but no catch: if the `finally` block itself threw
    // (or any awaited call inside it rejected past its own local catch),
    // the rejection had no handler and Node's default
    // `--unhandled-rejections=throw` would kill the whole main process
    // mid-sentence.
    processVoiceTurn().catch((error) => {
      console.error(`Voice turn failed: ${errorMessage(error)}`);
    });
  }

  // See dispatch.ts's "voice:target" comment for where this goes.
  let voiceTargetSessionId: string | undefined;

  // tailscale-cert.ts's own injected deps, wired to the real
  // subprocess/filesystem/home directory — the fixed macOS app-bundle CLI
  // path only applies on darwin (findTailscaleCli), so the injected
  // `platform` is handed in here, the same place defaultHeadlampBinary
  // gets it, rather than read inside tailscale-cert.ts itself.
  const tailscaleCertDeps: TailscaleCertDeps = {
    exec: (command, args, limits) =>
      runCommandWithLimits(command, args, limits, tailscaleCliEnv(process.env)),
    fs: {
      access: (path) => access(path),
      mkdir: async (path, options) => {
        await mkdir(path, options);
      },
      chmod: (path, mode) => chmod(path, mode),
    },
    homedir,
    platform,
  };

  // Tailnet machines (tailnet-peers.ts): `tailnet:peers`' finder, over the
  // same Tailscale deps; probes go to each peer's own web listener.
  const tailnetPeers = createTailnetPeers({
    tailscale: tailscaleCertDeps,
    probe: probePeerFile,
    now: () => Date.now(),
  });

  // Tailscale access's guard (tailnet-guard.ts): idle until the switch is on.
  // Each read goes to the live config, which a settings save merges in place.
  const tailnetGuard = createRemoteTailnetGuard({
    remote: () => config.remote,
    access: remoteAccess,
    tailscale: tailscaleCertDeps,
    certificateExpiry: (certPath) => certificateExpiry((path) => readFile(path, "utf8"), certPath),
    timers: nodeTimers,
    now: Date.now,
    log: (line) => console.error(line),
  });

  // The phone's Fit toggle (terminal-fit-overrides.ts): shared with
  // onDeviceDisconnected above, which runs only well after this is set.
  const fitOverrides = createTerminalFitOverrides({
    resize: (paneKey, cols, rows) => terminal.resize(paneKey, cols, rows),
  });
  // Every request handler, in one table (dispatch.ts). Each host registers
  // it on its own transport; the remote bridge calls the same table with a
  // different Origin.
  // A broken collab.db must not stop Jarvis: run collab as unconfigured with
  // the error shown in Settings, on a throwaway in-memory store.
  let collabStartupError: string | undefined;
  let collabStore: ReturnType<typeof createSqliteCollabStore>;
  try {
    collabStore = createSqliteCollabStore(join(homedir(), ".config/jarvis/collab.db"));
  } catch (err) {
    collabStartupError = `Collaboration is off: couldn't open its database (${
      err instanceof Error ? err.message : String(err)
    })`;
    console.error(`[collab] ${collabStartupError}`);
    collabStore = createSqliteCollabStore(":memory:");
  }
  const collabClientId = collabGithubClientId(config.collab);
  // The key lookup needs no client id, so Check works even when sign-in is unconfigured.
  const collabGithub = createGithubClient({
    fetch: (input, init) => fetch(input, init),
    clientId: collabClientId ?? "",
    ...(config.collab?.githubApiBase === undefined ? {} : { apiBase: config.collab.githubApiBase }),
    ...(config.collab?.githubLoginBase === undefined
      ? {}
      : { loginBase: config.collab.githubLoginBase }),
    now: () => Date.now(),
    sleep: abortableSleep,
  });
  // Rooms: one embedded partyline, started on the first room or join (never at core start).
  // Off when collab.db could not be opened, or when no bundle location was given.
  const collabProjects = (): Promise<CollabProject[]> =>
    Promise.all(
      Object.entries(config.projects).map(async ([name, path]): Promise<CollabProject> => {
        try {
          const remote = await gitOriginUrl(path);
          const key = remote === undefined ? undefined : projectKeyFromRemote(remote);
          return key === undefined ? { name } : { name, key };
        } catch {
          return { name };
        }
      }),
    );
  const roomsOff =
    collabStartupError !== undefined
      ? "collab.db could not be opened"
      : deps.partylineBundle === undefined
        ? "no partyline bundle"
        : undefined;
  // Collaboration alerts (collab-alerts.ts): the desktop app shows them natively (main.ts's
  // desktop-alerts.ts, with a click target) and the window sounds them; an Expo push goes to
  // paired phones when push is on. Status rules: Do not disturb shows nothing, Busy shows
  // without sound or push, calls are rung by the call service.
  // The kind a Firebase phone seals a collaboration alert as (the others follow the push's own
  // `kind`: a chat push is a message, a ring is sent by the call service itself).
  const FCM_KIND_OF_ALERT: Partial<Record<CollabAlert["kind"], FcmKind>> = {
    message: "message",
    "missed-call": "missed",
    online: "quiet",
    other: "request",
  };
  const soundsOn = (): boolean => config.collab?.notificationSounds !== false;
  const sendPushes = (
    body: string,
    kind?: "call" | "chat",
    chat?: { conv?: string; thread?: string },
    extras?: PushExtras,
  ): void => {
    if (!remoteAccess.pushSettings().enabled) return;
    // A chat push also names its conversation and thread (opaque ids, no text): a tap opens it.
    const data: Record<string, string> = kind === undefined ? {} : { kind };
    if (kind === "chat" && chat?.conv !== undefined) {
      data["conv"] = chat.conv;
      if (chat.thread !== undefined) data["thread"] = chat.thread;
    }
    remoteAccess.sendPush(
      remoteAccess.pushTargets().map((target) => ({
        to: target.token,
        title: MESSAGES.pushTitle(target.language),
        body,
        data,
        sound: "default" as const,
        priority: "high" as const,
        channelId: "jarvis",
        ttl: PUSH_TTL_SECONDS,
      })),
      extras,
    );
  };
  // The Activity log: everything below that notified the user is written here too, shown or not
  // (Do not disturb hides the popup, not the log). Bodies obey "message previews".
  const activity = createActivityService({
    store: collabStore,
    now: () => Date.now(),
    previews: () => config.collab?.messagePreviews !== false,
    push: (unread, extra) => broadcast.send("collab:activityUpdate", { unread, extra }),
  });
  activity.prune();
  const notifyAlert = (
    alert: Omit<CollabAlert, "sound">,
    pushBody?: string,
    log?: Pick<ActivityInput, "kind" | "title" | "body">,
  ): void => {
    const entry = activityOfAlert(alert, log);
    if (entry !== undefined) {
      // The log must never cost a notification: a failed write (busy, disk full) is logged.
      try {
        activity.record(entry);
      } catch (error) {
        console.error(`[collab] activity log: ${errorMessage(error)}`);
      }
    }
    const policy = alertPolicy(alert.kind, statusRef?.get().mine.chosen, soundsOn());
    if (!policy.show) return;
    broadcast.local("collab:alert", { ...alert, sound: policy.sound });
    if (policy.push && pushBody !== undefined) {
      // A chat push says so: the phone's "Sound for chat messages" switch looks at the kind.
      const fcmKind = FCM_KIND_OF_ALERT[alert.kind];
      sendPushes(
        pushBody,
        pushKindOf(alert.kind),
        {
          ...(alert.conv === undefined ? {} : { conv: alert.conv }),
          ...(alert.thread === undefined ? {} : { thread: alert.thread }),
        },
        fcmKind === undefined ? undefined : { kind: fcmKind },
      );
    }
  };
  // `pushBody` defaults to the desktop text; the approval notice passes one without the action.
  const notifyCollab = (body: string, pushBody: string = body, login?: string): void =>
    notifyAlert(
      { kind: "other", title: "Jarvis", body, ...(login === undefined ? {} : { login }) },
      pushBody,
    );
  /** A chat notification (chat-notify.ts): "Name: preview" with previews on. */
  const notifyChat = (
    login: string,
    info: { name?: string; preview: string; conv?: string; thread?: string } | undefined,
    kind: ChatNotifyKind,
  ): void => {
    const n = chatNotification(login, info, kind, {
      previews: config.collab?.messagePreviews !== false,
      pushDetails: remoteAccess.pushSettings().includeProjectNames,
    });
    notifyAlert(
      {
        kind: "message",
        title: "Jarvis",
        body: n.body,
        login: login.toLowerCase(),
        ...(info?.conv === undefined ? {} : { conv: info.conv }),
        ...(info?.thread === undefined ? {} : { thread: info.thread }),
      },
      n.pushBody,
      chatActivity(login, info, kind, config.collab?.messagePreviews !== false),
    );
    phoneAlerts.message({ login, ...info });
  };
  const roomsHost = createRoomsHost({
    store: collabStore,
    dbPath: join(homedir(), ".config/jarvis/partyline/rooms.db"),
    load: () => loadPartylineBundle((deps.partylineBundle ?? (() => ""))()),
    projects: collabProjects,
    now: () => Date.now(),
    log: (line) => console.error(`[collab] ${line}`),
    ...(roomsOff === undefined ? {} : { off: roomsOff }),
  });
  const roomsTunnelHost = createRoomsTunnelHost({
    store: collabStore,
    rooms: roomsHost,
    fixTeams: (login) => roomsHost.fixTeamsFor(login),
    projects: collabProjects,
    log: (line) => console.error(`[collab] ${line}`),
  });
  let roomsMemberLink: (mbox: string) => ReturnType<typeof collab.link> = () =>
    Promise.reject(new Error("collab-not-ready"));
  let roomsMemberOnline: (link: Parameters<typeof collab.isOnline>[0]) => boolean = () => false;
  const roomsMember = createRoomsMember({
    store: collabStore,
    link: (mbox) => roomsMemberLink(mbox),
    isOnline: (link) => roomsMemberOnline(link),
    // Any tool call to a contact's room server marks the guard of every live session that has
    // that server (the request does not say which session sent it; marking more is the safe side),
    // whatever the host's reply turns out to be.
    onToolCall: async (hostLogin, token) => {
      await markRoomCallers({
        hostLogin,
        token,
        rooms: collabStore.remoteRooms(),
        sessions: sessions.list(),
        guardDir: (id) => {
          const dir = workGuardDir(id);
          return dir !== undefined && guardPresent(dir) ? dir : undefined;
        },
        projectKey: projectKeyOf,
      });
    },
    // Fix rooms: a per-session bearer is swapped for the real token (or refused) before anything
    // else; set once the services below exist, and until then no bearer is one of ours.
    sessionBearer: (hostLogin, bearer) => fixRoomsRef?.sessionBearer(hostLogin, bearer),
    log: (line) => console.error(`[collab] ${line}`),
  });
  const projectKeyOf = async (path: string): Promise<string | undefined> => {
    try {
      const remote = await gitOriginUrl(path);
      return remote === undefined ? undefined : projectKeyFromRemote(remote);
    } catch {
      return undefined;
    }
  };
  // PR fix rooms (Task 16). The guard and the per-session access come first: the sweep (every row
  // and session dir an earlier run left) runs BEFORE the rooms host warms, which restores teams.
  const fixGuard = createFixGuard({
    secrets: { lookup: (secret) => fixSessionsRef?.lookupSecret(secret) },
    log: (line) => console.error(`[collab] ${line}`),
  });
  const fixProject = async (
    projectKey: string,
  ): Promise<{ name: string; path: string } | undefined> => {
    for (const [name, path] of Object.entries(config.projects)) {
      if ((await projectKeyOf(path)) === projectKey) return { name, path };
    }
    return undefined;
  };
  const fixSessions = createFixSessions({
    store: collabStore,
    rooms: roomsHost,
    member: roomsMember,
    guard: fixGuard,
    manager: sessions,
    // Jarvis's own sessions and the process scan's external ones: the connect picker lists both.
    rows: () => mergedSessions(),
    agents: () => registry.list(),
    project: fixProject,
    self: () => collabRef?.selfLogin(),
    // Jarvis's own git with the user's normal credentials, in a worktree outside every repository.
    checkout: async (projectPath, branch, sha) => {
      const out = await sessionWorktrees.checkout(projectPath, branch, sha);
      return out.ok ? { path: out.value.path } : { error: out.error.code };
    },
    dir: defaultScriptDir(),
    platform: platform === "win32" || platform === "darwin" ? platform : "linux",
    now: () => Date.now(),
    lang: () => PRIMARY_LANGUAGE,
    log: (line) => console.error(`[collab] ${line}`),
  });
  // The sweep's synchronous part (every old row refuses) runs before the spawner can see the
  // service; then the drops finish, the rooms host warms (teams survive a restart), and fix
  // rooms restore after both.
  const sweeping = fixSessions.sweep();
  fixSessionsRef = fixSessions;
  const fixStartup: Promise<void> = sweeping
    .catch((error: unknown) => {
      console.error(`[collab] fix sessions sweep failed: ${errorMessage(error)}`);
    })
    .then(async () => {
      if (roomsOff !== undefined) return;
      // Rooms survive a restart: bring partyline back when teams are stored.
      await roomsHost.warm().catch((error: unknown) => {
        console.error(`[collab] rooms start failed: ${errorMessage(error)}`);
      });
    });
  /** A Jarvis session is running with this resolved config dir (any agent that shares it counts). */
  const isConfigDirLive = (configDir: string, projectPath?: string): boolean =>
    sessions.list().some((x) => {
      if (x.state === "done" || x.state === "dead") return false;
      if (projectPath !== undefined && resolve(x.projectPath) !== resolve(projectPath))
        return false;
      const agent = registry.get(x.agentId);
      if (agent === undefined) return false;
      const verdict = roomsAgents?.eligibility(agent);
      return verdict?.eligible === true && verdict.configDir === configDir;
    });
  let roomsRemote: RoomsRemote | undefined;
  if (roomsOff === undefined) {
    roomsAgents = createRoomsAgents({
      rooms: roomsHost,
      agent: (id) => registry.get(id),
      projectKey: projectKeyOf,
      guardSourceDir: () => join(dirname((deps.partylineBundle ?? (() => ""))()), "hooks"),
      platform: platform === "win32" || platform === "darwin" ? platform : "linux",
      allowDefaultDir: () => config.collab?.allowGuardInDefaultClaudeDir === true,
      notify: notifyCollab,
      isLive: (configDir) => isConfigDirLive(configDir),
      log: (message) => console.error(message),
    });
    // Sessions start synchronously, so agents of projects that already have a room are prepared
    // ahead (the MCP config and guard are in place before a spawn reads them).
    const agentsRef = roomsAgents;
    const prepareExisting = async (ifChanged: boolean): Promise<void> => {
      for (const path of Object.values(config.projects)) {
        const key = await projectKeyOf(path);
        if (key === undefined || collabStore.partylineTeam(key) === undefined) continue;
        for (const agent of registry.list()) {
          if (!agentsRef.eligibility(agent).eligible) continue;
          await agentsRef.prepareAgent(agent.id, path, { ifChanged }).catch((error: unknown) => {
            console.error(`[rooms] prepare ${agent.id} failed: ${errorMessage(error)}`);
          });
        }
      }
    };
    void prepareExisting(false);
    roomsHost.onRevoked(() => void prepareExisting(true));
  }
  // Live co-editing (B4): Yjs sessions relayed over coedit-labelled PeerLinks, edited in
  // Jarvis's code-server through the jarvis-coedit extension and its loopback socket.
  const coedit = createCoedit({
    store: collabStore,
    self: () => collab.selfLogin(),
    projects: () =>
      Promise.all(
        Object.entries(config.projects).map(async ([name, path]) => {
          const key = await projectKeyOf(path);
          return key === undefined ? { name, path } : { name, path, key };
        }),
      ),
    link: (mbox) => collab.link(mbox),
    isIgnored: (root, rel) => gitIsIgnored(root, rel),
    notify: (body) => notifyCollab(body),
    // To the renderer and paired phones (remote-push-policy: latest).
    push: (status) => broadcast.send("coedit:update", status),
    // The same route as the file sidebar's open: code-server rooted at the project, the file
    // opened by payload, the project's own editor tab reused. Only a real path proven inside the
    // project is opened; a file missing from this checkout opens nothing.
    openInEditor: async ({ project, root, file }) => {
      const realRoot = resolveWithin(root, root, realpathSync);
      if (realRoot === undefined) return false;
      const target = resolveWithin(realRoot, join(realRoot, file), realpathSync);
      if (target === undefined) return false;
      const result = await codeServer.open(realRoot, realRoot);
      if (!result.ok) return false;
      showEditorTab(
        {
          tabs: () => workspace.state().tabs,
          navigate: (id, url) => workspace.navigate(id, url),
          activate: (id) => workspace.activate(id),
          open: (name, url, tabDetail) => workspace.open(name, url, "editor", tabDetail),
        },
        project,
        withOpenFilePayload(result.url, target),
        undefined,
      );
      return true;
    },
    log: (line) => console.error(`[coedit] ${line}`),
  });
  const coeditSocket = startCoeditSocket({
    endpointFile: join(
      codeServerRoot,
      "user-data/User/globalStorage/jarvis.jarvis-coedit/endpoint.json",
    ),
    onClient: (client) => coedit.editor(client),
    log: (line) => console.error(`[coedit] ${line}`),
  });
  coeditSocket.catch((error: unknown) => {
    console.error(`[coedit] editor socket failed: ${errorMessage(error)}`);
  });
  // B3, working together: the `work` label on every contact link. It reaches contacts through
  // the collab service built just below, so the link is bound once that exists.
  let workLink: (mbox: string) => ReturnType<typeof collab.link> = () =>
    Promise.reject(new Error("collab-not-ready"));
  /** The config dir of a session's Claude Code agent, where its room guard would live. */
  const workGuardDir = (sessionId: string): string | undefined => {
    const session = sessions.list().find((s) => s.id === sessionId);
    const agent = session === undefined ? undefined : registry.get(session.agentId);
    return agent !== undefined && isClaudeAgent(agent) ? agentConfigDir(agent) : undefined;
  };
  const work = createWorkService({
    // Requests asked in a chat (@x-agent): checked against the chat, replies posted there.
    // The chat service is created after this one, so it is looked up at call time.
    chat: {
      has: (conv, msg, from) =>
        peopleChat
          ?.messages({ conv, limit: 500 })
          .some((m) => m.id === msg && m.from.toLowerCase() === from.toLowerCase() && !m.deleted) ??
        false,
      post: async (conv, text) => {
        if (peopleChat === undefined) return false;
        await peopleChat.send({ conv, text });
        return true;
      },
    },
    // What each contact lets us target (their `grants`), kept in collab.db (v15).
    grants: {
      all: () => collabStore.allContactGrants(),
      set: (login, g) => collabStore.putContactGrants(login, g, Date.now()),
      clear: (login) => collabStore.deleteContactGrants(login),
    },
    contacts: () => collabStore.contacts(),
    link: (mbox) => workLink(mbox),
    projects: async () =>
      Promise.all(
        Object.entries(config.projects).map(async ([name, path]) => {
          const key = await projectKeyOf(path);
          return key === undefined ? { name, path } : { name, path, key };
        }),
      ),
    sessions: {
      // I4: only Claude Code agents ever receive a contact's text; a plain shell never does.
      list: () => {
        const agents = new Map(registry.list().map((agent) => [agent.id, agent]));
        return sessions.list().map((s) => ({ ...s, claude: isClaudeAgent(agents.get(s.agentId)) }));
      },
      write: (id, data) => sessions.write(id, data),
      // The same resolution the brain's session.start uses: the project's routed agent.
      start: (project) => {
        const projectPath = config.projects[project];
        if (projectPath === undefined) throw new Error("unknown project");
        const agent = registry.resolve({ project });
        if (!isClaudeAgent(agent)) throw new Error("not-claude");
        return sessions.start({ project, projectPath, agent });
      },
      // I5: the session's own transcript turns (what `session:transcript` parses).
      transcript: async (id) => {
        const session = sessions.list().find((s) => s.id === id);
        const agent = registry.list().find((a) => a.id === session?.agentId);
        if (session === undefined || agent === undefined || !isClaudeAgent(agent)) return [];
        return readSessionTurns(claudeProjectsDir(agent, homedir()), id);
      },
      onOutput: (listener) =>
        sessions.onOutput((o) => listener({ sessionId: o.sessionId, chunk: o.chunk })),
      backlog: (id) => sessions.snapshot(id).text,
    },
    // A pane key is the tab id, or "tabId:paneId" for a split; the tab names the project.
    terminals: {
      projectOf: (paneKey) => {
        if (!shells.has(paneKey)) return undefined;
        const tabId = paneKey.split(":")[0];
        const tab = workspace.state().tabs.find((t) => t.id === tabId && t.kind === "terminal");
        if (tab === undefined) return undefined;
        return config.projects[tab.project] === undefined ? null : tab.project;
      },
      backlog: (paneKey) => shells.snapshot(paneKey).text,
      onOutput: (listener) =>
        shells.onOutput((o) => listener({ paneKey: o.paneKey, chunk: o.chunk })),
    },
    // C1: the partyline room guard of a session's Claude Code agent, by Jarvis session id
    // (which is Claude Code's own session id, pty.ts --session-id).
    guard: {
      installed: (id) => {
        const dir = workGuardDir(id);
        return dir !== undefined && guardPresent(dir);
      },
      marked: (id) => {
        const dir = workGuardDir(id);
        return dir !== undefined && guardPresent(dir) && guardMarked(dir, id);
      },
      mark: (id) => {
        const dir = workGuardDir(id);
        if (dir !== undefined) markGuardSession(dir, id);
      },
    },
    applyDiff: (projectPath, diff) => applyContactDiff(projectPath, diff),
    notify: (body) => notifyCollab(body),
    push: (snapshot) => broadcast.send("work:update", snapshot),
    pushViewing: (viewing) => broadcast.send("work:viewingUpdate", { viewing }),
    now: () => Date.now(),
    timers: {
      setTimeout: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref();
        return timer;
      },
      clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    },
    log: (line) => console.error(`[collab] ${line}`),
  });
  workRef = work;
  // Calls (B2): the `call` label on every contact link; `collab` is assigned just below.
  let collabRef: ReturnType<typeof createCollabService> | undefined;
  // Presence statuses (beta 2): created once collab and chat exist (below).
  let statusRef: StatusService | undefined;
  // "Notify me when @x is online": one-time, fired from the presence pushes below.
  const onlineWatch = createOnlineWatch();
  // The call-end push of a pushed ring is sent outside alertPolicy (Busy included): the ring
  // itself bypasses it, so its end must too. Only Firebase phones get it (remote-access.ts).
  const callAlertsService = createCallAlerts({
    notifyAlert: (alert, pushBody) => notifyAlert(alert, pushBody),
    pushCallEnd: (call) =>
      sendPushes("", "call", undefined, { kind: "call-end", call: { id: call, video: false } }),
    readCalls: (login) => activity.readCalls({ login }),
  });
  const callAlerts = callAlertsService.event;
  const calls = createCollabCalls({
    store: collabStore,
    identity: async () => collabRef?.identity(),
    link: (mbox) => collabRef?.link(mbox) ?? Promise.reject(new Error("collab-not-ready")),
    iceServers: () => collabRef?.iceServers() ?? [],
    push: (event) => {
      broadcast.send("call:event", event);
      phoneAlerts.call(event);
      // "In a call" follows the calls (a derived status, never stored).
      if (event.type === "update" || event.type === "ended") statusRef?.refresh();
      callAlerts(event);
    },
    // A ring that never rang (Do not disturb, busy): still a line in the Activity log.
    missed: (from, kind) =>
      notifyAlert(
        {
          kind: "missed-call",
          title: "Jarvis",
          body: `Missed ${kind === "video" ? "video" : "voice"} call from @${from}`,
          login: from,
        },
        `Missed call from @${from}`,
      ),
    // The phone's push: "@login is calling" and nothing more (no call id or call kind); the
    // payload's push kind "call" only makes a tap open the phone's call screen. The desktop's
    // own alert (with Accept and Decline) comes from the call events (callAlerts).
    notify: (body, ring) => {
      if (ring === undefined) {
        sendPushes(body, "call");
        return;
      }
      callAlertsService.ringPushed(ring.call);
      sendPushes(body, "call", undefined, {
        kind: "call",
        call: { id: ring.call, video: ring.video },
      });
    },
    now: () => Date.now(),
    // Only the device behind the origin, owner-unlocked; the desktop origin never matches.
    ownerConnected: (origin) =>
      origin.startsWith("remote:") && remoteAccess.isDeviceUnlocked(origin.slice("remote:".length)),
    log: (line) => console.error(`[collab] ${line}`),
  });
  // People chat (B1): created right after collab (it uses collab's key and outbox); links
  // announced before that have no chat yet, and none are announced before collab.start().
  let peopleChat: ChatService | undefined;
  let peoplePrs: PrsService | undefined;
  let peopleTasks: TasksService | undefined;
  let peopleFiles: FilesService | undefined;
  // The embedded relay on the Tailscale address. It runs only while collab.network is
  // "tailscale"; it is bound before collab.refreshNetwork() is called (once per start,
  // stop or rebind), so the home relay resolves to a relay that is already listening.
  const TAILSCALE_STARTUP_WAIT_MS = 3_000;
  const tailscaleRelay = createTailscaleRelay({
    wanted: () => collabRef?.networkStatus().network === "tailscale",
    port: () => tailscalePortOf(collabRef ? collabRef.networkStatus() : config.collab),
    interfaces: () => networkInterfaces(),
    start: (opts) =>
      startNodeRendezvous({
        host: opts.host,
        port: opts.port,
        publicHost: opts.publicHost,
        iceServers: [],
      }),
    hostname: async () => {
      const cli = await findTailscaleCli(tailscaleCertDeps);
      return cli === undefined ? undefined : tailnetName(tailscaleCertDeps, cli);
    },
    onChange: () => {
      if (collabRef?.networkStatus().network === "tailscale") {
        void collabRef.refreshNetwork().catch(() => undefined);
      }
    },
    log: (line) => console.error(`[collab] ${line}`),
  });
  // "Let people find me on GitHub" (collab-discovery.ts); created right after collab.
  let discoveryRef: Discovery | undefined;
  const discoverable = (): boolean =>
    config.collab?.discoverable === true && collabStartupError === undefined;
  // "People on phone" (phone-people.ts), created right after collab.
  let phonePeopleRef: PhonePeople | undefined;
  const collab = createCollabService({
    held: () => phonePeopleRef?.held(),
    control: (raw, reply) => phonePeopleRef?.control(raw, reply) ?? false,
    onRendezvous: (state) => phonePeopleRef?.rendezvous(state),
    // Card requests (no invite): only while discoverable is on, from followers and followed.
    cards: {
      // On, and for the account signed in now (the switch is per account; sign-out turns it off).
      enabled: () => discoverable() && discoveryRef?.active() === true,
      related: (login) => discoveryRef?.related(login) ?? Promise.resolve(false),
      relatedCached: (login) => discoveryRef?.relatedCached(login),
    },
    // Sign-out takes the discovery gist down while the token still works.
    beforeSignOut: (session) => discoveryRef?.unpublish(session) ?? Promise.resolve(),
    rooms: roomsHost,
    onLink: (link) => {
      roomsTunnelHost.attach(link);
      work.attach(link);
      calls.attach(link);
      peopleChat?.attach(link);
      peopleFiles?.attach(link);
      coedit.attach(link);
    },
    onRoleChanged: (login, projectId) => {
      coedit.roleChanged(login, projectId);
      // Below agent-chat on the project (or blocked / removed: every project), they leave its
      // fix rooms. Async: a failure is logged, never thrown into the role change.
      const keys =
        projectId !== undefined
          ? [projectId]
          : [...new Set(collabStore.fixRooms().map((r) => r.projectKey))];
      for (const key of keys) {
        void fixRoomsRef?.onRoleChanged(login, key).catch((error: unknown) => {
          console.error(`[collab] fix room role change failed: ${errorMessage(error)}`);
        });
      }
    },
    roomsCtl: {
      join: (contact, project) => roomsHost.handleJoin(contact, project),
      list: (contact, project) => roomsHost.roomsFor(contact, project),
      reply: (contact, msg) => roomsRemote?.onReply(contact, msg),
      // Fix rooms: a contact's join (the host re-decides) and the host's answer to ours.
      fixJoin: (contact, team) => roomsHost.fixJoin(contact, team),
      fixReply: (contact, msg) => fixRoomsRef?.onFixReply(contact, msg),
    },
    log: (line) => console.error(`[collab] ${line}`),
    // Presence statuses: what contacts are told, and theirs changing.
    status: {
      wire: () => statusRef?.wire() ?? { status: "available" },
      onChange: () => statusRef?.refresh(),
    },
    dir: join(homedir(), ".config/jarvis/collab"),
    store: collabStore,
    github:
      collabClientId === undefined || collabStartupError !== undefined ? undefined : collabGithub,
    lookup: collabGithub,
    ...(collabStartupError === undefined ? {} : { startupError: collabStartupError }),
    hostname,
    now: () => Date.now(),
    randomNonce: randomInviteNonce,
    // To the renderer and paired phones; the remote sink strips the GitHub
    // device-flow code from a signing-in status (remotePushPayload).
    push: (update) => {
      // A removed or blocked host contact must not keep a room proxy open.
      if ("contacts" in update) {
        // A lowered role or a removed contact expires that contact's pending work cards.
        work.reconcile();
        void roomsMember.reconcile().catch(() => undefined);
        // A removed or blocked host takes its rows, servers and cached history with it.
        void roomsRemote?.reconcile().catch(() => undefined);
      }
      // A contact blocked or removed mid-call: end the call with them.
      if ("contacts" in update) calls.reconcile();
      // Host status in the room list follows presence and contacts.
      if ("contacts" in update || "presence" in update) roomsRemote?.refresh();
      if ("presence" in update) {
        const active = (l: string): boolean => collabStore.contact(l)?.state === "active";
        for (const login of onlineWatch.presence(update.presence, active)) {
          const c = collabStore.contact(login);
          const who = c?.name?.trim() ? c.name.trim() : `@${c?.displayLogin ?? login}`;
          notifyAlert(
            { kind: "online", title: "Jarvis", body: `${who} is online`, login },
            `${who} is online`,
          );
        }
      }
      // The From GitHub list marks contacts and requests.
      if ("contacts" in update || "requests" in update) discoveryRef?.contactsChanged();
      // Signed in, or the home relay or rendezvous changed: the card follows (a no-op when
      // nothing it carries changed).
      if ("state" in update && update.state === "signed-in") {
        void discoveryRef?.reconcile().catch(() => undefined);
      }
      broadcast.send("collab:update", update);
    },
    // Where our home relay is; Settings switches it at runtime with collab.setNetwork().
    network: {
      ...(config.collab?.network === undefined ? {} : { network: config.collab.network }),
      ...(config.collab?.relayUrl === undefined ? {} : { relayUrl: config.collab.relayUrl }),
      ...(config.collab?.rendezvousUrl === undefined
        ? {}
        : { rendezvousUrl: config.collab.rendezvousUrl }),
      ...(config.collab?.tailscalePort === undefined
        ? {}
        : { tailscalePort: config.collab.tailscalePort }),
    },
    // The embedded Tailscale relay (tailscale-relay.ts): its URL while it runs.
    tailscaleRelay: () => tailscaleRelay.current(),
    ...(config.collab?.iceLoopbackOnly ? { iceLoopbackOnly: true } : {}),
    // An incoming contact request card: the desktop notification, and an Expo
    // push to paired phones when push is on. The wire PushKind set has no
    // "collab" kind yet, so the payload carries no `kind` (a tap just opens
    // the app) and the text is the only thing that leaves the laptop.
    notifyRequest: (login) => notifyCollab(`@${login} wants to connect`, undefined, login),
  });
  collabRef = collab;
  const phonePeople = createPhonePeople({
    isPhone,
    dir: join(homedir(), ".config/jarvis/collab"),
    dbPath: join(homedir(), ".config/jarvis/collab.db"),
    todosDbPath: join(homedir(), ".config/jarvis/todos.db"),
    receivedDir: join(homedir(), "Downloads", "Jarvis"),
    collab: () => collab,
    waiting: () =>
      collabStore.outbox().filter((e) => e.kind.startsWith("chat:") && e.kind !== "chat:rcpt")
        .length,
    devices: () => remoteAccess.status().devices,
    wiped: () => phoneAlerts.revoke(),
    inCall: () => calls.status().calls.some((c) => c.phase !== "ended"),
    changed: () => {
      peopleTasks?.reload();
      peoplePrs?.reload();
      broadcast.send("collab:update", { contacts: collabStore.contacts() });
      for (const c of collabStore.conversations()) broadcast.send("chat:update", { conv: c.id });
      broadcast.send("call:event", { type: "history" });
      broadcast.send("todos:changed", null);
    },
    now: () => Date.now(),
    log: (line) => console.error(`[collab] ${line}`),
  });
  phonePeopleRef = phonePeople;
  const discovery = createDiscovery({
    github: collabGithub,
    store: collabStore,
    session: () => collab.githubSession(),
    adoptGrant: (grant) => collab.adoptGrant(grant),
    key: () => collab.deviceKey(),
    homeRelay: () => collab.networkStatus().url,
    enabled: discoverable,
    selfLogin: () => collab.selfLogin(),
    setEnabled: async (on) => {
      if (collabStartupError !== undefined) return false;
      try {
        const written = await writeConfig((current) => {
          const next: Record<string, unknown> = { ...(current.collab ?? {}) };
          if (on) next["discoverable"] = true;
          else delete next["discoverable"];
          return {
            ...current,
            collab:
              Object.keys(next).length === 0
                ? undefined
                : (next as NonNullable<typeof current.collab>),
          };
        });
        return written.ok;
      } catch {
        return false;
      }
    },
    connect: (card) => collab.connectFromCard(card),
    now: () => Date.now(),
    push: (event) => broadcast.send("collab:github", event),
    log: (line) => console.error(`[collab] ${line}`),
  });
  discoveryRef = discovery;
  // The card is re-signed weekly (readers drop one older than 30 days): checked every 6 hours.
  const discoveryTimer = setInterval(
    () => {
      void discovery.reconcile().catch(() => undefined);
    },
    6 * 60 * 60_000,
  );
  discoveryTimer.unref?.();
  // Settings → Collaboration: the connection method, the Cloudflare relay and the GitHub app.
  const cloudflareMetaPath = join(homedir(), ".config/jarvis/collab/cloudflare-relay.json");
  const cloudflarePendingPath = join(
    homedir(),
    ".config/jarvis/collab/cloudflare-relay-pending.json",
  );
  const collabNetwork = createCollabNetworkSettings({
    collab,
    tailscale: tailscaleRelay,
    config: () => config.collab,
    writeConfig: (update) => writeConfig(update),
    startedClientId: collabClientId,
    defaultClientId: DEFAULT_GITHUB_CLIENT_ID,
    workerSource: async () => {
      if (deps.relayWorker === undefined) throw new Error("no relay worker bundle");
      return readFile(deps.relayWorker(), "utf8");
    },
    meta: {
      read: async () => {
        try {
          return JSON.parse(await readFile(cloudflareMetaPath, "utf8")) as CloudflareMeta;
        } catch {
          return undefined;
        }
      },
      write: async (meta) => {
        if (meta === undefined) await rm(cloudflareMetaPath, { force: true });
        else await writePrivateFileAtomic(cloudflareMetaPath, JSON.stringify(meta));
      },
    },
    pending: {
      read: async () => {
        try {
          return JSON.parse(await readFile(cloudflarePendingPath, "utf8")) as PendingRelay;
        } catch {
          return undefined;
        }
      },
      write: async (pending) => {
        if (pending === undefined) await rm(cloudflarePendingPath, { force: true });
        else await writePrivateFileAtomic(cloudflarePendingPath, JSON.stringify(pending));
      },
    },
    setup: setupCloudflareRelay,
    remove: removeCloudflareRelay,
    testDeployed: testRelayConnection,
    authProbe: rendezvousProbe(),
    challengeProbe: (url, opts) => probeRelayChallenge(url, opts),
    normalizeUrl: rendezvousWsUrl,
    push: (event) => broadcast.send("collab:relay", event),
    now: () => Date.now(),
  });
  tailscaleRelay.onStatus((status) =>
    broadcast.send("collab:relay", { type: "tailscale", status }),
  );
  peopleChat = createChatService({
    store: collabStore,
    self: () => collab.selfLogin(),
    key: () => collab.deviceKey(),
    contactKey: (contact) => collab.contactKey(contact),
    outbox: {
      enqueue: (toMbox, kind, payload) => collab.enqueueChat(toMbox, kind, payload),
      drop: (toMbox, kind, match) => collab.dropChat(toMbox, kind, match),
      release: (toMbox) => collab.releaseChat(toMbox),
    },
    now: () => Date.now(),
    push: (update) => {
      broadcast.send("chat:update", update);
      // Out of office: the automatic reply, once per person (collab-status.ts).
      if ("conv" in update && typeof update.conv === "string") statusRef?.chatChanged(update.conv);
    },
    // The sender's name and a short preview, unless "Show message previews in notifications"
    // is off; a phone's push carries the preview only when its settings allow content.
    notify: (login, info) => notifyChat(login, info, "message"),
    notifyMention: (login, info) => notifyChat(login, info, "mention"),
    // Read marks move the Activity lines too (canonical thread roots come from the chat service).
    readActivity: (input) => {
      // Opening the chat with someone settles their missed-call line.
      if (input.conv !== undefined && input.threads !== true && !input.thread) {
        const self = collab.selfLogin();
        for (const m of collabStore.conversation(input.conv)?.members ?? []) {
          if (m !== self) activity.readCalls({ login: m });
        }
      }
      if (input.threads === true)
        activity.readThreads(input.conv === undefined ? {} : { conv: input.conv });
      else if (input.conv !== undefined) {
        activity.readConversation({
          conv: input.conv,
          ...(input.thread === undefined ? {} : { thread: input.thread }),
        });
      }
    },
    // Ephemeral: its own push, so chat:update's shape stays what paired phones parse.
    typing: (update) => broadcast.send("chat:typingUpdate", update),
    online: async (login) => (await collab.presence())[login] === "online",
    appearOffline: () => statusRef?.wire().status === "offline",
    // A call placed while we were offline: already in the call history.
    missedCall: (from, _at, kind) => {
      broadcast.send("call:event", { type: "history" });
      const who = from.name?.trim() ? from.name.trim() : `@${from.displayLogin}`;
      const body = `Missed ${kind === "video" ? "video" : "voice"} call from ${who}`;
      notifyAlert(
        { kind: "missed-call", title: "Jarvis", body, login: from.login },
        `Missed call from @${from.displayLogin}`,
      );
    },
    // Fix-room markers in PR threads (fix-rooms.ts), created below once the PR service exists.
    fixRooms: {
      onMessage: (m) => fixRoomsRef?.onMessage(m) ?? { handled: false, quiet: false },
      isTrusted: (m) => fixRoomsRef?.isTrusted(m) ?? false,
      canOpen: (conv, root) => fixRoomsRef?.canOpen(conv, root) ?? true,
      rejudge: (conv) => fixRoomsRef?.rejudge(conv),
      viewFor: (conv, root) => {
        const view = fixRoomsRef?.viewFor(conv, root);
        // The author's waiting push request rides on the room's view (own side only; no path).
        const waiting =
          view?.hosted === true
            ? fixPushRef?.pending().find((p) => p.team === view.team)
            : undefined;
        return view === undefined || waiting === undefined
          ? view
          : {
              ...view,
              pendingPush: {
                id: waiting.id,
                head: waiting.head,
                agent: waiting.agent,
                branch: waiting.branch,
                commits: waiting.commits,
                tasks: waiting.tasks,
              },
            };
      },
    },
    // PR review threads (collab-prs.ts), created below with the chat service.
    prs: {
      forConv: (conv) => peoplePrs?.forConv(conv) ?? (() => undefined),
      onMessage: (m) => peoplePrs?.onMessage(m) ?? false,
      changed: (conv, id) => peoplePrs?.changed(conv, id),
    },
    // Shared todos (collab-tasks.ts), created below with the chat service.
    tasks: {
      forConv: (conv) => peopleTasks?.forConv(conv) ?? new Map(),
      onMessage: (m) => peopleTasks?.onMessage(m) ?? whenTasksUnavailable(m.text),
    },
    log: (line) => console.error(`[collab] ${line}`),
  });
  // Shared todos: the todo store opened first, so the service is built on it now that chat exists.
  const tasksChat = peopleChat;
  const taskThread = (conv: string, root: string) =>
    collabStore.chatThread(conv, root).map((r) => ({
      id: r.id,
      from: r.sender,
      at: r.at,
      text: r.text,
      ...(r.quiet === true ? { quiet: true } : {}),
      ...(r.deleted === true ? { deleted: true } : {}),
    }));
  peopleTasks = todos.attachTasks({
    create: (store) =>
      createTasksService({
        store,
        self: () => collab.selfLogin(),
        send: ({ conv, text, thread, allowPrunedRoot }) =>
          tasksChat.send({ conv, text, thread, ...(allowPrunedRoot ? { allowPrunedRoot } : {}) }),
        thread: (conv, root) => taskThread(conv, root),
        conversation: (conv) => collabStore.conversation(conv),
        reachable: (login) => collabStore.contact(login)?.state === "active",
        readable: (key, vars) => MESSAGES.taskLine(key, vars, PRIMARY_LANGUAGE),
        // "Do not disturb" and Busy decide whether it shows (alertPolicy); the Activity line is
        // written by `activity` below, so the alert does not log it a second time.
        loud: ({ kind, conv, root, by, title }) => {
          const previews = config.collab?.messagePreviews !== false;
          notifyAlert(
            {
              kind: "message",
              title: "Jarvis",
              body: MESSAGES.taskAlert(kind, by, previews ? title : "", PRIMARY_LANGUAGE),
              conv,
              thread: root,
              login: by,
            },
            MESSAGES.taskAlert(kind, by, "", PRIMARY_LANGUAGE),
          );
        },
        activity: ({ conv, root, by, text, quiet }) => {
          try {
            activity.record({
              kind: "task",
              title: MESSAGES.taskActivityTitle(by, PRIMARY_LANGUAGE),
              body: text,
              conv,
              thread: root,
              login: by,
              // Only assigned / done / owner news counts as unread.
              ...(quiet ? { read: true } : {}),
            });
          } catch (error) {
            console.error(`[collab] activity log: ${errorMessage(error)}`);
          }
        },
        changed: (conv) => {
          broadcast.send("chat:update", { conv });
          broadcast.send("todos:changed", null);
        },
        log: (line) => console.error(`[collab] ${line}`),
      }),
    self: () => collab.selfLogin(),
    conversations: () =>
      tasksChat.list().map((c) => ({
        id: c.id,
        ...(c.title === undefined ? {} : { title: c.title }),
        members: c.members,
        unreachable: c.unreachable,
      })),
    thread: (conv, root) => taskThread(conv, root),
    message: (conv, id) => {
      const m = collabStore.chatMessage(conv, id);
      return m === undefined
        ? undefined
        : { text: m.text, ...(m.deleted ? { deleted: true } : {}) };
    },
    reply: ({ conv, root, text }) =>
      tasksChat.send({ conv, text, thread: root, allowPrunedRoot: true }),
  });
  // PR review threads: tracked PRs are polled through the local `gh` (never the real GitHub in
  // tests); a turn that becomes mine is a notification that opens the thread.
  const prsChat = peopleChat;
  peoplePrs = createPrsService({
    store: collabStore,
    self: () => collab.selfLogin(),
    now: () => Date.now(),
    gh: createGhPrState({
      gh: async (args, cwd) => {
        // On the phone each project has its own GitHub sign-in, picked by the folder gh runs in.
        const repo = isPhone ? args[args.indexOf("--repo") + 1] : undefined;
        return runGh(args, (repo === undefined ? undefined : await projectPathOfRepo(repo)) ?? cwd);
      },
    }),
    gate: ghGate,
    push: (update) => broadcast.send("chat:update", update),
    send: ({ conv, text, thread }) => prsChat.send({ conv, text, thread }),
    // A merged or closed PR closes its fix room (host only, decided inside the service).
    onStatus: (conv, root, status) => fixRoomsRef?.onPrStatus(conv, root, status),
    // A tracking row or snapshot changed: held fix-room offers may now be judgeable.
    onTouched: (conv) => fixRoomsRef?.rejudge(conv),
    // 2-minute polls while I am around, 10 minutes when away or appearing offline.
    active: () => {
      const s = statusRef?.wire().status;
      return s !== "away" && s !== "offline";
    },
    turnToMe: ({ conv, root, repo, number, title, by }) => {
      const previews = config.collab?.messagePreviews !== false;
      const what = `${repo} #${number}`;
      notifyAlert(
        {
          kind: "message",
          title: "Jarvis",
          body:
            previews && title !== "" ? `Your turn on ${what}: ${title}` : `Your turn on ${what}`,
          conv,
          thread: root,
          // The marker's sender: such a line is already in the chat unread (see the store).
          ...(by === undefined ? {} : { login: by }),
        },
        remoteAccess.pushSettings().includeProjectNames
          ? `Your turn on ${what}`
          : "Your turn on a PR review",
        { kind: "pr", title: `Your turn on ${what}`, body: title },
      );
    },
    log: (line) => console.error(`[collab] ${line}`),
  });
  const prsTimer = setInterval(() => {
    // A phone that is not on the relay is not the one following pull requests.
    if (phonePeople.held() !== "passive") void peoplePrs?.tick().catch(() => undefined);
  }, 30_000);
  prsTimer.unref?.();
  // PR fix rooms (Task 16): the room's rules (fix-rooms.ts), the author-approved push
  // (fix-push.ts) and the one API the app and a paired phone use (fix-room-api.ts).
  const projectPathOfRepo = async (repo: string): Promise<string | undefined> => {
    const wanted = `github.com/${repo.toLowerCase()}`;
    for (const path of Object.values(config.projects)) {
      if ((await projectKeyOf(path))?.toLowerCase() === wanted) return path;
    }
    return undefined;
  };
  const projectKeyOfRepo = async (repo: string): Promise<string | undefined> => {
    const wanted = `github.com/${repo.toLowerCase()}`;
    for (const path of Object.values(config.projects)) {
      const key = await projectKeyOf(path);
      if (key !== undefined && key.toLowerCase() === wanted) return key;
    }
    return undefined;
  };
  /** A fix-room milestone: shows like a message and pushes to phones; the body obeys previews. */
  const notifyFixRoom = (alert: FixRoomAlert): void => {
    const parts = fixRoomAlertParts(alert, {
      previews: config.collab?.messagePreviews !== false,
      projectNames: remoteAccess.pushSettings().includeProjectNames,
    });
    notifyAlert(parts.alert, parts.pushBody, parts.activity);
  };
  const fixRoomsApi = createRoomsApi();
  const fixRooms = createFixRoomsService({
    store: collabStore,
    rooms: roomsHost,
    api: fixRoomsApi,
    self: () => collab.selfLogin(),
    now: () => Date.now(),
    send: ({ conv, text, thread }) => prsChat.send({ conv, text, thread }),
    projectKeyOf: projectKeyOfRepo,
    notifyFixDenied: (mbox, team, reason) => collab.notifyFixDenied(mbox, team, reason),
    // The PR views ride the existing chat:update.
    push: (update) => broadcast.send("chat:update", update),
    notify: notifyFixRoom,
    requestFixJoin: (mbox, team) => collab.requestFixJoin(mbox, team),
    member: roomsMember,
    sessions: fixSessions,
    lang: () => PRIMARY_LANGUAGE,
    log: (line) => console.error(`[collab] ${line}`),
  });
  fixRoomsRef = fixRooms;
  // The author's push approval: the guard denies every agent push and asks this service instead.
  const fixPush = createFixPush({
    store: collabStore,
    sessions: {
      worktreeOf: (id) => fixSessions.worktreeOf(id),
      sendWhenReady: (id, text) => sessions.sendWhenReady(id, text),
    },
    rooms: fixRooms,
    api: fixRoomsApi,
    send: ({ conv, text, thread }) => prsChat.send({ conv, text, thread }),
    // Push waiting is for the author only (the service raises it on the author's side).
    notify: notifyFixRoom,
    self: () => collab.selfLogin(),
    now: () => Date.now(),
    lang: () => PRIMARY_LANGUAGE,
    log: (line) => console.error(`[collab] ${line}`),
  });
  fixPushRef = fixPush;
  fixGuard.setPushPolicy((call) => fixPush.policy(call));
  fixGuard.onPushResult((r) => void fixPush.onResult(r));
  // The phone and the room view learn of waiting requests and of a connect finishing.
  fixPush.onChange(() => broadcast.send("fixroom:update", fixRoomUpdate(fixPush.pending())));
  fixSessions.onResult((r) =>
    broadcast.send(
      "fixroom:update",
      fixRoomUpdate(fixPush.pending(), {
        sessionId: r.sessionId,
        ...(r.error === undefined ? {} : { error: r.error }),
      }),
    ),
  );
  const fixRoomApi: FixRoomApi = createFixRoomApi({
    store: collabStore,
    rooms: fixRooms,
    sessions: fixSessions,
    push: fixPush,
    api: fixRoomsApi,
  });
  fixRoomApiRef = fixRoomApi;
  // Rooms restore their member-side proxies once the sweep and the rooms host warm are done.
  void fixStartup.then(() =>
    fixRooms.restore().catch((error: unknown) => {
      console.error(`[collab] fix rooms restore failed: ${errorMessage(error)}`);
    }),
  );
  // Scheduled messages ("Send later"): due ones go out on this tick.
  const scheduledTimer = setInterval(() => {
    // The device People is not running on leaves its schedules to the other one.
    if (phonePeopleRef?.held() !== undefined) return;
    void peopleChat?.tick().catch(() => undefined);
  }, 10_000);
  scheduledTimer.unref?.();
  peopleFiles = createFilesService({
    store: collabStore,
    self: () => collab.selfLogin(),
    now: () => Date.now(),
    link: (contact) => collab.link(contact.mbox),
    // R-B1-3: received files land in ~/Downloads/Jarvis/<login>/, after the user accepts.
    downloadsRoot: () => join(homedir(), "Downloads", "Jarvis"),
    push: (update) => broadcast.send("chat:update", update),
    // The file's label ("🎤 Voice message", "📎 name") only with message previews on.
    notify: (login, info) => notifyChat(login, info, "file"),
    announce: (conv, attachment, thread) => {
      const text = attachmentLine(attachment);
      const post = (t: string | undefined) =>
        peopleChat?.send({ conv, text, ...(t === undefined ? {} : { thread: t }) });
      // A thread deleted since the paste: the file already went, so its message goes to the feed.
      post(thread)
        ?.catch((e: unknown) => (thread === undefined ? Promise.reject(e) : post(undefined)))
        .catch((e: unknown) => console.error(`[collab] attachment message: ${errorMessage(e)}`));
    },
    log: (line) => console.error(`[collab] ${line}`),
    // Recorded voice and video clips wait here (0700) until they are offered.
    clipsDir: () => join(homedir(), ".config/jarvis/chat-clips"),
    // Settings → Collaboration → Chat: pictures from contacts arrive unasked (on by default).
    autoAcceptImages: () => config.collab?.autoAcceptImages !== false,
  });
  peopleChat.setFiles(peopleFiles);
  const chatRef = peopleChat;
  statusRef = createStatusService({
    store: collabStore,
    now: () => Date.now(),
    self: () => collab.selfLogin(),
    inCall: () => calls.status().calls.some((c) => c.phase === "connected"),
    contactStatuses: () => collab.contactStatuses(),
    broadcast: () => collab.broadcastStatus(),
    push: (update) => broadcast.send("status:update", update),
    sendChat: (login, text) => chatRef.send({ to: login, text }),
    log: (line) => console.error(`[collab] ${line}`),
  });
  const status = statusRef;
  roomsMemberLink = (mbox) => collab.link(mbox);
  workLink = (mbox) => collab.link(mbox);
  roomsMemberOnline = (link) => collab.isOnline(link);
  const agentsForRemote = roomsAgents;
  roomsRemote = createRoomsRemote({
    store: collabStore,
    projects: async () =>
      (
        await Promise.all(
          Object.entries(config.projects).map(async ([name, path]) => {
            const key = await projectKeyOf(path);
            return key === undefined ? { name, path } : { name, path, key };
          }),
        )
      ).filter((p) => p.name !== ""),
    member: roomsMember,
    ...(agentsForRemote === undefined ? {} : { agents: agentsForRemote }),
    agentList: () => registry.list(),
    isLive: isConfigDirLive,
    requestJoin: (mbox, project) => collab.requestRoomJoin(mbox, project),
    requestList: (mbox, project) => collab.requestRoomList(mbox, project),
    // Reachability, not the status shown: a host who appears offline still serves its rooms.
    online: async (login) => {
      await collab.presence();
      return collab.reachable(login);
    },
    local: {
      hosted: (key) => roomsHost.hosted(key),
      viewerToken: (key) => roomsHost.localMember(key, "jarvis-rooms-view"),
      userToken: (key) => roomsHost.localUser(key),
      port: () => roomsHost.port(),
    },
    push: (update) => broadcast.send("rooms:update", update),
    now: () => Date.now(),
    log: (line) => console.error(`[collab] ${line}`),
  });
  const roomsRemoteRef = roomsRemote;
  brainRooms = createBrainRooms({
    rooms: roomsRemoteRef,
    projects: collabProjects,
    contact: (login) => collabStore.contact(login),
    setRole: (input) => collab.setRole(input),
  });
  // A session ending frees its config dir: deferred installs run now, and the room list's
  // "restart agent" hint updates.
  // Debounced: sessions change on every state flip.
  let sessionsTimer: ReturnType<typeof setTimeout> | undefined;
  sessions.onChange(() => {
    clearTimeout(sessionsTimer);
    sessionsTimer = setTimeout(() => {
      void roomsAgents?.retryDeferred().catch(() => undefined);
      roomsRemoteRef.refresh();
    }, 750);
    sessionsTimer.unref();
  });
  // UI-3: a contact joining (or being removed from) a hosted team changes the member count the
  // host's room list shows, so the list is pushed again.
  roomsHost.onMembersChanged(() => roomsRemoteRef.refresh());
  // A role lowered (or access withdrawn) tells the member at once, so it shows not-allowed
  // instead of host-offline; queued when the contact is offline.
  roomsHost.onRevoked((login, projectKey) => {
    const c = collabStore.contact(login);
    if (c?.state === "active") collab.notifyRoomDenied(c.mbox, projectKey, "no-role");
  });
  // I4 after a restart: room MCP configs an earlier run left for teams or servers no longer served.
  const sweepRoomFiles = async (): Promise<void> => {
    const agents = registry.list();
    if (roomsAgents === undefined) {
      await sweepRoomConfigs({
        configDirs: agents.filter((a) => isClaudeAgent(a)).map((a) => agentConfigDir(a)),
        allowed: () => undefined,
        log: (message) => console.error(message),
      });
      return;
    }
    const teams = new Map<string, string>();
    for (const path of Object.values(config.projects)) {
      const key = await projectKeyOf(path);
      const team = key === undefined ? undefined : collabStore.partylineTeam(key);
      if (key !== undefined && team !== undefined) teams.set(team, key);
    }
    await roomsAgents.sweep(agents, teams);
  };
  void roomsRemoteRef
    .restore()
    .catch((error: unknown) => {
      console.error(`[collab] rooms restore failed: ${errorMessage(error)}`);
    })
    .then(() => sweepRoomFiles())
    .catch((error: unknown) => {
      console.error(`[rooms] sweep failed: ${errorMessage(error)}`);
    });
  // Already signed in from a previous run: reconnect without waiting for the UI.
  tailscaleRelay.start();
  // In tailscale mode the embedded relay is bound first (bounded: a Tailscale that is down
  // must not hold startup), so the home relay is there when collab starts.
  void (async () => {
    if (collabRef?.networkStatus().network === "tailscale") {
      await Promise.race([
        tailscaleRelay.ensure().catch(() => undefined),
        new Promise((resolve) => setTimeout(resolve, TAILSCALE_STARTUP_WAIT_MS).unref()),
      ]);
    }
    await phonePeople.start();
    await collab.start();
    // A start with no home relay pushes no status: the card's state is settled here too.
    await discovery.reconcile();
  })().catch((error: unknown) => {
    console.error(`[collab] start failed: ${errorMessage(error)}`);
  });

  // Slice-1 M2: contact-facing actions get a line in collab/audit.log (collab-audit.ts).
  const collabAudit = createAuditLog({
    fs: nodeFs,
    path: join(homedir(), ".config/jarvis/collab/audit.log"),
    now: Date.now,
    enforceFileModes: remoteEnforceFileModes,
    onError: (detail) => console.error(`[collab] audit log failed: ${detail}`),
  });

  // The phone's chat view of a Terminal pane running Claude Code
  // (claude-view.ts), its "look again" push, and the attach of a staged
  // upload into the pane's project (pane-attach.ts). Each call takes one
  // fresh process scan — never refreshSessions()'s cached result.
  const scanPaneAgents = () =>
    listAgentProcesses({
      exec: (command, args) => runCommand(command, args),
      platform,
      agents: registry.list(),
      ownedPids: () => sessions.ownedPids(),
      jarvisPid: process.pid,
      terminalShells: () => shells.shellPids(),
      claimsPid: (agentId, pid) => sessionImporter.claimsPid(agentId, pid),
      now: () => Date.now(),
    });
  const claudeViewNotifier = createClaudeViewNotifier({
    onOutput: (cb) => shells.onOutput(({ paneKey }) => cb(paneKey)),
    onExit: (cb) =>
      shells.onShellExit(({ paneKey }) => {
        claudeView.forgetPane(paneKey);
        agentView.forgetPane(paneKey);
        agentChatDoc.forgetPane(paneKey);
        cb(paneKey);
      }),
    watch: (dir, cb, onError) => {
      const watcher = watchFs(dir, (_event, file) => cb(typeof file === "string" ? file : null));
      // A watch that fails later (directory removed) is closed and dropped
      // by the notifier; the next view call watches again.
      watcher.on("error", () => onError());
      return watcher;
    },
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    emit: (paneKey) => broadcast.send("terminal:claudeViewChanged", { paneKey }),
    log: (token) => console.warn(token),
  });
  const claudeView = createClaudeViewHandlers({
    panes: () => shells.panes(),
    scanAgents: scanPaneAgents,
    lookup: createPaneClaudeLookup({
      agents: () => registry.list(),
      home: homedir(),
      readFile: (path) => importFs.readHead(path),
      listTranscripts: (dir) => importFs.listFiles(dir, "claude"),
    }),
    readTail: (path) => readFileTail(path, CHAT_TAIL_BYTES),
    statFile: async (path) => {
      const { size, mtimeMs } = await stat(path);
      return { size, mtimeMs };
    },
    now: () => Date.now(),
    notice: (paneKey) => claudeViewNotifier.notice(paneKey),
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    write: (paneKey, data) => shells.write(paneKey, data),
    log: (token) => console.warn(token),
    follow: (paneKey, transcript) => claudeViewNotifier.follow(paneKey, transcript),
    forget: (paneKey) => claudeViewNotifier.forget(paneKey),
  });
  // An agent the user typed into a pane and that now waits at a question (the phone's "needs
  // you"). The window has its own views of its panes, so only remotes hear of it.
  const paneAttention = createPaneAttention({
    panes: () => shells.panes(),
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    scanAgents: scanPaneAgents,
    projectOf: (cwd) => resolveProject(cwd, config.projects),
    onOutput: (cb) => shells.onOutput(({ paneKey }) => cb(paneKey)),
    onExit: (cb) => shells.onShellExit(({ paneKey }) => cb(paneKey)),
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    changed: () => broadcast.send("terminal:attentionChanged", null),
    asked: (item) => {
      phoneAlerts.asking(item.project, item.agent);
      notifier.paneWaiting(
        item.paneKey,
        [item.project, item.agent].filter((part) => part !== null).join(" · "),
      );
    },
  });
  // The desktop's Chat view of a pane running Claude, Copilot or Codex
  // (agent-view.ts). The same notifier as the phone's: it only learns of a
  // pane once an agent is found there.
  const agentView = createAgentViewHandlers({
    panes: () => shells.panes(),
    scanAgents: scanPaneAgents,
    lookup: createPaneAgentLookup({
      agents: () => registry.list(),
      home: homedir(),
      env: process.env,
      platform,
      readFile: (path) => importFs.readHead(path),
      listTranscripts: (dir) => importFs.listFiles(dir, "claude"),
      listDir: (path) => readdir(path),
      childPids: async (pid) => {
        const out = await runCommand("ps", ["-axo", "pid=,ppid="]);
        return out.code === 0 ? parseChildPids(out.stdout, pid) : [];
      },
      openFiles: async (pids) => {
        if (pids.length === 0) return [];
        const out = await runCommand("lsof", ["-p", pids.join(","), "-Fn"]);
        return parseLsofFileNames(out.stdout);
      },
      listRollouts: (dir) =>
        listCodexRollouts(dir, {
          readDir: (path) => readdir(path),
          mtimeMs: async (path) => (await stat(path)).mtimeMs,
        }),
      readHead: (path) => importFs.readHead(path),
      realPath: (path) => realpath(path),
    }),
    readTail: (path) => readFileTail(path, CHAT_TAIL_BYTES),
    statFile: async (path) => {
      const { size, mtimeMs } = await stat(path);
      return { size, mtimeMs };
    },
    now: () => Date.now(),
    notice: (paneKey) => claudeViewNotifier.notice(paneKey),
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    write: (paneKey, data) => shells.write(paneKey, data),
    log: (token) => console.warn(token),
    follow: (paneKey, transcript) => claudeViewNotifier.follow(paneKey, transcript),
    forget: (paneKey) => claudeViewNotifier.forget(paneKey),
  });
  // The chat redesign (agent-chat-doc.ts and its controls): the incremental
  // document, stop/mode/command, the `/` and `@` lists, attachments and the
  // file opener. They share agentView's scan cache and never touch the phone.
  const agentSessions = {
    session: (paneKey: string, fresh?: boolean) => agentView.session(paneKey, fresh),
    live: (paneKey: unknown) => agentView.live(paneKey),
  };
  const readRange = async (path: string, start: number, length: number): Promise<Buffer> => {
    const handle = await open(path, "r");
    try {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, start);
      return buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  };
  const agentChatDoc = createAgentChatHandlers({
    sessions: agentSessions,
    statFile: async (path) => {
      const { size, mtimeMs, ino } = await stat(path);
      return { size, mtimeMs, ino };
    },
    readRange,
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    notice: (paneKey) => claudeViewNotifier.notice(paneKey),
    follow: (paneKey, transcript) => claudeViewNotifier.follow(paneKey, transcript),
    forget: (paneKey) => claudeViewNotifier.forget(paneKey),
    changed: (paneKey) => claudeViewNotifier.poke(paneKey),
    log: (token) => console.warn(token),
  });
  const agentSuggest = createAgentSuggest({
    sessions: agentSessions,
    home: homedir(),
    env: { CODEX_HOME: process.env["CODEX_HOME"] },
    fs: {
      readdir: async (path) =>
        (await readdir(path, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          isDirectory: entry.isDirectory(),
          isFile: entry.isFile(),
          isSymlink: entry.isSymbolicLink(),
        })),
      readHead: async (path, bytes) => (await readRange(path, 0, bytes)).toString("utf8"),
      realpath: (path) => realpath(path),
      isFile: async (path) => (await stat(path)).isFile(),
    },
    git: async (cwd, args) => {
      try {
        const out = await runCommandWithLimits(
          "git",
          ["-C", cwd, ...args],
          { timeoutMs: 5_000, maxOutputBytes: 16 * 1024 * 1024 },
          agentEnv,
        );
        return out.code === 0 && !out.truncated && !out.timedOut ? out.stdout : undefined;
      } catch {
        return undefined;
      }
    },
    // A session whose process cwd could not be read: the cwd the transcript's
    // own records name, then the pane's project path.
    fallbackCwd: async (session) => {
      if (session.transcriptPath !== undefined) {
        try {
          const head = (await readRange(session.transcriptPath, 0, 128 * 1024)).toString("utf8");
          const found = /"cwd":("(?:[^"\\]|\\.)*")/.exec(head)?.[1];
          if (found !== undefined) {
            const value: unknown = JSON.parse(found);
            if (typeof value === "string" && /^(\/|[A-Za-z]:[\\/])/.test(value)) return value;
          }
        } catch {
          // No cwd in the transcript.
        }
      }
      const tabId = session.paneKey.split(":")[0];
      const tab = workspace.state().tabs.find((candidate) => candidate.id === tabId);
      return tab === undefined ? undefined : config.projects[tab.project];
    },
    now: () => Date.now(),
    log: (token) => console.warn(token),
  });
  const agentControls = createAgentControls({
    sessions: agentSessions,
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    write: (paneKey, data) => shells.write(paneKey, data),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    log: (token) => console.warn(token),
    commandNames: (session) => agentSuggest.names(session),
  });
  const agentAttachRoot = join(homedir(), ".config/jarvis/agent-attach");
  const agentAttach = createAgentAttach({
    baseDir: agentAttachRoot,
    sessions: agentSessions,
    fs: {
      mkdir: async (path, mode) => {
        await mkdir(path, { recursive: true, mode });
        await chmod(path, mode);
      },
      writeFile: (path, bytes, mode) => writeFile(path, bytes, { mode, flag: "wx" }),
      list: async (path) => {
        const names = await readdir(path, { withFileTypes: true });
        const out: { name: string; isDirectory: boolean; mtimeMs: number }[] = [];
        for (const entry of names) {
          if (entry.isSymbolicLink()) continue;
          try {
            out.push({
              name: entry.name,
              isDirectory: entry.isDirectory(),
              mtimeMs: (await stat(join(path, entry.name))).mtimeMs,
            });
          } catch {
            // Gone while listing.
          }
        }
        return out;
      },
      remove: (path) => rm(path, { force: true }),
    },
    now: () => Date.now(),
    random: () => randomBytes(3).toString("hex"),
    log: (token) => console.warn(token),
  });
  const agentChatApi = {
    chat: (paneKey: unknown, request?: unknown) => agentChatDoc.chat(paneKey, request),
    stop: (paneKey: unknown) => agentControls.stop(paneKey),
    mode: (paneKey: unknown, mode: unknown) => agentControls.mode(paneKey, mode),
    command: (paneKey: unknown, command: unknown) => agentControls.command(paneKey, command),
    commands: (paneKey: unknown) => agentSuggest.commands(paneKey),
    files: (paneKey: unknown, query: unknown) => agentSuggest.files(paneKey, query),
    attach: (paneKey: unknown, file: unknown) => agentAttach.attach(paneKey, file),
    // Resolved inside the pane's project here, then handed to the terminal's
    // own openFile, which applies its project-root guard once more.
    openFile: async (paneKey: unknown, path: unknown) => {
      const resolved = await agentSuggest.resolve(paneKey, path);
      if (!resolved.ok) return resolved;
      const opened = await terminal.openFile(paneKey as string, resolved.path);
      return opened.ok ? ({ ok: true } as const) : ({ ok: false, reason: "failed" } as const);
    },
  };
  // The Office (office-activity.ts): one shared watcher over every agent
  // pane and Jarvis session. Quiet until something prints; its changes go to
  // this window only (never a phone), and a raised hand is a desktop
  // notification that names the agent, not the question.
  const officeViewing = createOfficeViewing();
  const officeWatcher = createOfficeActivity({
    panes: () => shells.panes(),
    agentView: (paneKey) => agentView.peek(paneKey),
    sessions: () => sessions.list(),
    sessionLog: (id) => sessions.log(id),
    vendorOf: (agentId) => registry.list().find((agent) => agent.id === agentId)?.vendor,
    projectOf: (target) =>
      workspace.state().tabs.find((tab) => tab.id === target)?.project ||
      sessions.list().find((session) => session.id === target)?.project ||
      null,
    now: () => Date.now(),
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    },
    emitChanged: () => broadcast.local("office:changed", {}),
    notify: (title, body) => host.showNotice(title, body),
    focused: () => host.isFocused(),
    viewing: () => officeViewing.keys(),
    language: PRIMARY_LANGUAGE,
    log: (token) => console.warn(token),
  });
  // office:screen: what a tab, pane or session shows now. Reads only.
  const officeScreen = createOfficeScreen({
    tabs: () => workspace.state().tabs,
    panes: () => shells.panes(),
    screenText: (paneKey) => paneScreens.screenText(paneKey),
    paneLog: (paneKey) => shells.log(paneKey),
    sessions: () => sessions.list(),
    sessionLog: (id) => sessions.log(id),
    agentOf: (paneKey) => officeWatcher.agentOf(paneKey),
    log: (token) => console.warn(token),
  });
  const stopOfficeFeeds = [
    shells.onOutput(({ paneKey }) => officeWatcher.markDirty(paneKey)),
    shells.onShellExit(() => officeWatcher.markDirty()),
    sessions.onOutput(({ sessionId }) => officeWatcher.markDirty(sessionId)),
    sessions.onChange(() => officeWatcher.markDirty()),
  ];
  const paneAttach = createPaneAttach({
    uploads: uploadStore,
    cwdFor: createPaneAttachCwd({
      panes: () => shells.panes(),
      scanAgents: scanPaneAgents,
      agents: () => registry.list(),
      paneStartDir: (paneKey) => terminal.paneStartDir(paneKey),
    }),
    fs: { mkdir, writeFile, realpath, lstat, chmod, rm },
    language: PRIMARY_LANGUAGE,
    now: Date.now,
    randomHex: (n) => randomBytes(n).toString("hex"),
    log: (token) => console.warn(token),
  });

  // GIFs in chat: GIPHY search with the user's own key, and GIF images, fetched here only.
  const giphy = createGiphy({
    fetch: (url, init) => fetch(url, init),
    key: () => config.collab?.giphyKey,
  });
  const chatGifs = {
    configured: () => giphy.configured(),
    search: giphy.search,
    media: giphy.media,
    async setKey(key: string | null): Promise<boolean> {
      if (key !== null && !validGiphyKey(key)) return false;
      if (collabStartupError !== undefined) return false;
      const written = await writeConfig((current) => {
        const next: Record<string, unknown> = { ...(current.collab ?? {}) };
        if (key === null) delete next["giphyKey"];
        else next["giphyKey"] = key;
        return {
          ...current,
          collab:
            Object.keys(next).length === 0
              ? undefined
              : (next as NonNullable<typeof current.collab>),
        };
      });
      return written.ok;
    },
  };

  const chatPrefs = {
    previews: (): boolean => config.collab?.messagePreviews !== false,
    sounds: (): boolean => config.collab?.notificationSounds !== false,
    images: (): boolean => config.collab?.autoAcceptImages !== false,
    volume: (): number => config.collab?.soundVolume ?? DEFAULT_SOUND_VOLUME,
    timeFormat: (): "auto" | "12h" | "24h" => config.collab?.timeFormat ?? "auto",
    async set(input: {
      previews?: boolean;
      sounds?: boolean;
      images?: boolean;
      volume?: number;
      timeFormat?: "auto" | "12h" | "24h";
    }): Promise<boolean> {
      const written = await writeConfig((current) => {
        const next: Record<string, unknown> = { ...(current.collab ?? {}) };
        // Only `false` is stored: absent means on.
        for (const [k, on] of [
          ["messagePreviews", input.previews],
          ["notificationSounds", input.sounds],
          ["autoAcceptImages", input.images],
        ] as const) {
          if (on === true) delete next[k];
          else if (on === false) next[k] = false;
        }
        // The default volume and the automatic time format are stored as absence.
        if (input.volume !== undefined) {
          if (input.volume === DEFAULT_SOUND_VOLUME) delete next["soundVolume"];
          else next["soundVolume"] = input.volume;
        }
        if (input.timeFormat !== undefined) {
          if (input.timeFormat === "auto") delete next["timeFormat"];
          else next["timeFormat"] = input.timeFormat;
        }
        return {
          ...current,
          collab:
            Object.keys(next).length === 0
              ? undefined
              : (next as NonNullable<typeof current.collab>),
        };
      });
      // Previews off: what the log already quotes goes too.
      if (written.ok && input.previews === false) activity.purgePreviews();
      return written.ok;
    },
  };

  // Photos for a paired phone (phone-photo.ts): fetched once here, cached on disk beside the
  // other collab state; the phone never contacts GitHub.
  const phonePhotos = createPhonePhotos({
    cache: createAvatarCache({
      fetch: (url, init) => fetch(url, init) as ReturnType<AvatarFetch>,
      files: {
        read: (path) => readFile(path, "utf8"),
        write: (path, data) => writeFile(path, data, { mode: 0o600 }),
        mkdir: async (path) => {
          await mkdir(path, { recursive: true });
        },
      },
      dir: join(homedir(), ".config/jarvis/phone-avatars"),
      log: (line) => console.error(`[collab] ${line}`),
    }),
    self: () => collab.selfLogin(),
    contacts: () => collabStore.contacts(),
  });

  const copyContext: CopyContext = { language: PRIMARY_LANGUAGE, isPhone, config: () => config };
  const partsChoices = createPartsChoices({
    isPhone,
    path: join(homedir(), ".config/jarvis/phone-parts.json"),
    setup: () => secretsSource.setupDeps(),
    projects: () => Object.keys(config.projects),
    ask: (o) => claudeOneShot(o),
    language: (PRIMARY_LANGUAGE as string) === "ar" ? "Arabic" : "English",
  });
  const secretsSource = createSecretsSource({
    parts: () => partsChoices.outcome(),
    isPhone,
    config: () => config,
    writeConfig,
    devices: () => remoteAccess.status().devices,
    env: () => agentEnv,
    home: homedir(),
    ledgerPath: join(homedir(), ".config/jarvis/secrets-sent.json"),
  });
  let machineName = plainName();
  void readMachineName(platform).then((name) => {
    machineName = name;
  });
  let cableUsb: CableUsb | undefined;
  // A test app answers to another name than the released one (apps/mobile/app.config.ts).
  const cableModel = process.env["JARVIS_CABLE_MODEL"];
  const partsInstaller = createPartsInstaller({
    home: homedir(),
    recordPath: "/var/lib/jarvis-phone/own-parts.json",
    env: () => agentEnv,
    run: runQuietly,
    finished: (failed) => phoneAlerts.installed(failed),
  });
  const appVersion = deps.version?.() ?? "0.0.0";
  const localIpa = process.env["JARVIS_IPA"];
  const appleDevices = createAppleDevices({
    mac: platform === "darwin" && !isPhone,
    version: appVersion,
    home: homedir(),
    run: runTool,
    app: createAppFile({
      run: runTool,
      version: appVersion,
      folder: join(homedir(), ".cache/jarvis/apple/app"),
      fetch: (url, init) => fetch(url, init),
      ...(localIpa ? { local: localIpa } : {}),
    }),
    write: writeAtomically,
    remind: (device, days) => {
      const { title, body } = MESSAGES.devicesUi(PRIMARY_LANGUAGE).reminder(device, days);
      host.showNotification(title, body);
    },
  });
  const phoneSetup = createPhoneSetup({
    isPhone,
    builder: createImageBuilder({
      recipes: deps.phoneRecipes?.() ?? join(homedir(), ".cache/jarvis/no-recipes"),
      work: join(homedir(), ".cache/jarvis/phone-image"),
      fetch: (url, init) => fetch(url, init),
    }),
    usb: bothWays(
      async () => (cableUsb ??= createCableUsb(cableModel ? { model: cableModel } : {})),
      createAppleLink({
        run: runTool,
        devices: appleDevices.reached,
        bundle: appleDevices.bundle,
        wake: appleDevices.wake,
      }),
    ),
    laptop: hostname().replace(/\.local$/, ""),
    log: (line) => console.error(line),
  });
  appleDevices.start();
  // A new image has none of them yet.
  if (isPhone) void partsInstaller.start();
  const secretsStore = createSecretsStore({
    home: homedir(),
    env: () => agentEnv,
    projects: () => config.projects,
    editAgents: async (change) => {
      const written = await writeConfig((current) => {
        const agents = { ...current.registry.agents };
        const routing = [...(current.registry.routing ?? [])];
        change(agents, routing);
        return { ...current, registry: { agents, routing } };
      });
      if (!written.ok) throw new Error("secrets: save failed");
    },
    wipeTodos: (source) => {
      wipeSyncedTodos(
        { dbPath: join(homedir(), ".config/jarvis/todos.db"), projects: () => config.projects },
        source,
      );
      broadcast.send("todos:changed", null);
    },
  });
  const pluginInstaller = createPluginInstaller({
    home: homedir(),
    during: (work) => secretsStore.duringPlugins(work),
    env: () => agentEnv,
    run: runQuietly,
  });
  const copyTransfers = createTransfers({ dir: join(homedir(), ".config/jarvis/copy-tmp") });
  const copyExclusive = createExclusive();
  /** Sessions Jarvis runs itself, and the ones the process scan found. */
  const liveAgentSessions = () => [
    ...sessions
      .list()
      .filter((s) => s.state !== "done" && s.state !== "dead")
      .map((s) => ({ sessionId: s.id, project: s.project, transcript: undefined })),
    ...[...externalSessions.values()].flatMap((s) =>
      s.transcriptPath === undefined
        ? []
        : [
            {
              sessionId: basename(s.transcriptPath, ".jsonl"),
              project: s.project,
              transcript: s.transcriptPath,
            },
          ],
    ),
  ];
  /** Every coding agent at work, in one project or in all, and whether it waits for a message.
   *  `only`: enough once that session is found in a terminal; a scan takes seconds on a phone. */
  async function workAgents(project?: string, only?: string): Promise<WorkAgent[]> {
    const found: WorkAgent[] = [];
    const seen = new Set<string>();
    const tabs = new Map(workspace.state().tabs.map((tab) => [tab.id, tab.project]));
    for (const pane of shells.panes()) {
      if (pane.exited) continue;
      const { paneKey } = pane;
      const session = await agentView.session(paneKey);
      if (session === undefined) continue;
      seen.add(session.sessionId);
      if (project !== undefined && tabs.get(paneKey.split(":")[0] ?? paneKey) !== project) {
        const root = config.projects[project];
        if (root === undefined || session.cwd === null || !isWithin(session.cwd, root)) continue;
      }
      // A read that failed says nothing: at work, until it says otherwise.
      const view = await agentView.peek(paneKey).catch(() => undefined);
      if (view === undefined) {
        found.push({ paneKey, sessionId: session.sessionId, cwd: session.cwd, state: "busy" });
        continue;
      }
      const asking = view.kind === "agent" && (view.prompt !== undefined || view.needsTerm);
      const busy = view.kind === "agent" && view.working !== undefined;
      found.push({
        paneKey,
        sessionId: session.sessionId,
        cwd: session.cwd,
        state: asking ? "question" : busy ? "busy" : "idle",
      });
    }
    if (only !== undefined && found.some((agent) => agent.sessionId === only)) return found;
    await refreshSessions();
    for (const { sessionId, project: at, transcript } of liveAgentSessions()) {
      if (seen.has(sessionId) || (project !== undefined && at !== project)) continue;
      // Outside Jarvis there is no screen to read: one that wrote a moment ago is at work.
      if (transcript === undefined) {
        found.push({ sessionId, cwd: null, state: "busy" });
        continue;
      }
      try {
        const { mtimeMs } = await stat(transcript);
        const head = await importFs.readHead(transcript);
        found.push({
          sessionId,
          cwd: sessionFromTranscript(head, transcript, mtimeMs)?.cwd ?? null,
          state: Date.now() - mtimeMs < 20_000 ? "busy" : "idle",
        });
      } catch {
        // Nothing written yet, or gone: nothing of it can be in the way.
      }
    }
    return found;
  }
  async function exitWorkAgent({ paneKey, sessionId }: WorkAgent): Promise<boolean> {
    if (paneKey === undefined || !(await agentView.send(paneKey, "/exit")).ok) return false;
    for (let tries = 0; tries < 20; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      if ((await agentView.session(paneKey, true))?.sessionId !== sessionId) return true;
    }
    return false;
  }
  const sessionCopy = createSessionCopy({
    ...copyContext,
    transfers: copyTransfers,
    agents: () => registry.list(),
    home: homedir(),
    running: async () => {
      await refreshSessions();
      return new Set(liveAgentSessions().map((s) => s.sessionId));
    },
    idle: async (sessionId) =>
      (await workAgents(undefined, sessionId)).find((agent) => agent.sessionId === sessionId)
        ?.state === "idle",
    imported: () => sessionImporter.backfill(),
  });
  const dispatchTable = createDispatchTable({
    photos: phonePhotos,
    chatGifs,
    chatPrefs,
    // The Inbox's dismissed missed calls: a capped list in call preferences; the history keeps
    // the calls. Other clients re-read it on the history push.
    inboxDismissed: {
      list: (): string[] => {
        try {
          const v = JSON.parse(collabStore.callPref("inbox-dismissed-calls") ?? "[]") as unknown;
          return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
        } catch {
          return [];
        }
      },
      add(key: string): string[] {
        const next = [...this.list().filter((k) => k !== key), key].slice(-300);
        collabStore.setCallPref("inbox-dismissed-calls", JSON.stringify(next));
        broadcast.send("call:event", { type: "history" });
        return next;
      },
    },
    notifyOnline: (login, on) => {
      const l = login.toLowerCase();
      if (on && collabStore.contact(l)?.state !== "active") return false;
      onlineWatch.set(l, on);
      return onlineWatch.has(l);
    },
    collab,
    collabNetwork,
    discovery,
    collabProjects,
    rooms: roomsRemoteRef,
    fixRoom: fixRoomApi,
    coedit,
    work,
    calls,
    captionTranslate: createCaptionTranslator({
      ask: async (o) => claudeOneShot(o),
      log: () => undefined,
    }).translate,
    status,
    peopleChat,
    peoplePrs,
    peopleTasks,
    activity,
    peopleFiles,
    setup,
    orchestrator,
    sessionStore,
    // Read from what is already kept: capacity readings (usageStore, fed
    // by recordCapacityHistory below) and sessions.db's own rows. Never a
    // query that costs anything.
    usageHistory: () => {
      const now = Date.now();
      return buildUsageHistory(
        usageStore.samples(now - CAPACITY_WINDOW_MS),
        sessionStore.history(),
        now,
      );
    },
    // Bug 5: the platform's own global fetch, the same one the Expo push
    // sender (remote-access.ts) and api-executor.ts already rely on
    // existing, rather than @jarvis/platform's apiFetch or undici.
    ipLocate: { lookup: () => locateByIp({ fetch: (url, init) => fetch(url, init) }) },
    // Same four methods SessionManager itself implements, plus `list`
    // overridden to the merged view (mergedSessions()) — everything
    // else stays a direct call through to the real manager, which is
    // never fooled about an "ext-<pid>" id: log/snapshot answer their
    // documented empty default for one, write/resize no-op.
    sessions: {
      log: (id) => sessions.log(id),
      write: (id, data) => sessions.write(id, data),
      resize: (id, cols, rows) => sessions.resize(id, cols, rows),
      snapshot: (id) => sessions.snapshot(id),
      list: () => mergedSessions(),
      // Bug 7: SessionManager's own map, never the merged view above — an
      // "external" row from process-scan.ts is never something
      // SessionManager owns, and history:edit's live check is about
      // exactly that ownership.
      get: (id) => sessions.get(id),
    },
    refreshSessions,
    sessionTranscript,
    sessionResume,
    repositories,
    claudeTerminal,
    voice: {
      setTarget: (id) => {
        voiceTargetSessionId = id;
      },
    },
    git: gitHandlers,
    workspace,
    terminal,
    fitOverrides,
    shells,
    followers,
    editor,
    database,
    cluster,
    chat,
    docker,
    projects: config.projects,
    // Bug 7: a live accessor, not a snapshot — registry.replace() (a
    // Settings save) can swap the registry after this table is built.
    agents: { ids: () => registry.list().map((agent) => agent.id) },
    dockerConfig: config.docker,
    accessConfig: () => config.access,
    trackerCopy: { isPhone, originOf: (path) => gitOriginUrl(path) },
    claudeSession: {
      projects: () => config.projects,
      originOf: (path) => gitOriginUrl(path),
      agentFor: (project) => registry.resolve({ project }),
      isClaude: (project) => isClaudeAgent(registry.resolve({ project })),
      tabs: (project) =>
        workspace
          .state()
          .tabs.filter((tab) => tab.kind === "terminal" && tab.project === project)
          .map((tab) => tab.id)
          .filter((id) => shells.has(id)),
      showsClaude: async (paneKey) => (await claudeView.view(paneKey)).kind !== "none",
      write: (paneKey, data) => shells.write(paneKey, data),
    },
    people: phonePeople.handlers,
    alerts: phoneAlerts,
    apple: appleDevices.handlers,
    phoneSetup: phoneSetup.handlers,
    parts: createPartsHandlers({ isPhone, choices: partsChoices, installer: partsInstaller }),
    ownTodos: createOwnTodosHandlers({
      isPhone,
      dbPath: join(homedir(), ".config/jarvis/todos.db"),
      projects: () => config.projects,
      level: (project) => projectAccess(config, project).phone,
      checkPhone: (origin) => {
        if (!isPhone) secretsSource.checkPhone(origin);
      },
      changed: () => broadcast.send("todos:changed", null),
    }),
    memories: createMemoriesHandlers({
      isPhone,
      home: homedir(),
      projects: () => config.projects,
      chosen: () => secretsSource.memories(),
      checkPhone: (origin) => {
        if (!isPhone) secretsSource.checkPhone(origin);
      },
    }),
    secrets: createSecretsHandlers({
      isPhone,
      home: homedir(),
      env: () => agentEnv,
      accounts: () =>
        phoneAccounts({
          home: homedir(),
          env: () => agentEnv,
          agents: () => config.registry.agents,
          run: runQuietly,
          plugins: () => pluginInstaller.states(),
        }),
      synced: () => {
        void pluginInstaller.start();
        void partsInstaller.start();
      },
      source: secretsSource,
      store: secretsStore,
    }),
    phoneBrowser,
    move: createWorkHandlers({
      ...copyContext,
      store: createWorkStore(join(homedir(), ".config/jarvis/work-moves.json")),
      env: () => agentEnv,
      exclusive: copyExclusive,
      chats: (origin, project) => sessionCopy.list(origin, project),
      agents: workAgents,
      exit: exitWorkAgent,
      name: () => machineName,
      changed: () => broadcast.send("move:changed", null),
    }),
    projectCopy: createProjectCopy({
      ...copyContext,
      exclusive: copyExclusive,
      transfers: copyTransfers,
      env: () => agentEnv,
      writeConfig,
      home: homedir(),
    }),
    sessionCopy,
    language: PRIMARY_LANGUAGE,
    api,
    voices: { list: listVoices, preview: previewVoice },
    bookmarks,
    settings,
    providers,
    voiceControl: { start: startVoice, stop: stopVoice },
    readFile: (path) => readFile(path, "utf8"),
    uploads: {
      readJson: uploadStore.readJson,
      resolve: uploadStore.resolve,
      release: uploadStore.release,
    },
    networkInterfaces: () => networkInterfaces(),
    remote: remoteAccess,
    sidecars: { publish: phoneSidecars?.publish ?? remoteAccess.publishSidecar },
    notifier,
    pushFirebase,
    tailscaleCert: { obtain: () => obtainCertificate(tailscaleCertDeps) },
    writeConfig,
    tailnet: {
      config: () => config.remote,
      ports: (remote) => [remote.port, effectiveWebPort(remote)],
      readServeStatus: () => readServeStatus(tailscaleCertDeps),
      readTailscaleIps: () => readTailscaleIps(tailscaleCertDeps),
      enableRelay: (ports) => enableRelay(tailscaleCertDeps, ports),
      disableRelay: (ports) => disableRelay(tailscaleCertDeps, ports),
      restoreForward: (port, forward) => restoreForward(tailscaleCertDeps, port, forward),
      // Queued behind the apply the write itself started, so this resolves
      // only after the written file has reached the bridge.
      applied: () => applyFromDisk(),
      rearm: () => remoteAccess.rearmTailnet(),
      reloadCertificate: () => remoteAccess.reloadCertificate(),
      checkNow: () => tailnetGuard.checkNow(),
      log: (line) => console.error(line),
    },
    // Phase 1: remote:openWebClient's system browser (dispatch.ts).
    openExternal: (url) => host.openExternal(url),
    reviews,
    todos,
    tracker,
    trackerAiFill,
    awake,
    tailnetPeers,
    paneAttention,
    claudeView,
    agentView,
    agentChat: agentChatApi,
    dictation: {
      start: (paneKey) => dictation.start(paneKey),
      keep: (id) => dictation.keep(id),
      finish: (id) => dictation.finish(id),
      cancel: (id) => dictation.cancel(id),
    },
    office: {
      read: () => officeWatcher.read(),
      setViewing: (keys) => {
        officeViewing.set(keys);
        officeWatcher.viewingChanged();
      },
      screen: (target) => officeScreen.read(target),
    },
    attachUpload: paneAttach,
    terminalLayout: { announce: (change) => broadcast.send("terminal:layout", change) },
    plans: {
      files: planFiles,
      comments: planComments,
      paneTranscript: (paneKey) => claudeView.transcriptOf(paneKey),
      // plans:list's own `cwd` argument: true only for an existing,
      // statable directory. Absolute is checked first and cheaply,
      // before ever touching the filesystem for a relative path (or any
      // other string) that could never be trusted as a cwd regardless of
      // what stat() says about it.
      isDirectory: async (path) => {
        if (!isAbsolute(path)) return false;
        try {
          return (await stat(path)).isDirectory();
        } catch {
          return false;
        }
      },
      // Live, not a snapshot — config.projects is mutated in place on a
      // Settings save (writeConfig above), so a project added or removed
      // is reflected on the very next plans:list call.
      projectRoots: () => Object.values(config.projects),
    },
  });
  const dispatch = withCollabAudit(dispatchTable, (event) => collabAudit.record(event));

  // The desktop side of handleUtterance's UtteranceDeps: everything after
  // transcribe() itself lives in voice-turn.ts now, shared with the
  // phone's remote:uploadAudio handler (M8 Task 4). Only the transcribe
  // runner differs per caller — this is the desktop's unchanged one.
  const utteranceDeps: UtteranceDeps = {
    transcribe: (wavPath) => transcribe(wavPath, config.whisper, runCommand),
    sessions: { get: (id) => sessions.get(id), write: (id, data) => sessions.write(id, data) },
    orchestrator: {
      handle: (text, language, options) => orchestrator.handle(text, language, options),
    },
    broadcast,
    primaryLanguage: PRIMARY_LANGUAGE,
    log: (line) => console.error(line),
  };

  // `runCommandWithLimits` adapted to `CommandRunner`'s shape (`transcribe`
  // just wants {code, stdout, stderr}) so a phone-origin turn's whisper
  // call is bounded exactly like its ffmpeg one: killed after
  // TRANSCRIBE_TIMEOUT_MS, output capped at 1 MiB. A timeout, or a
  // truncated stream (the 1 MiB cap actually hit — code review M2: an
  // unreachable case for <=120s of audio, but free to guard), always
  // comes back with a non-zero code (SIGKILL already yields one via
  // runCommandWithLimits's own exit-code mapping; the `? 1` is belt-and-
  // braces) so `transcribe` throws instead of parsing a truncated
  // mid-decode stdout as though it were a complete transcript.
  async function limitedWhisperRunner(
    command: string,
    args: string[],
    timeoutMs: number = TRANSCRIBE_TIMEOUT_MS,
  ): Promise<{ code: number; stdout: string; stderr: string }> {
    const result = await runCommandWithLimits(
      command,
      args,
      { timeoutMs, maxOutputBytes: 1_048_576 },
      agentEnv,
    );
    const forceFailure = result.timedOut || result.truncated;
    return {
      code: forceFailure && result.code === 0 ? 1 : result.code,
      stdout: result.stdout,
      stderr: result.stderr,
    };
  }

  // ruling 4's pinned ffmpeg argv, bounded the same way: killed after
  // TRANSCODE_TIMEOUT_MS, each stream capped at 64 KiB. `detail` never
  // crosses the wire (ruling 17) and is not logged either (voice-upload.ts
  // logs a site category, "failed:transcode", never this string) — it
  // exists purely to satisfy this function's own declared return shape.
  // No stderr tail (review I1): a crafted or genuinely erroring input can
  // put its own path into ffmpeg's stderr (e.g. "No such file or
  // directory: <path>"), so `detail` carries only the exit code and
  // whether it was killed for running long — never a byte of stderr.
  async function transcodeVoiceUpload(
    input: string,
    output: string,
    demuxer: "mov" | "webm",
  ): Promise<{ ok: true } | { ok: false; detail: string }> {
    const { command, args } = transcodeToWhisperWavCommand(input, output, demuxer);
    const result = await runCommandWithLimits(command, args, {
      timeoutMs: TRANSCODE_TIMEOUT_MS,
      maxOutputBytes: 65_536,
    });
    if (result.code === 0 && !result.timedOut) return { ok: true };
    return { ok: false, detail: `code=${result.code} timedOut=${result.timedOut}` };
  }

  // The phone's private temp directory (global constraints): a fresh
  // mkdtemp under os.tmpdir() (Node creates it 0700), one exclusive
  // 0600 write, removed before the request answers — never a phone-
  // supplied string in a path.
  async function makeVoiceTempDir(): Promise<string> {
    return mkdtemp(join(tmpdir(), "jarvis-voice-"));
  }

  async function writeVoiceFileExclusive(path: string, bytes: Uint8Array): Promise<void> {
    await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
  }

  async function removeVoiceDir(dir: string): Promise<void> {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // Never throws (voice-upload.ts's contract) — a removal that fails
      // leaves an orphaned temp dir rather than breaking the upload's own
      // response.
    }
  }

  const voiceUploadDeps: VoiceUploadDeps = {
    now: Date.now,
    makeTempDir: makeVoiceTempDir,
    writeFileExclusive: writeVoiceFileExclusive,
    removeDir: removeVoiceDir,
    transcode: transcodeVoiceUpload,
    utterance: (request) =>
      handleUtterance(request, {
        ...utteranceDeps,
        transcribe: (wavPath) => transcribe(wavPath, config.whisper, limitedWhisperRunner),
      }),
    language: PRIMARY_LANGUAGE,
    log: (line) => console.error(line),
  };

  // The blob channels the bridge accepts (remote-access.ts's blobLimit).
  // Built once; remote-access.ts calls `blobs()` lazily, so this only has
  // to exist by the time a phone's first upload arrives, same as
  // `dispatch` above.
  const blobTable = createBlobTable({
    uploadAudio: createVoiceUploadHandler(voiceUploadDeps),
    uploadFile: createFileUploadHandler(uploadStore, PRIMARY_LANGUAGE),
  });

  async function processVoiceTurn(): Promise<void> {
    let wavPath: string;
    try {
      wavPath = await recorder.stop();
    } catch (error) {
      const message = errorMessage(error);
      console.error(`Recorder stop failed: ${message}`);
      broadcast.send("turn:new", {
        role: "assistant",
        text: MESSAGES.recordingFailed(message, PRIMARY_LANGUAGE),
        language: PRIMARY_LANGUAGE,
        at: Date.now(),
      });
      return;
    }

    try {
      const { answered } = await handleUtterance(
        { wavPath, targetSessionId: voiceTargetSessionId, origin: { kind: "desktop" } },
        utteranceDeps,
      );
      await answered;
    } finally {
      // Recorder owns the wav file it created; nothing else reads it
      // past this point on any of the branches above, so it's always
      // deleted here rather than left behind in tmpdir().
      await recorder.cleanup(wavPath);
    }
  }
  // Run by the host once its window has loaded and shown: everything here
  // speaks to a user who can now see the answer.
  async function announceStartup(): Promise<void> {
    // The greeting comes first, before the health line: it is instant, it is
    // the thing a person opening the app is owed, and the health probe takes
    // up to 5s. Spoken as well as shown — the same string, so the two can
    // never drift — and this is the only place the app speaks unprompted.
    // Nothing here waits for anything the greeting does not use. Two things
    // were being waited on unconditionally, and together they left the
    // conversation panel empty for about two seconds on every launch:
    //
    //   `say -v ?` takes 1.2s, and it only decides which macOS voice to use —
    //   which the default configuration does not, because English goes
    //   through Piper.
    //
    //   Scanning four repositories for uncommitted work takes 0.9s, and the
    //   default greeting no longer mentions it. A template that asks for
    //   {uncommitted} still gets it; one that does not, does not pay for it.
    // Silent by request: voice.speakGreeting off means the panel still gets
    // the greeting and nothing is said aloud. Asking `say` for its voice
    // list costs 1.2s and only decides which macOS voice to speak with, so
    // with nothing to speak there is nothing to wait for either.
    const speakGreeting = config.voice.speakGreeting;
    if (speakGreeting && !piperReady) await systemSpeech?.ready;

    const template = config.voice.greeting[PRIMARY_LANGUAGE] ?? "";
    const wantsUncommitted = template.includes("{uncommitted}");
    const greeting = greetingText(
      {
        now: Date.now(),
        history: sessionStore.history(),
        dirtyProjects: wantsUncommitted ? await dirtyProjects : [],
        template: config.voice.greeting,
      },
      PRIMARY_LANGUAGE,
    );
    broadcast.send("turn:new", {
      role: "assistant",
      text: greeting,
      language: PRIMARY_LANGUAGE,
      at: Date.now(),
    });
    if (speakGreeting) void announceSpeaking(greeting, PRIMARY_LANGUAGE);

    const report = await reportPromise;
    console.log(report.message);
    if (report.message !== "") {
      broadcast.send("turn:new", {
        role: "assistant",
        text: report.message,
        language: "en",
        at: Date.now(),
      });
    }

    broadcast.send("providers:update", providers.snapshot());

    void capacityPromise.then(() => {
      // The capacity refresh takes up to 20s per account, so this callback
      // can land long after a user who launched, glanced and quit. Nothing
      // here needs guarding on that any more: every broadcast.send below
      // goes through rendererSink, which already swallows a destroyed
      // window on its own — and this push is for every sink, not only the
      // one window this process happens to have.
      broadcast.send("providers:update", providers.snapshot());
      const capacity = capacityReport(providers.snapshot(), PRIMARY_LANGUAGE);
      if (capacity === "") return;
      broadcast.send("turn:new", {
        role: "assistant",
        text: capacity,
        language: PRIMARY_LANGUAGE,
        at: Date.now(),
      });
    });
  }

  // Workspace tabs across restarts. State lives beside the other per-install
  // stores in ~/.config/jarvis (the beta app's separate HOME gives it its
  // own); see workspace-persist.ts. One core at a time owns it: a lock file
  // names the owner, and a core that arrives while another still holds it
  // (the daemon taking over from the app's own core, or back) waits for the
  // leaver to flush and let go, then restores — so the tabs move once and
  // no session is resumed twice.
  const workspaceDir = join(homedir(), ".config/jarvis/workspace");
  const workspaceFs = createNodeWorkspaceFs();
  // A process that exists but is not ours to signal (EPERM) is alive.
  const probePid = (pid: number): "alive" | "dead" => {
    try {
      process.kill(pid, 0);
      return "alive";
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "EPERM" ? "alive" : "dead";
    }
  };
  const readStartTime = createStartTimeReader({
    platform,
    ps: (pid) =>
      execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
        encoding: "utf8",
        timeout: 2000,
        env: { ...process.env, LC_ALL: "C" },
      }),
    readFile: (path) => {
      try {
        return readFileSync(path, "utf8");
      } catch {
        return undefined;
      }
    },
  });
  const workspaceLock = createWorkspaceLock({
    fs: workspaceFs,
    dir: workspaceDir,
    pid: process.pid,
    probe: (pid) => probePid(pid),
    startTimeOf: readStartTime,
  });
  const savePaneClaude = createPaneClaudeLookup({
    agents: () => registry.list(),
    home: homedir(),
    readFile: (path) => importFs.readHead(path),
    listTranscripts: (dir) => importFs.listFiles(dir, "claude"),
  });
  const terminalFacts = createTerminalFacts({
    now: () => Date.now(),
    isAlive: (pid) => probePid(pid) === "alive",
    readPidFile: (configDir, pid) => {
      try {
        return readFileSync(join(configDir, "sessions", `${pid}.json`), "utf8");
      } catch {
        return undefined;
      }
    },
    shellPids: () => shells.shellPids(),
    shellCwds: async (pids) => {
      if (platform === "win32") return new Map();
      const out = await runCommand("lsof", ["-a", "-p", pids.join(","), "-d", "cwd", "-Fn"]);
      // lsof exits 1 when one pid vanished but still answers for the rest.
      return parseLsofCwd(out.stdout);
    },
    scanAgents: scanPaneAgents,
    lookup: (found) => savePaneClaude.forProcess(found),
    processCwd: (pid) => {
      if (platform !== "linux") return undefined;
      try {
        return readlinkSync(`/proc/${pid}/cwd`);
      } catch {
        return undefined;
      }
    },
    terminalIds: () =>
      workspace
        .state()
        .tabs.filter((tab) => tab.kind === "terminal")
        .map((tab) => tab.id),
    startDir: (tabId) => terminal.paneStartDir(tabId),
    retainSessions: (ids) => savePaneClaude.retain(ids),
  });
  const workspaceClock = {
    now: () => Date.now(),
    setTimeout: (fn: () => void, ms: number) => {
      const handle = setTimeout(fn, ms);
      handle.unref();
      return handle;
    },
    clearTimeout: (handle: unknown) => clearTimeout(handle as NodeJS.Timeout),
  };
  const workspaceSaver = createWorkspaceSaver({
    fs: workspaceFs,
    dir: workspaceDir,
    clock: workspaceClock,
    state: () => workspace.state(),
    // A sign-in tab waiting for its redirect is nobody's to bring back, nor
    // is the AWS login terminal, which exists to type one command. A debug
    // tab is opened for one job and must not come back with a bridge.
    restorable: (tab) =>
      !workspace.isPending(tab.id) &&
      tab.debug !== true &&
      !(tab.kind === "terminal" && tab.detail === LOGIN_TERMINAL_DETAIL),
    terminalInfo: (tab) => {
      const snapshot = shells.snapshot(tab.id);
      return {
        ...terminalFacts.info(tab.id),
        scrollback: snapshot.text,
        // The log is capped; when it was, its front may be mid-sequence.
        scrollbackTruncated: snapshot.end > snapshot.text.length,
      };
    },
    refreshTerminals: () => terminalFacts.refresh(),
    log: (message) => console.error(message),
  });
  workspace.onChange(() => workspaceSaver.schedule());
  // Terminal output and a `cd` change nothing in tab state, so a slow tick
  // keeps a long-running pane's scrollback and directory from going stale
  // between tab changes (a crash would otherwise restore an old screen).
  const workspaceSaveTimer = setInterval(() => workspaceSaver.schedule(), 30_000);
  workspaceSaveTimer.unref();
  const restoreAndStart = async (): Promise<void> => {
    await restoreWorkspace({
      fs: workspaceFs,
      dir: workspaceDir,
      now: () => Date.now(),
      projects: config.projects,
      home: homedir(),
      tabs: workspace,
      openTerminal: (project, cwd) => {
        // Through the terminal handlers, so path completion and history
        // affinity register exactly as for a tab the user opened.
        const opened = terminal.open(project, cwd);
        return opened.ok ? opened.value : undefined;
      },
      seedScrollback: (tabId, text) => shells.seed(tabId, text),
      sendInput: (tabId, data) => terminal.input(tabId, data),
      directoryExists: async (path) => {
        try {
          return (await stat(path)).isDirectory();
        } catch {
          return false;
        }
      },
      fileExists: (path) => existsSync(path),
      resumeCommand: (session) => {
        const agent = registry.list().find((candidate) => candidate.id === session.agentId);
        if (agent === undefined || !isClaudeAgent(agent)) return undefined;
        return resumeCommandFor(
          agent.command,
          session.sessionId,
          platform === "win32" ? "powershell" : "posix",
        );
      },
      onResumed: (tabId, session) => terminalFacts.seed(tabId, session),
      log: (message) => console.error(message),
    }).catch((error: unknown) => {
      console.error(`workspace: restore failed: ${errorMessage(error)}`);
    });
    workspaceSaver.start();
  };
  // Not awaited when the lock is taken: the in-app core restores before it
  // is returned, as before. When another core holds it, restore happens
  // when that one lets go; tabs then arrive as a normal workspace update.
  let stopWaitingForWorkspace: () => void = () => undefined;
  let workspaceReady: Promise<void> = Promise.resolve();
  let workspaceDirReady = true;
  try {
    workspaceFs.mkdir(workspaceDir);
  } catch (error) {
    workspaceDirReady = false;
    console.error(`workspace: cannot create ${workspaceDir}: ${errorMessage(error)}`);
  }
  if (!workspaceDirReady) {
    // No place to keep tabs: nothing restored, nothing saved.
  } else if (workspaceLock.tryAcquire()) {
    workspaceReady = restoreAndStart();
  } else {
    stopWaitingForWorkspace = activateWhenLocked({
      lock: workspaceLock,
      clock: workspaceClock,
      intervalMs: 500,
      slowAfterMs: 60_000,
      slowIntervalMs: 2_000,
      activate: () => {
        void restoreAndStart();
      },
      onSlow: () =>
        console.error("workspace: another core still holds the saved tabs; still waiting"),
    });
  }
  await workspaceReady;

  return {
    tailscaleRelay,
    firstRun,
    hostConfig: () => ({
      allowPopups: config.browser.allowPopups,
      suspendTabsAfterMs: config.performance.suspendTabsAfterMinutes * MINUTE_MS,
    }),
    dispatch,
    broadcast,
    tabs: workspace,
    favicons: faviconIntake(favicons),
    attachHost: (desktop) => hostLink.attach(desktop),
    onPush: (listener) => hostLink.onPush(listener),
    voiceControl: { start: startVoice, stop: stopVoice },
    dbgateCredentialFor: (port) => dbgate.credentialFor(port),
    // Nothing listens until the bridge's own gate (rule 3) says so — this
    // only ever starts the lifecycle, and its own `apply` decides whether
    // that opens a socket. Fired and forgotten (never awaited): a slow or
    // failing bridge start must not hold up the window's first paint, and
    // any rejection is logged rather than becoming an unhandled one.
    startRemote: () => {
      // The key is read from its secret file before the bridge can send anything.
      void firebaseStore
        .load()
        .then((account) => remoteAccess.setFirebase(account, config.remote.push.firebase))
        .then(() => remoteAccess.start(config.remote))
        .catch((error: unknown) =>
          console.error(`remote bridge: start failed: ${errorMessage(error)}`),
        );
      tailnetGuard.start();
    },
    reapplyRemote: () => applyFromDisk(),
    pauseTrackerActions: () => tracker.pauseActions(),
    resumeTrackerActions: () => tracker.resumeActions(),
    setDaemonEnabled: async (enabled) => {
      await writeConfig({ daemonEnabled: enabled });
    },
    announceStartup,
    stop: releaseChildren,
    async shutdown(options) {
      handingOver = options?.processExiting === false;
      tailnetGuard.stop();
      await stopRemote();
      // Before releaseChildren(), which would kill it: closed, it writes a fresh sign-in out.
      await phoneBrowser?.dispose();
      releaseChildren();
      await uploadsStopped;
      // Bounded: a shell (or gh child) that ignores its kill must not hold
      // the daemon's exit. Until they exit, their cwds stay open (on
      // Windows, locked); the tab namer's in-flight check and the Tracker's
      // sync cycle and store close are awaited too.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, SHELL_EXIT_WAIT_MS);
        timer.unref();
        void Promise.allSettled([shellsStopped, tabNamesStopped, ghStopped, trackerStopped]).then(
          () => {
            clearTimeout(timer);
            resolve();
          },
        );
      });
      // Last: sessions killed above still persist their ended rows first.
      // The store ignores any write that lands after this.
      sessionStore.close?.();
      // Live sessions end (participants told, last edits flushed) before their links close.
      await coedit.close();
      await coeditSocket.then((socket) => socket.close()).catch(() => undefined);
      // Live calls hang up (best effort) while their links are still open.
      calls.close();
      phoneSetup.stop();
      appleDevices.stop();
      status.stop();
      // In-flight collab work finishes (bounded) before its database closes.
      await peopleFiles?.close();
      await tailscaleRelay.close();
      clearInterval(discoveryTimer);
      clearInterval(scheduledTimer);
      clearInterval(prsTimer);
      // Fix rooms wind down in order: pending push requests, the room service, the per-session
      // access, the guard; the rooms host closes last (below).
      fixPush.close();
      fixRooms.close();
      fixSessions.close();
      await fixGuard.close().catch((error: unknown) => {
        console.error(`[collab] fix guard close failed: ${errorMessage(error)}`);
      });
      phonePeople.close();
      await phoneAlerts.close();
      await collab.stop();
      roomsAgents?.close();
      roomsRemoteRef.close();
      await roomsMember.close().catch((error: unknown) => {
        console.error(`[rooms] member proxy close failed: ${errorMessage(error)}`);
      });
      roomsTunnelHost.close();
      work.close();
      await roomsHost.close().catch((error: unknown) => {
        console.error(`[rooms] close failed: ${errorMessage(error)}`);
      });
      collabStore.close();
      usageStore.close();
    },
  };
}
