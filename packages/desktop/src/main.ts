import { attachFromRenderer } from "./agent-attach-ipc.js";
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { homedir, userInfo } from "node:os";
import { dirname, join } from "node:path";
import { scanProjects } from "./projects-scan.js";
import { createSplash } from "./splash-window.js";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  BrowserWindow,
  Menu,
  Notification,
  Tray,
  app,
  components,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  nativeImage,
  nativeTheme,
  powerMonitor,
  powerSaveBlocker,
  screen,
  session,
  shell as electronShell,
  systemPreferences,
} from "electron";
import type { Session } from "electron";
import { appMenuTemplate } from "./app-menu.js";
import { createDebugBridge, listenLoopback } from "./debug-bridge.js";
import { windowChrome } from "./window-chrome.js";
import { rendererSink } from "./broadcast.js";
import { INVOKE_CHANNELS, preloadChannelArgs, type PushChannels } from "./channels.js";
import { createCore } from "./core/compose.js";
import {
  mergeDisableFeatures,
  mergeEnableFeatures,
  PIPEWIRE_CAPTURER_FEATURE,
  WEBRTC_MDNS_FEATURE,
} from "./chromium-features.js";
import { createTray, type TrayImage } from "./tray.js";
import { createTrayState } from "./tray-state.js";
import { createUnreadBadge } from "./unread-badge.js";
import { whenLoaded } from "./when-loaded.js";
import { inProcessCoreClient, type CoreChannel, type CoreClient } from "./core/core-client.js";
import type { SocketCoreClient } from "./core/socket-core-client.js";
import { switchableCoreClient } from "./core/switchable-core-client.js";
import { DEFAULT_CONFIG_PATH } from "./config.js";
import { readBuildId } from "./daemon/build-id.js";
import {
  createDaemonMode,
  daemonSettingWriter,
  IN_APP_FLAG,
  relaunchArgs,
  type ChangeResult,
  type DaemonMode,
} from "./daemon/mode.js";
import { nodeDaemonModeDeps } from "./daemon/mode-node.js";
import { answerDbGateChallenge } from "./dbgate-login.js";
import { ELECTRON_BOUND_CHANNELS, registerDesktopOnly } from "./desktop-only.js";
import { createFileHandles, rendererArgs } from "./file-handles.js";
import {
  coeditExtensionPath,
  partylineBundlePath,
  phoneRecipesPath,
  relayWorkerPath,
} from "./partyline-bundle.js";
import { createPowerBlocker } from "./keep-awake.js";
import { createElectronScreenshots } from "./electron-screenshot.js";
import {
  AVATAR_HOSTS,
  avatarTestOrigin,
  avatarUrlForLogin,
  createAvatarCache,
  photoAllowed,
} from "./collab-avatar.js";
import {
  countRunning,
  createUpdater,
  devOverrides,
  nodeExec,
  nodeUpdaterFs,
  replayStateOnLoad,
} from "./updater.js";
import { webExportDir } from "./web-export.js";
import { createElectronMachineViewFactory, createElectronViewFactory } from "./electron-view.js";
import { createPopoutWindowFactory } from "./electron-popout.js";
import { createPopouts, createViewingAggregate } from "./popout.js";
import { createMachineViews, type MachineSessionLike } from "./machine-views.js";
import { PROTOCOL_VERSION } from "@jarvis/wire";
import { ViewReconciler } from "./view-reconciler.js";
import { cacheFavicon as fetchFavicon } from "./favicon-fetch.js";
import { isAllowedNavigation } from "./navigation.js";
import { decidePermission, decidePermissionCheck } from "./permissions.js";
import { createAppFocusWatch } from "./app-focus.js";
import { createCallMedia } from "./call-media.js";
import { createCaptionsHost } from "./call-captions-host.js";
import { createCallWindowSet, decideWindowOpen, prepareCallWindow } from "./call-windows.js";
import { PRIMARY_HOTKEYS, registerVoiceHotkeys } from "./hotkeys.js";
import { errorMessage, isWayland, MESSAGES, PRIMARY_LANGUAGE } from "./messages.js";
import { daemonScriptPath } from "./daemon/script-path.js";
import { launchDaemonFromApp } from "./daemon/app-launcher.js";
import { appImageOf } from "./daemon/service-linux.js";
import { claimSingleInstance } from "./single-instance.js";
import { openBridgeWebUrl } from "./open-external-guard.js";
import { createDesktopAlerts } from "./desktop-alerts.js";
import { createPendingApproval, createTrackerAlerts } from "./tracker-alerts.js";
import type { CollabAlert } from "./collab-alert-types.js";
import type { RemoteStatus } from "@jarvis/remote";

/**
 * `<Jarvis binary> --jarvis-daemon`: start jarvisd (daemon/app-launcher.ts).
 *
 * Windows' autostart (the HKCU Run value, service-win32.ts) and its start
 * button launch the app binary with this flag, since there is no separate
 * Node to run the daemon with; so does a Linux AppImage's systemd unit
 * (service-linux.ts), whose binary lives in a mount that is gone once the
 * app quits. No window and no core either way, and no single-instance lock:
 * this starts the daemon whether or not the app is open. The daemon takes
 * its own lock, so a second launch exits there.
 */
const launchingDaemon = process.argv.includes("--jarvis-daemon");
if (launchingDaemon) {
  launchDaemonFromApp({
    execPath: process.execPath,
    script: daemonScriptPath({
      platform: process.platform,
      packaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      distSrcDir: dirname(fileURLToPath(import.meta.url)),
    }),
    env: process.env,
    spawn(command, args, options) {
      const child = spawn(command, [...args], options);
      return {
        onExit: (listener) => void child.once("exit", (code) => listener(code)),
        onError: (listener) => void child.on("error", listener),
        kill: (signal) => void child.kill(signal),
        unref: () => void child.unref(),
      };
    },
    onSignal: (signal, listener) => void process.on(signal, listener),
    exit: (code) => app.exit(code),
    log: (line) => console.error(line),
  });
}

// Calls across a tailnet need Chromium's real host candidates: with mDNS hiding on, a peer on
// another machine gets a `.local` name it cannot resolve. Merged with any existing value.
app.commandLine.appendSwitch(
  "disable-features",
  mergeDisableFeatures(app.commandLine.getSwitchValue("disable-features"), WEBRTC_MDNS_FEATURE),
);
// Screen sharing under Wayland (the Linux AppImage) goes through xdg-desktop-portal and PipeWire.
if (process.platform === "linux") {
  app.commandLine.appendSwitch(
    "enable-features",
    mergeEnableFeatures(
      app.commandLine.getSwitchValue("enable-features"),
      PIPEWIRE_CAPTURER_FEATURE,
    ),
  );
}

/** The app's window, once there is one: a second instance brings it forward. */
let focusAppWindow: () => void = () => {};

// Keep awake (keep-awake.ts): at most one OS stay-awake, for this app's
// whole life — the core asks for it through DesktopHost.setStayAwake.
const stayAwake = createPowerBlocker(powerSaveBlocker);
/** How often the system idle time is reported to the core (presence statuses). */
const IDLE_REPORT_MS = 30_000;
app.on("will-quit", () => stayAwake.set(false));

