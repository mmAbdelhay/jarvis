import { readFileSync } from "node:fs";
import type { GitProvider, Session, WorkspaceState, WorkspaceTab } from "@jarvis/core";
import type { RemoteStatus } from "@jarvis/remote";
import { describe, expect, it, vi } from "vitest";
import { createMemoriesHandlers } from "./phone-memories.js";
import { createOwnTodosHandlers } from "./phone-todos.js";
import { createWorkHandlers } from "./work-move.js";
import { createAppleDevices } from "./apple-device/service.js";
import { createPhoneSetup } from "./phone-setup-service.js";
import { createPartsHandlers } from "./phone-parts-channels.js";
import { createSecretsHandlers } from "./phone-secrets-channels.js";
import { INVOKE_CHANNELS } from "./channels.js";
import { MAX_CONTROL_FRAME_BYTES } from "./daemon/control/frames.js";
import { ELECTRON_BOUND_CHANNELS } from "./desktop-only.js";
import {
  DEFAULT_REMOTE,
  effectiveWebPort,
  parseConfig,
  type JarvisConfig,
  type RemoteConfig,
} from "./config.js";
import {
  createDispatchTable,
  OFFER_DATA_CHUNK_BASE64,
  DESKTOP_ORIGIN,
  invalidArgument,
  TURNS_LIST_MAX,
  type DispatchDeps,
  type Origin,
} from "./dispatch.js";
import { createDockerFollowers, DESKTOP_OWNER } from "./docker-followers.js";
import { createGitHandlers } from "./ipc.js";
import { createTerminalFitOverrides } from "./terminal-fit-overrides.js";
import { MESSAGES } from "./messages.js";
import { CHANNEL_POLICY, isRemoteAllowed } from "./remote-policy.js";

/** Every dep a vi.fn; a test overrides only what it asserts on. */
const AWAKE_OFF = {
  mode: "off" as const,
  active: false,
  reason: "off" as const,
  simulateInput: false,
  inputState: "idle" as const,
};

export function fakeDeps(overrides: Partial<DispatchDeps> = {}): DispatchDeps {
  return {
    setup: {
      check: vi.fn(async () => ({ ok: true, value: [] })),
      install: vi.fn(async () => ({ ok: true, value: undefined })),
    },
    orchestrator: {
      handle: vi.fn(async () => undefined),
      transcript: vi.fn(() => []),
      confirm: vi.fn(async () => undefined),
    },
    sessionStore: { history: vi.fn(() => []), edit: vi.fn() },
    projectCopy: {
      info: vi.fn(async () => ({ ok: true }) as never),
      offer: vi.fn(async () => ({ ok: true }) as never),
      read: vi.fn(async () => ({ ok: true }) as never),
      close: vi.fn(async () => ({ ok: true }) as never),
      receiveBegin: vi.fn(async () => ({ ok: true }) as never),
      receiveAppend: vi.fn(async () => ({ ok: true }) as never),
      receiveFinish: vi.fn(async () => ({ ok: true }) as never),
      receiveCancel: vi.fn(async () => ({ ok: true }) as never),
      arrived: vi.fn(async () => ({ ok: true }) as never),
      fileDiff: vi.fn(async () => ({ ok: true }) as never),
      take: vi.fn(async () => ({ ok: true }) as never),
      discard: vi.fn(async () => ({ ok: true }) as never),
      confirm: vi.fn(async () => ({ ok: true }) as never),
      remove: vi.fn(async () => ({ ok: true }) as never),
      agents: vi.fn(async () => ({ ok: true }) as never),
      accounts: vi.fn(async () => ({ ok: true }) as never),
      setAccount: vi.fn(async () => ({ ok: true }) as never),
    },
    sessionCopy: {
      list: vi.fn(async () => ({ ok: true }) as never),
      offer: vi.fn(async () => ({ ok: true }) as never),
      read: vi.fn(async () => ({ ok: true }) as never),
      close: vi.fn(async () => ({ ok: true }) as never),
      receiveBegin: vi.fn(async () => ({ ok: true }) as never),
      receiveAppend: vi.fn(async () => ({ ok: true }) as never),
      receiveFinish: vi.fn(async () => ({ ok: true }) as never),
      receiveCancel: vi.fn(async () => ({ ok: true }) as never),
    },
    ipLocate: {
      lookup: vi.fn(async () => ({ latitude: 31.2, longitude: 29.9, name: "Alexandria, Egypt" })),
    },
    sessions: {
      log: vi.fn(() => "backlog"),
      write: vi.fn(),
      resize: vi.fn(),
      // Bug 7: undefined by default — "not a session SessionManager
      // currently owns", the common case a fake exercising history:edit
      // starts from.
      get: vi.fn(() => undefined),
      snapshot: vi.fn(() => ({ text: "backlog", end: 7 })),
      list: vi.fn(() => []),
    },
    refreshSessions: vi.fn(async () => ({ jarvis: 0, external: 0, importedTranscripts: 0 })),
    sessionTranscript: vi.fn(async () => ({ ok: true, value: "" })),
    sessionResume: vi.fn(async () => ({ ok: true, value: undefined })),
    claudeTerminal: {
      names: vi.fn(() => ["claude"]),
      open: vi.fn(() => ({ ok: true, value: "tab-1" })),
    },
    voice: { setTarget: vi.fn() },
    git: {
      changes: vi.fn(async () => ({ ok: true, value: [] })),
      fileDiff: vi.fn(async () => ({ ok: true, value: "" })),
      setStaged: vi.fn(async () => ({ ok: true, value: undefined })),
      commit: vi.fn(async () => ({ ok: true, value: undefined })),
    },
    workspace: {
      state: vi.fn(() => ({ tabs: [], activeTabId: undefined })),
      open: vi.fn(),
      close: vi.fn(),
      activate: vi.fn(),
      rename: vi.fn(),
      move: vi.fn(),
      navigate: vi.fn(),
      openDocker: vi.fn(),
      openRoom: vi.fn(),
      patchTerminal: vi.fn(),
      openApi: vi.fn(),
      openDebug: vi.fn(),
    },
    terminal: {
      open: vi.fn(() => ({ ok: true, value: "" })),
      input: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
      split: vi.fn(),
      closePane: vi.fn(),
      suggest: vi.fn(async () => []),
      history: vi.fn(async () => []),
      listDir: vi.fn(async () => []),
      openFile: vi.fn(async () => ({ ok: true, value: undefined })),
      openFolder: vi.fn(async () => ({ ok: true, value: undefined })),
      settings: vi.fn(() => ({
        blocks: false,
        inputEditor: false,
        notifyAfterSeconds: 0,
        home: "",
        scrollback: 0,
        fontSize: 12,
      })),
      workflows: vi.fn(async () => []),
      terminalAi: vi.fn(async () => ""),
      chips: vi.fn(async () => undefined),
      paneStartDir: vi.fn(() => undefined),
      createEntry: vi.fn(async () => ({ ok: true as const, path: "/p/a.txt" })),
    },
    shells: {
      log: vi.fn(() => "backlog"),
      snapshot: vi.fn(() => ({ text: "backlog", end: 7 })),
      panes: vi.fn(() => []),
      write: vi.fn(),
    },
    followers: {
      follow: vi.fn(() => "following" as const),
      unfollow: vi.fn(() => true),
      ownerOf: vi.fn(() => undefined),
      unfollowOwnedBy: vi.fn(() => 0),
      closeAll: vi.fn(),
    },
    editor: {
      open: vi.fn(async () => ({ ok: true, value: "" })),
      roots: vi.fn(async () => []),
    },
    database: {
      open: vi.fn(async () => ({ ok: true, value: { url: "", login: "", password: "" } })),
    },
    cluster: {
      names: vi.fn(async () => []),
      open: vi.fn(async () => ({ ok: true, value: "" })),
    },
    chat: {
      names: vi.fn(async () => []),
      open: vi.fn(async () => ({ ok: true, value: "" })),
    },
    docker: {
      view: vi.fn(async () => ({
        ok: true,
        value: { rows: [], composeProject: undefined, composeWorkingDir: undefined },
      })),
      start: vi.fn(async () => ({ ok: true, value: undefined })),
      stop: vi.fn(async () => ({ ok: true, value: undefined })),
      restart: vi.fn(async () => ({ ok: true, value: undefined })),
      composeUp: vi.fn(async () => ({ ok: true, value: undefined })),
      composeDown: vi.fn(async () => ({ ok: true, value: undefined })),
      shell: vi.fn(() => ({ ok: true, value: undefined })),
      names: vi.fn(() => ({ ok: true, value: [] })),
      containers: vi.fn(async () => ({ ok: true, value: [] })),
    },
    projects: { app: {} },
    agents: { ids: vi.fn(() => ["claude-acme"]) },
    dockerConfig: { app: [{ name: "Web", container: "web" }] },
    language: "en",
    api: {
      collections: vi.fn(async () => ({ ok: true, value: [] })),
      tree: vi.fn(async () => ({ ok: true, value: { items: [] } })),
      request: vi.fn(async () => ({ ok: true, value: {} })),
      save: vi.fn(async () => ({ ok: true, value: undefined })),
      send: vi.fn(async () => ({ ok: true, value: {} })),
      history: vi.fn(async () => ({ ok: true, value: [] })),
      clearHistory: vi.fn(async () => ({ ok: true, value: undefined })),
      cookies: vi.fn(async () => ({ ok: true, value: [] })),
      clearCookies: vi.fn(async () => ({ ok: true, value: [] })),
      removeCookie: vi.fn(async () => ({ ok: true, value: [] })),
      settings: vi.fn(async () => ({ ok: true, value: {} })),
      saveSettings: vi.fn(async () => ({ ok: true, value: {} })),
      curl: vi.fn(async () => ({ ok: true, value: "" })),
      createRequest: vi.fn(async () => ({ ok: true, value: "" })),
      createFolder: vi.fn(async () => ({ ok: true, value: "" })),
      renameEntry: vi.fn(async () => ({ ok: true, value: "" })),
      deleteEntry: vi.fn(async () => ({ ok: true, value: undefined })),
      createCollection: vi.fn(async () => ({ ok: true, value: "" })),
      saveEnvironment: vi.fn(async () => ({ ok: true, value: "" })),
      importPostman: vi.fn(async () => ({ ok: true, value: "" })),
    },
    voices: {
      list: vi.fn(async () => []),
      preview: vi.fn(),
    },
    bookmarks: {
      list: vi.fn(async () => ({ ok: true, value: [] })),
      add: vi.fn(async () => ({ ok: true, value: [] })),
      remove: vi.fn(async () => ({ ok: true, value: [] })),
      setPinned: vi.fn(async () => ({ ok: true, value: [] })),
      reorder: vi.fn(async () => ({ ok: true, value: [] })),
      rename: vi.fn(async () => ({ ok: true, value: [] })),
    },
    settings: {
      read: vi.fn(async () => ({}) as never),
      save: vi.fn(async () => ({ ok: true }) as never),
      saveFromRemote: vi.fn(async () => ({ ok: true }) as never),
      testAgent: vi.fn(async () => ({}) as never),
      testAgentById: vi.fn(async () => ({ id: "claude-acme", ok: true, detail: "1.0" })),
      restart: vi.fn(() => ({ ok: true as const })),
    },
    providers: { refreshCapacity: vi.fn(async () => undefined) },
    usageHistory: () => ({ capacity: [], sessionsPerDay: [] }),
    voiceControl: { start: vi.fn(), stop: vi.fn() },
    readFile: vi.fn(async () => "{}"),
    uploads: { readJson: vi.fn(async () => ({ ok: true, value: {} })) },
    networkInterfaces: vi.fn(() => ({})),
    remote: {
      status: vi.fn(() => ({
        enabled: false,
        listening: undefined,
        pairing: { kind: "closed" },
        devices: [],
        problem: undefined,
      })),
      openPairing: vi.fn(async () => "opened"),
      cancelPairing: vi.fn(),
      decidePairing: vi.fn(() => true),
      revoke: vi.fn(async () => true),
      ownerStatus: vi.fn(() => ({ hasPassword: false, passkeys: [] })),
      setOwnerPassword: vi.fn(async () => ({ ok: true as const })),
      deletePasskey: vi.fn(async () => true),
      signOutEverywhere: vi.fn(async () => {}),
      registerPush: vi.fn(async () => ({ registered: true as const, laptopEnabled: false })),
      unregisterPush: vi.fn(async () => undefined),
      registerFcm: vi.fn(async () => ({ registered: true as const, laptopEnabled: false })),
      pushFirebaseOffer: vi.fn(() => ({ kind: "none" as const })),
    },
    pushFirebase: {
      info: vi.fn(async () => ({ state: "off" as const })),
      save: vi.fn(async () => ({ ok: true as const, info: { state: "off" as const } })),
      test: vi.fn(async () => ({ ok: true as const, sent: 1 })),
      remove: vi.fn(async () => ({ ok: true as const, info: { state: "off" as const } })),
    },
    sidecars: {
      publish: vi.fn(() => ({ ok: true as const, url: "" })),
    },
    notifier: { commandFinished: vi.fn() },
    tailscaleCert: {
      obtain: vi.fn(async () => ({
        ok: true as const,
        certPath: "/x/.config/jarvis/tls/m.crt",
        keyPath: "/x/.config/jarvis/tls/m.key",
        name: "m.tailnet.ts.net",
      })),
    },
    writeConfig: vi.fn(async () => ({ ok: true as const })),
    tailnet: {
      config: vi.fn(() => DEFAULT_REMOTE),
      ports: vi.fn((remote: RemoteConfig) => [remote.port, effectiveWebPort(remote)]),
      readServeStatus: vi.fn(async () => ({})),
      enableRelay: vi.fn(async () => ({ ok: true as const })),
      disableRelay: vi.fn(async () => ({ ok: true as const })),
      restoreForward: vi.fn(async () => ({ ok: true as const })),
      applied: vi.fn(async () => {}),
      rearm: vi.fn(async () => {}),
      reloadCertificate: vi.fn(async () => {}),
      checkNow: vi.fn(async () => {}),
      log: vi.fn(),
    },
    plans: {
      files: {
        list: vi.fn(async () => ({ session: undefined, planMode: [], repo: [] })),
        read: vi.fn(async () => ({ ok: false as const, reason: "not-found" as const })),
        writeBlock: vi.fn(async () => ({ ok: false as const, reason: "not-found" as const })),
        isAllowed: vi.fn(async () => true),
        watch: vi.fn(() => () => {}),
      },
      comments: {
        list: vi.fn(async () => []),
        add: vi.fn(async () => ({
          id: "c1",
          path: "/plan.md",
          blockId: "b1",
          quote: "",
          body: "note",
          createdAt: 0,
        })),
        update: vi.fn(async () => undefined),
        remove: vi.fn(async () => false),
        markSent: vi.fn(async () => undefined),
        updateBlockIds: vi.fn(async () => 0),
      },
      isDirectory: vi.fn(async () => false),
      projectRoots: vi.fn(() => []),
    },
    openExternal: vi.fn(async () => {}),
    reviews: {
      notePaste: vi.fn(),
      paneStateOf: vi.fn(async () => ({
        hasAgent: true,
        input: "idle-input" as const,
        draft: false,
        quietMs: 3000,
        sinceKeystrokeMs: 20000,
        paused: false,
      })),
      status: vi.fn(async () => ({
        gh: null,
        enabled: true,
        paused: [],
        repos: [],
        repoErrors: {},
        rateLimitedUntil: null,
        lastOkAt: null,
        intervalSeconds: 60,
        truncated: [],
      })),
      list: vi.fn(async () => []),
      thread: vi.fn(async () => undefined),
      prUrl: vi.fn((): string | undefined => undefined),
      reply: vi.fn(async () => ({}) as never),
      link: vi.fn(async () => undefined),
      pause: vi.fn(async () => undefined),
      requeue: vi.fn(async () => false),
      deliverNow: vi.fn(async () => ({ sent: true as const })),
      sendReview: vi.fn(async () => ({ sent: true as const })),
      postSummary: vi.fn(async () => ({ sent: true as const })),
      cancelInstruction: vi.fn(async () => false),
      submitReview: vi.fn(async () => ({ ok: true as const })),
      resolveThread: vi.fn(async () => ({ ok: true as const })),
      sendFindings: vi.fn(async () => ({ ok: true as const })),
      checkout: vi.fn(async () => ({ ok: true as const, paneKey: "tab-1" })),
      pollNow: vi.fn(async () => ({ ran: true as const })),
    },
    todos: {
      snapshot: vi.fn(() => ({
        lists: [],
        points: [],
        today: { overdue: [], today: [], doing: [], blocked: [], stale: [] },
        upcoming: [],
        counts: { openToday: 0, overdue: 0 },
      })),
      detail: vi.fn(() => undefined),
      createList: vi.fn(() => ({}) as never),
      renameList: vi.fn(() => ({}) as never),
      deleteList: vi.fn(),
      quickAdd: vi.fn(() => ({}) as never),
      addPoint: vi.fn(() => ({}) as never),
      updatePoint: vi.fn(() => ({}) as never),
      deletePoint: vi.fn(),
      addComment: vi.fn(() => ({}) as never),
      editComment: vi.fn(() => ({}) as never),
      deleteComment: vi.fn(),
      sync: vi.fn(async () => ({ lastSeq: 0, refused: [] })),
      syncReport: vi.fn(async () => []),
      link: vi.fn(() => ({}) as never),
      unlink: vi.fn(),
      pointsForSession: vi.fn(() => []),
      share: vi.fn(async () => ({ taskId: "t", root: "r" })),
      assign: vi.fn(async () => undefined),
      makeOwner: vi.fn(async () => undefined),
      unshare: vi.fn(async () => undefined),
      fromMessage: vi.fn(() => ({}) as never),
      shareTargets: vi.fn(() => ({ convs: [] })),
    },
    // Every service call rejects (no method on the fake); tracker-ipc.test.ts brings its own.
    tracker: {
      service: {} as DispatchDeps["tracker"]["service"],
      refresh: vi.fn(async () => ({ outcome: "not-running" as const, results: [] })),
      ghStatus: vi.fn(async () => ({ installed: false })),
    },
    accessConfig: () => undefined,
    people: {
      "people:view": vi.fn(),
      "people:setEnabled": vi.fn(),
      "people:reclaim": vi.fn(),
      "people:replaceIdentity": vi.fn(),
      "people:export": vi.fn(),
      "people:apply": vi.fn(),
      "people:state": vi.fn(),
      "people:merge": vi.fn(),
      "people:commit": vi.fn(),
      "people:handback": vi.fn(),
      "people:take": vi.fn(),
      "people:wipe": vi.fn(),
      "people:read": vi.fn(),
      "people:write": vi.fn(),
    } as unknown as DispatchDeps["people"],
    apple: createAppleDevices({
      mac: false,
      version: "0.0.0",
      home: "/nowhere",
      run: async () => ({ code: 1, out: "" }),
      app: async () => "",
      write: async () => {},
      remind: () => {},
    }).handlers,
    phoneSetup: createPhoneSetup({
      isPhone: false,
      builder: {} as never,
      usb: async () => ({}) as never,
      laptop: "Laptop",
      log: () => {},
    }).handlers,
    parts: createPartsHandlers({
      isPhone: false,
      choices: {} as never,
      installer: {} as never,
    }),
    move: createWorkHandlers({} as never),
    ownTodos: createOwnTodosHandlers({
      isPhone: false,
      dbPath: "/nowhere",
      projects: () => ({}),
      level: () => "live",
      checkPhone: () => undefined,
      changed: () => undefined,
    }),
    memories: createMemoriesHandlers({
      isPhone: false,
      home: "/nowhere",
      projects: () => ({}),
      checkPhone: () => undefined,
    }),
    secrets: createSecretsHandlers({
      isPhone: false,
      source: {} as never,
      store: {} as never,
      home: "",
      env: () => ({}),
    }),
    awake: {
      status: vi.fn(() => AWAKE_OFF),
      set: vi.fn(async () => AWAKE_OFF),
    },
    tailnetPeers: {
      list: vi.fn(async () => ({ state: "no-cli" as const, machines: [] })),
    },
    claudeView: {
      view: vi.fn(async () => ({ kind: "none" as const })),
      answer: vi.fn(() => ({ ok: true as const })),
    },
    agentView: {
      view: vi.fn(async () => ({ kind: "none" as const })),
      answer: vi.fn(() => ({ ok: true as const })),
      send: vi.fn(async () => ({ ok: true as const })),
    },
    agentChat: {
      chat: vi.fn(async () => ({ kind: "none" as const })),
      stop: vi.fn(async () => ({ ok: true as const })),
      mode: vi.fn(async () => ({ ok: true as const, mode: "plan" as const })),
      command: vi.fn(async () => ({ ok: true as const })),
      commands: vi.fn(async () => ({ commands: [] })),
      files: vi.fn(async () => ({ files: [] })),
      attach: vi.fn(async () => ({
        ok: true as const,
        path: "/p/x.png",
        name: "x.png",
        kind: "image" as const,
        ref: "/p/x.png",
      })),
      openFile: vi.fn(async () => ({ ok: true as const })),
    },
    dictation: {
      start: vi.fn(async () => ({ ok: true as const, id: "d1" })),
      keep: vi.fn(() => ({ ok: true as const })),
      finish: vi.fn(async () => ({ ok: true as const, text: "hi", language: "en" })),
      cancel: vi.fn(() => ({ ok: true })),
    },
    office: {
      read: vi.fn(async () => ({ panes: {}, sessions: {} })),
      setViewing: vi.fn(),
      screen: vi.fn(() => ({ kind: "none" as const })),
    },
    attachUpload: {
      attach: vi.fn(async () => ({ ok: true as const, path: ".jarvis/uploads/x.png" })),
    },
    terminalLayout: { announce: vi.fn() },
    ...overrides,
  } as DispatchDeps;
}

const call = (table: ReturnType<typeof createDispatchTable>, channel: string, ...args: unknown[]) =>
  callAs(table, DESKTOP_ORIGIN, channel, ...args);

const REMOTE_ORIGIN: Origin = { kind: "remote", deviceId: "d1", deviceName: "Phone" };

const callAs = (
  table: ReturnType<typeof createDispatchTable>,
  origin: Origin,
  channel: string,
  ...args: unknown[]
) =>
  (table as Record<string, (a: readonly unknown[], o: Origin) => unknown>)[channel]!(args, origin);

describe("dispatch table: guarded remote API", () => {
  it("binds api:send to the authenticated remote device, never a caller argument", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const request = {
      http: { method: "get", url: "https://api.test", body: "none", auth: "none" },
    };

    await callAs(table, REMOTE_ORIGIN, "api:send", "app", request, {}, { deviceId: "attacker" });

    expect(deps.api.send).toHaveBeenCalledWith("app", request, {}, { deviceId: "d1" });
  });

  it("does not attach remote context to an existing desktop api:send call", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const request = {
      http: { method: "get", url: "https://api.test", body: "none", auth: "none" },
    };

    await call(table, "api:send", "app", request, {});

    expect(deps.api.send).toHaveBeenCalledWith("app", request, {});
  });
});

