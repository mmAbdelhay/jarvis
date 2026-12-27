// phoneBrowser:* — one headless Chromium in the phone's own Linux, seen and driven from the
// phone app, with a saved profile per project.
//
// It is reached only over --remote-debugging-pipe: a debugging port on 127.0.0.1 would let any
// other Android app drive a signed-in browser. Nothing here logs or throws: addresses, page text
// and typed text must not reach a log line through an error message.
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, sep } from "node:path";
import {
  PHONE_BROWSER_KEYS,
  PHONE_BROWSER_MAX_KEY_REPEAT,
  PHONE_BROWSER_MAX_TABS,
  PHONE_BROWSER_MAX_TEXT,
  PHONE_BROWSER_MAX_UPLOADS,
  PHONE_BROWSER_MAX_URL,
  type PhoneBrowserFile,
  type PhoneBrowserFrame,
  type PhoneBrowserKey,
  type PhoneBrowserRefusal,
  type PhoneBrowserResult,
  type PhoneBrowserState,
  type PhoneBrowserUpdate,
  type PhoneBrowserViewport,
} from "@jarvis/wire";

/** The pipe of one Chromium. Messages are whole CDP JSON strings. */
export type CdpTransport = {
  send(message: string): void;
  onMessage(listener: (message: string) => void): void;
  /** Called once, when the process is gone. */
  onExit(listener: () => void): void;
  /** Ends the process and everything it started. */
  kill(): void;
};

export type PhoneBrowserDeps = {
  projects(): Record<string, string>;
  /** Where profiles live: under /root, which outlives an image update. */
  root: string;
  /** The browser pack's Chromium; absent means the pack is not installed. */
  chromium: string;
  installed(): boolean;
  launch(args: string[]): CdpTransport;
  now?: () => number;
  /** How long frame() waits for something newer. */
  frameWaitMs?: number;
};

/** What a jarvis-browser script gets while it holds the profiles. */
export type BrowserLease = {
  project: string;
  profile: string;
  /** For Playwright's launchPersistentContext. */
  options: { executablePath: string; headless: true; args: string[]; downloadsPath: string };
  release(): void;
};

// A sign-in often rests on session cookies, which Chromium keeps over a restart only when it
// restores the last session. The rest holds the process count down: Android ends an app's
// processes past about 32.
export const PROFILE_FLAGS = ["--restore-last-session", "--password-store=basic"] as const;
export const PROCESS_FLAGS = [
  // Root inside proot, where Chromium's sandbox cannot start.
  "--no-sandbox",
  "--no-zygote",
  "--renderer-process-limit=1",
  "--in-process-gpu",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--disable-crash-reporter",
  "--disable-breakpad",
  "--disable-site-isolation-trials",
  // The omnibox popups are pages of their own, each with a renderer nobody sees here.
  "--disable-features=Translate,IsolateOrigins,site-per-process,OmniboxPopupAim,WebUIOmniboxPopup,WebUIOmniboxAimPopup",
  "--enable-features=NetworkServiceInProcess2",
] as const;

const IDLE_STOP_MS = 600_000;
const CAST_IDLE_MS = 10_000;
const FRAME_WAIT_MS = 8_000;
const TICK_MS = 5_000;
/** A frame nobody took is acknowledged anyway, so the newest one stays close to the page. */
const HELD_ACK_MS = 500;
const MIN_ACK_MS = 80;
/** Base64 characters; the bridge's text frame is 1 MiB. */
const MAX_FRAME_CHARS = 900_000;
const START_MS = 90_000;
const CALL_MS = 20_000;
/** An input's answer waits behind a dialog it opened, so it is not waited for long. */
const INPUT_MS = 2_000;
const CLOSE_MS = 8_000;
const MAX_LISTED = 500;
const DEVICE_SCALE = 2;
const TITLE_MS = 1_000;

const KEY_CODES: Record<PhoneBrowserKey, number> = {
  Enter: 13,
  Backspace: 8,
  Delete: 46,
  Tab: 9,
  Escape: 27,
  ArrowUp: 38,
  ArrowDown: 40,
  ArrowLeft: 37,
  ArrowRight: 39,
  Home: 36,
  End: 35,
  PageUp: 33,
  PageDown: 34,
};