/** One app per user data directory (single-instance.ts, review I1). */
const onlyInstance = !launchingDaemon && claimSingleInstance(app, () => focusAppWindow());

/** The OS account's home, which $HOME does not change: an instance run with
 *  another HOME gets a service of its own (daemon/service-name.ts). Without
 *  an account entry, the HOME in use is taken as the account's. */
function accountHomedir(): string {
  try {
    return userInfo().homedir;
  } catch {
    return homedir();
  }
}

/** An asset beside the compiled main process. `import.meta.url` is
 *  dist/src/main.js at runtime and the build copies assets to dist/assets,
 *  which is one hop up — the same move copy-vendor.mjs makes for the
 *  renderer's vendored files. */
function iconPath(file: string): string {
  return fileURLToPath(new URL(`../assets/${file}`, import.meta.url));
}

/** The tray's icons (tray.ts), each with its @2x beside it. macOS recolours a template itself. */
function trayIcon(image: TrayImage): Electron.NativeImage {
  const file = image === "template" ? "trayTemplate" : image;
  const icon = nativeImage.createFromPath(iconPath(`tray/${file}.png`));
  if (image === "template") icon.setTemplateImage(true);
  return icon;
}

/**
 * The dock icon while developing.
 *
 * A packaged .app takes its icon from the bundle, but `electron .` shows
 * Electron's own until it is told otherwise — which is every run during
 * development, and the only version of the app that exists today.
 */
function setDockIcon(): void {
  if (process.platform !== "darwin" || app.dock === undefined) return;
  try {
    app.dock.setIcon(iconPath("icon.png"));
  } catch {
    // A missing or unreadable icon is not a reason to fail to start.
  }
}

/**
 * The request channels the core answers — every invoke channel but the
 * Electron-bound ones registerDesktopOnly serves here, in the host.
 */
function coreChannels(): CoreChannel[] {
  const local: ReadonlySet<string> = new Set(ELECTRON_BOUND_CHANNELS);
  return [...new Set(Object.values(INVOKE_CHANNELS))].filter(
    (channel): channel is CoreChannel => !local.has(channel),
  );
}

/**
 * The desktop host: the window and the Workspace's pages, attached to the
 * core as its DesktopHost.
 *
 * Everything here is Electron — the BrowserWindow, its permission and
 * navigation guards, the ViewReconciler that keeps one WebContentsView per
 * page tab in the core's tab state, and the per-project session partitions
 * favicons are fetched through. It reaches the core only through `client`,
 * which is the same whether the core runs in this process or in jarvisd.
 */
/** macOS keeps the 24-hour switch in the global defaults; absent means "ask the locale". */
function systemClock(): { hour12?: boolean } {
  if (process.platform !== "darwin") return {};
  try {
    if (systemPreferences.getUserDefault("AppleICUForce24HourTime", "boolean") === true) {
      return { hour12: false };
    }
    if (systemPreferences.getUserDefault("AppleICUForce12HourTime", "boolean") === true) {
      return { hour12: true };
    }
  } catch {
    // Unreadable: the locale decides.
  }
  return {};
}