describe("dispatch table: sessions and git", () => {
  it('session:log reads the backlog for a string id and returns "" otherwise', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "session:log", "s1")).toBe("backlog");
    expect(await call(table, "session:log", 42)).toBe("");
    expect(deps.sessions.log).toHaveBeenCalledTimes(1);
  });

  it('session:snapshot returns the fake\'s snapshot for a string id, {text:"",end:0} otherwise without calling it', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "session:snapshot", "s1")).toEqual({ text: "backlog", end: 7 });
    expect(deps.sessions.snapshot).toHaveBeenCalledTimes(1);
    expect(deps.sessions.snapshot).toHaveBeenCalledWith("s1");

    expect(await call(table, "session:snapshot", 42)).toEqual({ text: "", end: 0 });
    expect(deps.sessions.snapshot).toHaveBeenCalledTimes(1);
  });

  it("sessions:list ignores its args and returns the fake's list by identity", async () => {
    const deps = fakeDeps();
    const list: Session[] = [];
    (deps.sessions.list as ReturnType<typeof vi.fn>).mockReturnValue(list);
    const table = createDispatchTable(deps);

    expect(await call(table, "sessions:list")).toBe(list);
    expect(await call(table, "sessions:list", "junk", 7)).toBe(list);
    expect(deps.sessions.list).toHaveBeenCalledTimes(2);
  });

  it("sessions:refresh ignores its args and forwards to deps.refreshSessions", async () => {
    const deps = fakeDeps();
    const result = { jarvis: 1, external: 2, importedTranscripts: 3 };
    (deps.refreshSessions as ReturnType<typeof vi.fn>).mockResolvedValue(result);
    const table = createDispatchTable(deps);

    expect(await call(table, "sessions:refresh", "junk")).toBe(result);
    expect(deps.refreshSessions).toHaveBeenCalledTimes(1);
  });

  it("prayer:locateIp ignores its args and forwards to deps.ipLocate.lookup", async () => {
    const deps = fakeDeps();
    const result = { latitude: 1, longitude: 2, name: "X" };
    (deps.ipLocate.lookup as ReturnType<typeof vi.fn>).mockResolvedValue(result);
    const table = createDispatchTable(deps);

    expect(await call(table, "prayer:locateIp", "junk")).toBe(result);
    expect(deps.ipLocate.lookup).toHaveBeenCalledTimes(1);
  });

  it("session:input types only when both arguments are strings", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "session:input", "s1", "ls\n");
    await call(table, "session:input", "s1", 7);
    await call(table, "session:input", undefined, "x");
    expect(deps.sessions.write).toHaveBeenCalledTimes(1);
    expect(deps.sessions.write).toHaveBeenCalledWith("s1", "ls\n");
  });

  describe("a waiting prompt", () => {
    const menu = "Do you want to proceed?\r\n❯ 1. Yes\r\n  2. No\r\n";

    it("session:prompt reads the agent's own question and options", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.sessions.log).mockReturnValue(menu);
      const table = createDispatchTable(deps);
      expect(await call(table, "session:prompt", "s1")).toMatchObject({
        question: "Do you want to proceed?",
        options: [{ label: "Yes" }, { label: "No" }],
      });
      vi.mocked(deps.sessions.log).mockReturnValue("just output");
      expect(await call(table, "session:prompt", "s1")).toBeNull();
    });

    it("session:answer types the chosen option's keys when the prompt is still the one shown", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.sessions.log).mockReturnValue(menu);
      const table = createDispatchTable(deps);
      expect(await call(table, "session:answer", "s1", 1, "No")).toEqual({ ok: true });
      expect(deps.sessions.write).toHaveBeenCalledWith("s1", "\x1b[B\r");
    });

    it("session:answer refuses, typing nothing, when the prompt is gone or changed", async () => {
      const deps = fakeDeps();
      vi.mocked(deps.sessions.log).mockReturnValue(menu);
      const table = createDispatchTable(deps);
      expect(await call(table, "session:answer", "s1", 1, "Yes")).toEqual({
        ok: false,
        reason: "changed",
      });
      expect(await call(table, "session:answer", "s1", 9, "No")).toEqual({
        ok: false,
        reason: "changed",
      });
      vi.mocked(deps.sessions.log).mockReturnValue("done");
      expect(await call(table, "session:answer", "s1", 1, "No")).toEqual({
        ok: false,
        reason: "gone",
      });
      expect(deps.sessions.write).not.toHaveBeenCalled();
    });
  });

  it("session:resize rejects a non-string id and non-finite sizes", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "session:resize", "s1", 80, 24);
    await call(table, "session:resize", "s1", Number.NaN, 24);
    await call(table, "session:resize", 1, 80, 24);
    expect(deps.sessions.resize).toHaveBeenCalledTimes(1);
    expect(deps.sessions.resize).toHaveBeenCalledWith("s1", 80, 24);
  });

  // Minor: cols/rows must be plain integers in [1, 1000] — not NaN, not a
  // float, not an absurdly large pty a phone or a compromised renderer
  // could ask for.
  it("session:resize rejects a float, zero, a negative, Infinity and an oversized value", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "session:resize", "s1", 80.5, 24);
    await call(table, "session:resize", "s1", 0, 24);
    await call(table, "session:resize", "s1", -1, 24);
    await call(table, "session:resize", "s1", Number.POSITIVE_INFINITY, 24);
    await call(table, "session:resize", "s1", 1001, 24);
    expect(deps.sessions.resize).not.toHaveBeenCalled();
  });

  it("terminal:resize rejects a non-string id and out-of-range sizes", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "terminal:resize", "t1", 80, 24);
    await call(table, "terminal:resize", 1, 80, 24);
    await call(table, "terminal:resize", "t1", 0, 24);
    await call(table, "terminal:resize", "t1", 1.5, 24);
    expect(deps.terminal.resize).toHaveBeenCalledTimes(1);
    expect(deps.terminal.resize).toHaveBeenCalledWith("t1", 80, 24);
  });

  // Bug 8: the desktop owns a pane/session's terminal size once it has set
  // one — a phone's own resize must not squeeze the desktop's pane back
  // down to phone width. "Desktop" vs "remote" comes from the dispatch
  // path's own `origin` (never spoofable via a payload field), never a
  // flag the caller supplies.
  describe("terminal:resize / session:resize ownership (bug 8)", () => {
    it("ignores a remote resize once the desktop has sized this pane", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "terminal:resize", "t1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100);

      expect(deps.terminal.resize).toHaveBeenCalledTimes(1);
      expect(deps.terminal.resize).toHaveBeenCalledWith("t1", 120, 40);
    });

    it("applies a remote resize to a pane the desktop has never sized", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100);

      expect(deps.terminal.resize).toHaveBeenCalledTimes(1);
      expect(deps.terminal.resize).toHaveBeenCalledWith("t1", 40, 100);
    });

    it("still applies a later desktop resize after an earlier remote one", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100);
      await call(table, "terminal:resize", "t1", 120, 40);

      expect(deps.terminal.resize).toHaveBeenCalledTimes(2);
      expect(deps.terminal.resize).toHaveBeenNthCalledWith(2, "t1", 120, 40);
    });

    it("ignores a remote session:resize once the desktop has sized this session", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "session:resize", "s1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "session:resize", "s1", 40, 100);

      expect(deps.sessions.resize).toHaveBeenCalledTimes(1);
      expect(deps.sessions.resize).toHaveBeenCalledWith("s1", 120, 40);
    });

    it("applies a remote session:resize to a session the desktop has never sized", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await callAs(table, REMOTE_ORIGIN, "session:resize", "s1", 40, 100);

      expect(deps.sessions.resize).toHaveBeenCalledTimes(1);
      expect(deps.sessions.resize).toHaveBeenCalledWith("s1", 40, 100);
    });

    // Fit toggle: the phone's user asked for the phone's size outright, and
    // gives the desktop's size back with a "restore" — answered with the
    // size the pty has from the desktop's side.
    it('applies a remote resize marked "fit" to a desktop-sized pane, and "restore" undoes it', async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "terminal:resize", "t1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100, "fit");
      const restored = await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 1, 1, "restore");
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 50, 90);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 50, 90, "FIT");

      expect(restored).toEqual({ cols: 120, rows: 40 });
      expect(deps.terminal.resize).toHaveBeenCalledTimes(3);
      expect(deps.terminal.resize).toHaveBeenNthCalledWith(2, "t1", 40, 100);
      expect(deps.terminal.resize).toHaveBeenNthCalledWith(3, "t1", 120, 40);
    });

    it("drops a stale restore after the desktop resized the pane during Fit", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "terminal:resize", "t1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100, "fit");
      await call(table, "terminal:resize", "t1", 150, 45);
      const restored = await callAs(
        table,
        REMOTE_ORIGIN,
        "terminal:resize",
        "t1",
        120,
        40,
        "restore",
      );

      expect(restored).toEqual({ cols: 150, rows: 45 });
      expect(deps.terminal.resize).toHaveBeenCalledTimes(3);
      expect(deps.terminal.resize).toHaveBeenLastCalledWith("t1", 150, 45);
    });

    it("a restore on a pane the desktop never sized is an ordinary remote resize", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const restored = await callAs(
        table,
        REMOTE_ORIGIN,
        "terminal:resize",
        "t1",
        80,
        24,
        "restore",
      );

      expect(restored).toEqual({ cols: 80, rows: 24 });
      expect(deps.terminal.resize).toHaveBeenCalledWith("t1", 80, 24);
    });

    it("the fitting device's disconnect gives the desktop its size back", async () => {
      const deps = fakeDeps();
      const fitOverrides = createTerminalFitOverrides({ resize: deps.terminal.resize });
      const table = createDispatchTable({ ...deps, fitOverrides });

      await call(table, "terminal:resize", "t1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t1", 40, 100, "fit");
      fitOverrides.deviceDisconnected("d1");

      expect(deps.terminal.resize).toHaveBeenLastCalledWith("t1", 120, 40);
    });

    it("tracks ownership separately per pane/session id", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "terminal:resize", "t1", 120, 40);
      await callAs(table, REMOTE_ORIGIN, "terminal:resize", "t2", 40, 100);

      expect(deps.terminal.resize).toHaveBeenCalledTimes(2);
      expect(deps.terminal.resize).toHaveBeenNthCalledWith(1, "t1", 120, 40);
      expect(deps.terminal.resize).toHaveBeenNthCalledWith(2, "t2", 40, 100);
    });
  });

  // Replaces ipc.test.ts's "passes the argument, not the event" source grep:
  // the table receives args only, so there is no event to pass by mistake.
  it("session:transcript and session:resume receive the arguments, not an event", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "session:transcript", "s1");
    await call(table, "session:resume", "s1", "app");
    expect(deps.sessionTranscript).toHaveBeenCalledWith("s1");
    expect(deps.sessionResume).toHaveBeenCalledWith("s1", "app");
  });

  it("voice:target stores a string id and clears on anything else", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "voice:target", "s1");
    await call(table, "voice:target", null);
    expect(deps.voice.setTarget).toHaveBeenNthCalledWith(1, "s1");
    expect(deps.voice.setTarget).toHaveBeenNthCalledWith(2, undefined);
  });

  it("git:* forwards to the git handlers in argument order", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "git:setStaged", "s1", "a.ts", true);
    await call(table, "git:commit", "s1", "msg");
    expect(deps.git.setStaged).toHaveBeenCalledWith("s1", "a.ts", true);
    expect(deps.git.commit).toHaveBeenCalledWith("s1", "msg");
  });

  it("input:send hands text and language to the orchestrator, with no options object for the desktop origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "input:send", "hi", "en");
    expect(deps.orchestrator.handle).toHaveBeenCalledWith("hi", "en");
  });

  it("input:send refuses a non-string text or an undeclared language", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "input:send", 42, "en");
    await call(table, "input:send", "hi", "fr");
    expect(deps.orchestrator.handle).not.toHaveBeenCalled();
  });

  it("brain:confirm passes a well-formed id and language to the orchestrator, nothing else", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "brain:confirm", "confirm-1", "en");
    expect(deps.orchestrator.confirm).toHaveBeenCalledWith("confirm-1", "en");
    await call(table, "brain:confirm", 7, "en");
    await call(table, "brain:confirm", "x".repeat(65), "en");
    await call(table, "brain:confirm", "confirm-1", "fr");
    expect(deps.orchestrator.confirm).toHaveBeenCalledTimes(1);
  });

  // Ruling 5: a phone's input:send must not speak on the laptop — the
  // exact leak muting was introduced to close.
  // [bite-proof: ignore origin; the same leak input:send used to have]
  it("input:send mutes a remote origin and marks it remote (C1)", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await callAs(table, REMOTE_ORIGIN, "input:send", "hi", "en");
    expect(deps.orchestrator.handle).toHaveBeenCalledWith("hi", "en", {
      speakAloud: false,
      origin: "remote",
      device: "d1",
    });
  });

  it("turns:list returns the last TURNS_LIST_MAX turns, in order, ignoring its args", async () => {
    const turns = Array.from({ length: 60 }, (_, i) => ({
      role: "assistant" as const,
      text: `t${i}`,
      language: "en" as const,
      at: i,
    }));
    const deps = fakeDeps({
      orchestrator: { handle: vi.fn(), transcript: vi.fn(() => turns), confirm: vi.fn() },
    });
    const table = createDispatchTable(deps);
    const expected = turns.slice(-TURNS_LIST_MAX);

    expect(await call(table, "turns:list")).toEqual(expected);
    expect(await call(table, "turns:list", "junk")).toEqual(expected);
  });
});

describe("dispatch table: workspace and docker", () => {
  function workspaceTab(overrides: Partial<WorkspaceTab> = {}): WorkspaceTab {
    return {
      id: "tab-1",
      project: "app",
      url: "",
      kind: "terminal",
      title: "",
      loading: false,
      canGoBack: false,
      canGoForward: false,
      error: undefined,
      hasPlayingVideo: false,
      pageFullscreen: false,
      suspended: false,
      ...overrides,
    };
  }

  it("workspace:snapshot returns the current host state without activating, navigating or spawning", async () => {
    const state: WorkspaceState = {
      tabs: [workspaceTab({ id: "tab-1", kind: "web" })],
      activeTabId: "tab-1",
    };
    const deps = fakeDeps({
      workspace: { ...fakeDeps().workspace, state: vi.fn(() => state) },
    });
    const table = createDispatchTable(deps);

    expect(await call(table, "workspace:snapshot")).toBe(state);
    expect(deps.workspace.state).toHaveBeenCalledTimes(1);
    expect(deps.workspace.open).not.toHaveBeenCalled();
    expect(deps.workspace.activate).not.toHaveBeenCalled();
    expect(deps.workspace.navigate).not.toHaveBeenCalled();
    expect(deps.terminal.open).not.toHaveBeenCalled();
    expect(deps.terminal.split).not.toHaveBeenCalled();
  });

  it("workspace:ui forwards the vertical sidebar choice and drops a non-boolean", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:ui", "tab-1", { explorerOpenVertical: true });
    await call(table, "workspace:ui", "tab-1", { explorerOpenVertical: "yes" });
    expect(deps.workspace.patchTerminal).toHaveBeenNthCalledWith(1, "tab-1", {
      explorerOpenVertical: true,
    });
    expect(deps.workspace.patchTerminal).toHaveBeenNthCalledWith(2, "tab-1", {});
  });

  it("workspace:rename forwards typed arguments and drops a non-string title", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:rename", "tab-1", "Mine");
    await call(table, "workspace:rename", "tab-1", 7);
    expect(deps.workspace.rename).toHaveBeenCalledTimes(1);
    expect(deps.workspace.rename).toHaveBeenCalledWith("tab-1", "Mine");
  });

  it("workspace:rename from a remote origin refuses a non-string, empty, over-long, control or bidi-override title", async () => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({ tabs: [{ id: "tab-1" }], activeTabId: "tab-1" }) as never),
      },
    });
    const table = createDispatchTable(deps);
    const refused = [
      7,
      undefined,
      "",
      "   ",
      "x".repeat(81),
      "a\u0000b",
      "a\u001fb",
      "a\u007fb",
      "a\u0085b",
      "a\u202Eb",
      "a\u202ab",
      "a\u2066b",
      "a\u2069b",
    ];
    for (const title of refused) {
      expect(() => callAs(table, REMOTE_ORIGIN, "workspace:rename", "tab-1", title)).toThrow();
    }
    expect(deps.workspace.rename).not.toHaveBeenCalled();
    await callAs(table, REMOTE_ORIGIN, "workspace:rename", "tab-1", "x".repeat(80));
    await callAs(table, REMOTE_ORIGIN, "workspace:rename", "tab-1", "Ünï café");
    expect(deps.workspace.rename).toHaveBeenCalledTimes(2);
  });

  it("workspace:rename from a remote origin refuses an id that is not an existing tab", async () => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({ tabs: [{ id: "t1" }], activeTabId: "t1" }) as never),
      },
    });
    const table = createDispatchTable(deps);
    expect(() => callAs(table, REMOTE_ORIGIN, "workspace:rename", "nope", "Fine")).toThrow();
    expect(deps.workspace.rename).not.toHaveBeenCalled();
    callAs(table, REMOTE_ORIGIN, "workspace:rename", "t1", "Fine");
    expect(deps.workspace.rename).toHaveBeenCalledWith("t1", "Fine");
  });

  it("workspace:rename from the desktop keeps accepting any string title", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:rename", "tab-1", "");
    await call(table, "workspace:rename", "tab-1", "x".repeat(200));
    expect(deps.workspace.rename).toHaveBeenCalledTimes(2);
  });

  it("workspace:close from a remote origin refuses an id that is not an existing tab", async () => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({ tabs: [{ id: "t1" }], activeTabId: "t1" }) as never),
        close: vi.fn(),
      },
    });
    const table = createDispatchTable(deps);
    expect(() => callAs(table, REMOTE_ORIGIN, "workspace:close", 5)).toThrow();
    expect(() => callAs(table, REMOTE_ORIGIN, "workspace:close", "nope")).toThrow();
    expect(deps.workspace.close).not.toHaveBeenCalled();
    expect(deps.terminal.close).not.toHaveBeenCalled();
    await callAs(table, REMOTE_ORIGIN, "workspace:close", "t1");
    expect(deps.workspace.close).toHaveBeenCalledWith("t1");
    expect(deps.terminal.close).toHaveBeenCalledWith("t1");
  });

  it("workspace:move forwards typed arguments and drops a non-boolean after", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:move", "tab-1", "tab-2", true);
    await call(table, "workspace:move", "tab-1", "tab-2", "after");
    expect(deps.workspace.move).toHaveBeenCalledTimes(1);
    expect(deps.workspace.move).toHaveBeenCalledWith("tab-1", "tab-2", true);
  });

  it("terminal:panes returns only panes under the exact terminal tab id boundary", async () => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({
          tabs: [
            workspaceTab({ id: "tab-1", kind: "terminal" }),
            workspaceTab({ id: "tab-10", kind: "terminal" }),
          ],
          activeTabId: "tab-1",
        })),
      },
      shells: {
        log: vi.fn(() => "backlog"),
        snapshot: vi.fn(() => ({ text: "backlog", end: 7 })),
        panes: vi.fn(() => [
          { paneKey: "tab-1", exited: false },
          { paneKey: "tab-1:split-a", exited: true },
          { paneKey: "tab-10", exited: false },
          { paneKey: "tab-10:split-a", exited: false },
          { paneKey: "tab-1ish", exited: false },
        ]),
        write: vi.fn(),
      },
    });
    const table = createDispatchTable(deps);

    expect(await call(table, "terminal:panes", "tab-1")).toEqual([
      { paneKey: "tab-1", exited: false },
      { paneKey: "tab-1:split-a", exited: true },
    ]);
    expect(deps.terminal.open).not.toHaveBeenCalled();
    expect(deps.terminal.split).not.toHaveBeenCalled();
    expect(deps.terminal.closePane).not.toHaveBeenCalled();
    expect(deps.terminal.close).not.toHaveBeenCalled();
  });

  it("terminal:panes returns [] for malformed, unknown, non-terminal and closed tab ids", async () => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({
          tabs: [
            workspaceTab({ id: "terminal-tab", kind: "terminal" }),
            workspaceTab({ id: "api-tab", kind: "api" }),
          ],
          activeTabId: "terminal-tab",
        })),
      },
      shells: {
        log: vi.fn(() => "backlog"),
        snapshot: vi.fn(() => ({ text: "backlog", end: 7 })),
        panes: vi.fn(() => [
          { paneKey: "terminal-tab", exited: false },
          { paneKey: "closed-tab", exited: true },
        ]),
        write: vi.fn(),
      },
    });
    const table = createDispatchTable(deps);

    expect(await call(table, "terminal:panes")).toEqual([]);
    expect(await call(table, "terminal:panes", 7)).toEqual([]);
    expect(await call(table, "terminal:panes", "unknown-tab")).toEqual([]);
    expect(await call(table, "terminal:panes", "api-tab")).toEqual([]);
    expect(await call(table, "terminal:panes", "closed-tab")).toEqual([]);
  });

  it('workspace:open coerces an unknown kind to "web" and drops a non-string detail', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:open", "app", "example.com", "bogus", 7);
    expect(deps.workspace.open).toHaveBeenCalledWith("app", "example.com", "web", undefined);
    await call(table, "workspace:open", 1, "x");
    expect(deps.workspace.open).toHaveBeenCalledTimes(1);
  });

  it('workspace:open with kind "debug" opens a debug tab instead', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "workspace:open", "app", "app.slack.com", "debug");
    expect(deps.workspace.openDebug).toHaveBeenCalledWith("app", "app.slack.com");
    expect(deps.workspace.open).not.toHaveBeenCalled();
  });

  // Replaces ipc.test.ts's source grep of the workspace:close body.
  it("workspace:close reaps the tab's shell and log follower before closing it", async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      terminal: { ...fakeDeps().terminal, close: vi.fn(() => order.push("terminal")) },
      followers: {
        follow: vi.fn(() => "following" as const),
        unfollow: vi.fn(() => {
          order.push("unfollow");
          return true;
        }),
        ownerOf: vi.fn(() => undefined),
        unfollowOwnedBy: vi.fn(() => 0),
        closeAll: vi.fn(),
      },
      workspace: { ...fakeDeps().workspace, close: vi.fn(() => order.push("workspace")) },
    });
    const table = createDispatchTable(deps);
    await call(table, "workspace:close", "t1");
    expect(order).toEqual(["terminal", "unfollow", "workspace"]);
    await call(table, "workspace:close", 5);
    expect(order).toHaveLength(3);
  });

  it("cluster:open reads background only as the literal true", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "cluster:open", "app", "prod", "true");
    expect(deps.cluster.open).toHaveBeenCalledWith("app", "prod", { background: false });
  });

  describe("dispatch table: remote sidecar opens", () => {
    // [bite-proof: return the manager's loopback URL to a remote origin;
    // "remote editor:open never returns a loopback URL" fails]
    it("editor:open for a remote origin publishes the manager's loopback URL and returns the proxy URL", async () => {
      const publish = vi.fn(() => ({
        ok: true as const,
        url: "https://mac.tail.ts.net:7717/s/h/?k=k",
      }));
      const deps = fakeDeps({
        editor: {
          open: vi.fn(async () => ({
            ok: true as const,
            value: "http://127.0.0.1:4321/?folder=%2Fp",
          })),
          roots: vi.fn(async () => []),
        },
        sidecars: { publish },
      });
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "editor:open", "app");
      expect(publish).toHaveBeenCalledWith("d1", {
        kind: "editor",
        url: "http://127.0.0.1:4321/?folder=%2Fp",
      });
      expect(result).toEqual({ ok: true, value: "https://mac.tail.ts.net:7717/s/h/?k=k" });
    });

    // [bite-proof: spread the manager result into the value; the keys test fails]
    it("database:open for a remote origin forwards basicAuth and returns only { url }", async () => {
      const publish = vi.fn(() => ({
        ok: true as const,
        url: "https://mac.tail.ts.net:7717/s/h/?k=k",
      }));
      const deps = fakeDeps({
        database: {
          open: vi.fn(async () => ({
            ok: true as const,
            value: { url: "http://127.0.0.1:3000/", login: "u", password: "p" },
          })),
        },
        sidecars: { publish },
      });
      const table = createDispatchTable(deps);
      const result = (await callAs(table, REMOTE_ORIGIN, "database:open", "app")) as {
        ok: true;
        value: Record<string, unknown>;
      };
      expect(publish).toHaveBeenCalledWith("d1", {
        kind: "database",
        url: "http://127.0.0.1:3000/",
        basicAuth: { login: "u", password: "p" },
      });
      expect(result.ok).toBe(true);
      expect(Object.keys(result.value)).toEqual(["url"]);
      expect(result.value["url"]).toBe("https://mac.tail.ts.net:7717/s/h/?k=k");
    });

    // [bite-proof: return the manager's result as-is; the keys test fails]
    it("database:open for a desktop origin returns only { url }, never login/password", async () => {
      const deps = fakeDeps({
        database: {
          open: vi.fn(async () => ({
            ok: true as const,
            value: { url: "http://127.0.0.1:3000/", login: "u", password: "p" },
          })),
        },
      });
      const table = createDispatchTable(deps);
      const result = (await call(table, "database:open", "app")) as {
        ok: true;
        value: Record<string, unknown>;
      };
      expect(result.ok).toBe(true);
      expect(Object.keys(result.value)).toEqual(["url"]);
      expect(result.value["url"]).toBe("http://127.0.0.1:3000/");
    });

    // [bite-proof: pass the argument through; the test fails]
    it("cluster:open for a remote origin forces background:true even when the phone sent false", async () => {
      const publish = vi.fn(() => ({
        ok: true as const,
        url: "https://mac.tail.ts.net:7717/s/h/?k=k",
      }));
      const deps = fakeDeps({
        cluster: {
          names: vi.fn(async () => []),
          open: vi.fn(async () => ({ ok: true as const, value: "http://127.0.0.1:5000/#/c/x" })),
        },
        sidecars: { publish },
      });
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "cluster:open", "app", "prod", false);
      expect(deps.cluster.open).toHaveBeenCalledWith("app", "prod", { background: true });
      expect(result).toEqual({ ok: true, value: "https://mac.tail.ts.net:7717/s/h/?k=k" });
    });

    it("a remote sidecar publish failure returns the reason's bilingual text and never the manager's URL", async () => {
      const publish = vi.fn(() => ({ ok: false as const, reason: "needs-certificate" as const }));
      const deps = fakeDeps({ sidecars: { publish } });
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "editor:open", "app");
      expect(result).toEqual({
        ok: false,
        text: MESSAGES.sidecarProxyUnavailable("needs-certificate", "en"),
        language: "en",
      });
    });

    it("a manager failure returns the manager's own localised text, never touching sidecars.publish", async () => {
      const publish = vi.fn();
      const deps = fakeDeps({
        editor: {
          open: vi.fn(async () => ({ ok: false as const, text: "nope", language: "en" as const })),
          roots: vi.fn(async () => []),
        },
        sidecars: { publish },
      });
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "editor:open", "app");
      expect(result).toEqual({ ok: false, text: "nope", language: "en" });
      expect(publish).not.toHaveBeenCalled();
    });

    it("a desktop origin never calls sidecars.publish and gets the manager's own URL back", async () => {
      const publish = vi.fn();
      const deps = fakeDeps({
        editor: {
          open: vi.fn(async () => ({ ok: true as const, value: "http://127.0.0.1:4321/" })),
          roots: vi.fn(async () => []),
        },
        sidecars: { publish },
      });
      const table = createDispatchTable(deps);
      const result = await call(table, "editor:open", "app");
      expect(result).toEqual({ ok: true, value: "http://127.0.0.1:4321/" });
      expect(publish).not.toHaveBeenCalled();
    });
  });

  it("docker:open refuses an undeclared project with a bilingual error", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = (await call(table, "docker:open", "nope")) as {
      ok: boolean;
      text?: string;
      language?: string;
    };
    expect(result.ok).toBe(false);
    expect(result.text).toBeTruthy();
    expect(["ar", "en"]).toContain(result.language);
    expect(deps.workspace.openDocker).not.toHaveBeenCalled();
  });

  it("docker:follow follows only a declared container, replacing the tab's previous follower", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(((await call(table, "docker:follow", "t1", "app", "db")) as { ok: boolean }).ok).toBe(
      false,
    );
    expect(((await call(table, "docker:follow", "t1", "app", "web")) as { ok: boolean }).ok).toBe(
      true,
    );
    expect(deps.followers.follow).toHaveBeenCalledWith("t1", "web", DESKTOP_OWNER);
  });

  // [bite-proof: prototype names are not projects] Reverting parseProjects
  // to build `{}` instead of `Object.create(null)` fails this: `projects["constructor"]`
  // and `projects["__proto__"]` would read back as Object.prototype's own
  // members instead of `undefined`, so docker:open/api:open would treat
  // "constructor" and "__proto__" as declared projects.
  it("docker:open and api:open refuse project names that shadow Object.prototype members", async () => {
    const raw = {
      agents: { claude: { command: "claude" } },
      brain: { cwd: "/tmp/brain" },
      projects: { app: "/tmp/app" },
    };
    const deps = fakeDeps({ projects: parseConfig(raw).projects });
    const table = createDispatchTable(deps);

    for (const [channel, method] of [
      ["docker:open", "openDocker"],
      ["room:open", "openRoom"],
      ["api:open", "openApi"],
    ] as const) {
      for (const name of ["constructor", "__proto__", "toString"]) {
        const result = (await call(table, channel, name)) as { ok: boolean };
        expect(result.ok).toBe(false);
      }
      expect(deps.workspace[method]).not.toHaveBeenCalled();
    }
  });
});