/** What an address bar entry means: http, https or about:blank, nothing else. */
export function browserUrl(input: string): string | undefined {
  const text = input.trim();
  if (text === "about:blank") return text;
  let candidate = text;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
    // "localhost:8000" reads as a scheme, so a colon is a port only before digits.
    if (/^[a-z][a-z0-9+.-]*:(?!\d+([/?#]|$))/i.test(text)) return undefined;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])([:/?#]|$)/i.test(text);
    candidate = `${local ? "http" : "https"}://${text}`;
  }
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** A download's name as the page chose it, made safe to write. */
export function fileName(suggested: string): string {
  const safe = basename(suggested.replace(/\\/g, "/"))
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/^\.+/, "")
    .slice(-120);
  return safe === "" ? "download" : safe;
}

export const profileKey = (project: string): string =>
  createHash("sha256").update(project).digest("hex").slice(0, 24);

const allowedPage = (url: string) =>
  url === "" || url === "about:blank" || /^(https?|chrome-error):/i.test(url);

type Params = Record<string, unknown>;
type Cdp = ReturnType<typeof createCdp>;

function createCdp(
  transport: CdpTransport,
  onEvent: (method: string, p: Params, s?: string) => void,
) {
  let next = 0;
  const waiting = new Map<number, (answer: Params | undefined) => void>();
  transport.onMessage((text) => {
    let message: {
      id?: number;
      method?: string;
      params?: Params;
      result?: Params;
      sessionId?: string;
    };
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    if (message.id !== undefined) waiting.get(message.id)?.(message.result);
    else if (message.method !== undefined) {
      onEvent(message.method, message.params ?? {}, message.sessionId);
    }
  });
  return {
    /** Undefined when Chromium refused, did not answer in time or is gone. */
    call(method: string, params: Params = {}, sessionId?: string, limitMs = CALL_MS) {
      const id = ++next;
      return new Promise<Params | undefined>((resolve) => {
        const timer = setTimeout(() => done(undefined), limitMs);
        timer.unref?.();
        const done = (answer: Params | undefined) => {
          clearTimeout(timer);
          waiting.delete(id);
          resolve(answer);
        };
        waiting.set(id, done);
        try {
          transport.send(
            JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }),
          );
        } catch {
          done(undefined);
        }
      });
    },
    close() {
      for (const done of [...waiting.values()]) done(undefined);
    },
  };
}

type Page = {
  targetId: string;
  sessionId: string;
  title: string;
  url: string;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  dialog: PhoneBrowserState["dialog"];
  chooser: { multiple: boolean; backendNodeId: number } | null;
  failure: string;
};

type Running = {
  project: string;
  transport: CdpTransport;
  cdp: Cdp;
  exited: Promise<void>;
  downloads: string | undefined;
  userAgent: string | undefined;
  viewport: PhoneBrowserViewport;
  pages: Map<string, Page>;
  active: string | null;
  kept: boolean;
  notice: PhoneBrowserState["notice"];
  names: Map<string, string>;
  titleAt: number;
  /** The session being screencast. */
  cast: string | null;
  quality: number;
  frame: (PhoneBrowserFrame & { revision: number }) | null;
  ack: { sessionId: string; id: number; at: number; timer: ReturnType<typeof setTimeout> } | null;
};

class Refused {
  constructor(readonly reason: PhoneBrowserRefusal) {}
}
const refuse = (reason: PhoneBrowserRefusal): never => {
  throw new Refused(reason);
};

/** Every answer is data, and a failure says no more than that it failed. */
async function answer<T extends object>(work: () => Promise<T>): Promise<PhoneBrowserResult<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (error) {
    return { ok: false, reason: error instanceof Refused ? error.reason : "failed" };
  }
}

function num(value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max) {
    refuse("invalid");
  }
  return value as number;
}

function viewportOf(value: unknown): PhoneBrowserViewport {
  if (typeof value !== "object" || value === null) refuse("invalid");
  const { width, height, scale } = value as Params;
  return {
    width: Math.round(num(width, 200, 2400)),
    height: Math.round(num(height, 200, 3200)),
    scale: num(scale, 0.5, 4),
  };
}

const within = (root: string, path: string) => path === root || path.startsWith(root + sep);

export type PhoneBrowser = ReturnType<typeof createPhoneBrowser>;