function createDesktopHost(client: CoreClient) {
  const window = new BrowserWindow({
    // Jarvis is the surface you work from, not a panel beside something
    // else: it opens at the full working area — maximized, NOT macOS
    // fullscreen (the user asked for full width and height without the
    // separate fullscreen Space). `show: false` + maximize() below, so
    // the window never flashes at 1440×900 first; that stated size is
    // what unmaximize restores to.
    show: false,
    width: 1440,
    height: 900,
    // Below this the top bar's tiles, even with their labels hidden, no longer fit.
    minWidth: 720,
    // Linux and Windows draw the menu bar inside the window; macOS never
    // has and ignores this. See appMenuTemplate for what is in it and why
    // it is not simply removed.
    autoHideMenuBar: true,
    backgroundColor: "#060a0f",
    // Windows and Linux take the icon from the window; macOS takes it from
    // the bundle at package time and from the dock while developing, which
    // is what setDockIcon below is for.
    icon: iconPath("icon.png"),
    // Bug 1: Linux (GNOME/Wayland especially) and some Windows configs
    // leave the WM drawing no min/max/close decorations at all. See
    // window-chrome.ts — darwin gets {} back and is unaffected.
    ...windowChrome(process.platform),
    webPreferences: {
      preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      // argv rather than an IPC call, because the renderer needs both
      // this and the channel table below while it is deciding what to
      // draw, before any round trip could answer. The channel table
      // itself has to travel this way too: preload runs sandboxed (see
      // below) and can't require("./channels.js"), so this is the only
      // path left to hand it the 118 channel names without pasting them
      // into preload.cts by hand.
      additionalArguments: [
        ...(client.firstRun ? ["--jarvis-first-run"] : []),
        ...preloadChannelArgs(),
      ],
      // This renderer displays untrusted agent output and holds
      // `window.jarvis.send`. These already match Electron 44's implicit
      // defaults; stated explicitly so a future edit that weakens them
      // is visible in review.
      // Beta 5: a call must ring, and a message sound play, while the window is hidden,
      // minimised or behind other apps; a throttled background page would hold its audio.
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  // The only window the main renderer may open: a call's pop-out or picture-in-picture, an empty
  // about:blank under a fixed name that the renderer then draws the live call into (call-windows.ts).
  const callWindows = createCallWindowSet();
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    const decision = decideWindowOpen({ url, frameName });
    if (decision.action === "deny") return { action: "deny" };
    return {
      action: "allow",
      overrideBrowserWindowOptions:
        decision.overrideBrowserWindowOptions as Electron.BrowserWindowConstructorOptions,
    };
  });
  window.webContents.on("did-create-window", (child, details) => {
    const decision = decideWindowOpen({ url: details.url, frameName: details.frameName });
    if (decision.action === "deny") {
      child.destroy();
      return;
    }
    callWindows.add(child, (cb) => child.on("closed", cb));
    prepareCallWindow(child, decision.kind);
    child.on("focus", () => appFocus.poke());
    child.on("blur", () => appFocus.poke());
  });
  // Hosted views use persist:project-* partitions and never reach this
  // handler. In the Jarvis session, only geolocation needs caller gating.
  // B2: a call's camera and microphone only after a click armed exactly
  // those kinds (call:armMedia), and only the screen picked in Jarvis's own
  // picker (call:pickScreen). See call-media.ts.
  const callMedia = createCallMedia({
    platform: process.platform,
    // The twin test harness (scripts/twin-test.mjs) runs with Chromium's fake camera and
    // microphone; it must not raise the OS permission prompt on the developer's screen.
    askForMediaAccess: (kind) =>
      process.env["JARVIS_TWIN_FAKE_MEDIA"] === "1"
        ? Promise.resolve(true)
        : systemPreferences.askForMediaAccess(kind),
    getSources: () =>
      desktopCapturer.getSources({
        types: ["screen", "window"],
        thumbnailSize: { width: 320, height: 180 },
      }),
    screenAccess: () =>
      process.platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") : "granted",
    callLive: async () => {
      const s = (await client.invoke("call:status", [])) as {
        calls?: { phase?: unknown }[];
      } | null;
      return Array.isArray(s?.calls) && s.calls.some((c) => c.phase !== "ended");
    },
  });
  // Jarvis's own renderers are the main window's and a pop-out's, and
  // nothing else: the check is by webContents id, against the live windows.
  // Call media stays the main window's (its call window is the only caller).
  // Beta 2: a chat voice message or video clip, recorded from a click on its button
  // (chat:armClip): the same one-grant, 15-second arm as a call's, with no call needed.
  const clipMedia = createCallMedia({
    platform: process.platform,
    askForMediaAccess: (kind) => systemPreferences.askForMediaAccess(kind),
    getSources: async () => [],
    callLive: async () => true,
  });
  window.webContents.session.setPermissionRequestHandler(
    (requesting, permission, callback, details) => {
      const mediaTypes =
        permission === "media" ? ((details as { mediaTypes?: string[] }).mediaTypes ?? []) : [];
      callback(
        decidePermission(
          permission,
          requesting.id === window.webContents.id || popouts.tabOf(requesting.id) !== undefined,
          requesting.id === window.webContents.id &&
            permission === "media" &&
            (callMedia.allowsMedia(mediaTypes) || clipMedia.allowsMedia(mediaTypes)),
        ),
      );
    },
  );
  window.webContents.session.setPermissionCheckHandler(
    (requesting, permission, _origin, details) => {
      const mediaType = (details as { mediaType?: string }).mediaType ?? "";
      return decidePermissionCheck(permission, requesting?.id === window.webContents.id, {
        mediaArmed:
          permission === "media" &&
          (callMedia.checkMedia(mediaType) || clipMedia.checkMedia(mediaType)),
        picking: permission === "display-capture" && callMedia.hasPick(),
      });
    },
  );
  window.webContents.session.setDisplayMediaRequestHandler((request, callback) => {
    const source =
      request.frame?.processId === window.webContents.getProcessId()
        ? callMedia.takeSource()
        : undefined;
    // An empty answer is how getDisplayMedia is refused.
    callback(source === undefined ? {} : { video: source });
  });

  // The Workspace's hosted pages. Each is a native WebContentsView over
  // this window, so the host — not CSS — decides where they sit and whether
  // they are visible at all. Which pages exist is the core's tab state; the
  // reconciler follows it.
  // Debug tabs: each one's port and token in a file only this user can read.
  // Nothing from a previous run is still listening, so its files go first.
  const debugTabsDir = join(app.getPath("userData"), "debug-tabs");
  rmSync(debugTabsDir, { recursive: true, force: true });
  const debugBridge = createDebugBridge({
    listen: listenLoopback,
    token: () => randomBytes(24).toString("base64url"),
    writeInfo: (info) => {
      mkdirSync(debugTabsDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(debugTabsDir, `${info.tabId}.json`), JSON.stringify(info), {
        mode: 0o600,
      });
    },
    removeInfo: (tabId) => rmSync(join(debugTabsDir, `${tabId}.json`), { force: true }),
    log: (line) => console.error(line),
  });
  app.on("will-quit", () => debugBridge.stopAll());
  const views = new ViewReconciler(
    createElectronViewFactory(window, {
      allowPopups: () => client.hostConfig().allowPopups,
      platform: process.platform,
      // toWindow is bound below; a key can only arrive once the window is running.
      onHostKey: (key) => toWindow("workspace:hostKey", key),
    }),
    client.workspace,
    {
      cacheFavicon,
      suspendAfterMs: client.hostConfig().suspendTabsAfterMs,
      debugBridge,
    },
  );
  views.follow(client.workspace);

  // Tailnet machines: another machine's web client, full-window over this
  // one. Apart from the reconciler on purpose — it never suspends these.
  // Every rule (origin, permissions, popups) lives in machine-views.ts.
  const machines = createMachineViews({
    createView: createElectronMachineViewFactory(window),
    session: (partition) => session.fromPartition(partition) as unknown as MachineSessionLike,
    protocolVersion: PROTOCOL_VERSION,
    openExternal: (url) => {
      electronShell.openExternal(url).catch((error: unknown) => {
        console.error(`machine view: shell.openExternal failed: ${errorMessage(error)}`);
      });
    },
  });
  const stopMachineState = machines.onState((state) => local("machine:state", state));

  /** The size cap, the image-type check and the miss-on-failure rule all
   *  live in favicon-fetch.ts, where they are testable without Electron.
   *  This is only the binding of the store to it. */
  async function cacheFavicon(pageUrl: string, iconUrl: string, from: Session): Promise<void> {
    // The core takes the icon as base64: CoreClient carries JSON values only.
    await fetchFavicon(
      {
        put: (url, bytes, type) =>
          client.favicons.put(url, Buffer.from(bytes).toString("base64"), type),
        putMiss: (url) => client.favicons.putMiss(url),
      },
      pageUrl,
      iconUrl,
      from,
    );
  }

  /** The fallback path, for a bookmark never opened in Jarvis — which is
   *  everything imported from another browser. One request to the site's
   *  own /favicon.ico, through the project's own session partition — a
   *  site reachable only there (SSO, a VPN-scoped profile) would
   *  otherwise fail against a shared session and record a week-long
   *  miss. A failure is recorded as a miss so it is not retried on every
   *  render. The in-flight guard is keyed by project and origin
   *  together: two projects legitimately fetch the same origin through
   *  different sessions, and an origin-only key would let the first
   *  project's in-flight request suppress the second's entirely. */
  const fetching = new Set<string>();
  function requestFavicon(project: string, url: string): void {
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return;
    }
    const key = `${project}\n${origin}`;
    if (fetching.has(key)) return;
    fetching.add(key);
    // The partition is what makes a project's logins its own, mirroring
    // view-reconciler.ts's own partition name — encodeURIComponent because
    // a project name is user-supplied config and a partition name with a
    // slash or a space in it is not addressable.
    const from = session.fromPartition(`persist:project-${encodeURIComponent(project)}`);
    void cacheFavicon(url, `${origin}/favicon.ico`, from).finally(() => fetching.delete(key));
  }

  const indexUrl = pathToFileURL(
    fileURLToPath(new URL("../../renderer/index.html", import.meta.url)),
  ).href;

  window.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedNavigation(url, indexUrl)) {
      event.preventDefault();
    }
  });

  // Every push the core sends this app, into this window's renderer.
  const toWindow = rendererSink(window);
  const stopPushes = client.onPush(toWindow);

  // Tabs shown in windows of their own (popout.ts). Their windows get only
  // the pushes popoutPushAllowed lets through, and what the app counts as
  // "focused" or "awake" includes them.
  const mainContentsId = window.webContents.id;
  const viewing = createViewingAggregate({
    mainId: mainContentsId,
    forward: (keys) => {
      client.invoke("office:viewing", [keys]).catch(() => undefined);
    },
  });
  const popouts = createPopouts({
    workspace: client.workspace,
    views,
    createWindow: createPopoutWindowFactory({
      preload: fileURLToPath(new URL("preload.cjs", import.meta.url)),
      preloadArguments: preloadChannelArgs(),
      popoutHtml: fileURLToPath(new URL("../../renderer/popout.html", import.meta.url)),
      icon: iconPath("icon.png"),
      onPush: (listener) => client.onPush(listener),
    }),
    resume: async (id) => {
      await client.invoke("workspace:activate", [id]);
    },
    mainSend: (channel, payload) => toWindow(channel, payload),
    mainAlive: () => !window.isDestroyed(),
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
    log: (token) => console.error(token),
    onFocusChanged: () => refocus(),
  });
  views.onPopoutCloseRequested((id) => void popouts.returnTab(id));
  /** A pop-out shows exactly its own tab; the host says so itself (the page
   *  has no renderer that reports, and a closed window is forgotten here).
   *  A terminal's focused pane is the one its window last reported. */
  function syncPopoutViewing(): void {
    viewing.setPopouts(
      new Map(
        popouts.contentsIds().flatMap((id) => {
          const tabId = popouts.tabOf(id);
          if (tabId === undefined) return [];
          const pane = popouts.focusedPane(tabId);
          const keys = pane === undefined ? [tabId] : [tabId, `pane:${pane}`];
          return [[id, keys] as [number, string[]]];
        }),
      ),
    );
  }
  function refocus(): void {
    syncPopoutViewing();
    if (window.isDestroyed()) return;
    viewing.setFocused(window.isFocused() ? mainContentsId : popouts.focusedContentsId());
  }
  window.on("focus", refocus);
  window.on("blur", refocus);
  // A window already focused has no event to wait for, and until one is known
  // to be focused no pane counts as looked at.
  refocus();
  // Picture-in-picture follows the app losing the keyboard (not a hosted page taking it).
  const appFocus = createAppFocusWatch({
    anyFocused: () => window.isFocused() || popouts.anyFocused() || callWindows.anyFocused(),
    mainAway: () => window.isDestroyed() || window.isMinimized() || !window.isVisible(),
    send: (focused) => {
      if (!window.isDestroyed()) toWindow("window:appFocus", { focused });
    },
    schedule: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      return () => clearTimeout(timer);
    },
  });
  // "Automatic" time format follows the OS 12/24-hour switch where it can be read (macOS);
  // elsewhere the renderer falls back to the locale.
  const sendSystemClock = (): void => {
    if (window.isDestroyed()) return;
    toWindow("window:systemClock", systemClock());
  };
  window.webContents.on("did-finish-load", sendSystemClock);
  window.on("focus", sendSystemClock);
  window.on("focus", () => appFocus.poke());
  window.on("blur", () => appFocus.poke());
  window.on("minimize", () => appFocus.poke());
  window.on("restore", () => appFocus.poke());
  window.on("show", () => appFocus.poke());
  window.on("hide", () => appFocus.poke());
  window.on("closed", () => {
    for (const w of callWindows.all()) (w as unknown as { destroy(): void }).destroy();
  });

  const detach = client.attachHost({
    isFocused: () => window.isFocused() || popouts.anyFocused(),
    isAwake: () => (window.isVisible() && !window.isMinimized()) || popouts.anyAwake(),
    requestFavicon,
    sweepIdleViews: () => views.sweepIdle(),
    destroyViews: () => views.destroy(),
    // Phase 0: a global login lockout or a reused refresh token.
    showNotification: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    },
    showNotice: (title, body) => {
      if (Notification.isSupported()) new Notification({ title, body }).show();
    },
    // Phase 1: remote:openWebClient's system browser (dispatch.ts).
    // Only the bridge's own web client, checked against its live status
    // (open-external-guard.ts) — the same rule as the socket adapter's.
    openExternal: (url) =>
      openBridgeWebUrl(url, {
        status: () => client.invoke("remote:status", []) as Promise<RemoteStatus>,
        open: (checked) => electronShell.openExternal(checked),
        log: (line) => console.error(line),
      }),
    // The file sidebar's Move to Trash. The core has already proven the
    // path inside a project (ipc.ts's trashEntry) before it gets here.
    trashItem: (path) => electronShell.trashItem(path),
    // A restart the user did not ask for is the wrong kind of "helpful"
    // — this only ever fires from the renderer's own Restart button
    // click, after a save has already succeeded.
    restart: () => {
      app.relaunch();
      app.exit(0);
    },
    // Keep awake: the core decides when; this app holds the one blocker.
    setStayAwake: (on) => stayAwake.set(on),
  });

  // The window is going: stop reaching into it, then drop its pages here,
  // without waiting for the core to ask. Registered before main's own
  // "closed" listener, so this runs before the core's stop(); the core's
  // own views teardown then finds no host and does nothing. A core in
  // jarvisd keeps running after the window closes, so it would never ask.
  // Detaching first also stops a core timer from calling isFocused() on a
  // destroyed BrowserWindow, which throws.
  // Presence statuses: the system idle time, which only an app can read (powerMonitor). The core
  // decides what it means (Away after 10 minutes, only from Available); a core in jarvisd with
  // no app attached gets no report and treats the user as not idle.
  const reportIdle = (): void => {
    let idleMs: number;
    try {
      idleMs = powerMonitor.getSystemIdleTime() * 1000;
    } catch {
      return;
    }
    client.invoke("status:activity", [{ idleMs }]).catch(() => undefined);
  };
  const idleTimer = setInterval(reportIdle, IDLE_REPORT_MS);
  reportIdle();
  const reportActive = (): void => {
    client.invoke("status:activity", [{ idleMs: 0 }]).catch(() => undefined);
  };
  powerMonitor.on("unlock-screen", reportActive);
  powerMonitor.on("resume", reportActive);

  window.on("closed", () => {
    clearInterval(idleTimer);
    powerMonitor.off("unlock-screen", reportActive);
    powerMonitor.off("resume", reportActive);
    // The pop-outs go with the main window; their pages are views, destroyed
    // just below with the rest.
    popouts.closeAll();
    stopPushes();
    detach();
    views.destroy();
    stopMachineState();
    // Nothing of this window holds the machine awake past it.
    stayAwake.set(false);
  });

  /** A push about this window alone — its DevTools, its tab chips — which
   *  no other client has a panel for, so it never goes through the core. */
  function local<C extends keyof PushChannels>(channel: C, payload: PushChannels[C]): void {
    toWindow(channel, payload);
  }

  const focusWindow = (): void => {
    if (window.isDestroyed()) return;
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
  };

  // Beta 5: the core's collaboration alerts, shown natively (desktop-alerts.ts).
  const alerts = createDesktopAlerts({
    platform: process.platform,
    supported: () => Notification.isSupported(),
    create: (options) => new Notification(options),
    log: (line) => console.error(line),
    isFocused: () => window.isFocused() || popouts.anyFocused(),
    focus: focusWindow,
    open: (target) => local("chat:openTarget", target),
    callAction: (call, action) => local("call:notificationAction", { call, action }),
    bounce: () => app.dock?.bounce("critical") ?? -1,
    cancelBounce: (id) => app.dock?.cancelBounce(id),
    flash: (on) => {
      if (!window.isDestroyed()) window.flashFrame(on);
    },
    labels: MESSAGES.collabAlerts(PRIMARY_LANGUAGE),
  });
  // The tray icon (tray.ts, tray-state.ts): a dot when something is unread, and a menu.
  const statusImages = new Map<string, Electron.NativeImage>();
  const tray = createTray({
    platform: process.platform,
    language: PRIMARY_LANGUAGE,
    create: (image) => {
      const icon = new Tray(trayIcon(image));
      return {
        setImage: (next) => icon.setImage(trayIcon(next)),
        setToolTip: (text) => icon.setToolTip(text),
        setMenu: (items) => icon.setContextMenu(Menu.buildFromTemplate(items)),
        onClick: (listener) => void icon.on("click", listener),
        destroy: () => icon.destroy(),
      };
    },
    isDark: () => nativeTheme.shouldUseDarkColors,
    // Read once: the menu is rebuilt on every state change.
    statusIcon: (status) => {
      let image = statusImages.get(status);
      if (image === undefined) {
        image = nativeImage.createFromPath(iconPath(`tray/status-${status}.png`));
        statusImages.set(status, image);
      }
      return image;
    },
    actions: {
      focus: focusWindow,
      open: (target) => {
        if (window.isDestroyed()) return;
        focusWindow();
        // Another machine's client covers this window's own pages. The page leaves it too
        // (tray-open.ts); this also covers a page that reloaded and forgot it was up.
        machines.showLocal();
        whenLoaded(window, () => local("tray:open", { target }));
      },
      setStatus: (status) => client.invoke("status:set", [{ status }]),
      setDnd: (on) => client.invoke("call:setDnd", [{ on }]),
      quit: () => app.quit(),
    },
    log: (line) => console.error(line),
  });
  const trayState = createTrayState({
    invoke: (channel, args) => client.invoke(channel, args),
    changed: (state) => tray.update(state),
  });
  nativeTheme.on("updated", tray.themeChanged);
  window.on("closed", () => {
    nativeTheme.off("updated", tray.themeChanged);
    trayState.stop();
    tray.destroy();
  });
  // The app icon's unread count (Dock on macOS, launcher on Linux): all unread chat messages.
  const unreadBadge = createUnreadBadge({
    list: async () => (await client.invoke("chat:list", [])) as { unread?: number }[],
    setCount: (n) => {
      try {
        app.setBadgeCount(n);
      } catch {
        // A platform without a count badge.
      }
      trayState.setChatUnread(n);
    },
  });
  /** Everything counted, read again: at start, and from a core that is new or came back. */
  const refreshUnread = (): void => {
    unreadBadge.refresh();
    trayState.refresh();
  };
  refreshUnread();
  // A switch between the app's own core and jarvisd reloads the page.
  window.webContents.on("did-finish-load", refreshUnread);
  // Tracker P4 (D13): the core's action alerts, shown natively; a click opens Tracker → Approvals
  // on that action (tracker-alerts.ts). The pending approval outlives a page reload.
  const trackerApproval = createPendingApproval();
  const trackerAlerts = createTrackerAlerts({
    supported: () => Notification.isSupported(),
    create: (options) => new Notification(options),
    isFocused: () => window.isFocused() || popouts.anyFocused(),
    focus: focusWindow,
    pending: trackerApproval,
    // Once the page has loaded (PT sendWhenLoaded); a page still loading takes it on start.
    send: (actionId) => whenLoaded(window, () => local("tracker:openApproval", actionId)),
    log: (line) => console.error(line),
  });
  const stopAlerts = client.onPush((channel, payload) => {
    if (channel === "collab:alert") alerts.handle(payload as CollabAlert);
    trackerAlerts.handle(channel, payload);
    unreadBadge.handle(channel, payload);
    trayState.handle(channel, payload);
  });
  window.on("closed", stopAlerts);

  // Cmd+Q and every quit that closes windows one by one: a pop-out vetoes
  // its own close (it returns its tab first), so it must be gone before then.
  app.on("before-quit", () => popouts.closeAll());

  /** `office:viewing` from any window: kept per window, and only the focused
   *  window's tabs are forwarded to the core. */
  function reportViewing(senderId: number, keys: unknown): void {
    // Only the main window reports; a pop-out's tab is the host's own answer.
    if (senderId !== mainContentsId) return;
    viewing.report(
      senderId,
      Array.isArray(keys) ? keys.filter((key): key is string => typeof key === "string") : [],
    );
  }

  return {
    window,
    views,
    machines,
    local,
    popouts,
    reportViewing,
    mainContentsId,
    callMedia,
    clipMedia,
    alerts,
    trackerApproval,
    refreshUnread,
  };
}