describe("dispatch table: docker follow ownership", () => {
  // A real DockerFollowers (not the vi.fn() stub), so these tests prove
  // state — "not closed" — rather than only which arguments a mock saw.
  function realFollowers() {
    const closes: string[] = [];
    return {
      followers: createDockerFollowers({
        follow: (container: string) => ({ close: () => closes.push(container) }),
        send: vi.fn(),
      }),
      closes,
    };
  }

  it("a remote origin's tab id must match the remote pattern", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "docker:follow", "tab-1", "app", "web");
    expect(result).toEqual(invalidArgument("en"));
    expect(deps.followers.follow).not.toHaveBeenCalled();
  });

  it("a remote origin follows with its device id as owner", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "docker:follow", "remote-x", "app", "web");
    expect(result).toEqual({ ok: true, value: undefined });
    expect(deps.followers.follow).toHaveBeenCalledWith("remote-x", "web", "d1");
  });

  it("owned-elsewhere maps to invalidArgument", async () => {
    const deps = fakeDeps({
      followers: {
        follow: vi.fn(() => "owned-elsewhere" as const),
        unfollow: vi.fn(() => true),
        ownerOf: vi.fn(() => undefined),
        unfollowOwnedBy: vi.fn(() => 0),
        closeAll: vi.fn(),
      },
    });
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "docker:follow", "remote-x", "app", "web");
    expect(result).toEqual(invalidArgument("en"));
  });

  it("limit maps to the dockerFollowLimit text (the fifth follower)", async () => {
    const deps = fakeDeps({
      followers: {
        follow: vi.fn(() => "limit" as const),
        unfollow: vi.fn(() => true),
        ownerOf: vi.fn(() => undefined),
        unfollowOwnedBy: vi.fn(() => 0),
        closeAll: vi.fn(),
      },
    });
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "docker:follow", "remote-e", "app", "web");
    expect(result).toEqual({
      ok: false,
      text: MESSAGES.dockerFollowLimit("en"),
      language: "en",
    });
  });

  it("a remote device cannot unfollow the desktop's follower for the same tab", async () => {
    const { followers, closes } = realFollowers();
    const deps = fakeDeps({ followers });
    const table = createDispatchTable(deps);
    await call(table, "docker:follow", "tab-1", "app", "web");
    await callAs(table, REMOTE_ORIGIN, "docker:unfollow", "tab-1");
    expect(closes).toEqual([]);
    expect(followers.ownerOf("tab-1")).toBe(DESKTOP_OWNER);
  });

  it("workspace:close from the desktop does not close a remote device's follower", async () => {
    const { followers, closes } = realFollowers();
    const deps = fakeDeps({ followers });
    const table = createDispatchTable(deps);
    await callAs(table, REMOTE_ORIGIN, "docker:follow", "remote-x", "app", "web");
    await call(table, "workspace:close", "remote-x");
    expect(closes).toEqual([]);
    expect(followers.ownerOf("remote-x")).toBe("d1");
  });

  it("workspace:close from a remote origin reaps the desktop's follower but never another device's", async () => {
    const { followers, closes } = realFollowers();
    const base = fakeDeps().workspace;
    const deps = fakeDeps({
      followers,
      workspace: {
        ...base,
        state: vi.fn(
          () => ({ tabs: [{ id: "tab-1" }, { id: "remote-x" }], activeTabId: "tab-1" }) as never,
        ),
      },
    });
    const table = createDispatchTable(deps);
    await call(table, "docker:follow", "tab-1", "app", "web");
    await callAs(
      table,
      { kind: "remote", deviceId: "d2", deviceName: "Other" },
      "docker:follow",
      "remote-x",
      "app",
      "web",
    );
    await callAs(table, REMOTE_ORIGIN, "workspace:close", "remote-x");
    expect(closes).toEqual([]);
    expect(followers.ownerOf("remote-x")).toBe("d2");
    await callAs(table, REMOTE_ORIGIN, "workspace:close", "tab-1");
    expect(closes).toHaveLength(1);
    expect(followers.ownerOf("tab-1")).toBeUndefined();
  });
});

describe("dispatch table: api, dialog, voices", () => {
  it("api:open refuses an undeclared project and opens a declared one", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(((await call(table, "api:open", "nope")) as { ok: boolean }).ok).toBe(false);
    expect(((await call(table, "api:open", "app")) as { ok: boolean }).ok).toBe(true);
    expect(deps.workspace.openApi).toHaveBeenCalledWith("app");
  });

  it("api:rename reads folder only as the literal true", async () => {
    const deps = fakeDeps();
    await call(createDispatchTable(deps), "api:rename", "app", "r/1", "new", "true");
    expect(deps.api.renameEntry).toHaveBeenCalledWith("app", "r/1", "new", false);
  });

  it("dialog:readJson refuses a non-string path and reports a parse failure as a value", async () => {
    const deps = fakeDeps({ readFile: vi.fn(async () => "{not json") });
    const table = createDispatchTable(deps);
    expect(((await call(table, "dialog:readJson", 3)) as { ok: boolean }).ok).toBe(false);
    const bad = (await call(table, "dialog:readJson", "/x.json")) as { ok: boolean; text?: string };
    expect(bad.ok).toBe(false);
    expect(deps.readFile).toHaveBeenCalledWith("/x.json");
  });

  // M9 Task 3.
  it("remote:readJsonUpload refuses a desktop origin outright, without calling uploads.readJson", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = (await call(table, "remote:readJsonUpload", "a".repeat(32))) as { ok: boolean };
    expect(result.ok).toBe(false);
    expect(deps.uploads.readJson).not.toHaveBeenCalled();
  });

  it("remote:readJsonUpload refuses a malformed fileId without calling uploads.readJson", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "remote:readJsonUpload", "not-hex")) as {
      ok: boolean;
    };
    expect(result.ok).toBe(false);
    expect(deps.uploads.readJson).not.toHaveBeenCalled();
  });

  it("remote:readJsonUpload calls uploads.readJson with the authenticated origin's deviceId, never a value from args", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const fileId = "a".repeat(32);
    await callAs(table, REMOTE_ORIGIN, "remote:readJsonUpload", fileId);
    expect(deps.uploads.readJson).toHaveBeenCalledWith(REMOTE_ORIGIN.deviceId, fileId);
  });

  it("terminal:claudeView and terminal:answer pass their arguments through", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await callAs(table, REMOTE_ORIGIN, "terminal:claudeView", "t1")).toEqual({
      kind: "none",
    });
    expect(deps.claudeView.view).toHaveBeenCalledWith("t1");
    expect(await callAs(table, REMOTE_ORIGIN, "terminal:answer", "t1", 0, "Yes")).toEqual({
      ok: true,
    });
    expect(deps.claudeView.answer).toHaveBeenCalledWith("t1", 0, "Yes");
  });

  it("office:activity and office:viewing reach the watcher", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "office:activity")).toEqual({ panes: {}, sessions: {} });
    await call(table, "office:viewing", ["t1"]);
    expect(deps.office.setViewing).toHaveBeenCalledWith(["t1"]);
  });

  it("office:screen hands its target to the reader, for the desktop only", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "office:screen", { type: "tab", id: "t1" })).toEqual({ kind: "none" });
    expect(deps.office.screen).toHaveBeenCalledWith({ type: "tab", id: "t1" });
    expect("office:pageShot" in table).toBe(false);
    expect("screenshot:menu" in table).toBe(false);
    expect("screenshot:save" in table).toBe(false);
  });

  it("the chat redesign's channels pass their arguments through", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "terminal:agentChat", "t1", { before: "c" })).toEqual({
      kind: "none",
    });
    expect(deps.agentChat.chat).toHaveBeenCalledWith("t1", { before: "c" });
    await call(table, "terminal:agentStop", "t1");
    expect(deps.agentChat.stop).toHaveBeenCalledWith("t1");
    await call(table, "terminal:agentMode", "t1", "plan");
    expect(deps.agentChat.mode).toHaveBeenCalledWith("t1", "plan");
    await call(table, "terminal:agentCommand", "t1", "/compact");
    expect(deps.agentChat.command).toHaveBeenCalledWith("t1", "/compact");
    await call(table, "terminal:agentCommands", "t1");
    expect(deps.agentChat.commands).toHaveBeenCalledWith("t1");
    await call(table, "terminal:agentFiles", "t1", "ap");
    expect(deps.agentChat.files).toHaveBeenCalledWith("t1", "ap");
    const file = { name: "a.png", bytes: new Uint8Array(1) };
    await call(table, "terminal:agentAttach", "t1", file);
    expect(deps.agentChat.attach).toHaveBeenCalledWith("t1", file);
    await call(table, "terminal:agentOpenFile", "t1", "src/a.ts");
    expect(deps.agentChat.openFile).toHaveBeenCalledWith("t1", "src/a.ts");
  });

  it("terminal:dictate* pass their arguments through", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "terminal:dictateStart", "t1")).toEqual({ ok: true, id: "d1" });
    expect(deps.dictation.start).toHaveBeenCalledWith("t1");
    expect(await call(table, "terminal:dictateKeep", "d1")).toEqual({ ok: true });
    expect(deps.dictation.keep).toHaveBeenCalledWith("d1");
    expect(await call(table, "terminal:dictateFinish", "d1")).toEqual({
      ok: true,
      text: "hi",
      language: "en",
    });
    expect(deps.dictation.finish).toHaveBeenCalledWith("d1");
    expect(await call(table, "terminal:dictateCancel", "d1")).toEqual({ ok: true });
    expect(deps.dictation.cancel).toHaveBeenCalledWith("d1");
  });

  it("terminal:agentView, agentAnswer and agentSend pass their arguments through", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "terminal:agentView", "t1")).toEqual({ kind: "none" });
    expect(deps.agentView.view).toHaveBeenCalledWith("t1");
    expect(await call(table, "terminal:agentAnswer", "t1", 0, "Yes")).toEqual({ ok: true });
    expect(deps.agentView.answer).toHaveBeenCalledWith("t1", 0, "Yes");
    expect(await call(table, "terminal:agentSend", "t1", "hello")).toEqual({ ok: true });
    expect(deps.agentView.send).toHaveBeenCalledWith("t1", "hello");
  });

  it("terminal:attachUpload attaches with the authenticated origin's deviceId", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const fileId = "a".repeat(32);
    const result = await callAs(table, REMOTE_ORIGIN, "terminal:attachUpload", "t1", fileId, "d9");
    expect(result).toEqual({ ok: true, path: ".jarvis/uploads/x.png" });
    expect(deps.attachUpload.attach).toHaveBeenCalledWith(REMOTE_ORIGIN.deviceId, "t1", fileId);
  });

  it("terminal:attachUpload refuses a desktop origin with a generic error, without attaching", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await call(table, "terminal:attachUpload", "t1", "a".repeat(32));
    expect(result).toEqual({ ok: false, error: MESSAGES.fileUploadFailed(deps.language) });
    expect(deps.attachUpload.attach).not.toHaveBeenCalled();
  });

  it("api:importPostman forwards remote:true for a remote origin and remote:false for desktop", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "api:importPostman", "app", "name", {});
    expect(deps.api.importPostman).toHaveBeenLastCalledWith("app", "name", {}, false);
    await callAs(table, REMOTE_ORIGIN, "api:importPostman", "app", "name", {});
    expect(deps.api.importPostman).toHaveBeenLastCalledWith("app", "name", {}, true);
  });

  it("voice:preview ignores a blank name and defaults the language to en", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "voice:preview", "  ", "ar");
    await call(table, "voice:preview", "Samantha", "xx");
    expect(deps.voices.preview).toHaveBeenCalledTimes(1);
    expect(deps.voices.preview).toHaveBeenCalledWith("Samantha", "en");
  });
});

describe("dispatch table: terminal, bookmarks, settings", () => {
  it('terminal:attach returns the backlog for a string pane and "" otherwise', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "terminal:attach", "p1")).toBe("backlog");
    expect(await call(table, "terminal:attach", {})).toBe("");
  });

  it('terminal:snapshot returns the fake\'s snapshot for a string pane, {text:"",end:0} otherwise without calling it', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "terminal:snapshot", "tab-1")).toEqual({ text: "backlog", end: 7 });
    expect(deps.shells.snapshot).toHaveBeenCalledTimes(1);
    expect(deps.shells.snapshot).toHaveBeenCalledWith("tab-1");

    expect(await call(table, "terminal:snapshot", 7)).toEqual({ text: "", end: 0 });
    expect(deps.shells.snapshot).toHaveBeenCalledTimes(1);
  });

  it('terminal:open and terminal:workflows coerce a non-string project to ""', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "terminal:open", 9);
    await call(table, "terminal:workflows", null);
    expect(deps.terminal.open).toHaveBeenCalledWith("");
    expect(deps.terminal.workflows).toHaveBeenCalledWith("");
  });

  it("claude:names and claude:open receive the arguments, not an event", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "claude:names")).toEqual(["claude"]);
    expect(await call(table, "claude:open", "app", "claude")).toEqual({ ok: true, value: "tab-1" });
    expect(deps.claudeTerminal.open).toHaveBeenCalledExactlyOnceWith("app", "claude");
  });

  it("terminal:open for a remote origin refuses a project deps.projects does not declare", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "terminal:open", "nope");
    expect(result).toEqual({
      ok: false,
      text: MESSAGES.unknownProject("en"),
      language: "en",
    });
    expect(deps.terminal.open).not.toHaveBeenCalled();
  });

  it("terminal:open for a remote origin opens a declared project and carries the tab id through", async () => {
    const deps = fakeDeps({
      terminal: {
        ...fakeDeps().terminal,
        open: vi.fn(() => ({ ok: true as const, value: "tab-9" })),
      },
    });
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "terminal:open", "app");
    expect(deps.terminal.open).toHaveBeenCalledWith("app");
    expect(result).toEqual({ ok: true, value: "tab-9" });
  });

  it("terminal:open for a remote origin drops a second (directory-override) argument", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "terminal:open", "app", "/somewhere/else");
    expect(result).toEqual({
      ok: false,
      text: MESSAGES.unknownProject("en"),
      language: "en",
    });
    expect(deps.terminal.open).not.toHaveBeenCalled();
  });

  it("bookmarks:remove coerces both arguments to strings", async () => {
    const deps = fakeDeps();
    await call(createDispatchTable(deps), "bookmarks:remove", 1, 2);
    expect(deps.bookmarks.remove).toHaveBeenCalledWith("", "");
  });

  it("projects:list returns the declared names, providers:refresh forces a refresh from the desktop", async () => {
    const deps = fakeDeps({ projects: { app: {}, web: {} } });
    const table = createDispatchTable(deps);
    expect(await call(table, "projects:list")).toEqual(["app", "web"]);
    await call(table, "providers:refresh");
    expect(deps.providers.refreshCapacity).toHaveBeenCalledWith({ force: true });
  });

  // I5: a remote origin gets the monitor's own minimum-interval throttle,
  // not the desktop button's bypass — a phone holding the refresh action
  // down must not be able to run up a bill unattended.
  it("providers:refresh does not force from a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await callAs(table, REMOTE_ORIGIN, "providers:refresh");
    expect(deps.providers.refreshCapacity).toHaveBeenCalledWith({ force: false });
  });

  // I5: a remote origin's cwd must stay inside the pane's project, and a
  // typed absolute or `~/` path is refused rather than partially honoured.
  it("terminal:suggest forwards remote:true only for a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "terminal:suggest", "p1", "ls ", undefined);
    await callAs(table, REMOTE_ORIGIN, "terminal:suggest", "p1", "ls ", undefined);
    expect(deps.terminal.suggest).toHaveBeenNthCalledWith(1, "p1", "ls ", undefined, false);
    expect(deps.terminal.suggest).toHaveBeenNthCalledWith(2, "p1", "ls ", undefined, true);
  });

  // [bite-proof] Routing a remote draft to settings.save (which would let a
  // phone's `remote` or `daemon` section reach disk) fails the first test.
  it("settings:save from a remote origin hands the whole draft to the remote-safe save", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const draft = {
      sessions: { importWindowDays: 7 },
      projects: { p: "/tmp/p" },
      remote: { enabled: false },
      daemon: { enabled: false },
    };
    await callAs(table, REMOTE_ORIGIN, "settings:save", draft);
    expect(deps.settings.saveFromRemote).toHaveBeenCalledWith(draft);
    expect(deps.settings.save).not.toHaveBeenCalled();
    expect(deps.settings.read).not.toHaveBeenCalled();
  });

  it("settings:save from a remote origin refuses a draft that is not an object", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    for (const draft of ["x", null, [], 5, undefined]) {
      const result = (await callAs(table, REMOTE_ORIGIN, "settings:save", draft)) as {
        ok: boolean;
      };
      expect(result.ok).toBe(false);
    }
    expect(deps.settings.saveFromRemote).not.toHaveBeenCalled();
    expect(deps.settings.save).not.toHaveBeenCalled();
  });

  it("settings:testAgent from a remote origin sends only an agent id to the by-id test", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "settings:testAgent", "claude-acme");
    expect(deps.settings.testAgentById).toHaveBeenCalledWith("claude-acme");
    expect(result).toEqual({ id: "claude-acme", ok: true, detail: "1.0" });
    expect(deps.settings.testAgent).not.toHaveBeenCalled();
  });

  it("settings:testAgent from a remote origin refuses an object, a non-string and an unknown id", async () => {
    const deps = fakeDeps({
      settings: { ...fakeDeps().settings, testAgentById: vi.fn(async () => undefined) },
    });
    const table = createDispatchTable(deps);
    for (const agent of [{ id: "x", command: "/bin/sh" }, "/bin/sh", 5, undefined, null]) {
      const result = (await callAs(table, REMOTE_ORIGIN, "settings:testAgent", agent)) as {
        ok?: boolean;
      };
      expect(result.ok).toBe(false);
    }
    expect(deps.settings.testAgent).not.toHaveBeenCalled();
  });

  it("settings:testAgent from the desktop passes the draft agent through unchanged", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const agent = { id: "a", command: "claude" };
    await call(table, "settings:testAgent", agent);
    expect(deps.settings.testAgent).toHaveBeenCalledWith(agent);
    expect(deps.settings.testAgentById).not.toHaveBeenCalled();
  });

  it("settings:restart answers the handler's result to a remote origin", async () => {
    const deps = fakeDeps({
      settings: {
        ...fakeDeps().settings,
        restart: vi.fn(() => ({ ok: false as const, reason: "no-service" as const })),
      },
    });
    const table = createDispatchTable(deps);
    expect(await callAs(table, REMOTE_ORIGIN, "settings:restart")).toEqual({
      ok: false,
      reason: "no-service",
    });
  });

  it("terminal:history from a remote origin clamps the limit to 1-500 and defaults to 100", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    for (const [given, used] of [
      [0, 1],
      [-5, 1],
      [10_000, 500],
      [42, 42],
      ["9", 100],
      [undefined, 100],
      [Number.NaN, 100],
      [Number.POSITIVE_INFINITY, 100],
    ] as const) {
      vi.mocked(deps.terminal.history).mockClear();
      await callAs(table, REMOTE_ORIGIN, "terminal:history", "t1", given);
      expect(deps.terminal.history).toHaveBeenCalledWith("t1", used);
    }
  });

  it("terminal:history from the desktop passes the limit through untouched", async () => {
    const deps = fakeDeps();
    await call(createDispatchTable(deps), "terminal:history", "t1", 10_000);
    expect(deps.terminal.history).toHaveBeenCalledWith("t1", 10_000);
  });

  it("docker:shell from a remote origin returns the new tab id and refuses bad arguments", async () => {
    const deps = fakeDeps({
      docker: { ...fakeDeps().docker, shell: vi.fn(() => ({ ok: true as const, value: "tab-7" })) },
    });
    const table = createDispatchTable(deps);
    expect(await callAs(table, REMOTE_ORIGIN, "docker:shell", "app", "web")).toEqual({
      ok: true,
      value: "tab-7",
    });
    for (const args of [[], [1, "web"], ["app", 2], [undefined, undefined], [{}, []]]) {
      vi.mocked(deps.docker.shell).mockClear();
      const result = (await callAs(table, REMOTE_ORIGIN, "docker:shell", ...args)) as {
        ok: boolean;
      };
      expect(result.ok).toBe(false);
      expect(deps.docker.shell).not.toHaveBeenCalled();
    }
  });

  it("terminal:createEntry from a remote origin refuses bad arguments before the handler", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const bad: unknown[][] = [
      [],
      [1, "/p", "a.txt", "file"],
      ["t1", 2, "a.txt", "file"],
      ["t1", "/p", 3, "file"],
      ["t1", "/p", "a.txt", "folder"],
      ["t1", "/p", "a.txt", undefined],
    ];
    for (const args of bad) {
      const result = (await callAs(table, REMOTE_ORIGIN, "terminal:createEntry", ...args)) as {
        ok: boolean;
      };
      expect(result.ok).toBe(false);
    }
    expect(deps.terminal.createEntry).not.toHaveBeenCalled();
    await callAs(table, REMOTE_ORIGIN, "terminal:createEntry", "t1", "/p", "a.txt", "file");
    expect(deps.terminal.createEntry).toHaveBeenCalledWith("t1", "/p", "a.txt", "file");
  });

  it("editor:open with a file from a remote origin passes it on and refuses a non-string file", async () => {
    const publish = vi.fn(() => ({ ok: true as const, url: "https://h/s/x/?k=k" }));
    const deps = fakeDeps({
      editor: {
        open: vi.fn(async () => ({
          ok: true as const,
          value: "http://127.0.0.1:4321/?folder=%2Fp&payload=%5B%5D",
        })),
        roots: vi.fn(async () => []),
      },
      sidecars: { publish },
    });
    const table = createDispatchTable(deps);
    const result = await callAs(table, REMOTE_ORIGIN, "editor:open", "app", undefined, "/p/a.ts");
    expect(deps.editor.open).toHaveBeenCalledWith("app", undefined, "/p/a.ts");
    expect(publish).toHaveBeenCalledWith("d1", {
      kind: "editor",
      url: "http://127.0.0.1:4321/?folder=%2Fp&payload=%5B%5D",
    });
    expect(result).toEqual({ ok: true, value: "https://h/s/x/?k=k" });

    vi.mocked(deps.editor.open).mockClear();
    for (const file of [5, {}, []]) {
      const refused = (await callAs(
        table,
        REMOTE_ORIGIN,
        "editor:open",
        "app",
        undefined,
        file,
      )) as {
        ok: boolean;
      };
      expect(refused.ok).toBe(false);
    }
    expect(deps.editor.open).not.toHaveBeenCalled();
  });

  it("settings:save leaves a desktop-origin draft untouched and never reads", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "settings:save", { remote: { enabled: false } });
    expect(deps.settings.save).toHaveBeenCalledWith({ remote: { enabled: false } });
    expect(deps.settings.saveFromRemote).not.toHaveBeenCalled();
    expect(deps.settings.read).not.toHaveBeenCalled();
  });

  it("voice:start / voice:stop drive the one voice implementation", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await call(table, "voice:start");
    await call(table, "voice:stop");
    expect(deps.voiceControl.start).toHaveBeenCalledTimes(1);
    expect(deps.voiceControl.stop).toHaveBeenCalledTimes(1);
  });
});