export function createPhoneBrowser(deps: PhoneBrowserDeps) {
  const now = deps.now ?? Date.now;
  let running: Running | undefined;
  let leased = false;
  let disposed = false;
  let revision = 1;
  let lastSeen = now();
  let lastFrameCall = 0;
  let notices = 0;
  const waiters = new Set<() => void>();
  // Start, stop, clear and lease change what runs, so they take turns.
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = turn.then(work, work);
    turn = result.catch(() => undefined);
    return result;
  };

  function changed(): void {
    revision++;
    for (const wake of [...waiters]) wake();
  }

  function project(value: unknown): { name: string; path: string } {
    const projects = deps.projects();
    if (typeof value !== "string" || !Object.hasOwn(projects, value)) refuse("no-project");
    return { name: value as string, path: projects[value as string] as string };
  }

  const profileOf = (name: string) => join(deps.root, "profiles", profileKey(name));

  async function prepareProfile(name: string): Promise<string> {
    const profile = profileOf(name);
    for (const folder of [deps.root, join(deps.root, "profiles"), profile]) {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await chmod(folder, 0o700);
    }
    // Left by a browser that was killed. Only one process at a time is ever given a profile,
    // and after a phone restart the pid inside can belong to anything.
    for (const lock of ["SingletonLock", "SingletonCookie", "SingletonSocket"]) {
      await rm(join(profile, lock), { force: true });
    }
    return profile;
  }

  /** `<project>/downloads`, ignored by git when it is made here; undefined if it leads elsewhere. */
  async function downloadsOf(path: string): Promise<string | undefined> {
    try {
      const root = await realpath(path);
      const folder = join(root, "downloads");
      const made = await mkdir(folder).then(
        () => true,
        () => false,
      );
      if (made) await writeFile(join(folder, ".gitignore"), "*\n");
      const real = await realpath(folder);
      // A repository can hold `downloads` as a link, to its own .git for one.
      return real === folder && (await stat(real)).isDirectory() ? real : undefined;
    } catch {
      return undefined;
    }
  }

  const activePage = (): Page | undefined =>
    running?.active ? running.pages.get(running.active) : undefined;

  function state(): PhoneBrowserState {
    const page = activePage();
    return {
      running: running !== undefined,
      project: running?.project ?? null,
      tabs: running
        ? [...running.pages.values()].map((p) => ({ id: p.targetId, title: p.title, url: p.url }))
        : [],
      activeTab: running?.active ?? null,
      url: page?.url ?? "",
      loading: page?.loading ?? false,
      canBack: page?.canBack ?? false,
      canForward: page?.canForward ?? false,
      kept: running?.kept ?? false,
      dialog: page?.dialog ?? null,
      chooser: page?.chooser ? { multiple: page.chooser.multiple } : null,
      notice: running?.notice ?? null,
    };
  }

  function notify(
    run: Running,
    kind: NonNullable<PhoneBrowserState["notice"]>["kind"],
    detail: string,
  ) {
    run.notice = { id: ++notices, kind, detail };
    changed();
  }

  // --- screencast: at most one frame is held, and none queues behind it ---

  function acknowledge(run: Running): void {
    const ack = run.ack;
    if (ack === null) return;
    run.ack = null;
    clearTimeout(ack.timer);
    void run.cdp.call("Page.screencastFrameAck", { sessionId: ack.id }, ack.sessionId, INPUT_MS);
  }

  function stopCast(run: Running): void {
    if (run.cast === null) return;
    acknowledge(run);
    void run.cdp.call("Page.stopScreencast", {}, run.cast, INPUT_MS);
    run.cast = null;
  }

  function startCast(run: Running): void {
    const page = activePage();
    if (page === undefined || run.cast === page.sessionId) return;
    stopCast(run);
    run.cast = page.sessionId;
    const { width, height, scale } = run.viewport;
    const zoom = Math.min(scale, DEVICE_SCALE, 1600 / width);
    void run.cdp.call(
      "Page.startScreencast",
      {
        format: "jpeg",
        quality: run.quality,
        maxWidth: Math.round(width * zoom),
        maxHeight: Math.round(height * zoom),
      },
      page.sessionId,
    );
  }

  /** Makes the next cast start over, which always sends a picture. */
  function recast(run: Running): void {
    const wasCasting = run.cast !== null;
    stopCast(run);
    run.frame = null;
    if (wasCasting) startCast(run);
  }

  function onFrame(run: Running, params: Params, sessionId: string): void {
    acknowledge(run);
    const id = params["sessionId"] as number;
    if (sessionId !== run.cast || typeof params["data"] !== "string") {
      void run.cdp.call("Page.screencastFrameAck", { sessionId: id }, sessionId, INPUT_MS);
      return;
    }
    const timer = setTimeout(() => acknowledge(run), HELD_ACK_MS);
    timer.unref?.();
    run.ack = { sessionId, id, at: now(), timer };
    if (params["data"].length > MAX_FRAME_CHARS) {
      if (run.quality > 20) {
        run.quality -= 15;
        recast(run);
      }
      return;
    }
    const meta = (params["metadata"] ?? {}) as Params;
    changed();
    run.frame = {
      revision,
      data: params["data"],
      width: Number(meta["deviceWidth"]) || run.viewport.width,
      height: Number(meta["deviceHeight"]) || run.viewport.height,
    };
  }

  // --- pages ---

  async function applyViewport(run: Running, page: Page): Promise<void> {
    const { width, height, scale } = run.viewport;
    await run.cdp.call(
      "Emulation.setDeviceMetricsOverride",
      { width, height, deviceScaleFactor: scale, mobile: true },
      page.sessionId,
    );
  }

  async function refreshHistory(run: Running, page: Page): Promise<void> {
    const history = await run.cdp.call("Page.getNavigationHistory", {}, page.sessionId, INPUT_MS);
    const entries = history?.["entries"] as { url: string; title: string }[] | undefined;
    if (!Array.isArray(entries)) return;
    const index = history?.["currentIndex"] as number;
    const entry = entries[index];
    const web = entry?.url && allowedPage(entry.url) && !entry.url.startsWith("chrome-error:");
    const next = {
      canBack: index > 0,
      canForward: index < entries.length - 1,
      url: web ? entry.url : page.url,
      title: web ? entry.title : page.title,
    };
    if (Object.entries(next).every(([key, value]) => page[key as keyof typeof next] === value)) {
      return;
    }
    Object.assign(page, next);
    changed();
  }

  async function activate(run: Running, page: Page): Promise<void> {
    if (run.active !== page.targetId) {
      stopCast(run);
      run.frame = null;
      run.active = page.targetId;
    }
    await run.cdp.call("Target.activateTarget", { targetId: page.targetId });
    if (now() - lastFrameCall < CAST_IDLE_MS) startCast(run);
    changed();
  }

  function attached(run: Running, params: Params): void {
    const info = (params["targetInfo"] ?? {}) as Params;
    if (info["type"] !== "page") {
      const session = String(params["sessionId"]);
      void run.cdp.call("Runtime.runIfWaitingForDebugger", {}, session, INPUT_MS);
      return;
    }
    const page: Page = {
      targetId: String(info["targetId"]),
      sessionId: String(params["sessionId"]),
      title: String(info["title"] ?? ""),
      url: String(info["url"] ?? ""),
      loading: false,
      canBack: false,
      canForward: false,
      dialog: null,
      chooser: null,
      failure: "",
    };
    run.pages.set(page.targetId, page);
    const session = page.sessionId;
    void run.cdp.call("Page.enable", {}, session);
    void run.cdp.call("Network.enable", {}, session);
    void run.cdp.call("Page.setInterceptFileChooserDialog", { enabled: true }, session);
    if (run.userAgent !== undefined) {
      void run.cdp.call("Network.setUserAgentOverride", { userAgent: run.userAgent }, session);
    }
    void applyViewport(run, page);
    void run.cdp.call("Runtime.runIfWaitingForDebugger", {}, session);
    if (run.pages.size > PHONE_BROWSER_MAX_TABS) {
      void run.cdp.call("Target.closeTarget", { targetId: page.targetId });
      return;
    }
    // A popup is what the person has to see next.
    void activate(run, page).then(() => refreshHistory(run, page));
  }

  function detached(run: Running, sessionId: unknown): void {
    const page = [...run.pages.values()].find((p) => p.sessionId === sessionId);
    if (page === undefined) return;
    run.pages.delete(page.targetId);
    if (run.cast === page.sessionId) run.cast = null;
    if (run.active !== page.targetId) {
      changed();
      return;
    }
    run.active = null;
    run.frame = null;
    const last = [...run.pages.values()].at(-1);
    if (last) void activate(run, last);
    else void run.cdp.call("Target.createTarget", { url: "about:blank" });
  }

  function onEvent(run: Running, method: string, params: Params, sessionId?: string): void {
    if (method === "Target.attachedToTarget") {
      attached(run, params);
      return;
    }
    if (method === "Target.detachedFromTarget") {
      detached(run, params["sessionId"]);
      return;
    }
    if (method === "Target.targetInfoChanged") {
      const info = params["targetInfo"] as Params;
      const page = run.pages.get(String(info["targetId"]));
      if (page === undefined) return;
      page.title = String(info["title"] ?? "");
      changed();
      return;
    }
    if (method === "Browser.downloadWillBegin") {
      run.names.set(String(params["guid"]), fileName(String(params["suggestedFilename"] ?? "")));
      return;
    }
    if (method === "Browser.downloadProgress") {
      void downloaded(run, params);
      return;
    }
    const page = [...run.pages.values()].find((p) => p.sessionId === sessionId);
    if (page === undefined) return;
    switch (method) {
      case "Page.screencastFrame":
        onFrame(run, params, page.sessionId);
        return;
      case "Page.frameStartedLoading":
      case "Page.frameStoppedLoading":
        // A page's main frame has its target's id; an iframe's loading is not the tab's.
        if (params["frameId"] !== page.targetId) return;
        page.loading = method === "Page.frameStartedLoading";
        if (!page.loading) void refreshHistory(run, page);
        changed();
        return;
      case "Page.navigatedWithinDocument":
        if (params["frameId"] !== page.targetId) return;
        page.url = String(params["url"] ?? "");
        void refreshHistory(run, page);
        changed();
        return;
      case "Page.frameNavigated": {
        const frame = params["frame"] as Params;
        if (frame["parentId"] !== undefined) return;
        const url = String(frame["url"] ?? "");
        const unreachable = String(frame["unreachableUrl"] ?? "");
        page.chooser = null;
        if (unreachable !== "") {
          page.url = unreachable;
          // Nothing is ever told to ignore a certificate: the page stays unloaded.
          const certificate = /ERR_(CERT|SSL)_/.test(page.failure);
          notify(run, certificate ? "certificate" : "load-failed", page.failure);
        } else if (!allowedPage(url)) {
          notify(run, "blocked", "");
          void run.cdp.call("Page.navigate", { url: "about:blank" }, page.sessionId);
        } else {
          page.url = url + String(frame["urlFragment"] ?? "");
        }
        void refreshHistory(run, page);
        changed();
        return;
      }
      case "Network.loadingFailed":
        // The error code alone, which names no address.
        if (params["type"] === "Document") {
          page.failure = /^net::[A-Z0-9_]+/.exec(String(params["errorText"] ?? ""))?.[0] ?? "";
        }
        return;
      case "Page.javascriptDialogOpening": {
        const type = params["type"];
        page.dialog = {
          type: type === "confirm" || type === "prompt" || type === "beforeunload" ? type : "alert",
          message: String(params["message"] ?? "").slice(0, 2000),
          defaultPrompt: String(params["defaultPrompt"] ?? "").slice(0, 2000),
        };
        changed();
        return;
      }
      case "Page.javascriptDialogClosed":
        page.dialog = null;
        changed();
        return;
      case "Page.fileChooserOpened":
        page.chooser = {
          multiple: params["mode"] === "selectMultiple",
          backendNodeId: Number(params["backendNodeId"]),
        };
        changed();
        return;
    }
  }

  async function downloaded(run: Running, params: Params): Promise<void> {
    const guid = String(params["guid"]);
    const name = run.names.get(guid);
    if (name === undefined || params["state"] === "inProgress") return;
    run.names.delete(guid);
    if (params["state"] !== "completed" || run.downloads === undefined) {
      return notify(run, "download-failed", name);
    }
    try {
      const extension = extname(name);
      const stem = name.slice(0, name.length - extension.length);
      let target = name;
      for (let i = 2; await stat(join(run.downloads, target)).catch(() => undefined); i++) {
        target = `${stem} (${i})${extension}`;
      }
      await rename(join(run.downloads, guid), join(run.downloads, target));
      notify(run, "downloaded", target);
    } catch {
      notify(run, "download-failed", name);
    }
  }

  // --- the process ---

  async function start(name: string, path: string, viewport: PhoneBrowserViewport): Promise<void> {
    if (!deps.installed()) refuse("no-pack");
    const profile = await prepareProfile(name);
    const downloads = await downloadsOf(path);
    const transport = deps.launch([
      "--headless=new",
      "--remote-debugging-pipe",
      // The screencast draws at the browser's own scale, not at the emulated one: without
      // this the picture is one pixel to a CSS pixel and blurred on a phone's screen.
      `--force-device-scale-factor=${DEVICE_SCALE}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-background-networking",
      "--disable-component-update",
      "--disable-sync",
      "--disable-extensions",
      // Its own first tab is a new-tab page that calls out to a search engine.
      "--no-startup-window",
      ...PROFILE_FLAGS,
      ...PROCESS_FLAGS,
    ]);
    let gone = () => {};
    const exited = new Promise<void>((resolve) => {
      gone = resolve;
    });
    const run: Running = {
      project: name,
      transport,
      cdp: createCdp(transport, (method, params, session) => onEvent(run, method, params, session)),
      exited,
      downloads,
      userAgent: undefined,
      viewport,
      pages: new Map(),
      active: null,
      kept: false,
      notice: null,
      names: new Map(),
      titleAt: 0,
      cast: null,
      quality: 55,
      frame: null,
      ack: null,
    };
    transport.onExit(() => {
      run.cdp.close();
      if (run.ack) clearTimeout(run.ack.timer);
      gone();
      if (running !== run) return;
      running = undefined;
      changed();
    });
    const version = await run.cdp.call("Browser.getVersion", {}, undefined, START_MS);
    if (version === undefined) {
      transport.kill();
      refuse("failed");
    }
    // Some sign-in pages turn a browser that calls itself headless away.
    const agent = String(version?.["userAgent"] ?? "");
    run.userAgent = agent === "" ? undefined : agent.replace("HeadlessChrome", "Chrome");
    running = run;
    await run.cdp.call(
      "Browser.setDownloadBehavior",
      downloads === undefined
        ? { behavior: "deny" }
        : { behavior: "allowAndName", downloadPath: downloads, eventsEnabled: true },
    );
    await run.cdp.call("Target.setDiscoverTargets", { discover: true });
    await run.cdp.call("Target.setAutoAttach", {
      autoAttach: true,
      // Held until its events are switched on, or a popup's first load goes unseen.
      waitForDebuggerOnStart: true,
      flatten: true,
    });
    if (run.pages.size === 0) await run.cdp.call("Target.createTarget", { url: "about:blank" });
    changed();
  }

  async function stopNow(): Promise<void> {
    const run = running;
    if (run === undefined) return;
    stopCast(run);
    running = undefined;
    changed();
    // Closed, not killed: Chromium writes cookies out on its way, and a kill loses a fresh sign-in.
    void run.cdp.call("Browser.close", {}, undefined, CLOSE_MS);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const forced = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(true), CLOSE_MS);
    });
    if (await Promise.race([run.exited.then(() => false), forced])) run.transport.kill();
    clearTimeout(timer);
  }

  const tick = setInterval(() => {
    const run = running;
    if (run === undefined) return;
    if (waiters.size === 0 && now() - lastFrameCall > CAST_IDLE_MS) stopCast(run);
    if (!run.kept && waiters.size === 0 && now() - lastSeen > IDLE_STOP_MS) void inTurn(stopNow);
  }, TICK_MS);
  tick.unref?.();

  /** The running browser of this project, for a call that acts on it. */
  function current(value: unknown): { run: Running; page: Page } {
    const { name } = project(value);
    lastSeen = now();
    if (leased) refuse("in-use");
    const run = running;
    const page = activePage();
    if (run === undefined || run.project !== name || page === undefined)
      return refuse("not-running");
    return { run, page };
  }

  const done = {} as object;

  async function waitForChange(): Promise<void> {
    await new Promise<void>((resolve) => {
      const wake = () => {
        clearTimeout(timer);
        waiters.delete(wake);
        resolve();
      };
      const timer = setTimeout(wake, deps.frameWaitMs ?? FRAME_WAIT_MS);
      timer.unref?.();
      waiters.add(wake);
    });
  }

  function inside(root: string, relative: unknown): string {
    if (typeof relative !== "string" || relative.length > 1024 || relative.includes("\0")) {
      refuse("invalid");
    }
    return join(root, relative as string);
  }

  async function realInside(projectRoot: string, relative: unknown): Promise<string> {
    const root = await realpath(projectRoot);
    const path = await realpath(inside(root, relative));
    return within(root, path) ? path : refuse("invalid");
  }

  return {
    /** Starts this project's browser, or fits the running one to a new screen size. */
    open: (name: unknown, size: unknown) =>
      answer(async () => {
        const wanted = project(name);
        const viewport = viewportOf(size);
        lastSeen = now();
        await inTurn(async () => {
          if (disposed) refuse("not-running");
          if (leased) refuse("in-use");
          if (running && running.project !== wanted.name) await stopNow();
          if (running === undefined) return start(wanted.name, wanted.path, viewport);
          if (JSON.stringify(running.viewport) === JSON.stringify(viewport)) return;
          running.viewport = viewport;
          for (const page of running.pages.values()) await applyViewport(running, page);
          recast(running);
        });
        return { revision: 0, state: state(), frame: null } satisfies PhoneBrowserUpdate;
      }),

    /** The long poll the app's picture comes from. Taking a frame is what acknowledges it. */
    frame: (name: unknown, after: unknown) =>
      answer<PhoneBrowserUpdate>(async () => {
        const wanted = project(name).name;
        let seen = num(after, 0, Number.MAX_SAFE_INTEGER);
        // From before this jarvisd started.
        if (seen > revision) seen = 0;
        lastSeen = lastFrameCall = now();
        if (leased) refuse("in-use");
        if (running?.project === wanted) {
          startCast(running);
          // A title a script changes is not always announced, so it is read now and then.
          const page = activePage();
          if (page && now() - running.titleAt >= TITLE_MS) {
            running.titleAt = now();
            await refreshHistory(running, page);
          }
          if (revision <= seen) await waitForChange();
        }
        const run = running?.project === wanted ? running : undefined;
        lastSeen = lastFrameCall = now();
        const frame = run?.frame && run.frame.revision > seen ? run.frame : null;
        if (run?.ack && frame) {
          const { ack } = run;
          clearTimeout(ack.timer);
          ack.timer = setTimeout(
            () => acknowledge(run),
            Math.max(0, MIN_ACK_MS - (now() - ack.at)),
          );
        }
        return {
          revision,
          state: run ? state() : { ...state(), running: false, project: null, tabs: [] },
          frame: frame && { data: frame.data, width: frame.width, height: frame.height },
        };
      }),

    navigate: (name: unknown, url: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        if (typeof url !== "string" || url.length > PHONE_BROWSER_MAX_URL) refuse("invalid");
        const target = browserUrl(url as string) ?? refuse("invalid");
        page.failure = "";
        void run.cdp.call("Page.navigate", { url: target }, page.sessionId).then((result) => {
          const error = /^net::ERR_(CERT|SSL)_[A-Z0-9_]+/.exec(String(result?.["errorText"] ?? ""));
          if (error) page.failure = error[0];
        });
        return done;
      }),

    history: (name: unknown, action: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        page.failure = "";
        if (action === "reload") {
          await run.cdp.call("Page.reload", {}, page.sessionId, INPUT_MS);
          return done;
        }
        if (action !== "back" && action !== "forward") refuse("invalid");
        const history = await run.cdp.call("Page.getNavigationHistory", {}, page.sessionId);
        const entries = (history?.["entries"] ?? []) as { id: number; url: string }[];
        const index = Number(history?.["currentIndex"]) + (action === "back" ? -1 : 1);
        const entry = entries[index];
        if (entry && allowedPage(entry.url)) {
          await run.cdp.call("Page.navigateToHistoryEntry", { entryId: entry.id }, page.sessionId);
        }
        return done;
      }),

    tab: (name: unknown, action: unknown, id: unknown) =>
      answer(async () => {
        const { run } = current(name);
        if (action === "new") {
          if (run.pages.size >= PHONE_BROWSER_MAX_TABS) refuse("invalid");
          await run.cdp.call("Target.createTarget", { url: "about:blank" });
          return done;
        }
        const page = run.pages.get(String(id)) ?? refuse("invalid");
        if (action === "select") await activate(run, page);
        else if (action === "close") {
          // The last tab is replaced first: closing it would end the browser.
          if (run.pages.size === 1) {
            await run.cdp.call("Target.createTarget", { url: "about:blank" });
          }
          await run.cdp.call("Target.closeTarget", { targetId: page.targetId });
        } else refuse("invalid");
        return done;
      }),

    /** `x` and `y` are fractions of the picture, so the app needs no page sizes. */
    tap: (name: unknown, x: unknown, y: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        const at = {
          x: num(x, 0, 1) * run.viewport.width,
          y: num(y, 0, 1) * run.viewport.height,
        };
        const mouse = (type: string, extra: Params = {}) =>
          run.cdp.call(
            "Input.dispatchMouseEvent",
            { type, ...at, ...extra },
            page.sessionId,
            INPUT_MS,
          );
        await mouse("mouseMoved");
        await mouse("mousePressed", { button: "left", clickCount: 1 });
        await mouse("mouseReleased", { button: "left", clickCount: 1 });
        return done;
      }),

    scroll: (name: unknown, x: unknown, y: unknown, dx: unknown, dy: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        const { width, height } = run.viewport;
        await run.cdp.call(
          "Input.dispatchMouseEvent",
          {
            type: "mouseWheel",
            x: num(x, 0, 1) * width,
            y: num(y, 0, 1) * height,
            deltaX: num(dx, -10, 10) * width,
            deltaY: num(dy, -10, 10) * height,
          },
          page.sessionId,
          INPUT_MS,
        );
        return done;
      }),

    /** Typing and pasting: inserted as text, so any script and keyboard works. */
    text: (name: unknown, value: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        if (typeof value !== "string" || value === "" || value.length > PHONE_BROWSER_MAX_TEXT) {
          refuse("invalid");
        }
        await run.cdp.call("Input.insertText", { text: value }, page.sessionId, INPUT_MS);
        return done;
      }),

    key: (name: unknown, key: unknown, count: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        const found = PHONE_BROWSER_KEYS.find((k) => k === key) ?? refuse("invalid");
        const times = count === undefined ? 1 : num(count, 1, PHONE_BROWSER_MAX_KEY_REPEAT);
        const event = { key: found, code: found, windowsVirtualKeyCode: KEY_CODES[found] };
        for (let i = 0; i < times; i++) {
          // Enter submits a form only when it carries its character.
          const down =
            found === "Enter"
              ? { type: "keyDown", ...event, text: "\r" }
              : { type: "rawKeyDown", ...event };
          await run.cdp.call("Input.dispatchKeyEvent", down, page.sessionId, INPUT_MS);
          await run.cdp.call(
            "Input.dispatchKeyEvent",
            { type: "keyUp", ...event },
            page.sessionId,
            INPUT_MS,
          );
        }
        return done;
      }),

    dialog: (name: unknown, accept: unknown, promptText: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        if (typeof accept !== "boolean") refuse("invalid");
        if (
          promptText !== undefined &&
          (typeof promptText !== "string" || promptText.length > PHONE_BROWSER_MAX_TEXT)
        ) {
          refuse("invalid");
        }
        const shown = page.dialog;
        await run.cdp.call(
          "Page.handleJavaScriptDialog",
          { accept, ...(promptText === undefined ? {} : { promptText }) },
          page.sessionId,
        );
        // The page may have opened its next one already.
        if (page.dialog === shown) page.dialog = null;
        changed();
        return done;
      }),

    /** One folder of the project, to choose a file for the page. */
    files: (name: unknown, dir: unknown) =>
      answer<{ files: PhoneBrowserFile[] }>(async () => {
        const folder = await realInside(project(name).path, dir);
        const entries = await readdir(folder, { withFileTypes: true });
        const files = entries
          .filter((e) => e.name !== ".git" && (e.isFile() || e.isDirectory()))
          .map((e) => ({ name: e.name, dir: e.isDirectory() }))
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name))
          .slice(0, MAX_LISTED);
        return { files };
      }),

    /** Answers the page's file chooser; no paths dismisses it. */
    upload: (name: unknown, paths: unknown) =>
      answer(async () => {
        const { run, page } = current(name);
        const wanted = project(name);
        const chooser = page.chooser ?? refuse("invalid");
        if (!Array.isArray(paths) || paths.length > PHONE_BROWSER_MAX_UPLOADS) refuse("invalid");
        const list = paths as unknown[];
        if (!chooser.multiple && list.length > 1) refuse("invalid");
        const files: string[] = [];
        for (const path of list) {
          const file = await realInside(wanted.path, path);
          if (!(await stat(file)).isFile()) refuse("invalid");
          files.push(file);
        }
        if (files.length > 0) {
          await run.cdp.call(
            "DOM.setFileInputFiles",
            { files, backendNodeId: chooser.backendNodeId },
            page.sessionId,
          );
        }
        if (page.chooser === chooser) page.chooser = null;
        changed();
        return done;
      }),

    keep: (name: unknown, kept: unknown) =>
      answer(async () => {
        const { run } = current(name);
        if (typeof kept !== "boolean") refuse("invalid");
        run.kept = kept as boolean;
        changed();
        return done;
      }),

    stop: (name: unknown) =>
      answer(async () => {
        const wanted = project(name).name;
        await inTurn(async () => {
          if (running?.project === wanted) await stopNow();
        });
        return done;
      }),

    /** Forgets the project's sign-in: its whole profile. Downloads stay. */
    clear: (name: unknown) =>
      answer(async () => {
        const wanted = project(name).name;
        await inTurn(async () => {
          if (leased) refuse("in-use");
          if (running?.project === wanted) await stopNow();
          await rm(profileOf(wanted), { recursive: true, force: true });
        });
        return done;
      }),

    /**
     * Hands a project's profile to one script: two Chromiums cannot share a profile folder, so
     * this one closes first and stays closed until release(). `project` or `cwd` names it.
     */
    lease: (request: { project?: unknown; cwd?: unknown }) =>
      answer<{ lease: BrowserLease }>(async () => {
        const projects = deps.projects();
        let name = request.project;
        if (name === undefined && typeof request.cwd === "string") {
          const cwd = await realpath(request.cwd);
          const holding: { name: string; path: string }[] = [];
          for (const [key, path] of Object.entries(projects)) {
            const real = await realpath(path).catch(() => undefined);
            if (real !== undefined && within(real, cwd)) holding.push({ name: key, path: real });
          }
          name = holding.sort((a, b) => b.path.length - a.path.length)[0]?.name;
        }
        const wanted = project(name);
        return inTurn(async () => {
          if (disposed) refuse("not-running");
          if (leased) refuse("in-use");
          if (!deps.installed()) refuse("no-pack");
          await stopNow();
          const profile = await prepareProfile(wanted.name);
          const downloadsPath = (await downloadsOf(wanted.path)) ?? join(deps.root, "downloads");
          leased = true;
          changed();
          let held = true;
          return {
            lease: {
              project: wanted.name,
              profile,
              options: {
                executablePath: deps.chromium,
                headless: true,
                args: [...PROFILE_FLAGS, ...PROCESS_FLAGS],
                downloadsPath,
              },
              release() {
                if (!held) return;
                held = false;
                leased = false;
                changed();
              },
            },
          };
        });
      }),

    /** For jarvisd's shutdown: closes Chromium and refuses to start another. */
    async dispose(): Promise<void> {
      disposed = true;
      clearInterval(tick);
      await inTurn(stopNow);
    },

    /** For an exit that cannot wait. */
    kill(): void {
      disposed = true;
      clearInterval(tick);
      running?.transport.kill();
    },
  };
}