/**
 * The Widevine CDM install, started at launch and awaited only by the tabs
 * that need it.
 *
 * `components` is the one API Electron for Content Security adds over stock
 * Electron: Chromium's component updater downloads the CDM into the user
 * data directory on first launch, and DRM playback fails until it lands.
 * castLabs' own example awaits it before creating the window; ruling R35
 * forbids that here, because it is a network fetch on the path between
 * app-ready and the window existing — a first launch would sit on a blank
 * screen for as long as the download takes.
 *
 * So it is started unawaited and the promise kept. A hosted tab that needs
 * DRM awaits this; every other tab, and the window itself, ignores it. The
 * cost of the split is that the very first DRM page after a fresh install
 * may load before the CDM does. Every later launch already has it on disk.
 */
export let widevineReady: Promise<void> | undefined;

app.whenReady().then(async () => {
  // Launching the daemon only: no window, no core (see launchingDaemon).
  // A second instance: the first has been told, and this one is quitting.
  if (launchingDaemon || !onlyInstance) return;
  setDockIcon();

  // Electron's default menu is the standard Mac menu bar on darwin — which is
  // right, and where ⌘Q and the edit roles come from. Off darwin the same
  // default draws a visible File/Edit/View bar inside the window, over a UI
  // that opens full screen and has chrome of its own.
  //
  // So: a minimal role menu, hidden by autoHideMenuBar below. The roles are
  // not decoration — without them copy and paste stop working in ordinary
  // input fields, which is what makes "just remove the menu" the wrong fix.
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(process.platform, () => BrowserWindow.getFocusedWindow()?.reload()),
    ),
  );

  // Something on screen from here until the main window shows (splash-window.ts).
  const splash = createSplash({
    platform: process.platform,
    page: fileURLToPath(new URL("../../renderer/splash.html", import.meta.url)),
    createWindow(options) {
      const window = new BrowserWindow(options);
      // macOS cancels a quit while any window is unclosable.
      app.once("before-quit", () => {
        if (!window.isDestroyed()) window.setClosable(true);
      });
      return window;
    },
    reducedMotion: () => systemPreferences.getAnimationSettings().prefersReducedMotion,
    setTimer: setTimeout,
    log: (line) => console.error(line),
  });

  widevineReady = components
    .whenReady()
    .then(() => {
      console.log(`Widevine components ready: ${JSON.stringify(components.status())}`);
    })
    .catch((error: unknown) => {
      // Not fatal: everything in Jarvis except DRM playback works without it.
      console.error(`Widevine component install failed: ${errorMessage(error)}`);
    });
  try {
    // Where the core runs (Task 23): in this process, or in jarvisd when
    // "Keep Jarvis running in the background" is on. daemon/mode.ts decides
    // and moves it; this only wires the real dependencies.
    const platform = process.platform;
    const distSrcDir = dirname(fileURLToPath(import.meta.url));
    let inProcessCore: Awaited<ReturnType<typeof createCore>> | undefined;
    /** The daemon the app is attached to, when it is. */
    let attached: SocketCoreClient | undefined;
    const startCore = () =>
      createCore({
        platform,
        // Phase 1: the browser client's own listener, behind the bridge's
        // web gate. The export is read once, lazily (web-export.ts).
        webExportDir: () =>
          webExportDir({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            // From dist/src/main.js: packages/desktop/web, where `pnpm build`
            // copies the mobile app's web export (scripts/copy-web.mjs) —
            // the same directory electron-builder ships.
            devDir: fileURLToPath(new URL("../../web", import.meta.url)),
          }),
        partylineBundle: () =>
          partylineBundlePath({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            devRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          }),
        coeditExtension: () =>
          coeditExtensionPath({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            devRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          }),
        relayWorker: () =>
          relayWorkerPath({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            devRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          }),
        version: () => app.getVersion(),
        phoneRecipes: () =>
          phoneRecipesPath({
            packaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            devRoot: fileURLToPath(new URL("../../../../", import.meta.url)),
          }),
      });
    let appWindow: BrowserWindow | undefined;
    /** Set once the window exists; a link is followed from then on. */
    let followConnection: (link: SocketCoreClient) => void = () => undefined;
    let appPopouts:
      | { closeAll(): void; forgetReturned(): void; returnAll(): Promise<void> }
      | undefined;
    const language = PRIMARY_LANGUAGE;
    const appImage = platform === "linux" ? appImageOf(process.env, process.execPath) : undefined;
    const nodeDeps = nodeDaemonModeDeps({
      platform,
      home: homedir(),
      accountHome: accountHomedir(),
      uid: process.getuid?.() ?? 0,
      execPath: process.execPath,
      // An AppImage's own file: execPath is inside its temporary mount.
      ...(appImage === undefined ? {} : { appImage }),
      daemonScript: daemonScriptPath({
        platform,
        packaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        distSrcDir,
      }),
      build: readBuildId(join(distSrcDir, "..", "build-stamp.json")),
      configPath: DEFAULT_CONFIG_PATH,
      restartDaemon: (): Promise<void> => mode.restartDaemon(),
      log: (line) => console.error(`[jarvisd link] ${line}`),
    });
    const mode: DaemonMode<SocketCoreClient> = createDaemonMode<SocketCoreClient>({
      ...nodeDeps,
      config: {
        read: nodeDeps.config.read,
        // Through the live core's own serialized config writer — the
        // daemon's when attached — so the toggle never races a settings
        // save or the bridge's idle auto-disable. With no core at all
        // (between a daemon's stop and a relaunch) the file is written
        // directly: nothing else is writing it then.
        write: daemonSettingWriter(
          () => ({ inProcess: inProcessCore, attached }),
          nodeDeps.config.write,
        ),
      },
      async confirm(change) {
        const options = {
          type: "question" as const,
          buttons: [MESSAGES.daemonContinue(language), MESSAGES.daemonCancel(language)],
          defaultId: 1,
          cancelId: 1,
          message:
            change === "enable"
              ? MESSAGES.daemonConfirmEnableTitle(language)
              : MESSAGES.daemonConfirmDisableTitle(language),
          detail:
            change === "enable"
              ? MESSAGES.daemonConfirmEnable(language)
              : MESSAGES.daemonConfirmDisable(language),
        };
        const answer =
          appWindow === undefined
            ? await dialog.showMessageBox(options)
            : await dialog.showMessageBox(appWindow, options);
        return answer.response === 0;
      },
      async chooseFallback(failure) {
        splash.hide();
        const answer = await dialog.showMessageBox({
          type: "error",
          buttons: [MESSAGES.daemonRunInApp(language), MESSAGES.daemonQuit(language)],
          defaultId: 0,
          cancelId: 1,
          message: MESSAGES.daemonFallbackTitle(language),
          detail: MESSAGES.daemonFallback(failure.reason, failure.lastLogLine, language),
        });
        return answer.response === 0 ? "in-app" : "quit";
      },
      // The in-process Tracker's hand-over to jarvisd (createCore's
      // pauseTrackerActions); no in-process core, nothing to pause.
      pauseInProcessActions: async () => {
        await inProcessCore?.pauseTrackerActions();
      },
      resumeInProcessActions: () => {
        inProcessCore?.resumeTrackerActions();
      },
      async stopInProcess() {
        const core = inProcessCore;
        inProcessCore = undefined;
        // The process lives on: its tabs pass to the daemon, which restores
        // once this core's shells have exited.
        await core?.shutdown({ processExiting: false });
      },
      async useDaemon(link) {
        // Ask each pop-out's renderer for its layout and drafts and bring the
        // tab back, before the core they belong to is switched away.
        await appPopouts?.returnAll().catch(() => undefined);
        attached = link;
        client.switchTo(link);
        followConnection(link);
        // Everything the renderer drew came from the old core: it starts
        // over against the new one, in the same window. Its tabs and shells
        // are not the new core's, so no pop-out of them can stay.
        appPopouts?.closeAll();
        appPopouts?.forgetReturned();
        appWindow?.webContents.reload();
      },
      async useInProcess() {
        await appPopouts?.returnAll().catch(() => undefined);
        attached = undefined;
        inProcessCore = await startCore();
        client.switchTo(inProcessCoreClient(inProcessCore));
        inProcessCore.startRemote();
        appPopouts?.closeAll();
        appPopouts?.forgetReturned();
        appWindow?.webContents.reload();
      },
      async showError(title, body) {
        splash.hide();
        dialog.showErrorBox(title, body);
      },
      relaunch({ inApp }) {
        app.relaunch({ args: relaunchArgs(process.argv.slice(1), inApp) });
        app.exit(0);
      },
      log: (line) => console.error(`[background] ${line}`),
    });

    const launch = await mode.launch({ inAppThisSession: process.argv.includes(IN_APP_FLAG) });
    if (launch.kind === "quit") {
      app.quit();
      return;
    }
    if (launch.kind === "in-process") inProcessCore = await startCore();
    else attached = launch.link;
    // Everything below reaches the core through `client` alone
    // (main-core-seam.test.ts): the in-process adapter or jarvisd's socket,
    // and after a switch the other one, with no other change here.
    const client = switchableCoreClient(
      launch.kind === "daemon"
        ? launch.link
        : inProcessCoreClient(inProcessCore as Awaited<ReturnType<typeof createCore>>),
      (line) => console.error(line),
    );
    const {
      window,
      views,
      machines,
      local,
      popouts,
      reportViewing,
      mainContentsId,
      callMedia,
      clipMedia,
      alerts,
      trackerApproval,
      refreshUnread,
    } = createDesktopHost(client);
    // jarvisd restarted, or its connection dropped: nothing from before is sent again.
    // One link at a time: a switch back to the in-app core, then to jarvisd again,
    // leaves nothing listening on the link it replaced.
    let unfollow: (() => void) | undefined;
    followConnection = (link) => {
      unfollow?.();
      unfollow = link.onConnectionChange((state) => {
        if (state.kind === "connected") refreshUnread();
      });
    };
    if (attached !== undefined) followConnection(attached);
    appWindow = window;
    appPopouts = popouts;
    focusAppWindow = () => {
      if (window.isDestroyed()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    };
    /** A thrown mode call becomes the renderer's failed result. */
    const settle = (run: () => Promise<ChangeResult>): Promise<ChangeResult> =>
      run().catch((error: unknown) => ({
        ok: false as const,
        reason: "failed" as const,
        detail: errorMessage(error),
      }));
    const releaseChildren = (): void => client.stop();

    // DbGate is spawned with BASIC_AUTH=1 (dbgate.ts) and answers with
    // Electron's own login challenge rather than showing its JWT form —
    // answerDbGateChallenge is the pure decision of when it is safe to
    // answer; this only wires it (ruling 15).
    app.on("login", (event, _webContents, _details, authInfo, callback) => {
      if (answerDbGateChallenge(authInfo, (port) => client.dbgateCredentialFor(port), callback)) {
        event.preventDefault();
      }
    });

    window.on("closed", releaseChildren);
    // Cmd+Q with the window already gone, and every other quit that never
    // destroys a window.
    app.on("will-quit", releaseChildren);
    // A signal is not a quit: Electron's default handling tears the process
    // down without running "will-quit" listeners, so the children have to be
    // released here and the quit asked for explicitly. Exit code follows the
    // shell convention of 128 + signal number.
    for (const [signal, number] of [
      ["SIGINT", 2],
      ["SIGTERM", 15],
      ["SIGHUP", 1],
    ] as const) {
      process.on(signal, () => {
        releaseChildren();
        process.exit(128 + number);
      });
    }

    // Every request the core answers (dispatch.ts's table), forwarded
    // through the client in a loop — the renderer's arguments as they
    // came (but files:offer's picker handle swapped for its path, see
    // file-handles.ts), the origin always the desktop's.
    const fileHandles = createFileHandles();
    for (const channel of coreChannels()) {
      // `office:viewing` is kept per window, so a pop-out's tab counts as
      // viewed only while that window is focused (popout.ts's
      // createViewingAggregate); the aggregate is what reaches the core.
      // Any other call has its file handles resolved for this sender first.
      ipcMain.handle(channel, (event, ...args: unknown[]) =>
        channel === "office:viewing"
          ? reportViewing(event.sender.id, args[0])
          : channel === "terminal:agentAttach"
            ? attachFromRenderer(client, args)
            : client.invoke(channel, rendererArgs(channel, args, fileHandles, event.sender.id)),
      );
    }

    // The updater (updater.ts): checks at launch (below, once the window is
    // shown) and every 24h; installs only on the user's click.
    const updater = createUpdater({
      current: app.getVersion(),
      packaged: app.isPackaged,
      platform,
      arch: process.arch,
      pid: process.pid,
      execPath: process.execPath,
      ...(appImage === undefined ? {} : { appImage }),
      ...devOverrides(process.env, app.isPackaged),
      userData: app.getPath("userData"),
      env: process.env,
      fetch: (input, init) => fetch(input, init),
      now: () => Date.now(),
      setTimer: (fn, ms) => setTimeout(fn, ms),
      clearTimer: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
      fs: nodeUpdaterFs,
      exec: nodeExec,
      spawnDetached(cmd, args, options) {
        const child = spawn(cmd, args, {
          cwd: options.cwd,
          env: options.env,
          detached: true,
          stdio: "ignore",
        });
        child.on("error", (error) =>
          console.error(`updater: swap script failed to start: ${errorMessage(error)}`),
        );
        child.unref();
      },
      openPath: (path) => electronShell.openPath(path),
      quit: () => app.quit(),
      runningCounts: () =>
        countRunning({
          terminalTabs: () =>
            client.workspace
              .state()
              .tabs.filter((tab) => tab.kind === "terminal")
              .map((tab) => tab.id),
          panes: (tabId) => client.invoke("terminal:panes", [tabId]),
          sessions: () => client.invoke("sessions:list", []),
        }),
      push: (state) => local("update:state", state),
    });
    app.on("will-quit", () => updater.stop());
    replayStateOnLoad(window.webContents, updater, (state) => local("update:state", state));

    // My GitHub photo for the top bar (collab-avatar.ts): the renderer's CSP stays data:-only.
    // A corporate PAC proxy can answer a block page for GitHub's avatar host; the retry goes
    // through a session with no proxy at all (collab-avatar.ts allowlists the host).
    const directSession = session.fromPartition("avatars-direct");
    const directReady = directSession.setProxy({ mode: "direct" });
    // Nothing but the avatar host may be reached on the no-proxy session, whatever redirects.
    directSession.webRequest.onBeforeRequest((details, callback) => {
      let host = "";
      try {
        host = new URL(details.url).hostname;
      } catch {
        // Not a URL: cancelled below.
      }
      callback({ cancel: !AVATAR_HOSTS.includes(host) });
    });
    const avatars = createAvatarCache({
      fetch: (url, init) => session.defaultSession.fetch(url, init),
      directFetch: async (url, init) => {
        await directReady;
        return directSession.fetch(url, init);
      },
      log: (line) => console.error(line),
      files: {
        read: (path) => readFile(path, "utf8"),
        write: (path, data) => writeFile(path, data, { mode: 0o600 }),
        mkdir: async (path) => {
          await mkdir(path, { recursive: true });
        },
      },
      dir: join(app.getPath("userData"), "collab-avatars"),
      testOrigin: avatarTestOrigin(process.env, app.isPackaged),
    });
    registerDesktopOnly({
      handle: (channel, listener) => ipcMain.handle(channel, listener),
      window,
      screen,
      dialog,
      buildMenu: (template) => Menu.buildFromTemplate(template),
      views,
      machines,
      popouts,
      mainContentsId: () => mainContentsId,
      focusMain: () => focusAppWindow(),
      platform: process.platform,
      screenshots: createElectronScreenshots(window, PRIMARY_LANGUAGE, process.platform),
      screenshotDone: (outcome) => local("screenshot:result", outcome),
      chooseDock: (dock) => local("workspace:devtoolsDockChosen", dock),
      // Bug 2: the tab menu's Reload is workspace:reload's own view call,
      // and Close runs the dispatch table's workspace:close (terminal
      // close, follower unfollow, desktopSizedPanes cleanup) — called
      // directly rather than duplicated here.
      reloadTab: (tabId) => views.reload(tabId),
      closeTab: (tabId) => {
        client
          .invoke("workspace:close", [tabId])
          .catch((error: unknown) =>
            console.error(`tab menu: close failed: ${errorMessage(error)}`),
          );
      },
      startTabRename: (tabId) => local("workspace:tabRename", tabId),
      chooseNewTab: (choice) => local("workspace:newTabChosen", choice),
      // Task 8: the tab menu's own Plans item — the renderer owns every
      // tab's plan panel, so main only names which tab to toggle.
      startTabPlans: (tabId) => local("workspace:tabPlans", tabId),
      // Task 8 fix round 1: only a terminal tab has a plan panel at all.
      isTerminalTab: (tabId) =>
        client.workspace.state().tabs.some((tab) => tab.id === tabId && tab.kind === "terminal"),
      debugCopy: {
        // An ordinary page or a chat tab: something a person signs in to.
        canOpen: (tabId) =>
          client.workspace
            .state()
            .tabs.some(
              (tab) =>
                tab.id === tabId &&
                (tab.kind === "web" || tab.kind === "chat") &&
                tab.debug !== true &&
                tab.url !== "",
            ),
        open: (tabId) => {
          const tab = client.workspace.state().tabs.find((candidate) => candidate.id === tabId);
          if (tab === undefined) return;
          client
            .invoke("workspace:open", [tab.project, tab.url, "debug"])
            .catch((error: unknown) =>
              console.error(`tab menu: debug copy failed: ${errorMessage(error)}`),
            );
        },
      },
      shell: electronShell,
      updater,
      language: PRIMARY_LANGUAGE,
      fileHandles,
      background: {
        status: () => mode.status(),
        setEnabled: (enabled) => settle(() => mode.setEnabled(enabled)),
        restart: () => settle(() => mode.restart()),
        stopNow: () => settle(() => mode.stopNow()),
      },
      callMedia,
      clipMedia,
      captions: createCaptionsHost({
        userData: app.getPath("userData"),
        push: (p) => local("call:captionModel", p),
        log: (token) => console.error(token),
      }),
      alerts,
      trackerApproval,
      myAvatar: async () => {
        const status = (await client.invoke("collab:status", [])) as {
          state?: unknown;
          avatarUrl?: unknown;
        };
        return status.state === "signed-in" && typeof status.avatarUrl === "string"
          ? avatars.get(status.avatarUrl)
          : undefined;
      },
      // Only the signed-in login and active contacts (collab-avatar.ts photoAllowed), checked
      // here against the core's own lists, never against what the window passed.
      scanProjects: () =>
        scanProjects({
          home: homedir(),
          readDir: async (path) => {
            try {
              const entries = await readdir(path, { withFileTypes: true });
              return entries.map((entry) => ({
                name: entry.name,
                isDirectory: entry.isDirectory(),
                isSymlink: entry.isSymbolicLink(),
              }));
            } catch {
              return undefined;
            }
          },
          // A symlinked checkout counts as a folder; stat resolves it.
          linkIsDirectory: async (path) =>
            stat(path).then(
              (s) => s.isDirectory(),
              () => false,
            ),
          readText: async (path) => {
            try {
              const text = await readFile(path, "utf8");
              return text.length > 4096 ? undefined : text;
            } catch {
              return undefined;
            }
          },
          mtimeMs: async (path) => {
            try {
              return (await stat(path)).mtimeMs;
            } catch {
              return undefined;
            }
          },
        }),
      avatarFor: async (login, force) => {
        const status = (await client.invoke("collab:status", [])) as {
          state?: unknown;
          login?: unknown;
        };
        if (status.state !== "signed-in") return undefined;
        const self = typeof status.login === "string" ? status.login : undefined;
        const contacts = (await client.invoke("collab:contacts", [])) as {
          login: string;
          state: string;
        }[];
        if (!photoAllowed(login, self, Array.isArray(contacts) ? contacts : [])) return undefined;
        const url = avatarUrlForLogin(login);
        return url === undefined ? undefined : avatars.get(url, force);
      },
    });
    views.onDevToolsClosed((tabId) => local("workspace:devtoolsClosed", tabId));

    // The bridge's lifecycle, started where it always was: after every
    // request handler is registered. See CoreClient.startRemote.
    client.startRemote();

    // Alt+Space, or on Windows a fallback pair when another app holds it —
    // see hotkeys.ts. Which pair is live is reported to the renderer below,
    // so every hint it draws names a key that actually works.
    const hotkeys = registerVoiceHotkeys(
      {
        register: (accelerator, handler) => globalShortcut.register(accelerator, handler),
        unregister: (accelerator) => globalShortcut.unregister(accelerator),
        onStart: () => client.voice.start(),
        onStop: () => client.voice.stop(),
      },
      process.platform,
    );

    // The recorder and any live sessions are released by releaseChildren,
    // which is already wired to "will-quit" above — and, unlike this
    // listener, to the signals that never reach "will-quit" at all. Only
    // the shortcuts are left here; nothing owns a process. A hard kill or
    // crash still reaches none of this, which is why
    // createSqliteSessionStore's startup reconciliation (session-store.ts)
    // remains the backstop for session rows.
    app.on("will-quit", () => {
      globalShortcut.unregisterAll();
    });

    // The renderer's own errors, surfaced in the terminal that launched the
    // app. Without this a renderer that dies at module load — a bad import
    // path, a CSP refusal, a missing element — takes the whole UI down in
    // total silence, which is exactly how it went unnoticed three times
    // during phase 1. Errors and warnings only: routine logs are the
    // renderer's business.
    window.webContents.on("console-message", (event) => {
      if (event.level !== "error" && event.level !== "warning") return;
      console.error(
        `[renderer:${event.level}] ${event.message} (${event.sourceId}:${event.lineNumber})`,
      );
    });

    // A page that fails to load at all never reaches the console at all.
    window.webContents.on("did-fail-load", (_event, code, description, url) => {
      console.error(`[renderer] failed to load ${url}: ${description} (${code})`);
    });

    await window.loadFile(fileURLToPath(new URL("../../renderer/index.html", import.meta.url)));

    // Maximized, then shown: the full working area without entering the
    // separate macOS fullscreen Space (see the BrowserWindow options above).
    window.maximize();
    window.show();
    splash.finish();
    updater
      .start()
      .catch((error: unknown) => console.error(`updater: start failed: ${errorMessage(error)}`));

    // globalShortcut.register() does not throw on collision — a combo
    // already claimed by another app (window managers, Alfred, Raycast and
    // input-source switchers commonly claim Alt-combos) makes it return
    // false silently. Left unchecked, the headline feature is inert and
    // the UI still advertises a hotkey that will never fire.
    if (hotkeys.fellBack && hotkeys.active !== undefined) {
      // Taken, and answered rather than merely reported: the keys that do
      // work are named, and the renderer is told so its hints agree.
      client.broadcast("turn:new", {
        role: "assistant",
        text: MESSAGES.hotkeyFallback(
          PRIMARY_HOTKEYS.start,
          hotkeys.active.start,
          PRIMARY_LANGUAGE,
        ),
        language: PRIMARY_LANGUAGE,
        at: Date.now(),
      });
    } else {
      for (const combo of hotkeys.refused) {
        // Two causes, two pieces of advice. A collision means another app
        // holds the combo and the user can close it or pick another. Wayland
        // means no application can hold one at all, and saying "another app
        // is probably using it" would send them looking for something that
        // does not exist.
        client.broadcast("turn:new", {
          role: "assistant",
          text: isWayland(process.env)
            ? MESSAGES.hotkeyUnavailableWayland(combo, PRIMARY_LANGUAGE)
            : MESSAGES.hotkeyCollision(combo, PRIMARY_LANGUAGE),
          language: PRIMARY_LANGUAGE,
          at: Date.now(),
        });
      }
    }
    // The default pair is what every renderer assumes; anything else — the
    // Windows fallback, or nothing registered at all (null) — is said out loud.
    if (hotkeys.active !== PRIMARY_HOTKEYS) {
      client.broadcast("voice:hotkeys", hotkeys.active ?? null);
    }

    await client.announceStartup();
  } catch (error) {
    splash.hide();
    dialog.showErrorBox("Jarvis failed to start", errorMessage(error));
    app.quit();
  }
});

app.on("window-all-closed", () => app.quit());