describe("dispatch table: remote access", () => {
  it("remote:bindChoices classifies the injected interface map, re-read on every call", async () => {
    const networkInterfaces = vi.fn(() => ({
      lo0: [{ address: "127.0.0.1" }],
      en0: [{ address: "192.168.1.20" }],
    }));
    const table = createDispatchTable(fakeDeps({ networkInterfaces }));

    expect(await call(table, "remote:bindChoices")).toEqual([
      { address: "127.0.0.1", iface: "lo0", kind: "loopback" },
      { address: "192.168.1.20", iface: "en0", kind: "lan" },
    ]);
    // A VPN brought up while Jarvis runs must appear the next time Settings
    // opens, so the map is never cached.
    await call(table, "remote:bindChoices");
    expect(networkInterfaces).toHaveBeenCalledTimes(2);
  });
});

describe("dispatch table: collab", () => {
  const collab = () => ({
    status: vi.fn(async () => ({ state: "signed-out" as const })),
    signIn: vi.fn(),
    cancelSignIn: vi.fn(),
    signOut: vi.fn(),
    createInvite: vi.fn(async () => ({ uri: "u", exp: 1 })),
    previewInvite: vi.fn(),
    acceptInvite: vi.fn(),
    connectFromCard: vi.fn(),
    githubSession: vi.fn(async () => undefined),
    adoptGrant: vi.fn(async () => false),
    contacts: vi.fn(async () => []),
    setRole: vi.fn(async () => undefined),
    removeContact: vi.fn(),
    block: vi.fn(),
    unblock: vi.fn(),
    requests: vi.fn(async () => []),
    approve: vi.fn(async () => undefined),
    decline: vi.fn(async () => undefined),
    presence: vi.fn(async () => ({})),
    contactStatuses: vi.fn(() => ({})),
    broadcastStatus: vi.fn(),
    reachable: vi.fn(() => false),
    start: vi.fn(async () => undefined),
    stop: vi.fn(),
    settled: vi.fn(),
    link: vi.fn(),
    isOnline: vi.fn(),
    requestRoomJoin: vi.fn(async () => undefined),
    requestFixJoin: vi.fn(async () => undefined),
    identity: vi.fn(async () => undefined),
    iceServers: vi.fn(() => []),
    selfLogin: vi.fn(() => undefined),
    deviceKey: vi.fn(async () => {
      throw new Error("no key");
    }),
    enqueueChat: vi.fn(),
    dropChat: vi.fn(),
    releaseChat: vi.fn(),
    contactKey: vi.fn(async () => undefined),
    requestRoomList: vi.fn(async () => undefined),
    notifyRoomDenied: vi.fn(),
    notifyFixDenied: vi.fn(),
    announceRelay: vi.fn(),
    setNetwork: vi.fn(async () => ({
      home: "unconfigured" as const,
      issue: "not-set" as const,
      sockets: [],
    })),
    refreshNetwork: vi.fn(async () => ({
      home: "unconfigured" as const,
      issue: "not-set" as const,
      sockets: [],
    })),
    pause: vi.fn(),
    resume: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    replaceIdentity: vi.fn(async () => undefined),
    networkStatus: vi.fn(() => ({
      home: "unconfigured" as const,
      issue: "not-set" as const,
      sockets: [],
    })),
  });

  it("collab:status reads the service", async () => {
    const table = createDispatchTable(fakeDeps({ collab: collab() }));
    expect(await call(table, "collab:status")).toEqual({ state: "signed-out" });
  });

  it("collab:status strips the sign-in code for a remote origin only", async () => {
    const signingIn = {
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://x/y",
    };
    const c = { ...collab(), status: vi.fn(async () => signingIn) };
    const table = createDispatchTable(fakeDeps({ collab: c as never }));
    const handler = table["collab:status"] as (a: unknown[], o: Origin) => Promise<unknown>;
    expect(await handler([], REMOTE_ORIGIN)).toEqual({ state: "signing-in" });
    expect(await handler([], { kind: "desktop" })).toEqual(signingIn);
  });

  it("collab:setRole passes null through and rejects unknown roles", async () => {
    const c = collab();
    const table = createDispatchTable(fakeDeps({ collab: c }));
    await call(table, "collab:setRole", { login: "bob", projectId: "p", role: null });
    expect(c.setRole).toHaveBeenCalledWith({ login: "bob", projectId: "p", role: null });
    await expect(
      call(table, "collab:setRole", { login: "bob", projectId: "p", role: "root" }),
    ).rejects.toThrow();
    await expect(call(table, "collab:previewInvite", {})).rejects.toThrow();
  });

  it("collab:approve and collab:decline need a login; requests and presence read the service", async () => {
    const c = collab();
    const table = createDispatchTable(fakeDeps({ collab: c }));
    await call(table, "collab:approve", { login: "bob" });
    expect(c.approve).toHaveBeenCalledWith({ login: "bob" });
    await call(table, "collab:decline", { login: "bob" });
    expect(c.decline).toHaveBeenCalledWith({ login: "bob" });
    await expect(call(table, "collab:approve", {})).rejects.toThrow();
    await expect(call(table, "collab:decline", {})).rejects.toThrow();
    expect(await call(table, "collab:requests")).toEqual([]);
    expect(await call(table, "collab:presence")).toEqual({});
  });

  it("collab:projects returns the projects with their keys", async () => {
    const collabProjects = vi.fn(async () => [
      { name: "app", key: "github.com/o/app" },
      { name: "x" },
    ]);
    const table = createDispatchTable(fakeDeps({ collabProjects }));
    expect(await call(table, "collab:projects")).toEqual([
      { name: "app", key: "github.com/o/app" },
      { name: "x" },
    ]);
  });

  describe("call channels", () => {
    const calls = () => ({
      attach: vi.fn(),
      start: vi.fn(async () => ({ ok: true as const, call: "c".repeat(22), owner: "o" })),
      accept: vi.fn(async () => ({ ok: true as const, call: "c".repeat(22), owner: "o" })),
      decline: vi.fn(async () => ({ ok: true as const })),
      hangup: vi.fn(async () => ({ ok: true as const })),
      signal: vi.fn(async () => ({ ok: true as const })),
      state: vi.fn(async () => ({ ok: true as const })),
      status: vi.fn(() => ({ dnd: false, calls: [], history: [] })),
      setDnd: vi.fn(() => ({ dnd: true, calls: [], history: [] })),
      handoff: vi.fn(),
      handoffDone: vi.fn(),
      moveRequest: vi.fn(),
      reconcile: vi.fn(),
      ownerDisconnected: vi.fn(),
      ownerLocked: vi.fn(),
      close: vi.fn(),
    });
    const id = "c".repeat(22);
    const sess = "s".repeat(22);

    it("call:start validates, and a phone may call only one person", async () => {
      const c = calls();
      const table = createDispatchTable(fakeDeps({ calls: c }));
      await call(table, "call:start", { logins: ["Bob", "carol"], kind: "video" });
      expect(c.start).toHaveBeenLastCalledWith("desktop", {
        logins: ["bob", "carol"],
        kind: "video",
      });
      await callAs(table, REMOTE_ORIGIN, "call:start", { logins: ["bob"], kind: "audio" });
      expect(c.start).toHaveBeenLastCalledWith("remote:d1", { logins: ["bob"], kind: "audio" });
      await expect(
        callAs(table, REMOTE_ORIGIN, "call:start", { logins: ["bob", "carol"], kind: "audio" }),
      ).rejects.toThrow("desktop");
      await expect(call(table, "call:start", { logins: ["bob"], kind: "fax" })).rejects.toThrow();
      await expect(
        call(table, "call:start", { logins: ["a", "b", "c", "d"], kind: "audio" }),
      ).rejects.toThrow();
      expect(c.start).toHaveBeenCalledTimes(2);
    });

    it("status:* reach the status service; call:setDnd refreshes the status", async () => {
      const c = calls();
      const snap = { mine: { chosen: "busy", shown: "busy" }, contacts: {} };
      const status = {
        get: vi.fn(() => snap),
        set: vi.fn(() => snap),
        reset: vi.fn(() => snap),
        activity: vi.fn(),
        refresh: vi.fn(),
        wire: vi.fn(),
        quiet: vi.fn(),
        chatChanged: vi.fn(),
        stop: vi.fn(),
      };
      const table = createDispatchTable(fakeDeps({ calls: c, status } as never));
      expect(await call(table, "status:get")).toBe(snap);
      await call(table, "status:set", { status: "busy" });
      expect(status.set).toHaveBeenCalledWith({ status: "busy" });
      await call(table, "status:set", { reset: true });
      expect(status.reset).toHaveBeenCalled();
      await call(table, "status:activity", { idleMs: 5 });
      expect(status.activity).toHaveBeenCalledWith({ idleMs: 5 });
      await call(table, "call:setDnd", { on: true });
      expect(c.setDnd).toHaveBeenCalledWith(true);
      expect(status.refresh).toHaveBeenCalled();
      const none = createDispatchTable(fakeDeps({ calls: c }));
      await expect(async () => call(none, "status:get")).rejects.toThrow("not available");
    });

    it("accept, decline and hangup need a call id and carry the origin", async () => {
      const c = calls();
      const table = createDispatchTable(fakeDeps({ calls: c }));
      await callAs(table, REMOTE_ORIGIN, "call:accept", { call: id });
      expect(c.accept).toHaveBeenCalledWith("remote:d1", id);
      await call(table, "call:decline", { call: id });
      expect(c.decline).toHaveBeenCalledWith("desktop", id);
      await call(table, "call:hangup", { call: id });
      expect(c.hangup).toHaveBeenCalledWith("desktop", id);
      for (const ch of ["call:accept", "call:decline", "call:hangup"]) {
        await expect(call(table, ch, { call: "nope" })).rejects.toThrow();
      }
    });

    it("call:signal and call:state validate their payloads", async () => {
      const c = calls();
      const table = createDispatchTable(fakeDeps({ calls: c }));
      const payload = { type: "offer", sdp: "v=0\r\n" };
      await call(table, "call:signal", { call: id, sess, payload });
      expect(c.signal).toHaveBeenCalledWith("desktop", id, sess, payload);
      await expect(
        call(table, "call:signal", { call: id, sess, payload: { type: "offer", sdp: "x" } }),
      ).rejects.toThrow();
      await expect(call(table, "call:signal", { call: id, sess: "x", payload })).rejects.toThrow();
      await call(table, "call:state", { call: id, mic: true, cam: false, screen: false });
      expect(c.state).toHaveBeenCalledWith(
        "desktop",
        id,
        { mic: true, cam: false, screen: false },
        undefined,
      );
      const media = { mic: true, cam: false, screen: false };
      await call(table, "call:state", { call: id, ...media, repair: ["Bob"] });
      expect(c.state).toHaveBeenLastCalledWith("desktop", id, media, ["bob"]);
      for (const repair of [[], ["a b"], ["bob", "bob"], ["a", "b", "c", "d"], "bob"]) {
        await expect(call(table, "call:state", { call: id, ...media, repair })).rejects.toThrow();
      }
      await expect(
        call(table, "call:state", { call: id, mic: 1, cam: false, screen: false }),
      ).rejects.toThrow();
      await expect(
        call(table, "call:state", { call: id, mic: true, cam: false, screen: false, x: 1 }),
      ).rejects.toThrow();
      await call(table, "call:setDnd", { on: true });
      expect(c.setDnd).toHaveBeenCalledWith(true);
      await expect(call(table, "call:setDnd", { on: "yes" })).rejects.toThrow();
    });
  });

  describe("people chat and file channels (B1)", () => {
    const chat = () => ({
      attach: vi.fn(),
      list: vi.fn(() => []),
      messages: vi.fn(() => []),
      send: vi.fn(async () => ({ conv: "c", id: "i" })),
      markRead: vi.fn(),
      markThreadsRead: vi.fn(),
      markThreadRead: vi.fn(),
      threads: vi.fn(() => []),
      prThreads: vi.fn(() => []),
      createGroup: vi.fn(async () => ({ conv: "g" })),
      setFiles: vi.fn(),
      react: vi.fn(async () => undefined),
      edit: vi.fn(async () => undefined),
      remove: vi.fn(async () => undefined),
      pin: vi.fn(async () => undefined),
      typing: vi.fn(),
      markUnread: vi.fn(),
      schedule: vi.fn(async () => ({ sid: "s", conv: "c" })),
      scheduledList: vi.fn(() => []),
      cancelScheduled: vi.fn(),
      tick: vi.fn(async () => undefined),
      offlineCall: vi.fn(async () => ({ id: "i" })),
    });
    const files = () => ({
      onFrame: vi.fn(),
      attach: vi.fn(),
      offer: vi.fn(async () => ({ xfers: ["x"] })),
      accept: vi.fn(async () => undefined),
      decline: vi.fn(async () => undefined),
      list: vi.fn(() => []),
      close: vi.fn(async () => undefined),
      offerClip: vi.fn(async () => ({ xfers: ["x"] })),
      offerBytes: vi.fn(async () => ({ xfers: ["x"] })),
      media: vi.fn(async () => undefined),
      pruneClips: vi.fn(async () => 0),
    });

    it("chat:sendToAgent sends the message, then a Request to that member's agent without the mention", async () => {
      const c = chat();
      c.list.mockReturnValue([{ id: "g1", members: ["me", "alice", "bob"] }] as never);
      const request = vi.fn(async () => ({ ok: true as const, id: "o1" }));
      const table = createDispatchTable(fakeDeps({ peopleChat: c, work: { request } as never }));
      const r = await call(table, "chat:sendToAgent", {
        conv: "g1",
        text: "@alice-agent can you check the build? cc @bob",
        agent: "alice",
        project: "github.com/acme/app",
      });
      expect(c.send).toHaveBeenLastCalledWith({
        conv: "g1",
        text: "@alice-agent can you check the build? cc @bob",
      });
      expect(request).toHaveBeenCalledWith({
        login: "alice",
        project: "github.com/acme/app",
        text: "can you check the build? cc @bob",
        chat: { conv: "c", msg: "i" },
      });
      expect(r).toEqual({ ok: true, conv: "c", id: "i", request: { ok: true, id: "o1" } });
      // Only a member's agent; never an empty request.
      expect(
        await call(table, "chat:sendToAgent", {
          conv: "g1",
          text: "@carol-agent hi",
          agent: "carol",
          project: "p",
        }),
      ).toEqual({ ok: false, reason: "not-in-chat" });
      expect(
        await call(table, "chat:sendToAgent", {
          to: "alice",
          text: "@alice-agent  ",
          agent: "alice",
          project: "p",
        }),
      ).toEqual({ ok: false, reason: "empty" });
      expect(request).toHaveBeenCalledTimes(1);
    });

    it("chat:send needs exactly one of conv/to and a string text", async () => {
      const c = chat();
      const table = createDispatchTable(fakeDeps({ peopleChat: c }));
      await call(table, "chat:send", { conv: "c", text: "hi" });
      expect(c.send).toHaveBeenLastCalledWith({ conv: "c", text: "hi" });
      await call(table, "chat:send", { to: "bob", text: "hi" });
      expect(c.send).toHaveBeenLastCalledWith({ to: "bob", text: "hi" });
      for (const bad of [
        { text: "hi" },
        { conv: "c", to: "bob", text: "hi" },
        { conv: "c" },
        { conv: "c", text: 3 },
        { conv: 3, text: "hi" },
        null,
      ]) {
        await expect(call(table, "chat:send", bad)).rejects.toThrow();
      }
      expect(c.send).toHaveBeenCalledTimes(2);
    });

    it("chat:messages validates limit; list and markRead reach the service", async () => {
      const c = chat();
      const table = createDispatchTable(fakeDeps({ peopleChat: c }));
      await call(table, "chat:list");
      expect(c.list).toHaveBeenCalled();
      await call(table, "chat:messages", { conv: "c" });
      expect(c.messages).toHaveBeenLastCalledWith({ conv: "c" });
      await call(table, "chat:messages", { conv: "c", limit: 50 });
      expect(c.messages).toHaveBeenLastCalledWith({ conv: "c", limit: 50 });
      for (const bad of [
        { conv: "c", limit: 0 },
        { conv: "c", limit: 1.5 },
        { conv: "c", limit: "9" },
        {},
      ]) {
        await expect(call(table, "chat:messages", bad)).rejects.toThrow();
      }
      await call(table, "chat:markRead", { conv: "c" });
      expect(c.markRead).toHaveBeenCalledWith({ conv: "c" });
      // The split is opt-in: only a client that says "main" leaves threads alone.
      await call(table, "chat:markRead", { conv: "c", scope: "main" });
      expect(c.markRead).toHaveBeenLastCalledWith({ conv: "c", scope: "main" });
      await expect(call(table, "chat:markRead", { conv: "c", scope: "x" })).rejects.toThrow();
      await call(table, "chat:markThreadsRead", {});
      expect(c.markThreadsRead).toHaveBeenLastCalledWith({});
      await call(table, "chat:markThreadsRead", { conv: "c" });
      expect(c.markThreadsRead).toHaveBeenLastCalledWith({ conv: "c" });
      await expect(call(table, "chat:markRead", {})).rejects.toThrow();
      await call(table, "chat:messages", { conv: "c", thread: "t" });
      expect(c.messages).toHaveBeenLastCalledWith({ conv: "c", thread: "t" });
      await call(table, "chat:threads", {});
      expect(c.threads).toHaveBeenLastCalledWith({});
      await call(table, "chat:threads", { conv: "c", limit: 5 });
      expect(c.threads).toHaveBeenLastCalledWith({ conv: "c", limit: 5 });
      await expect(call(table, "chat:threads", { limit: 0 })).rejects.toThrow();
      await call(table, "chat:markThreadRead", { conv: "c", root: "r" });
      expect(c.markThreadRead).toHaveBeenCalledWith({ conv: "c", root: "r" });
      await expect(call(table, "chat:markThreadRead", { conv: "c" })).rejects.toThrow();
    });

    it("Activity log: lists with a filter, marks read, and reading a chat reads its lines", async () => {
      const c = chat();
      const activity = {
        list: vi.fn(() => ({ entries: [], unread: 2, extra: 1 })),
        unread: vi.fn(() => 2),
        markRead: vi.fn(() => 1),
        readConversation: vi.fn(),
        readThreads: vi.fn(),
        readCalls: vi.fn(),
      };
      const table = createDispatchTable(
        fakeDeps({ peopleChat: c as never, activity: activity as never }),
      );
      expect(await call(table, "collab:activity", {})).toEqual({
        entries: [],
        unread: 2,
        extra: 1,
      });
      await call(table, "collab:activity", { filter: "pr", limit: 5 });
      expect(activity.list).toHaveBeenLastCalledWith({ filter: "pr", limit: 5 });
      await call(table, "collab:activity", { filter: "task" });
      expect(activity.list).toHaveBeenLastCalledWith({ filter: "task" });
      await expect(call(table, "collab:activity", { filter: "x" })).rejects.toThrow();
      await expect(call(table, "collab:activity", { limit: 0 })).rejects.toThrow();
      await call(table, "collab:activityRead", { id: "a1" });
      expect(activity.markRead).toHaveBeenLastCalledWith({ id: "a1" });
      await call(table, "collab:activityRead", { all: true });
      expect(activity.markRead).toHaveBeenLastCalledWith({ all: true });
      await expect(call(table, "collab:activityRead", {})).rejects.toThrow();
      // Opening a thread reads its lines even with no unread message (a PR turn from polling).
      await call(table, "collab:activityRead", { conv: "c", thread: "r" });
      expect(activity.readConversation).toHaveBeenLastCalledWith({ conv: "c", thread: "r" });
      await call(table, "collab:activityRead", { conv: "c", thread: "" });
      expect(activity.readConversation).toHaveBeenLastCalledWith({ conv: "c", thread: "" });
      await call(table, "inbox:dismissCall", { key: "sara:call1" });
      expect(activity.readCalls).toHaveBeenCalledWith({ login: "sara" });
      await call(table, "collab:activity", { before: "a1" });
      expect(activity.list).toHaveBeenLastCalledWith({ before: "a1" });
    });

    it("Activity log: empty without a service", async () => {
      const table = createDispatchTable(fakeDeps({ peopleChat: chat() as never }));
      expect(await call(table, "collab:activity", {})).toEqual({
        entries: [],
        unread: 0,
        extra: 0,
      });
    });

    it("PR review threads: lists by filter, checks shapes before the service", async () => {
      const c = chat();
      const prs = {
        track: vi.fn(async () => undefined),
        setState: vi.fn(async () => ({ github: "ok" as const })),
      };
      const table = createDispatchTable(
        fakeDeps({ peopleChat: c as never, peoplePrs: prs as never }),
      );
      await call(table, "chat:prThreads", {});
      expect(c.prThreads).toHaveBeenLastCalledWith({});
      await call(table, "chat:prThreads", { filter: "me" });
      expect(c.prThreads).toHaveBeenLastCalledWith({ filter: "me" });
      await expect(call(table, "chat:prThreads", { filter: "x" })).rejects.toThrow();
      await call(table, "chat:prTrack", { conv: "c", root: "r", on: true });
      expect(prs.track).toHaveBeenCalledWith({ conv: "c", root: "r", on: true });
      await expect(call(table, "chat:prTrack", { conv: "c", root: "r" })).rejects.toThrow();
      await call(table, "chat:prSetState", {
        conv: "c",
        root: "r",
        state: "approved",
        onGithub: true,
      });
      expect(prs.setState).toHaveBeenLastCalledWith({
        conv: "c",
        root: "r",
        state: "approved",
        onGithub: true,
      });
      // A phone's request never submits on GitHub.
      await callAs(table, REMOTE_ORIGIN, "chat:prSetState", {
        conv: "c",
        root: "r",
        state: "approved",
        onGithub: true,
      });
      expect(prs.setState).toHaveBeenLastCalledWith({ conv: "c", root: "r", state: "approved" });
      await call(table, "chat:prSetState", { conv: "c", root: "r", state: "fixed" });
      expect(prs.setState).toHaveBeenLastCalledWith({ conv: "c", root: "r", state: "fixed" });
      await expect(
        call(table, "chat:prSetState", { conv: "c", root: "r", state: "nope" }),
      ).rejects.toThrow();
      await expect(
        call(table, "chat:prSetState", {
          conv: "c",
          root: "r",
          state: "approved",
          onGithub: "yes",
        }),
      ).rejects.toThrow();
    });

    it("beta 2 chat ops check their shapes before the service", async () => {
      const c = chat();
      const table = createDispatchTable(fakeDeps({ peopleChat: c }));
      await call(table, "chat:react", { conv: "c", id: "i", emoji: "👍", on: true });
      expect(c.react).toHaveBeenLastCalledWith({ conv: "c", id: "i", emoji: "👍", on: true });
      await call(table, "chat:edit", { conv: "c", id: "i", text: "new" });
      expect(c.edit).toHaveBeenLastCalledWith({ conv: "c", id: "i", text: "new" });
      await call(table, "chat:delete", { conv: "c", id: "i" });
      expect(c.remove).toHaveBeenLastCalledWith({ conv: "c", id: "i" });
      await call(table, "chat:pin", { conv: "c", id: "i", on: false });
      expect(c.pin).toHaveBeenLastCalledWith({ conv: "c", id: "i", on: false });
      await call(table, "chat:send", { conv: "c", text: "r", thread: "p" });
      expect(c.send).toHaveBeenLastCalledWith({ conv: "c", text: "r", thread: "p" });
      await call(table, "chat:schedule", { to: "bob", text: "later", sendAt: 5 });
      expect(c.schedule).toHaveBeenLastCalledWith({ to: "bob", text: "later", sendAt: 5 });
      for (const [ch, bad] of [
        ["chat:react", { conv: "c", id: "i", emoji: "👍", on: "yes" }],
        ["chat:react", { conv: "c", id: "i", emoji: "x".repeat(65), on: true }],
        ["chat:edit", { conv: "c", id: "i", text: 5 }],
        ["chat:delete", { conv: "c" }],
        ["chat:pin", { conv: "c", id: "i" }],
        ["chat:schedule", { to: "bob", text: "x", sendAt: "soon" }],
        ["chat:schedule", { to: "bob", text: "x", whenOnline: "yes" }],
        ["chat:send", { conv: "c", text: "x", thread: 3 }],
      ] as const) {
        await expect(call(table, ch, bad)).rejects.toThrow();
      }
    });

    it("beta 5: offline calls and notification preferences check their shapes", async () => {
      const c = chat();
      const prefs = {
        previews: vi.fn(() => true),
        sounds: vi.fn(() => false),
        volume: vi.fn(() => 55),
        timeFormat: vi.fn(() => "12h" as const),
        set: vi.fn(async () => true),
      };
      const notifyOnline = vi.fn(() => true);
      const table = createDispatchTable(
        fakeDeps({ peopleChat: c, chatPrefs: prefs, notifyOnline }),
      );
      await call(table, "chat:offlineCall", { to: "bob", kind: "video" });
      expect(c.offlineCall).toHaveBeenCalledWith({ to: "bob", kind: "video" });
      await expect(call(table, "chat:offlineCall", { to: "bob", kind: "phone" })).rejects.toThrow();
      expect(await call(table, "chat:prefs")).toEqual({
        previews: true,
        sounds: false,
        images: true,
        volume: 55,
        timeFormat: "12h",
      });
      await call(table, "chat:setPrefs", { images: false });
      expect(prefs.set).toHaveBeenCalledWith({ images: false });
      await expect(call(table, "chat:setPrefs", { images: "no" })).rejects.toThrow();
      await call(table, "chat:setPrefs", { sounds: true });
      expect(prefs.set).toHaveBeenCalledWith({ sounds: true });
      await call(table, "chat:setPrefs", { volume: 30, timeFormat: "24h" });
      expect(prefs.set).toHaveBeenCalledWith({ volume: 30, timeFormat: "24h" });
      await expect(call(table, "chat:setPrefs", { sounds: "yes" })).rejects.toThrow();
      for (const volume of [-1, 101, 40.5, "40"]) {
        await expect(call(table, "chat:setPrefs", { volume })).rejects.toThrow();
      }
      await expect(call(table, "chat:setPrefs", { timeFormat: "13h" })).rejects.toThrow();
      expect(await call(table, "collab:notifyOnline", { login: "bob", on: true })).toEqual({
        on: true,
      });
      await expect(call(table, "collab:notifyOnline", { login: "bob" })).rejects.toThrow();
    });

    it("inbox:dismissCall takes a caller:call key only", async () => {
      const list: string[] = [];
      const inboxDismissed = {
        list: vi.fn(() => [...list]),
        add: vi.fn((k: string) => {
          list.push(k);
          return [...list];
        }),
      };
      const table = createDispatchTable(fakeDeps({ inboxDismissed }));
      expect(await call(table, "inbox:dismissCall", { key: "gaber:c1" })).toEqual(["gaber:c1"]);
      expect(await call(table, "inbox:dismissedCalls")).toEqual(["gaber:c1"]);
      for (const key of ["", "x", "../x:y", "a:b c", 5]) {
        await expect(call(table, "inbox:dismissCall", { key })).rejects.toThrow();
      }
    });

    it("chat:createGroup takes up to 4 logins and an optional string title", async () => {
      const c = chat();
      const table = createDispatchTable(fakeDeps({ peopleChat: c }));
      await call(table, "chat:createGroup", { members: ["a", "b"], title: "t" });
      expect(c.createGroup).toHaveBeenLastCalledWith({ members: ["a", "b"], title: "t" });
      for (const bad of [
        { members: "a" },
        { members: ["a", ""] },
        { members: ["a", 3] },
        { members: ["a", "b", "c", "d", "e"] },
        { members: ["a"], title: 5 },
      ]) {
        await expect(call(table, "chat:createGroup", bad)).rejects.toThrow();
      }
    });

    it("files:media: a phone always reads one bounded range; the laptop may read the whole file", async () => {
      const f = files();
      const table = createDispatchTable(fakeDeps({ peopleFiles: f }));
      await callAs(table, REMOTE_ORIGIN, "files:media", { xfer: "x" });
      expect(f.media).toHaveBeenLastCalledWith({ xfer: "x", length: 512 * 1024 });
      await callAs(table, REMOTE_ORIGIN, "files:media", { xfer: "x", offset: 4096, length: 100 });
      expect(f.media).toHaveBeenLastCalledWith({ xfer: "x", offset: 4096, length: 100 });
      await call(table, "files:media", { xfer: "x" });
      expect(f.media).toHaveBeenLastCalledWith({ xfer: "x" });
    });

    it("files:offerUpload sends this device's own staged upload, then releases it", async () => {
      const f = files();
      const ID = "a".repeat(32);
      const resolve = vi.fn(async () => ({
        bytes: new Uint8Array([1, 2, 3]),
        name: "cat.jpg",
        contentType: "image/jpeg",
      }));
      const release = vi.fn(async () => undefined);
      const uploads = { readJson: vi.fn(), resolve, release } as never;
      const table = createDispatchTable(fakeDeps({ peopleFiles: f, uploads }));
      await callAs(table, REMOTE_ORIGIN, "files:offerUpload", {
        conv: "c",
        uploadId: ID,
        voice: true,
      });
      // The owner is the authenticated device, never a value from the arguments.
      expect(resolve).toHaveBeenCalledWith("d1", ID);
      expect(f.offerBytes).toHaveBeenCalledWith({
        conv: "c",
        name: "cat.jpg",
        bytes: new Uint8Array([1, 2, 3]),
        voice: true,
      });
      expect(release).toHaveBeenCalledWith("d1", ID);
      await callAs(table, REMOTE_ORIGIN, "files:offerUpload", {
        conv: "c",
        uploadId: ID,
        thread: "m1",
      });
      expect(f.offerBytes).toHaveBeenLastCalledWith({
        conv: "c",
        name: "cat.jpg",
        bytes: new Uint8Array([1, 2, 3]),
        thread: "m1",
      });
      // A desktop origin has files:offer; a bad id, a gone upload, a bad flag are refused.
      await expect(call(table, "files:offerUpload", { conv: "c", uploadId: ID })).rejects.toThrow();
      await expect(
        callAs(table, REMOTE_ORIGIN, "files:offerUpload", { conv: "c", uploadId: "../x" }),
      ).rejects.toThrow();
      await expect(
        callAs(table, REMOTE_ORIGIN, "files:offerUpload", {
          conv: "c",
          uploadId: ID,
          voice: "yes",
        }),
      ).rejects.toThrow();
      resolve.mockResolvedValueOnce(undefined as never);
      await expect(
        callAs(table, REMOTE_ORIGIN, "files:offerUpload", { conv: "c", uploadId: ID }),
      ).rejects.toThrow();
      expect(f.offerBytes).toHaveBeenCalledTimes(2);
    });

    it("files:offerData sends pasted bytes, into a thread when given, within the size limit", async () => {
      const f = files();
      const table = createDispatchTable(fakeDeps({ peopleFiles: f }));
      const data = Buffer.from([1, 2, 3, 4]).toString("base64");
      await call(table, "files:offerData", { conv: "c", name: "shot.png", data });
      expect(f.offerBytes).toHaveBeenLastCalledWith({
        conv: "c",
        name: "shot.png",
        bytes: new Uint8Array([1, 2, 3, 4]),
      });
      await call(table, "files:offerData", { conv: "c", name: "shot.png", data, thread: "m1" });
      expect(f.offerBytes).toHaveBeenLastCalledWith({
        conv: "c",
        name: "shot.png",
        bytes: new Uint8Array([1, 2, 3, 4]),
        thread: "m1",
      });
      // Not base64, empty, too long (refused before decoding), a bad name or thread.
      for (const bad of [
        { conv: "c", name: "a", data: "not base64!" },
        { conv: "c", name: "a", data: "" },
        { conv: "c", name: "a", data: "A".repeat(35 * 1024 * 1024) },
        { conv: "c", name: "a".repeat(256), data },
        { conv: "c", name: 7, data },
        { conv: "c", name: "a", data, thread: "" },
        { name: "a", data },
      ]) {
        await expect(call(table, "files:offerData", bad)).rejects.toThrow();
      }
      expect(f.offerBytes).toHaveBeenCalledTimes(2);
    });

    it("files:offerData takes a 20 MiB file as ordered chunks, each under the daemon's frame", async () => {
      const f = files();
      const table = createDispatchTable(fakeDeps({ peopleFiles: f }));
      expect(OFFER_DATA_CHUNK_BASE64).toBeLessThan(MAX_CONTROL_FRAME_BYTES - 1024);
      const chunk = (n: number): string => Buffer.alloc(n, 7).toString("base64");
      const size = 8 * 1024 * 1024 - 2;
      const rest = 20 * 1024 * 1024 - 2 * size;
      const part = (index: number, last: boolean) => ({ id: "u1", index, last });
      await call(table, "files:offerData", {
        conv: "c",
        name: "big.bin",
        data: chunk(size),
        part: part(0, false),
      });
      await call(table, "files:offerData", {
        conv: "c",
        name: "big.bin",
        data: chunk(size),
        part: part(1, false),
      });
      expect(f.offerBytes).not.toHaveBeenCalled();
      await call(table, "files:offerData", {
        conv: "c",
        name: "big.bin",
        data: chunk(rest),
        part: part(2, true),
        thread: "m1",
      });
      expect(f.offerBytes).toHaveBeenCalledTimes(1);
      const sent = (f.offerBytes.mock.calls as unknown as unknown[][])[0]?.[0] as {
        bytes: Uint8Array;
        thread?: string;
      };
      expect(sent.bytes.byteLength).toBe(20 * 1024 * 1024);
      expect(sent.thread).toBe("m1");
      // A single call over the cap, a chunk out of order, and a total over 25 MiB are refused.
      await expect(
        call(table, "files:offerData", {
          conv: "c",
          name: "x",
          data: "A".repeat(OFFER_DATA_CHUNK_BASE64 + 4),
        }),
      ).rejects.toThrow();
      await expect(
        call(table, "files:offerData", {
          conv: "c",
          name: "x",
          data: chunk(3),
          part: part(1, true),
        }),
      ).rejects.toThrow();
      for (let i = 0; i < 4; i++) {
        const r = call(table, "files:offerData", {
          conv: "c",
          name: "x",
          data: chunk(size),
          part: { id: "u2", index: i, last: false },
        });
        if (i < 3) await r;
        else await expect(r).rejects.toThrow();
      }
      expect(f.offerBytes).toHaveBeenCalledTimes(1);
    });

    it("files channels need their string ids", async () => {
      const f = files();
      const table = createDispatchTable(fakeDeps({ peopleFiles: f }));
      await call(table, "files:offer", { conv: "c", path: "/tmp/a" });
      expect(f.offer).toHaveBeenCalledWith({ conv: "c", path: "/tmp/a" });
      await call(table, "files:offer", { conv: "c", path: "/tmp/a", thread: "m1" });
      expect(f.offer).toHaveBeenLastCalledWith({ conv: "c", path: "/tmp/a", thread: "m1" });
      await call(table, "files:offerClip", {
        conv: "c",
        kind: "voice",
        data: "AAAA",
        thread: "m1",
      });
      expect(f.offerClip).toHaveBeenLastCalledWith({
        conv: "c",
        kind: "voice",
        data: "AAAA",
        thread: "m1",
      });
      await expect(
        call(table, "files:offer", { conv: "c", path: "/tmp/a", thread: "" }),
      ).rejects.toThrow();
      await call(table, "files:accept", { xfer: "x" });
      expect(f.accept).toHaveBeenCalledWith({ xfer: "x" });
      await call(table, "files:decline", { xfer: "x" });
      expect(f.decline).toHaveBeenCalledWith({ xfer: "x" });
      await call(table, "files:list");
      expect(f.list).toHaveBeenLastCalledWith({});
      await call(table, "files:list", { conv: "c" });
      expect(f.list).toHaveBeenLastCalledWith({ conv: "c" });
      await expect(call(table, "files:offer", { conv: "c" })).rejects.toThrow();
      await expect(call(table, "files:accept", {})).rejects.toThrow();
      await expect(call(table, "files:decline", { xfer: 1 })).rejects.toThrow();
      await expect(call(table, "files:list", { conv: "" })).rejects.toThrow();
    });
  });

  describe("rooms channels", () => {
    const rooms = () => ({
      list: vi.fn(async () => ({ rooms: [] })),
      join: vi.fn(async () => ({ ok: true as const })),
      leave: vi.fn(async () => undefined),
      messages: vi.fn(async () => ({
        messages: [],
        people: [],
        stale: false,
        status: "ready" as const,
      })),
      create: vi.fn(async () => ({ roomId: "0".repeat(32) })),
      post: vi.fn(async () => ({ seq: 1 })),
      tasks: vi.fn(async () => ({ tasks: [], people: [], stale: false, status: "ready" as const })),
      refreshIndex: vi.fn(),
      onReply: vi.fn(),
      restore: vi.fn(async () => undefined),
      reconcile: vi.fn(async () => undefined),
      refresh: vi.fn(),
      close: vi.fn(),
    });
    const key = "github.com/o/app";

    it("rooms:list, join and leave reach rooms-remote; join and leave need strings", async () => {
      const r = rooms();
      const table = createDispatchTable(fakeDeps({ rooms: r }));
      expect(await call(table, "rooms:list")).toEqual({ rooms: [] });
      // A list also asks joined hosts for their rooms (room-list, throttled in rooms-remote).
      expect(r.refreshIndex).toHaveBeenCalledTimes(1);
      await call(table, "rooms:join", { projectKey: key, host: "bob" });
      expect(r.join).toHaveBeenCalledWith({ projectKey: key, host: "bob" });
      await call(table, "rooms:leave", { projectKey: key, host: "bob" });
      expect(r.leave).toHaveBeenCalledWith({ projectKey: key, host: "bob" });
      await expect(call(table, "rooms:join", { projectKey: key })).rejects.toThrow();
      await expect(call(table, "rooms:leave", { host: "bob" })).rejects.toThrow();
    });

    it("rooms:messages passes host and since only when valid", async () => {
      const r = rooms();
      const table = createDispatchTable(fakeDeps({ rooms: r }));
      const roomId = "0".repeat(32);
      await call(table, "rooms:messages", { projectKey: key, roomId });
      expect(r.messages).toHaveBeenLastCalledWith({ projectKey: key, roomId });
      await call(table, "rooms:messages", { projectKey: key, roomId, host: "bob", since: 4 });
      expect(r.messages).toHaveBeenLastCalledWith({
        projectKey: key,
        roomId,
        host: "bob",
        since: 4,
      });
      for (const bad of [{ since: "1" }, { since: 1.5 }, { host: "" }, { host: 3 }]) {
        await expect(
          call(table, "rooms:messages", { projectKey: key, roomId, ...bad }),
        ).rejects.toThrow();
      }
      await expect(call(table, "rooms:messages", { projectKey: key })).rejects.toThrow();
    });

    it("rooms:create, post and tasks validate their input before rooms-remote", async () => {
      const r = rooms();
      const table = createDispatchTable(fakeDeps({ rooms: r }));
      const roomId = "0".repeat(32);
      await call(table, "rooms:create", { projectKey: key, title: "design" });
      expect(r.create).toHaveBeenCalledWith({ projectKey: key, title: "design" });
      await call(table, "rooms:post", { projectKey: key, roomId, text: "hi" });
      expect(r.post).toHaveBeenLastCalledWith({ projectKey: key, roomId, text: "hi" });
      await call(table, "rooms:post", { projectKey: key, roomId, host: "bob", text: "hi" });
      expect(r.post).toHaveBeenLastCalledWith({ projectKey: key, roomId, host: "bob", text: "hi" });
      await call(table, "rooms:tasks", { projectKey: key, roomId, host: "bob" });
      expect(r.tasks).toHaveBeenLastCalledWith({ projectKey: key, roomId, host: "bob" });
      for (const [ch, bad] of [
        ["rooms:create", { projectKey: key }],
        ["rooms:create", { projectKey: key, title: 5 }],
        ["rooms:post", { projectKey: key, roomId }],
        ["rooms:post", { projectKey: key, roomId, text: "x".repeat(8001) }],
        ["rooms:post", { projectKey: key, roomId, text: "hi", host: "" }],
        ["rooms:post", { projectKey: key, roomId: "x", text: "hi" }],
        ["rooms:tasks", { projectKey: key }],
        ["rooms:tasks", { projectKey: key, roomId, host: 3 }],
      ] as const) {
        await expect(call(table, ch, bad)).rejects.toThrow();
      }
      expect(r.create).toHaveBeenCalledTimes(1);
      expect(r.post).toHaveBeenCalledTimes(2);
      expect(r.tasks).toHaveBeenCalledTimes(1);
    });
  });

  describe("work channels (B3)", () => {
    const work = () => ({
      snapshot: vi.fn(() => ({ cards: [], outgoing: [], shares: [], viewing: [] })),
      approve: vi.fn(async () => ({ ok: true as const })),
      reject: vi.fn(async () => ({ ok: true as const })),
      sendReply: vi.fn(async () => ({ ok: true as const })),
      refreshReply: vi.fn(async () => ({ ok: true as const })),
      sendMessage: vi.fn(async () => ({ ok: true as const })),
      request: vi.fn(async () => ({ ok: true as const })),
      proposeEdit: vi.fn(async () => ({ ok: true as const })),
      shareStart: vi.fn(async () => ({ ok: true as const })),
      shareStop: vi.fn(async () => ({ ok: true as const })),
      viewing: vi.fn(() => []),
      body: vi.fn(() => ({ id: "card-0001", text: "hi" })),
    });

    it("forwards each work channel's input to the work service", async () => {
      const w = work();
      const table = createDispatchTable(fakeDeps({ work: w as never }));
      expect(await call(table, "work:cards")).toEqual({
        cards: [],
        outgoing: [],
        shares: [],
        viewing: [],
      });
      await call(table, "work:approve", { id: "card-0001", editedDiff: "x" });
      expect(w.approve).toHaveBeenCalledWith(
        { id: "card-0001", editedDiff: "x" },
        { remote: false },
      );
      await callAs(table, REMOTE_ORIGIN, "work:reject", { id: "card-0001" });
      expect(w.reject).toHaveBeenCalledWith({ id: "card-0001" });
      await callAs(table, REMOTE_ORIGIN, "work:sendReply", { id: "card-0001", rev: 2 });
      expect(w.sendReply).toHaveBeenCalledWith({ id: "card-0001", rev: 2 });
      await callAs(table, REMOTE_ORIGIN, "work:refreshReply", { id: "card-0001" });
      expect(w.refreshReply).toHaveBeenCalledWith({ id: "card-0001" });
      await call(table, "work:sendMessage", { login: "bob", project: "p", text: "hi" });
      expect(w.sendMessage).toHaveBeenCalledWith({ login: "bob", project: "p", text: "hi" });
      await call(table, "work:request", { login: "bob", project: "p", text: "hi" });
      expect(w.request).toHaveBeenCalledWith({ login: "bob", project: "p", text: "hi" });
      await call(table, "work:proposeEdit", { login: "bob", project: "p", title: "t", diff: "d" });
      expect(w.proposeEdit).toHaveBeenCalledWith({
        login: "bob",
        project: "p",
        title: "t",
        diff: "d",
      });
      await call(table, "work:shareStart", { login: "bob", sessionId: "s1" });
      expect(w.shareStart).toHaveBeenCalledWith({ login: "bob", sessionId: "s1" });
      await callAs(table, REMOTE_ORIGIN, "work:shareStop", { id: "share-001" });
      expect(w.shareStop).toHaveBeenCalledWith({ id: "share-001" });
      expect(await callAs(table, REMOTE_ORIGIN, "work:viewing", { id: "share-001" })).toEqual([]);
      expect(w.viewing).toHaveBeenCalledWith({ id: "share-001" });
      expect(await callAs(table, REMOTE_ORIGIN, "work:body", { id: "card-0001" })).toEqual({
        id: "card-0001",
        text: "hi",
      });
      expect(w.body).toHaveBeenCalledWith({ id: "card-0001" });
    });

    // [bite-proof: let a phone edit the diff it approves]
    it("work:approve refuses an edited diff from a remote origin", async () => {
      const w = work();
      const table = createDispatchTable(fakeDeps({ work: w as never }));
      await expect(
        callAs(table, REMOTE_ORIGIN, "work:approve", { id: "card-0001", editedDiff: "x" }),
      ).rejects.toThrow(/desktop-only/);
      expect(w.approve).not.toHaveBeenCalled();
      await callAs(table, REMOTE_ORIGIN, "work:approve", { id: "card-0001" });
      // I2: the service knows a phone asked, so a sensitive diff is refused there.
      expect(w.approve).toHaveBeenCalledWith({ id: "card-0001" }, { remote: true });
    });
  });

  describe("coedit channels", () => {
    const status = { owned: [], joined: [], invitations: [] };
    const coedit = () => ({
      status: vi.fn(() => status),
      start: vi.fn(async () => ({ ok: true as const, sid: "s1" })),
      invite: vi.fn(async () => ({ ok: true as const })),
      kick: vi.fn(async () => ({ ok: true })),
      end: vi.fn(async () => ({ ok: true })),
      join: vi.fn(async () => ({ ok: true as const })),
      leave: vi.fn(async () => ({ ok: true })),
    });

    it("coedit:status reads the session state, for the desktop and a phone alike", async () => {
      const c = coedit();
      const table = createDispatchTable(fakeDeps({ coedit: c as never }));
      expect(await call(table, "coedit:status")).toEqual(status);
      expect(await callAs(table, REMOTE_ORIGIN, "coedit:status")).toEqual(status);
    });

    it("coedit:start takes a project and either 'open' or a list of paths", async () => {
      const c = coedit();
      const table = createDispatchTable(fakeDeps({ coedit: c as never }));
      expect(await call(table, "coedit:start", { project: "app", files: "open" })).toEqual({
        ok: true,
        sid: "s1",
      });
      expect(c.start).toHaveBeenLastCalledWith({ project: "app", files: "open" });
      await call(table, "coedit:start", { project: "app", files: ["a.ts", "src/b.ts"] });
      expect(c.start).toHaveBeenLastCalledWith({ project: "app", files: ["a.ts", "src/b.ts"] });
      for (const bad of [
        { files: "open" },
        { project: "app" },
        { project: "app", files: "all" },
        { project: "app", files: ["a", 3] },
        { project: "app", files: [""] },
        { project: "app", files: Array.from({ length: 65 }, (_, i) => `f${i}`) },
        { project: "app", files: ["x".repeat(4097)] },
      ]) {
        await expect(call(table, "coedit:start", bad)).rejects.toThrow();
      }
      expect(c.start).toHaveBeenCalledTimes(2);
    });

    it("invite, kick, end, join and leave need their strings", async () => {
      const c = coedit();
      const table = createDispatchTable(fakeDeps({ coedit: c as never }));
      await call(table, "coedit:invite", { sid: "s1", login: "bob" });
      expect(c.invite).toHaveBeenCalledWith({ sid: "s1", login: "bob" });
      await call(table, "coedit:kick", { sid: "s1", login: "bob" });
      expect(c.kick).toHaveBeenCalledWith({ sid: "s1", login: "bob" });
      await callAs(table, REMOTE_ORIGIN, "coedit:end", { sid: "s1" });
      expect(c.end).toHaveBeenCalledWith({ sid: "s1" });
      await call(table, "coedit:join", { sid: "s2" });
      expect(c.join).toHaveBeenCalledWith({ sid: "s2" });
      await call(table, "coedit:leave", { sid: "s2" });
      expect(c.leave).toHaveBeenCalledWith({ sid: "s2" });
      await expect(call(table, "coedit:invite", { sid: "s1" })).rejects.toThrow();
      await expect(call(table, "coedit:kick", { login: "bob" })).rejects.toThrow();
      for (const ch of ["coedit:end", "coedit:join", "coedit:leave"]) {
        await expect(call(table, ch, {})).rejects.toThrow();
        await expect(call(table, ch, { sid: 7 })).rejects.toThrow();
      }
    });
  });

  it("collab:createInvite forwards ttlDays and rejects a non-number", async () => {
    const c = collab();
    const table = createDispatchTable(fakeDeps({ collab: c }));
    await call(table, "collab:createInvite", { ttlDays: 3 });
    expect(c.createInvite).toHaveBeenCalledWith({ ttlDays: 3 });
    await expect(call(table, "collab:createInvite", { ttlDays: "x" })).rejects.toThrow();
  });
});

describe("dispatch table: remote controls", () => {
  it("remote:status reads the controls' status", async () => {
    const status = {
      enabled: true,
      listening: {
        host: "127.0.0.1",
        port: 4100,
        fingerprint: "ab",
        certificate: { source: "self-signed" as const, hostname: undefined },
      },
      pairing: { kind: "closed" as const },
      devices: [],
      problem: undefined,
      sidecarProxy: "off" as const,
      tailnet: { kind: "off" as const },
    };
    const deps = fakeDeps({ remote: { ...fakeDeps().remote, status: vi.fn(() => status) } });
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:status")).toBe(status);
  });

  it("remote:pair maps each of the three outcomes", async () => {
    for (const [outcome, expected] of [
      ["opened", { ok: true, value: undefined }],
      ["disabled", { ok: false, text: MESSAGES.remotePairingDisabled("en"), language: "en" }],
      ["unavailable", { ok: false, text: MESSAGES.remotePairingUnavailable("en"), language: "en" }],
    ] as const) {
      const deps = fakeDeps({
        remote: { ...fakeDeps().remote, openPairing: vi.fn(async () => outcome) },
      });
      const table = createDispatchTable(deps);
      const result = await call(table, "remote:pair");
      expect(result).toEqual(expected);
    }
  });

  it("remote:pair says why the bridge is not up when that is known", async () => {
    const { remote } = fakeDeps();
    const deps = fakeDeps({
      remote: {
        ...remote,
        openPairing: vi.fn(async () => "unavailable" as const),
        status: vi.fn(() => ({ ...remote.status(), problem: "listen-failed" as const })),
      },
    });
    expect(await call(createDispatchTable(deps), "remote:pair")).toEqual({
      ok: false,
      text: "Could not open the listening port. Another program may be using it.",
      language: "en",
    });
  });

  it("remote:cancelPair forwards to the controls", async () => {
    const deps = fakeDeps();
    await call(createDispatchTable(deps), "remote:cancelPair");
    expect(deps.remote.cancelPairing).toHaveBeenCalledTimes(1);
  });

  // A phone can never reach this channel (desktop-only), but the argument
  // coercion is exactly as strict as every other boundary here.
  it('remote:decidePair("id","yes") is ignored: decidePairing is only called for a real boolean', async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:decidePair", "id", "yes")).toBe(false);
    expect(deps.remote.decidePairing).not.toHaveBeenCalled();
    await call(table, "remote:decidePair", "id", true);
    expect(deps.remote.decidePairing).toHaveBeenCalledWith("id", true);
  });

  it("remote:decidePair returns whether the decision reached a live request", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    vi.mocked(deps.remote.decidePairing).mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(await call(table, "remote:decidePair", "live", true)).toBe(true);
    expect(await call(table, "remote:decidePair", "gone", true)).toBe(false);
  });

  it("remote:revoke refuses a non-string id with invalidArgument", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const result = await call(table, "remote:revoke", 7);
    expect(result).toEqual(invalidArgument("en"));
    expect(deps.remote.revoke).not.toHaveBeenCalled();
  });

  it("remote:revoke reports remoteRevokeFailed when the controls answer false", async () => {
    const deps = fakeDeps({
      remote: { ...fakeDeps().remote, revoke: vi.fn(async () => false) },
    });
    const table = createDispatchTable(deps);
    const result = await call(table, "remote:revoke", "d1");
    expect(result).toEqual({
      ok: false,
      text: MESSAGES.remoteRevokeFailed("en"),
      language: "en",
    });
  });

  it("remote:revoke returns ok on a true revoke", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:revoke", "d1")).toEqual({ ok: true, value: undefined });
    expect(deps.remote.revoke).toHaveBeenCalledWith("d1");
  });
});

describe("dispatch table: owner account (Phase 0)", () => {
  it("remote:ownerStatus reads the controls' owner status", async () => {
    const deps = fakeDeps();
    expect(await call(createDispatchTable(deps), "remote:ownerStatus")).toEqual({
      hasPassword: false,
      passkeys: [],
    });
  });

  it("remote:setOwnerPassword forwards (current, next), treating a null current as none", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:setOwnerPassword", null, "a long new password")).toEqual({
      ok: true,
    });
    expect(deps.remote.setOwnerPassword).toHaveBeenLastCalledWith(undefined, "a long new password");
    await call(table, "remote:setOwnerPassword", "old password!", "a long new password");
    expect(deps.remote.setOwnerPassword).toHaveBeenLastCalledWith(
      "old password!",
      "a long new password",
    );
  });

  it("remote:setOwnerPassword refuses non-string arguments and a remote origin without forwarding", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:setOwnerPassword", undefined, 7)).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(await call(table, "remote:setOwnerPassword", 7, "a long new password")).toEqual({
      ok: false,
      code: "unavailable",
    });
    expect(
      await callAs(table, REMOTE_ORIGIN, "remote:setOwnerPassword", undefined, "a long password"),
    ).toEqual({ ok: false, code: "unavailable" });
    expect(deps.remote.setOwnerPassword).not.toHaveBeenCalled();
  });

  it("remote:deletePasskey forwards a string id, reports a failure bilingually, and refuses a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:deletePasskey", "cred")).toEqual({
      ok: true,
      value: undefined,
    });
    expect(deps.remote.deletePasskey).toHaveBeenCalledWith("cred");
    expect(await call(table, "remote:deletePasskey", 7)).toEqual(invalidArgument("en"));
    expect(await callAs(table, REMOTE_ORIGIN, "remote:deletePasskey", "cred")).toEqual(
      invalidArgument("en"),
    );
    expect(deps.remote.deletePasskey).toHaveBeenCalledTimes(1);

    vi.mocked(deps.remote.deletePasskey).mockResolvedValueOnce(false);
    expect(await call(table, "remote:deletePasskey", "cred")).toEqual({
      ok: false,
      text: MESSAGES.remoteOwnerPasskeyDeleteFailed("en"),
      language: "en",
    });
  });

  it("remote:signOutEverywhere forwards from the desktop and does nothing from a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    await callAs(table, REMOTE_ORIGIN, "remote:signOutEverywhere");
    expect(deps.remote.signOutEverywhere).not.toHaveBeenCalled();
    await call(table, "remote:signOutEverywhere");
    expect(deps.remote.signOutEverywhere).toHaveBeenCalledTimes(1);
  });
});

describe("dispatch table: remote:openWebClient (Phase 1)", () => {
  const ORIGIN = "https://laptop.tail1234.ts.net:7718";
  const webOn = (pairing: RemoteStatus["pairing"] = { kind: "closed" }): RemoteStatus => ({
    enabled: true,
    listening: undefined,
    pairing,
    devices: [],
    problem: undefined,
    sidecarProxy: "off",
    tailnet: { kind: "off" },
    web: { kind: "on", port: 7718, origin: ORIGIN },
  });

  it("opens the web client's root URL in the system browser", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.remote.status).mockReturnValue(webOn());
    const table = createDispatchTable(deps);

    expect(await call(table, "remote:openWebClient")).toBe(true);
    expect(deps.openExternal).toHaveBeenCalledWith(`${ORIGIN}/`);
  });

  it("opens the browser pairing link while a pairing window is open", async () => {
    const deps = fakeDeps();
    const webUri = `${ORIGIN}/pair#v=2`;
    vi.mocked(deps.remote.status).mockReturnValue(
      webOn({ kind: "open", uri: "jarvis://pair?v=2", expiresAt: 1, webUri }),
    );
    const table = createDispatchTable(deps);

    expect(await call(table, "remote:openWebClient")).toBe(true);
    expect(deps.openExternal).toHaveBeenCalledWith(webUri);
  });

  it("opens nothing while web is not on, and nothing for a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    expect(await call(table, "remote:openWebClient")).toBe(false);

    vi.mocked(deps.remote.status).mockReturnValue(webOn());
    expect(await callAs(table, REMOTE_ORIGIN, "remote:openWebClient")).toBe(false);
    expect(deps.openExternal).not.toHaveBeenCalled();
  });

  it("ignores any URL passed as an argument", async () => {
    const deps = fakeDeps();
    vi.mocked(deps.remote.status).mockReturnValue(webOn());
    const table = createDispatchTable(deps);

    await call(table, "remote:openWebClient", "file:///etc/passwd");
    expect(deps.openExternal).toHaveBeenCalledWith(`${ORIGIN}/`);
  });
});

describe("dispatch table: remote:tailscaleCert", () => {
  it("on success, writes remote.tls and sidecarProxy:true through writeConfig and returns the certificate result", async () => {
    const writeConfig = vi.fn(async (_update: (current: JarvisConfig) => JarvisConfig) => ({
      ok: true as const,
    }));
    const deps = fakeDeps({ writeConfig });
    const table = createDispatchTable(deps);

    const result = await call(table, "remote:tailscaleCert");

    expect(result).toEqual({
      ok: true,
      certPath: "/x/.config/jarvis/tls/m.crt",
      keyPath: "/x/.config/jarvis/tls/m.key",
      name: "m.tailnet.ts.net",
    });
    expect(writeConfig).toHaveBeenCalledTimes(1);
    const update = writeConfig.mock.calls[0]![0] as (current: unknown) => unknown;
    const current = {
      remote: { enabled: true, bindAddress: "100.1.2.3", port: 1, sidecarProxy: false, tls: {} },
    };
    expect(update(current)).toEqual({
      remote: {
        enabled: true,
        bindAddress: "100.1.2.3",
        port: 1,
        sidecarProxy: true,
        tls: { certPath: "/x/.config/jarvis/tls/m.crt", keyPath: "/x/.config/jarvis/tls/m.key" },
      },
    });
  });

  it("when obtaining the certificate fails, returns that failure and never calls writeConfig", async () => {
    const writeConfig = vi.fn(async () => ({ ok: true as const }));
    const deps = fakeDeps({
      writeConfig,
      tailscaleCert: {
        obtain: vi.fn(async () => ({
          ok: false as const,
          kind: "not-connected" as const,
          detail: "Tailscale is not connected",
        })),
      },
    });
    const table = createDispatchTable(deps);

    const result = await call(table, "remote:tailscaleCert");

    expect(result).toEqual({
      ok: false,
      kind: "not-connected",
      detail: "Tailscale is not connected",
    });
    expect(writeConfig).not.toHaveBeenCalled();
  });

  it("when the certificate was obtained but writeConfig fails, reports kind: failed with the write's own detail", async () => {
    const deps = fakeDeps({
      writeConfig: vi.fn(async () => ({ ok: false as const, detail: "validation failed" })),
    });
    const table = createDispatchTable(deps);

    const result = await call(table, "remote:tailscaleCert");

    expect(result).toEqual({ ok: false, kind: "failed", detail: "validation failed" });
  });
});

describe("dispatch table: the Tailscale access switch", () => {
  const CERT = { certPath: "/cfg/tls/m.crt", keyPath: "/cfg/tls/m.key" };
  const TAILSCALE_IPS = ["100.84.17.203", "fd7a:115c:a1e0::1"];
  const BRIDGE_PORT = 7717;
  const WEB_PORT = 7718;
  const PASSWORD_SET = { hasPassword: true, passkeys: [] };

  /** A fake jarvis.yaml behind writeConfig, and every outside step in order. */
  function harness(options: {
    remote?: Partial<RemoteConfig>;
    fileRemote?: Partial<RemoteConfig>;
    deps?: Partial<DispatchDeps>;
    tailnet?: Partial<DispatchDeps["tailnet"]>;
    writeFails?: boolean;
  }) {
    const live: RemoteConfig = {
      ...DEFAULT_REMOTE,
      port: BRIDGE_PORT,
      bindAddress: "192.168.1.5",
      ...options.remote,
    };
    const file = { remote: { ...live, ...options.fileRemote } };
    const steps: string[] = [];
    const step = <T>(name: string, value: T) =>
      vi.fn(async (...args: unknown[]) => {
        steps.push(args.length === 0 ? name : `${name} ${JSON.stringify(args[0])}`);
        return value;
      });
    const writeConfig = vi.fn(async (update: (current: JarvisConfig) => JarvisConfig) => {
      if (options.writeFails) {
        steps.push("write failed");
        return { ok: false as const, detail: "disk full" };
      }
      file.remote = update(file as unknown as JarvisConfig).remote;
      steps.push("write");
      return { ok: true as const };
    });
    const obtain = vi.fn(async () => {
      steps.push("certificate");
      return { ok: true as const, ...CERT, name: "m.tailnet.ts.net" };
    });
    const tailnet = {
      config: vi.fn(() => live),
      ports: (remote: RemoteConfig) => [remote.port, effectiveWebPort(remote)],
      readServeStatus: vi.fn(async (): Promise<object | undefined> => {
        steps.push("read serve");
        return {};
      }),
      readTailscaleIps: vi.fn(async (): Promise<string[] | undefined> => TAILSCALE_IPS),
      enableRelay: step("forward", { ok: true as const }),
      disableRelay: step("unforward", { ok: true as const }),
      restoreForward: step("restore", { ok: true as const }),
      applied: step("apply", undefined),
      rearm: step("rearm", undefined),
      reloadCertificate: step("reload", undefined),
      checkNow: step("check", undefined),
      log: vi.fn(),
      ...options.tailnet,
    } as DispatchDeps["tailnet"];
    const deps = fakeDeps({
      writeConfig: writeConfig as DispatchDeps["writeConfig"],
      tailscaleCert: { obtain },
      tailnet,
      ...options.deps,
    });
    vi.mocked(deps.remote.ownerStatus).mockReturnValue(PASSWORD_SET);
    return { deps, table: createDispatchTable(deps), file, steps, writeConfig, obtain, tailnet };
  }

  const enable = (table: ReturnType<typeof createDispatchTable>, relay: boolean) =>
    call(table, "remote:tailnetEnable", { relay }) as Promise<{
      ok: boolean;
      text?: string;
      commands: string[];
    }>;
  const disable = (table: ReturnType<typeof createDispatchTable>) =>
    call(table, "remote:tailnetDisable") as Promise<{ ok: boolean; commands: string[] }>;

  describe("policy", () => {
    it.each(["remote:tailnetEnable", "remote:tailnetDisable"])(
      "%s is desktop-only, and its handler refuses a remote origin anyway",
      async (channel) => {
        expect(CHANNEL_POLICY[channel as keyof typeof CHANNEL_POLICY]).toBe("desktop-only");
        expect(isRemoteAllowed(channel)).toBe(false);
        const { table, steps, writeConfig } = harness({
          remote: { tailnet: { enabled: true, relay: true } },
        });

        const result = await callAs(table, REMOTE_ORIGIN, channel, { relay: false });

        expect(result).toEqual({ ...invalidArgument("en"), commands: [] });
        expect(steps).toEqual([]);
        expect(writeConfig).not.toHaveBeenCalled();
      },
    );

    it.each([[undefined], ["true"], [{}], [{ relay: "yes" }], [null]])(
      "enable refuses the argument %j",
      async (argument) => {
        const { table, steps } = harness({});
        expect(await call(table, "remote:tailnetEnable", argument)).toEqual({
          ...invalidArgument("en"),
          commands: [],
        });
        expect(steps).toEqual([]);
      },
    );

    it("a remote settings:save cannot change remote.tailnet", async () => {
      const { deps, table, steps, writeConfig } = harness({});
      const saved = vi.mocked(deps.settings.saveFromRemote);

      await callAs(table, REMOTE_ORIGIN, "settings:save", {
        sessions: { importWindowDays: 7 },
        remote: { enabled: true, tailnet: { enabled: true, relay: true } },
      });

      // The remote-safe save is the only door; it keeps `remote` from disk
      // (ipc.test.ts proves that), and the direct save and the tailnet
      // switch's own write queue are never touched.
      expect(saved).toHaveBeenCalledTimes(1);
      expect(deps.settings.save).not.toHaveBeenCalled();
      expect(writeConfig).not.toHaveBeenCalled();
      expect(steps).toEqual([]);
    });
  });

  describe("enable", () => {
    it("with no owner password returns the error and touches nothing", async () => {
      const { deps, table, file, steps, writeConfig } = harness({});
      vi.mocked(deps.remote.ownerStatus).mockReturnValue({ hasPassword: false, passkeys: [] });

      const result = await enable(table, false);

      expect(result).toMatchObject({
        ok: false,
        text: MESSAGES.remoteTailnetRefused("no-owner-password", "en"),
      });
      expect(steps).toEqual([]);
      expect(writeConfig).not.toHaveBeenCalled();
      expect(file.remote.tailnet.enabled).toBe(false);
    });

    it("with Funnel exposing a port refuses and writes nothing", async () => {
      const funnel = {
        AllowFunnel: { "m.tailnet.ts.net:443": true },
        Web: {
          "m.tailnet.ts.net:443": {
            Handlers: { "/": { Proxy: `http://127.0.0.1:${WEB_PORT}` } },
          },
        },
      };
      const { table, steps, writeConfig, obtain } = harness({
        tailnet: { readServeStatus: vi.fn(async () => funnel) },
      });

      const result = await enable(table, true);

      expect(result).toMatchObject({
        ok: false,
        text: MESSAGES.remoteTailnetRefused("funnel", "en"),
      });
      expect(obtain).not.toHaveBeenCalled();
      expect(steps).toEqual([]);
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it("when Tailscale's serve state cannot be read refuses with its own message", async () => {
      const { table, writeConfig, obtain } = harness({
        tailnet: { readServeStatus: vi.fn(async () => undefined) },
      });

      const result = await enable(table, false);

      const text = MESSAGES.remoteTailnetRefused("funnel-unread", "en");
      expect(result).toMatchObject({ ok: false, text });
      expect(text).not.toBe(MESSAGES.remoteTailnetRefused("funnel", "en"));
      expect(obtain).not.toHaveBeenCalled();
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it("obtains a certificate when none exists, and turns the bridge and the web client on", async () => {
      const { table, file, steps, obtain } = harness({});

      const result = await enable(table, false);

      expect(result).toEqual({ ok: true, commands: [] });
      expect(obtain).toHaveBeenCalledTimes(1);
      expect(file.remote).toMatchObject({
        enabled: true,
        web: { enabled: true },
        bindAddress: "100.84.17.203",
        tailnet: { enabled: true, relay: false },
        tls: CERT,
      });
      expect(steps).toEqual(["read serve", "certificate", "write", "apply", "rearm", "check"]);
    });

    it("keeps a configured certificate, and does not reload it", async () => {
      const { table, file, obtain, tailnet } = harness({
        remote: { tls: { certPath: "/own.crt", keyPath: "/own.key" } },
      });

      await enable(table, false);

      expect(obtain).not.toHaveBeenCalled();
      expect(file.remote.tls).toEqual({ certPath: "/own.crt", keyPath: "/own.key" });
      expect(tailnet.reloadCertificate).not.toHaveBeenCalled();
    });

    it("reloads when the new files landed at the paths already on disk", async () => {
      const { table, steps } = harness({ fileRemote: { tls: CERT } });

      await enable(table, false);

      expect(steps).toEqual([
        "read serve",
        "certificate",
        "write",
        "apply",
        "rearm",
        "reload",
        "check",
      ]);
    });

    it("refuses when the certificate cannot be had, with nothing written", async () => {
      const { table, writeConfig, tailnet } = harness({
        remote: { tailnet: { enabled: false, relay: false } },
        deps: {
          tailscaleCert: {
            obtain: vi.fn(async () => ({
              ok: false as const,
              kind: "not-connected" as const,
              detail: "stopped",
            })),
          },
        },
      });

      const result = await enable(table, true);

      expect(result).toMatchObject({ ok: false, text: MESSAGES.remoteCertNotConnected("en") });
      expect(tailnet.enableRelay).not.toHaveBeenCalled();
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it.each([
      ["no Tailscale address", []],
      ["only an IPv6 one", ["fd7a:115c:a1e0::1"]],
      ["a failed read", undefined],
    ])("without relay and with %s refuses before anything is issued", async (_label, ips) => {
      const { table, writeConfig, obtain } = harness({
        tailnet: { readTailscaleIps: vi.fn(async () => ips) },
      });

      const result = await enable(table, false);

      expect(result).toMatchObject({
        ok: false,
        text: MESSAGES.remoteTailnetRefused("no-address", "en"),
      });
      expect(obtain).not.toHaveBeenCalled();
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it("binds what Tailscale says is its own: first IPv4, never the first in its range", async () => {
      const { deps, table, file } = harness({
        deps: {
          // A carrier's shared network, listed first, in the same range.
          networkInterfaces: vi.fn(() => ({
            wwan0: [{ address: "100.64.0.9" }],
            tailscale0: [{ address: "100.84.17.203" }],
          })),
        },
        tailnet: {
          readTailscaleIps: vi.fn(async () => ["fd7a:115c:a1e0::1", "100.84.17.203"]),
        },
      });

      await enable(table, false);

      expect(file.remote.bindAddress).toBe("100.84.17.203");
      expect(deps.networkInterfaces).not.toHaveBeenCalled();
    });

    it("a mesh-range address on an interface, with none from Tailscale, is never chosen", async () => {
      const { table, writeConfig } = harness({
        deps: { networkInterfaces: vi.fn(() => ({ wwan0: [{ address: "100.64.0.9" }] })) },
        tailnet: { readTailscaleIps: vi.fn(async () => []) },
      });

      expect(await enable(table, false)).toMatchObject({ ok: false });
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it("with relay does not ask Tailscale for an address", async () => {
      const { table, tailnet } = harness({ remote: { tls: CERT } });

      await enable(table, true);

      expect(tailnet.readTailscaleIps).not.toHaveBeenCalled();
    });

    it.each([
      ["the bridge's", BRIDGE_PORT],
      ["the web client's", WEB_PORT],
    ])(
      "without relay and with a forward on %s port refuses and changes nothing",
      async (_l, port) => {
        const { table, file, writeConfig, obtain, tailnet } = harness({
          tailnet: {
            readServeStatus: vi.fn(async () => ({
              TCP: { [port]: { TCPForward: `127.0.0.1:${port}` } },
            })),
          },
        });
        const before = structuredClone(file.remote);

        const result = await enable(table, false);

        const text = MESSAGES.remoteTailnetRefused("forward-present", "en");
        expect(result).toEqual({ ok: false, text, language: "en", commands: [] });
        expect(text).toContain("relay");
        expect(MESSAGES.remoteTailnetRefused("forward-present", "ar")).not.toBe(text);
        expect(obtain).not.toHaveBeenCalled();
        expect(writeConfig).not.toHaveBeenCalled();
        expect(tailnet.enableRelay).not.toHaveBeenCalled();
        expect(tailnet.applied).not.toHaveBeenCalled();
        expect(file.remote).toEqual(before);
      },
    );

    it("with relay and a forward already there goes ahead", async () => {
      const { table } = harness({
        remote: { tls: CERT },
        tailnet: {
          readServeStatus: vi.fn(async () => ({
            TCP: { [BRIDGE_PORT]: { TCPForward: `127.0.0.1:${BRIDGE_PORT}` } },
          })),
        },
      });

      expect(await enable(table, true)).toEqual({ ok: true, commands: [] });
    });

    it("with relay forwards both ports before writing, and binds loopback", async () => {
      const { table, file, steps } = harness({
        remote: { tls: CERT },
      });

      const result = await enable(table, true);

      expect(result).toEqual({ ok: true, commands: [] });
      expect(file.remote).toMatchObject({
        bindAddress: "127.0.0.1",
        tailnet: { enabled: true, relay: true },
      });
      expect(steps).toEqual([
        "read serve",
        `forward [${BRIDGE_PORT}]`,
        `forward [${WEB_PORT}]`,
        "write",
        "apply",
        "rearm",
        "check",
      ]);
    });

    it("when the second forward fails removes the first, and writes nothing", async () => {
      const removed = vi.fn(async (_ports: number[]) => ({ ok: true as const }));
      const { table, writeConfig } = harness({
        remote: { tls: CERT },
        tailnet: {
          enableRelay: vi.fn(async ([port]: number[]) =>
            port === WEB_PORT
              ? { ok: false as const, command: `tailscale serve --tcp=${WEB_PORT}` }
              : { ok: true as const },
          ),
          disableRelay: removed,
        },
      });

      const result = await enable(table, true);

      expect(result).toMatchObject({
        ok: false,
        text: MESSAGES.remoteTailnetRefused("relay-failed", "en"),
        commands: [`tailscale serve --tcp=${WEB_PORT}`],
      });
      expect(removed.mock.calls).toEqual([[[BRIDGE_PORT]]]);
      expect(writeConfig).not.toHaveBeenCalled();
    });

    it("rolls back only what it added: a forward already there stays", async () => {
      const removed = vi.fn(async (_ports: number[]) => ({ ok: true as const }));
      const { table } = harness({
        remote: { tls: CERT },
        tailnet: {
          readServeStatus: vi.fn(async () => ({
            TCP: {
              [BRIDGE_PORT]: { TCPForward: `127.0.0.1:${BRIDGE_PORT}`, ProxyProtocol: 2 },
            },
          })),
          enableRelay: vi.fn(async () => ({ ok: false as const, command: "tailscale serve" })),
          disableRelay: removed,
        },
      });

      await enable(table, true);

      expect(removed).not.toHaveBeenCalled();
    });

    describe("over forwards the user already had", () => {
      const PLAIN = {
        TCP: {
          [BRIDGE_PORT]: { TCPForward: `127.0.0.1:${BRIDGE_PORT}` },
          [WEB_PORT]: { TCPForward: `127.0.0.1:${WEB_PORT}` },
        },
      };
      const restored = () =>
        vi.fn(async (_port: number, _forward: unknown) => ({ ok: true as const }));
      const secondFails = () =>
        vi.fn(async ([port]: number[]) =>
          port === WEB_PORT ? { ok: false as const, command: "serve web" } : { ok: true as const },
        );

      it("a failing second forward restores the first, and deletes nothing", async () => {
        const removed = vi.fn(async () => ({ ok: true as const }));
        const restoreForward = restored();
        const { table, writeConfig } = harness({
          remote: { tls: CERT },
          tailnet: {
            readServeStatus: vi.fn(async () => PLAIN),
            enableRelay: secondFails(),
            disableRelay: removed,
            restoreForward,
          },
        });

        const result = await enable(table, true);

        expect(result).toMatchObject({ ok: false, commands: ["serve web"] });
        expect(restoreForward.mock.calls).toEqual([
          [BRIDGE_PORT, { target: `127.0.0.1:${BRIDGE_PORT}` }],
        ]);
        expect(removed).not.toHaveBeenCalled();
        expect(writeConfig).not.toHaveBeenCalled();
      });

      it("a failed write restores both, each in its earlier form", async () => {
        const removed = vi.fn(async () => ({ ok: true as const }));
        const restoreForward = restored();
        const { table } = harness({
          remote: { tls: CERT },
          writeFails: true,
          tailnet: {
            readServeStatus: vi.fn(async () => ({
              TCP: {
                [BRIDGE_PORT]: { TCPForward: `127.0.0.1:${BRIDGE_PORT}` },
                [WEB_PORT]: { TCPForward: `127.0.0.1:${WEB_PORT}`, ProxyProtocol: 1 },
              },
            })),
            disableRelay: removed,
            restoreForward,
          },
        });

        await enable(table, true);

        expect(restoreForward.mock.calls).toEqual([
          [BRIDGE_PORT, { target: `127.0.0.1:${BRIDGE_PORT}` }],
          [WEB_PORT, { target: `127.0.0.1:${WEB_PORT}`, proxyProtocol: 1 }],
        ]);
        expect(removed).not.toHaveBeenCalled();
      });

      it("removes a forward that was not there, and restores one that was", async () => {
        const removed = vi.fn(async (_ports: number[]) => ({ ok: true as const }));
        const restoreForward = restored();
        const { table } = harness({
          remote: { tls: CERT },
          writeFails: true,
          tailnet: {
            readServeStatus: vi.fn(async () => ({
              TCP: { [WEB_PORT]: { TCPForward: `127.0.0.1:${WEB_PORT}` } },
            })),
            disableRelay: removed,
            restoreForward,
          },
        });

        await enable(table, true);

        expect(removed.mock.calls).toEqual([[[BRIDGE_PORT]]]);
        expect(restoreForward.mock.calls).toEqual([
          [WEB_PORT, { target: `127.0.0.1:${WEB_PORT}` }],
        ]);
      });

      it("names the exact command when a restore fails", async () => {
        const { table, tailnet } = harness({
          remote: { tls: CERT },
          tailnet: {
            readServeStatus: vi.fn(async () => PLAIN),
            enableRelay: secondFails(),
            restoreForward: vi.fn(async () => ({
              ok: false as const,
              command: "restore bridge",
            })),
          },
        });

        expect((await enable(table, true)).commands).toEqual(["serve web", "restore bridge"]);
        expect(tailnet.log).toHaveBeenCalledWith(expect.stringContaining("restore bridge"));
      });
    });

    it("names the command for a forward its rollback could not remove", async () => {
      const { table } = harness({
        remote: { tls: CERT },
        tailnet: {
          enableRelay: vi.fn(async ([port]: number[]) =>
            port === WEB_PORT
              ? { ok: false as const, command: "serve web" }
              : { ok: true as const },
          ),
          disableRelay: vi.fn(async () => ({ ok: false as const, command: "off bridge" })),
        },
      });

      expect((await enable(table, true)).commands).toEqual(["serve web", "off bridge"]);
    });

    it("when the write fails removes the forwards it added, and never applies", async () => {
      const { table, steps, file } = harness({ remote: { tls: CERT }, writeFails: true });

      const result = await enable(table, true);

      expect(result).toMatchObject({
        ok: false,
        text: MESSAGES.remoteTailnetRefused("write-failed", "en", "disk full"),
      });
      expect(steps).toEqual([
        "read serve",
        `forward [${BRIDGE_PORT}]`,
        `forward [${WEB_PORT}]`,
        "write failed",
        `unforward [${BRIDGE_PORT}]`,
        `unforward [${WEB_PORT}]`,
      ]);
      expect(file.remote.tailnet.enabled).toBe(false);
    });

    it("rolls back when the write itself rejects", async () => {
      const { table, tailnet } = harness({
        remote: { tls: CERT },
        deps: { writeConfig: vi.fn(async () => Promise.reject(new Error("boom"))) },
      });

      const result = await enable(table, true);

      expect(result).toMatchObject({ ok: false, text: expect.stringContaining("boom") });
      expect(tailnet.disableRelay).toHaveBeenCalledTimes(2);
    });

    it("a failed step after the write is logged, and the steps after it still run", async () => {
      const { table, tailnet } = harness({
        tailnet: { applied: vi.fn(async () => Promise.reject(new Error("apply broke"))) },
      });

      expect(await enable(table, false)).toEqual({
        ok: true,
        commands: [],
        warning: MESSAGES.remoteTailnetNotApplied("on", "en"),
      });

      expect(tailnet.log).toHaveBeenCalledWith(expect.stringContaining("apply broke"));
      expect(tailnet.rearm).toHaveBeenCalledTimes(1);
      expect(tailnet.checkNow).toHaveBeenCalledTimes(1);
    });

    it("runs one change at a time", async () => {
      const releases: (() => void)[] = [];
      const applied = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releases.push(resolve);
          }),
      );
      const { table, writeConfig } = harness({ remote: { tls: CERT }, tailnet: { applied } });

      const first = enable(table, false);
      const second = disable(table);
      await vi.waitFor(() => expect(applied).toHaveBeenCalledTimes(1));
      // The disable has not started while the enable is still applying.
      expect(writeConfig).toHaveBeenCalledTimes(1);

      releases[0]?.();
      await first;
      await vi.waitFor(() => expect(applied).toHaveBeenCalledTimes(2));
      expect(writeConfig).toHaveBeenCalledTimes(2);
      releases[1]?.();
      await second;
    });
  });

  describe("disable", () => {
    const ON = { enabled: true, web: { enabled: true }, tailnet: { enabled: true, relay: true } };

    it("leaves remote.enabled, remote.web.enabled and relay as they are", async () => {
      const { table, file } = harness({ remote: ON });

      await disable(table);

      expect(file.remote).toMatchObject({
        enabled: true,
        web: { enabled: true },
        bindAddress: "192.168.1.5",
        tailnet: { enabled: false, relay: true },
      });
    });

    it("with relay removes the forwards, after the apply", async () => {
      const { table, steps } = harness({ remote: ON });

      expect(await disable(table)).toEqual({ ok: true, commands: [] });

      expect(steps).toEqual([
        "write",
        "apply",
        `unforward [${BRIDGE_PORT}]`,
        `unforward [${WEB_PORT}]`,
      ]);
    });

    it("without relay touches no forward", async () => {
      const { table, tailnet } = harness({
        remote: { ...ON, tailnet: { enabled: true, relay: false } },
      });

      await disable(table);

      expect(tailnet.disableRelay).not.toHaveBeenCalled();
    });

    describe("the bind address", () => {
      const TAILSCALE_IP = "100.84.17.203";

      it.each([
        ["relay", true, "127.0.0.1"],
        ["no relay", false, TAILSCALE_IP],
      ])("with %s, on then off puts back the bind from before", async (_label, relay, bindOn) => {
        const { table, file } = harness({ remote: { tls: CERT, bindAddress: "192.168.1.5" } });

        await enable(table, relay);
        expect(file.remote.bindAddress).toBe(bindOn);
        expect(file.remote.tailnet.bindBeforeEnable).toBe("192.168.1.5");

        await disable(table);
        expect(file.remote.bindAddress).toBe("192.168.1.5");
        expect(file.remote.tailnet).toEqual({ enabled: false, relay });
      });

      it("a machine already on its Tailscale address gets it back after relay", async () => {
        const { table, file } = harness({ remote: { tls: CERT, bindAddress: TAILSCALE_IP } });

        await enable(table, true);
        expect(file.remote.bindAddress).toBe("127.0.0.1");
        await disable(table);

        expect(file.remote.bindAddress).toBe(TAILSCALE_IP);
      });

      it("a second enable keeps the first record", async () => {
        const { table, file } = harness({ remote: { tls: CERT, bindAddress: "192.168.1.5" } });

        await enable(table, true);
        await enable(table, true);

        expect(file.remote.tailnet.bindBeforeEnable).toBe("192.168.1.5");
        await disable(table);
        expect(file.remote.bindAddress).toBe("192.168.1.5");
      });

      it("a later enable records afresh", async () => {
        const { table, file } = harness({ remote: { tls: CERT, bindAddress: "192.168.1.5" } });
        await enable(table, true);
        await disable(table);
        file.remote.bindAddress = "10.0.0.2";

        await enable(table, true);

        expect(file.remote.tailnet.bindBeforeEnable).toBe("10.0.0.2");
      });

      it("no record leaves the bind alone", async () => {
        const { table, file } = harness({
          remote: { ...ON, bindAddress: "127.0.0.1" },
        });

        await disable(table);

        expect(file.remote.bindAddress).toBe("127.0.0.1");
      });
    });

    describe("on, then off", () => {
      const plain = (port: number) => ({ TCPForward: `127.0.0.1:${port}` });
      const onThenOff = (status: object, tailnet: Partial<DispatchDeps["tailnet"]> = {}) => {
        const context = harness({
          remote: { tls: CERT },
          tailnet: { readServeStatus: vi.fn(async () => status), ...tailnet },
        });
        return {
          ...context,
          run: async () => {
            expect(await enable(context.table, true)).toMatchObject({ ok: true });
            return disable(context.table);
          },
        };
      };

      it("restores both plain forwards the enable replaced, and removes neither", async () => {
        const { run, file, tailnet } = onThenOff({
          TCP: { [BRIDGE_PORT]: plain(BRIDGE_PORT), [WEB_PORT]: plain(WEB_PORT) },
        });

        expect(await run()).toEqual({ ok: true, commands: [] });

        expect(vi.mocked(tailnet.restoreForward).mock.calls).toEqual([
          [BRIDGE_PORT, { target: `127.0.0.1:${BRIDGE_PORT}` }],
          [WEB_PORT, { target: `127.0.0.1:${WEB_PORT}` }],
        ]);
        expect(tailnet.disableRelay).not.toHaveBeenCalled();
        expect(file.remote.tailnet).toEqual({ enabled: false, relay: true });
      });

      it("restores after the apply", async () => {
        const { run, steps } = onThenOff({
          TCP: { [BRIDGE_PORT]: plain(BRIDGE_PORT), [WEB_PORT]: plain(WEB_PORT) },
        });

        await run();

        expect(steps.slice(-3, -1)).toEqual(["apply", `restore ${BRIDGE_PORT}`]);
      });

      it("the enable records each earlier form, in its write", async () => {
        const { table, file } = onThenOff({
          TCP: {
            [BRIDGE_PORT]: plain(BRIDGE_PORT),
            [WEB_PORT]: {
              TCPForward: "localhost:9000",
              ProxyProtocol: 1,
              TerminateTLS: "m.ts.net",
            },
          },
        });

        await enable(table, true);

        expect(file.remote.tailnet).toEqual({
          enabled: true,
          relay: true,
          bindBeforeEnable: "192.168.1.5",
          replacedForwards: {
            [BRIDGE_PORT]: { target: `127.0.0.1:${BRIDGE_PORT}` },
            [WEB_PORT]: { target: "localhost:9000", proxyProtocol: 1, terminateTls: true },
          },
        });
      });

      it("removes both when nothing was there before", async () => {
        const { run, file, tailnet } = onThenOff({});

        expect(await run()).toEqual({ ok: true, commands: [] });

        expect(tailnet.restoreForward).not.toHaveBeenCalled();
        expect(tailnet.disableRelay).toHaveBeenCalledTimes(2);
        expect(file.remote.tailnet).toEqual({ enabled: false, relay: true });
      });

      it("restores the one it replaced and removes the one it added", async () => {
        const { run, tailnet } = onThenOff({ TCP: { [WEB_PORT]: plain(WEB_PORT) } });

        await run();

        expect(vi.mocked(tailnet.disableRelay).mock.calls).toEqual([[[BRIDGE_PORT]]]);
        expect(vi.mocked(tailnet.restoreForward).mock.calls).toEqual([
          [WEB_PORT, { target: `127.0.0.1:${WEB_PORT}` }],
        ]);
      });

      it("a restore that fails is logged and reported, tries the rest, and the disable stands", async () => {
        const { run, file, tailnet } = onThenOff(
          { TCP: { [BRIDGE_PORT]: plain(BRIDGE_PORT), [WEB_PORT]: plain(WEB_PORT) } },
          {
            restoreForward: vi.fn(async (port: number) =>
              port === BRIDGE_PORT
                ? { ok: false as const, command: "restore bridge" }
                : { ok: true as const },
            ),
          },
        );

        expect(await run()).toEqual({
          ok: true,
          commands: ["restore bridge"],
          restoring: true,
        });

        expect(tailnet.restoreForward).toHaveBeenCalledTimes(2);
        expect(tailnet.log).toHaveBeenCalledWith(expect.stringContaining("restore bridge"));
        expect(file.remote.tailnet).toEqual({ enabled: false, relay: true });
      });

      it("a second enable while on keeps the record it already holds", async () => {
        const status = vi.fn(
          async (): Promise<object> => ({
            TCP: { [BRIDGE_PORT]: plain(BRIDGE_PORT), [WEB_PORT]: plain(WEB_PORT) },
          }),
        );
        const { table, file } = harness({
          remote: { tls: CERT },
          tailnet: { readServeStatus: status },
        });
        await enable(table, true);
        const record = file.remote.tailnet.replacedForwards;
        status.mockResolvedValue({
          TCP: {
            [BRIDGE_PORT]: { ...plain(BRIDGE_PORT), ProxyProtocol: 2 },
            [WEB_PORT]: { ...plain(WEB_PORT), ProxyProtocol: 2 },
          },
        });

        await enable(table, true);

        expect(file.remote.tailnet.replacedForwards).toEqual(record);
      });
    });

    it("a machine already on relay with no record has its forwards removed", async () => {
      const { table, tailnet } = harness({ remote: ON });

      await disable(table);

      expect(tailnet.restoreForward).not.toHaveBeenCalled();
      expect(tailnet.disableRelay).toHaveBeenCalledTimes(2);
    });

    it("restores a recorded port the config has since moved off", async () => {
      const { table, tailnet } = harness({
        remote: {
          ...ON,
          tailnet: {
            enabled: true,
            relay: true,
            replacedForwards: { "7000": { target: "127.0.0.1:7000" } },
          },
        },
      });

      await disable(table);

      expect(vi.mocked(tailnet.restoreForward).mock.calls).toEqual([
        [7000, { target: "127.0.0.1:7000" }],
      ]);
      expect(vi.mocked(tailnet.disableRelay).mock.calls).toEqual([[[BRIDGE_PORT]], [[WEB_PORT]]]);
    });

    it("a removal that fails is logged and reported, and the disable stands", async () => {
      const { table, file, tailnet } = harness({
        remote: ON,
        tailnet: {
          disableRelay: vi.fn(async ([port]: number[]) => ({
            ok: false as const,
            command: `tailscale serve --tcp=${port} off`,
          })),
        },
      });

      const result = await disable(table);

      expect(result).toEqual({
        ok: true,
        commands: [
          `tailscale serve --tcp=${BRIDGE_PORT} off`,
          `tailscale serve --tcp=${WEB_PORT} off`,
        ],
      });
      expect(file.remote.tailnet.enabled).toBe(false);
      expect(tailnet.log).toHaveBeenCalledWith(
        expect.stringContaining(`tailscale serve --tcp=${WEB_PORT} off`),
      );
    });

    it("when the write fails keeps the forwards", async () => {
      const { table, tailnet } = harness({ remote: ON, writeFails: true });

      expect(await disable(table)).toMatchObject({ ok: false });

      expect(tailnet.applied).not.toHaveBeenCalled();
      expect(tailnet.disableRelay).not.toHaveBeenCalled();
    });

    it("a failed apply still removes the forwards", async () => {
      const { table, tailnet } = harness({
        remote: ON,
        tailnet: { applied: vi.fn(async () => Promise.reject(new Error("apply broke"))) },
      });

      const warning = MESSAGES.remoteTailnetNotApplied("off", "en");
      expect(await disable(table)).toEqual({ ok: true, commands: [], warning });
      expect(warning).toContain("may still accept joins");
      expect(warning).not.toBe(MESSAGES.remoteTailnetNotApplied("off", "ar"));

      expect(tailnet.disableRelay).toHaveBeenCalledTimes(2);
    });

    it("with the switch already off does nothing", async () => {
      const { table, steps, tailnet } = harness({
        remote: { ...ON, tailnet: { enabled: false, relay: true } },
      });

      expect(await disable(table)).toEqual({ ok: true, commands: [] });

      expect(tailnet.disableRelay).not.toHaveBeenCalled();
      expect(steps).toEqual(["write"]);
    });
  });
});

// Deferred from M2 (Task 7): git:changes/git:diff exercise real coercion
// logic that lives in createGitHandlers, not in dispatch.ts's own body
// (`git.changes(sessionId as string)` trusts the handler to validate) — so
// these run the table over the real handlers with a fake GitProvider and a
// sessions map, the same fake shape ipc.test.ts's handlerFakes() uses.
// setup:check/install and history:list are plain forwards with no
// coercion of their own, so the fakeDeps() mocks already exercise them.
describe("dispatch table: git, setup and history (deferred M2 table tests)", () => {
  function gitFakes(overrides: Partial<GitProvider> = {}) {
    const session: Session = {
      id: "s1",
      project: "acme",
      projectPath: "/projects/acme",
      agentId: "claude-acme",
      state: "running",
      summary: "",
      startedAt: 0,
      lastActivityAt: 1_700_000_000_000,
    };
    const git: GitProvider = {
      changes: vi.fn(async (repoPath: string) => ({
        ok: true,
        value: {
          repoPath,
          branch: "main",
          detached: false,
          files: [],
          insertions: 0,
          deletions: 0,
        },
      })),
      diff: vi.fn(async (_repoPath: string, path: string) => ({
        ok: true,
        value: { path, binary: false, hunks: [] },
      })),
      stage: vi.fn(async () => ({ ok: true, value: null })),
      unstage: vi.fn(async () => ({ ok: true, value: null })),
      commit: vi.fn(async () => ({ ok: true, value: { sha: "a1b2c3d", filesChanged: 0 } })),
      ...overrides,
    } as GitProvider;
    const handlers = createGitHandlers({
      git,
      sessions: { get: (id) => (id === "s1" ? session : undefined) },
      language: "en",
      refresh: vi.fn(async () => undefined),
    });
    return { git, handlers };
  }

  it("git:changes refuses a non-string id without touching git, reports an unknown session, and forwards a known session's projectPath", async () => {
    const { git, handlers } = gitFakes();
    const table = createDispatchTable(fakeDeps({ git: handlers }));

    expect(await call(table, "git:changes", 42)).toEqual(invalidArgument("en"));
    expect(git.changes).not.toHaveBeenCalled();

    const unknown = (await call(table, "git:changes", "nope")) as { ok: boolean; text?: string };
    expect(unknown.ok).toBe(false);
    expect(unknown.text).toBe(MESSAGES.unknownSession("nope", "en"));

    const ok = (await call(table, "git:changes", "s1")) as { ok: boolean };
    expect(ok.ok).toBe(true);
    expect(git.changes).toHaveBeenCalledWith("/projects/acme");
  });

  it("git:diff refuses a non-string path and forwards a known session's projectPath and path", async () => {
    const { git, handlers } = gitFakes();
    const table = createDispatchTable(fakeDeps({ git: handlers }));

    expect(await call(table, "git:diff", "s1", 7)).toEqual(invalidArgument("en"));
    expect(git.diff).not.toHaveBeenCalled();

    await call(table, "git:diff", "s1", "a.ts");
    expect(git.diff).toHaveBeenCalledWith("/projects/acme", "a.ts");
  });

  it("setup:check and setup:install forward to the setup handlers; policy keeps install desktop-only", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    expect(await call(table, "setup:check")).toEqual({ ok: true, value: [] });
    expect(deps.setup.check).toHaveBeenCalledTimes(1);

    await call(table, "setup:install", "ffmpeg");
    expect(deps.setup.install).toHaveBeenCalledWith("ffmpeg");

    expect(isRemoteAllowed("setup:check")).toBe(true);
    expect(isRemoteAllowed("setup:install")).toBe(false);
  });

  it("history:list returns sessionStore.history()'s value as is", async () => {
    const history = [{ id: "s1" }];
    const deps = fakeDeps({ sessionStore: { history: vi.fn(() => history), edit: vi.fn() } });
    const table = createDispatchTable(deps);
    expect(await call(table, "history:list")).toBe(history);
  });

  it("history:list answers one page for a page request", async () => {
    const at = (id: string, lastActivityAt: number) => ({ id, lastActivityAt, summary: id });
    const history = [at("c", 30), at("a", 20), at("b", 20), at("d", 10)];
    const deps = fakeDeps({ sessionStore: { history: vi.fn(() => history), edit: vi.fn() } });
    const table = createDispatchTable(deps);
    expect(await call(table, "history:list", { limit: 2 })).toEqual({
      sessions: [history[0], history[1]],
      more: true,
    });
    expect(
      await call(table, "history:list", { limit: 2, before: { lastActivityAt: 20, id: "a" } }),
    ).toEqual({ sessions: [history[2], history[3]], more: false });
    // A malformed request is no request at all.
    expect(await call(table, "history:list", { limit: "x" })).toBe(history);
  });

  describe("history:edit (bug 7)", () => {
    it("forwards a valid patch to sessionStore.edit and reports ok", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", {
        summary: "Renamed",
        project: "app",
        agentId: "claude-acme",
        model: "opus",
        state: "done",
      });

      expect(result).toEqual({ ok: true, value: null });
      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", {
        summary: "Renamed",
        project: "app",
        agentId: "claude-acme",
        model: "opus",
        state: "done",
      });
    });

    it("forwards only the keys present in the patch", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      await call(table, "history:edit", "s1", { summary: "Renamed" });

      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", { summary: "Renamed" });
    });

    it("rejects a non-string id", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      expect(await call(table, "history:edit", 42, { summary: "x" })).toEqual(
        invalidArgument("en"),
      );
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects a non-object patch", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      expect(await call(table, "history:edit", "s1", "nope")).toEqual(invalidArgument("en"));
      expect(await call(table, "history:edit", "s1", null)).toEqual(invalidArgument("en"));
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects a patch field of the wrong type", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      expect(await call(table, "history:edit", "s1", { summary: 7 })).toEqual(
        invalidArgument("en"),
      );
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects an unknown project", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { project: "not-a-project" });

      expect(result).toEqual({
        ok: false,
        text: MESSAGES.unknownProject("en"),
        language: "en",
      });
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("allows clearing a project override with an empty string", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { project: "" });

      expect(result).toEqual({ ok: true, value: null });
      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", { project: "" });
    });

    // Bug 7 follow-up: "No project" is a real, storable choice — the UI
    // sends an explicit `null`, distinct from `""` (which clears the
    // override back to whatever the importer set).
    it('accepts an explicit null project ("No project")', async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { project: null });

      expect(result).toEqual({ ok: true, value: null });
      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", { project: null });
    });

    it("rejects a project value that is neither a string nor null", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      expect(await call(table, "history:edit", "s1", { project: 7 })).toEqual(
        invalidArgument("en"),
      );
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects an unknown agent", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { agentId: "nope" });

      expect(result).toEqual({
        ok: false,
        text: MESSAGES.unknownAgent("en"),
        language: "en",
      });
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects a state value outside the SessionState union", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);

      expect(await call(table, "history:edit", "s1", { state: "paused" })).toEqual(
        invalidArgument("en"),
      );
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("rejects a state edit while SessionManager still owns the session", async () => {
      const deps = fakeDeps({
        sessions: { ...fakeDeps().sessions, get: vi.fn(() => ({ id: "s1" })) },
      });
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { state: "done" });

      expect(result).toEqual({
        ok: false,
        text: MESSAGES.cannotEditLiveSessionState("en"),
        language: "en",
      });
      expect(deps.sessionStore.edit).not.toHaveBeenCalled();
    });

    it("still allows non-state fields to change while the session is live", async () => {
      const deps = fakeDeps({
        sessions: { ...fakeDeps().sessions, get: vi.fn(() => ({ id: "s1" })) },
      });
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { summary: "Renamed" });

      expect(result).toEqual({ ok: true, value: null });
      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", { summary: "Renamed" });
    });

    it("allows clearing a state override with an empty string even while live", async () => {
      const deps = fakeDeps({
        sessions: { ...fakeDeps().sessions, get: vi.fn(() => ({ id: "s1" })) },
      });
      const table = createDispatchTable(deps);

      const result = await call(table, "history:edit", "s1", { state: "" });

      expect(result).toEqual({ ok: true, value: null });
      expect(deps.sessionStore.edit).toHaveBeenCalledWith("s1", { state: "" });
    });
  });
});

// M10 Task 4: the three push channels.
describe("remote:registerPush / remote:unregisterPush / terminal:commandFinished", () => {
  const VALID_REGISTRATION = {
    token: "ExponentPushToken[abcdefgh12345678]",
    platform: "ios" as const,
    language: "en" as const,
  };

  it("remote:registerPush from a desktop origin answers registered:false and never touches the store [bite-proof: drop the origin check]", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    const result = await call(table, "remote:registerPush", VALID_REGISTRATION);

    expect(result).toEqual({
      registered: false,
      text: MESSAGES.invalidArgument("en"),
      language: "en",
    });
    expect(deps.remote.registerPush).not.toHaveBeenCalled();
  });

  it("remote:registerPush from a remote origin forwards origin.deviceId, never a deviceId inside the registration", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    const result = await callAs(table, REMOTE_ORIGIN, "remote:registerPush", {
      ...VALID_REGISTRATION,
      deviceId: "someone-elses-device",
    });

    expect(result).toEqual({ registered: true, laptopEnabled: false });
    expect(deps.remote.registerPush).toHaveBeenCalledWith("d1", VALID_REGISTRATION);
  });

  it("remote:registerPush with a malformed registration answers registered:false and never forwards", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    const result = await callAs(table, REMOTE_ORIGIN, "remote:registerPush", {
      token: "not-a-token",
      platform: "ios",
      language: "en",
    });

    expect(result).toEqual({
      registered: false,
      text: MESSAGES.pushRegisterInvalid("en"),
      language: "en",
    });
    expect(deps.remote.registerPush).not.toHaveBeenCalled();
  });

  it("remote:unregisterPush forwards origin.deviceId, and does nothing from a desktop origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    await callAs(table, REMOTE_ORIGIN, "remote:unregisterPush");
    expect(deps.remote.unregisterPush).toHaveBeenCalledWith("d1");

    await call(table, "remote:unregisterPush");
    expect(deps.remote.unregisterPush).toHaveBeenCalledTimes(1);
  });

  it("every new Firebase channel has a policy row", () => {
    for (const c of [
      "remote:pushFirebase",
      "remote:registerFcm",
      "remote:firebaseInfo",
      "remote:firebaseSave",
      "remote:firebaseTest",
      "remote:firebaseRemove",
    ]) {
      expect(Object.hasOwn(CHANNEL_POLICY, c)).toBe(true);
    }
    expect(CHANNEL_POLICY["remote:pushFirebase"]).toBe("remote");
    expect(CHANNEL_POLICY["remote:registerFcm"]).toBe("remote");
    expect(CHANNEL_POLICY["remote:firebaseSave"]).toBe("desktop-only");
  });

  describe("remote:pushFirebase / remote:registerFcm", () => {
    const FCM_REGISTRATION = {
      token: `APA91b${"A".repeat(80)}`,
      pushKey: Buffer.alloc(32, 7).toString("base64"),
      projectId: "jarvis-5f4f5",
      language: "en" as const,
    };

    it("remote:pushFirebase answers the offer to a phone, and refuses a desktop origin", async () => {
      const deps = fakeDeps();
      const offer = {
        kind: "firebase" as const,
        options: {
          projectId: "jarvis-5f4f5",
          senderId: "123456789012",
          appId: "1:123456789012:android:0123456789abcdef",
          apiKey: `AIza${"A".repeat(35)}`,
        },
      };
      vi.mocked(deps.remote.pushFirebaseOffer).mockReturnValue(offer);
      const table = createDispatchTable(deps);
      expect(await callAs(table, REMOTE_ORIGIN, "remote:pushFirebase")).toEqual(offer);
      expect(await call(table, "remote:pushFirebase")).toEqual({ kind: "none" });
      expect(deps.remote.pushFirebaseOffer).toHaveBeenCalledTimes(1);
    });

    it("remote:registerFcm forwards origin.deviceId and the parsed registration only", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "remote:registerFcm", {
        ...FCM_REGISTRATION,
        deviceId: "someone-elses-device",
      });
      expect(result).toEqual({ registered: true, laptopEnabled: false });
      expect(deps.remote.registerFcm).toHaveBeenCalledWith("d1", FCM_REGISTRATION);
    });

    it("remote:registerFcm refuses an Expo token, a bad key, a bad project and a desktop origin", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);
      for (const bad of [
        { ...FCM_REGISTRATION, token: "ExponentPushToken[abcdefgh12345678]" },
        { ...FCM_REGISTRATION, pushKey: "short" },
        { ...FCM_REGISTRATION, projectId: "NOT A PROJECT" },
        { ...FCM_REGISTRATION, language: "fr" },
      ]) {
        expect(await callAs(table, REMOTE_ORIGIN, "remote:registerFcm", bad)).toMatchObject({
          registered: false,
        });
      }
      expect(await call(table, "remote:registerFcm", FCM_REGISTRATION)).toMatchObject({
        registered: false,
      });
      expect(deps.remote.registerFcm).not.toHaveBeenCalled();
    });

    it("remote:registerPush refuses an FCM token", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);
      const result = await callAs(table, REMOTE_ORIGIN, "remote:registerPush", {
        token: FCM_REGISTRATION.token,
        platform: "android",
        language: "en",
      });
      expect(result).toMatchObject({ registered: false });
      expect(deps.remote.registerPush).not.toHaveBeenCalled();
    });
  });

  describe("the desktop-only Firebase settings channels", () => {
    it("run for the desktop and answer the settings' own result", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);
      const input = { appConfig: "a", serviceAccount: "b" };
      expect(await call(table, "remote:firebaseInfo")).toEqual({ state: "off" });
      expect(await call(table, "remote:firebaseSave", input)).toMatchObject({ ok: true });
      expect(deps.pushFirebase.save).toHaveBeenCalledWith(input);
      expect(await call(table, "remote:firebaseTest")).toEqual({ ok: true, sent: 1 });
      expect(await call(table, "remote:firebaseRemove")).toMatchObject({ ok: true });
    });

    it("refuse a remote origin outright, touching nothing", async () => {
      const deps = fakeDeps();
      const table = createDispatchTable(deps);
      for (const [channel, args] of [
        ["remote:firebaseInfo", []],
        ["remote:firebaseSave", [{ appConfig: "a", serviceAccount: "b" }]],
        ["remote:firebaseTest", []],
        ["remote:firebaseRemove", []],
      ] as const) {
        expect(await callAs(table, REMOTE_ORIGIN, channel, ...args)).toBeUndefined();
      }
      expect(deps.pushFirebase.info).not.toHaveBeenCalled();
      expect(deps.pushFirebase.save).not.toHaveBeenCalled();
      expect(deps.pushFirebase.test).not.toHaveBeenCalled();
      expect(deps.pushFirebase.remove).not.toHaveBeenCalled();
    });
  });

  it("terminal:commandFinished forwards a valid call to notifier.commandFinished", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    await call(table, "terminal:commandFinished", "k1", 90, true);

    expect(deps.notifier.commandFinished).toHaveBeenCalledWith("k1", 90, true);
  });

  it.each([
    ["negative seconds", "k1", -1, true],
    ["fractional seconds", "k1", 1.5, true],
    ["seconds over the cap", "k1", 86_401, true],
    ["a non-string paneKey", 42, 10, true],
    ["a non-boolean ok", "k1", 10, "yes"],
  ])("terminal:commandFinished ignores %s", async (_why, paneKey, seconds, ok) => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    await call(table, "terminal:commandFinished", paneKey, seconds, ok);

    expect(deps.notifier.commandFinished).not.toHaveBeenCalled();
  });

  it("terminal:commandFinished never forwards from a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);

    await callAs(table, REMOTE_ORIGIN, "terminal:commandFinished", "k1", 90, true);

    expect(deps.notifier.commandFinished).not.toHaveBeenCalled();
  });
});

describe("dispatch table: exhaustiveness", () => {
  it("covers every invoke channel that is not Electron-bound, and nothing else", () => {
    const table = createDispatchTable(fakeDeps());
    const expected = new Set(
      Object.values(INVOKE_CHANNELS).filter(
        (c) => !(ELECTRON_BOUND_CHANNELS as readonly string[]).includes(c),
      ),
    );
    expect(new Set(Object.keys(table))).toEqual(expected);
  });

  it("holds every channel the policy allows remotely", () => {
    const table = createDispatchTable(fakeDeps());
    for (const channel of Object.keys(CHANNEL_POLICY)) {
      if (isRemoteAllowed(channel)) expect(table, channel).toHaveProperty(channel);
    }
  });

  it("accepts a remote origin", async () => {
    const deps = fakeDeps();
    const table = createDispatchTable(deps);
    const remote = { kind: "remote", deviceId: "d1", deviceName: "phone" } as const;
    const result = await (table["projects:list"] as (a: readonly unknown[], o: unknown) => unknown)(
      [],
      remote,
    );
    expect(result).toEqual(["app"]);
  });

  it.each(["dispatch.ts", "remote-policy.ts", "docker-followers.ts"])(
    "%s imports nothing from electron",
    (file) => {
      const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(source).not.toMatch(/["']electron(\/|["'])/);
    },
  );
});

describe("terminal:split / terminal:closePane from another device", () => {
  const workspaceTab = (overrides: Partial<WorkspaceTab>): WorkspaceTab => ({
    id: "tab-1",
    project: "app",
    url: "",
    kind: "terminal",
    title: "",
    loading: false,
    canGoBack: false,
    canGoForward: false,
    error: undefined,
    hasPlayingVideo: false,
    pageFullscreen: false,
    suspended: false,
    ...overrides,
  });
  const withPanes = (keys: string[]) => {
    const deps = fakeDeps({
      workspace: {
        ...fakeDeps().workspace,
        state: vi.fn(() => ({
          tabs: [
            workspaceTab({ id: "tab-1", kind: "terminal" }),
            workspaceTab({ id: "api-tab", kind: "api" }),
          ],
          activeTabId: "tab-1",
        })),
      },
      shells: {
        log: vi.fn(() => ""),
        snapshot: vi.fn(() => ({ text: "", end: 0 })),
        panes: vi.fn(() => keys.map((paneKey) => ({ paneKey, exited: false }))),
        write: vi.fn(),
      },
    });
    // The real terminal handler starts a shell, which shows up in panes().
    vi.mocked(deps.terminal.split).mockImplementation((tabId, paneId) => {
      keys.push(`${tabId}:${paneId}`);
    });
    return deps;
  };

  it.each([
    ["an unknown tab", ["nope", "x"]],
    ["a non-terminal tab", ["api-tab", "x"]],
    ["a non-string tab id", [7, "x"]],
    ["no arguments", []],
  ])("refuses a remote split of %s without starting anything", async (_name, args) => {
    const deps = withPanes(["tab-1"]);
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "terminal:split", ...args)) as {
      ok: boolean;
    };
    expect(result.ok).toBe(false);
    expect(deps.terminal.split).not.toHaveBeenCalled();
    expect(deps.terminalLayout.announce).not.toHaveBeenCalled();
  });

  it("refuses a 9th pane, counting only this tab's panes", async () => {
    const eight = ["tab-1", ...Array.from({ length: 7 }, (_, i) => `tab-1:p${i}`)];
    const deps = withPanes([...eight, "tab-10", "tab-10:a"]);
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "terminal:split", "tab-1")) as {
      ok: boolean;
      text?: string;
    };
    expect(result.ok).toBe(false);
    expect(result.text).toBeTruthy();
    expect(deps.terminal.split).not.toHaveBeenCalled();
  });

  it("a remote split ignores the caller's pane id, makes its own and announces it", async () => {
    const deps = withPanes(["tab-1", "tab-1:p1"]);
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "terminal:split", "tab-1", "evil:../x")) as {
      ok: true;
      value: string;
    };
    expect(result.ok).toBe(true);
    expect(result.value).toMatch(/^tab-1:p[0-9a-z]{8}$/);
    expect(deps.terminal.split).toHaveBeenCalledWith("tab-1", result.value.slice("tab-1:".length));
    expect(deps.terminalLayout.announce).toHaveBeenCalledWith({
      tabId: "tab-1",
      change: "split",
      paneKey: result.value,
    });
  });

  it("a desktop split is unchanged: its own pane id, no result, no announcement", async () => {
    const deps = withPanes(["tab-1"]);
    const table = createDispatchTable(deps);
    const result = await call(table, "terminal:split", "tab-1", "p3");
    expect(result).toBeUndefined();
    expect(deps.terminal.split).toHaveBeenCalledWith("tab-1", "p3");
    expect(deps.terminalLayout.announce).not.toHaveBeenCalled();
  });

  it.each([
    ["a bare tab id", "tab-1"],
    ["a pane of another tab kind", "api-tab:p1"],
    ["an unknown tab", "nope:p1"],
    ["an unknown pane", "tab-1:ghost"],
    ["an empty pane id", "tab-1:"],
    ["a non-string", 5],
  ])("refuses a remote close of %s, killing nothing", async (_name, key) => {
    const deps = withPanes(["tab-1", "tab-1:p1", "api-tab:p1"]);
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "terminal:closePane", key)) as {
      ok: boolean;
    };
    expect(result.ok).toBe(false);
    expect(deps.terminal.closePane).not.toHaveBeenCalled();
    expect(deps.terminalLayout.announce).not.toHaveBeenCalled();
  });

  it("closes a real remote pane and announces it", async () => {
    const deps = withPanes(["tab-1", "tab-1:p1"]);
    const table = createDispatchTable(deps);
    const result = (await callAs(table, REMOTE_ORIGIN, "terminal:closePane", "tab-1:p1")) as {
      ok: boolean;
    };
    expect(result.ok).toBe(true);
    expect(deps.terminal.closePane).toHaveBeenCalledWith("tab-1:p1");
    expect(deps.terminalLayout.announce).toHaveBeenCalledWith({
      tabId: "tab-1",
      change: "close",
      paneKey: "tab-1:p1",
    });
  });

  it("a desktop close is unchanged and announces nothing", async () => {
    const deps = withPanes(["tab-1", "tab-1:p1"]);
    const table = createDispatchTable(deps);
    await call(table, "terminal:closePane", "tab-1");
    expect(deps.terminal.closePane).toHaveBeenCalledWith("tab-1");
    expect(deps.terminalLayout.announce).not.toHaveBeenCalled();
  });
});

describe("call:translate (a phone's captions)", () => {
  it("answers unavailable without a translator and forwards the input to one", async () => {
    const none = createDispatchTable(fakeDeps({}));
    expect(await call(none, "call:translate", { text: "x", from: "ar", to: "en" })).toEqual({
      ok: false,
      reason: "unavailable",
    });
    const translate = vi.fn(async () => ({ ok: true, text: "hello" }));
    const table = createDispatchTable(fakeDeps({ captionTranslate: translate }));
    expect(await call(table, "call:translate", { text: "x", from: "ar", to: "en" })).toEqual({
      ok: true,
      text: "hello",
    });
    expect(translate).toHaveBeenCalledWith({ text: "x", from: "ar", to: "en" });
  });
});

describe("dispatch table: PR fix rooms", () => {
  const TEAM = "j-0123456789ab";
  const DESKTOP_ONLY = [
    ["fixroom:openOptions", { conv: "c", root: "r" }],
    ["fixroom:open", { conv: "c", root: "r", members: ["sara"] }],
    ["fixroom:setMembers", { team: TEAM, members: ["sara"] }],
    ["fixroom:join", { team: TEAM }],
    ["fixroom:decline", { team: TEAM }],
    ["fixroom:connectOptions", { team: TEAM }],
    [
      "fixroom:connect",
      {
        team: TEAM,
        target: { kind: "existing", sessionId: "0f3a1b2c-0000-4000-8000-000000000000" },
      },
    ],
    ["fixroom:disconnect", { sessionId: "0f3a1b2c-0000-4000-8000-000000000000" }],
  ] as const;

  function fakeFixRoom() {
    return {
      openOptions: vi.fn(async () => ({ members: [] })),
      open: vi.fn(async () => ({ team: TEAM })),
      setMembers: vi.fn(async () => undefined),
      join: vi.fn(async () => ({ ok: true as const })),
      decline: vi.fn(),
      connectOptions: vi.fn(async () => ({
        sessions: [],
        accounts: [],
        defaultWorktree: "",
        brief: "",
      })),
      connect: vi.fn(async () => ({ error: "rooms-off" as const })),
      disconnect: vi.fn(async () => undefined),
      pending: vi.fn(() => []),
      decidePush: vi.fn(async () => ({ ok: true as const })),
      messages: vi.fn(async () => ({ messages: [], people: [], stale: false, status: "ready" })),
      tasks: vi.fn(async () => ({ tasks: [], people: [], stale: false, status: "ready" })),
      post: vi.fn(async () => ({ seq: 1 })),
    };
  }

  it("fixroom desktop-only channels are refused from a phone origin", async () => {
    const fix = fakeFixRoom();
    const table = createDispatchTable(fakeDeps({ fixRoom: fix as never }));
    for (const [channel, input] of DESKTOP_ONLY) {
      // Both the policy and the handler itself refuse a phone.
      expect(CHANNEL_POLICY[channel]).toBe("desktop-only");
      expect(isRemoteAllowed(channel)).toBe(false);
      await expect(callAs(table, REMOTE_ORIGIN, channel, input)).rejects.toThrow();
    }
    for (const fn of Object.values(fix)) expect(fn).not.toHaveBeenCalled();
    // The same calls from the laptop reach the service.
    for (const [channel, input] of DESKTOP_ONLY) await call(table, channel, input);
    expect(fix.open).toHaveBeenCalledWith({ conv: "c", root: "r", members: ["sara"] });
    expect(fix.connect).toHaveBeenCalledWith(TEAM, {
      kind: "existing",
      sessionId: "0f3a1b2c-0000-4000-8000-000000000000",
    });
  });

  it("fixroom:decidePush from a phone resolves a pending id", async () => {
    const fix = fakeFixRoom();
    const table = createDispatchTable(fakeDeps({ fixRoom: fix as never }));
    expect(isRemoteAllowed("fixroom:pending")).toBe(true);
    expect(isRemoteAllowed("fixroom:decidePush")).toBe(true);
    expect(await callAs(table, REMOTE_ORIGIN, "fixroom:pending")).toEqual([]);
    expect(
      await callAs(table, REMOTE_ORIGIN, "fixroom:decidePush", { id: "abc_-1", push: true }),
    ).toEqual({
      ok: true,
    });
    expect(fix.decidePush).toHaveBeenCalledWith({ id: "abc_-1", push: true });
    // Anything but a real boolean, or a malformed id, never reaches the service.
    await expect(
      callAs(table, REMOTE_ORIGIN, "fixroom:decidePush", { id: "abc", push: "yes" }),
    ).rejects.toThrow();
    await expect(
      callAs(table, REMOTE_ORIGIN, "fixroom:decidePush", { id: "../x", push: true }),
    ).rejects.toThrow();
    expect(fix.decidePush).toHaveBeenCalledTimes(1);
  });

  it("rooms:messages with fix team reads through the fix join, not the project room", async () => {
    const fix = fakeFixRoom();
    const rooms = { messages: vi.fn(), tasks: vi.fn(), post: vi.fn() };
    const table = createDispatchTable(fakeDeps({ fixRoom: fix as never, rooms: rooms as never }));
    await callAs(table, REMOTE_ORIGIN, "rooms:messages", { fix: TEAM, since: 4 });
    expect(fix.messages).toHaveBeenCalledWith({ team: TEAM, since: 4 });
    await callAs(table, REMOTE_ORIGIN, "rooms:tasks", { fix: TEAM });
    expect(fix.tasks).toHaveBeenCalledWith({ team: TEAM });
    await callAs(table, REMOTE_ORIGIN, "rooms:post", { fix: TEAM, text: "hello" });
    expect(fix.post).toHaveBeenCalledWith({ team: TEAM, text: "hello" });
    expect(rooms.messages).not.toHaveBeenCalled();
    expect(rooms.tasks).not.toHaveBeenCalled();
    expect(rooms.post).not.toHaveBeenCalled();
    // Not a fix team name: refused before any service.
    await expect(call(table, "rooms:messages", { fix: "../etc" })).rejects.toThrow();
    await expect(call(table, "rooms:post", { fix: TEAM, text: "" })).rejects.toThrow();
  });

  it("checks every shape at the handler", async () => {
    const fix = fakeFixRoom();
    const table = createDispatchTable(fakeDeps({ fixRoom: fix as never }));
    await expect(call(table, "fixroom:join", { team: "nope" })).rejects.toThrow("Invalid fix room");
    await expect(
      call(table, "fixroom:setMembers", { team: TEAM, members: Array(21).fill("a") }),
    ).rejects.toThrow();
    await expect(
      call(table, "fixroom:open", { conv: "c", root: "r", members: [1] }),
    ).rejects.toThrow();
    await expect(
      call(table, "fixroom:connect", { team: TEAM, target: { kind: "x" } }),
    ).rejects.toThrow();
    await expect(
      call(table, "fixroom:connect", { team: TEAM, target: { kind: "new", agentId: "a" } }),
    ).rejects.toThrow();
    await call(table, "fixroom:connect", {
      team: TEAM,
      target: { kind: "new", agentId: "a", worktree: "fix/x", brief: "go" },
    });
    expect(fix.connect).toHaveBeenCalledWith(TEAM, {
      kind: "new",
      agentId: "a",
      worktree: "fix/x",
      brief: "go",
    });
  });

  it("refuses without the service", async () => {
    const table = createDispatchTable(fakeDeps());
    await expect(call(table, "fixroom:pending")).rejects.toThrow("not available");
  });
});
