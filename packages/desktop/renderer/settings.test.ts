// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig, type JarvisConfig } from "../src/config.js";
import { MESSAGES, PRIMARY_LANGUAGE } from "../src/messages.js";
import { PERSONAL_PROJECT } from "../src/personal.js";
import type { BindChoice, RemoteStatus } from "@jarvis/remote";
import {
  initSettings,
  openSettings,
  relativeToProject,
  savePrayerSettings,
  saveSettings,
} from "./settings.js";
import { initKeepAwake } from "./keep-awake.js";
import { setTerminalFontBase, terminalFontSize } from "./terminal-font.js";
import { encodeQr, qrToCanvas } from "./vendor/qr.js";

// The real encoder is unit-tested on its own (vendor/qr.test.ts); here we
// only need to see how settings.ts calls it — with exactly the pairing
// link, only while a pairing window is open.
vi.mock("./vendor/qr.js", () => ({
  encodeQr: vi.fn(() => ({ size: 21, modules: [] })),
  qrToCanvas: vi.fn(),
}));

// Settings → Tracker is tested on its own (settings-tracker.test.ts); here only how settings.ts
// mounts it, reloads it and keeps its events out of the jarvis.yaml autosave.
const tracker = vi.hoisted(() => ({ mounts: 0, reloads: 0 }));
vi.mock("./settings-tracker.js", () => ({
  renderTrackerSettings: (host: HTMLElement) => {
    tracker.mounts += 1;
    const button = document.createElement("button");
    button.id = "tracker-inner";
    const box = document.createElement("input");
    box.id = "tracker-inner-box";
    host.replaceChildren(button, box);
    return {
      reload: () => {
        tracker.reloads += 1;
        return Promise.resolve();
      },
      open: vi.fn(),
    };
  },
}));

// jsdom implements no canvas context and logs a "not implemented" warning
// on every getContext("2d") call otherwise — settings.ts's clear-on-closed
// path calls it on every non-open pairing render, which is most tests in
// this file. Stub a minimal 2D context once so output stays pristine; the
// dedicated clearRect test below overrides it for a single call.
const fakeQrContext = { fillStyle: "", fillRect: () => {}, clearRect: () => {} };
const qrCanvasGetContext = vi
  .spyOn(HTMLCanvasElement.prototype, "getContext")
  .mockReturnValue(fakeQrContext as unknown as CanvasRenderingContext2D);

type Recorded = { call: string; args: unknown[] };

function sample(): JarvisConfig {
  return {
    registry: {
      agents: {
        "claude-main": {
          command: "claude-main",
          model: "opus",
          default: true,
          configDir: "/x/.claude-main",
        },
        copilot: { command: "copilot" },
      },
      routing: [{ match: { project: "acme" }, agent: "claude-main" }],
    },
    projects: { acme: "/x/projects/acme" },
    databases: {},
    editors: {},
    clusters: {},
    docker: {},
    chat: {},
    workflows: {},
    headlamp: { binary: "/some/path" },
    prayer: { enabled: false },
    terminal: {
      completion: { enabled: true, historyPath: "/h", commandLogPath: "/l" },
      blocks: { enabled: true, inputEditor: true },
      notifyAfterSeconds: 30,
      fontSize: 12,
    },
    voice: {
      engine: "say" as const,
      piperBinary: "/opt/piper",
      piperModel: "/voices/alan.onnx",
      piperArabicModel: "/voices/ar.onnx",
      englishVoice: "Daniel",
      arabicVoice: "Majed",
      greeting: {
        en: "Good {timeOfDay} sir, how can I help you today?",
        ar: "{timeOfDay} يا سيدي",
      },
      speakGreeting: true,
    },
    brain: {
      systemPrompt: "You are Jarvis.",
      cwd: "/x/.config/jarvis/brain",
      accountId: "claude-main",
    },
    whisper: { binaryPath: "/opt/whisper/bin", modelPath: "/opt/whisper/model.bin" },
    performance: {
      suspendTabsAfterMinutes: 15,
      stopSidecarsAfterMinutes: 10,
      terminalScrollback: 5000,
    },
    browser: { allowPopups: true, openTerminalLinksInternally: true },
    workspace: { layout: "horizontal", treeScale: 100 },
    sessions: { importWindowDays: 30 },
    remote: {
      enabled: false,
      bindAddress: "127.0.0.1",
      port: 7717,
      sidecarProxy: false,
      tls: {},
      push: { enabled: false, includeProjectNames: false },
      web: { enabled: false },
      tailnet: { enabled: false, relay: false },
      idleDisableMinutes: 0,
    },
    daemon: { enabled: false },
    sessionsDbPath: "/x/.config/jarvis/sessions.db",
  };
}

/** The config a recorded `saveSettings` call carried.
 *
 *  Written as a function because `savedConfig(saved).docker`
 *  puts the member access outside the optional chain: a test where Save never
 *  fired would throw on undefined rather than fail with a reason. */
function savedConfig(saved: Recorded | undefined): JarvisConfig {
  if (saved === undefined) throw new Error("saveSettings was never called");
  return saved.args[0] as JarvisConfig;
}

function harness(config: JarvisConfig = sample()): { calls: Recorded[]; config: JarvisConfig } {
  document.body.innerHTML = `
    <div id="settings-status"></div>
    <button id="settings-restart" hidden></button>
    <button id="settings-tools"></button>
    <button id="settings-undo"></button>
    <button id="settings-agent-add"></button>
    <div id="settings-agents"></div>
    <button id="settings-routing-add"></button>
    <div id="settings-routing"></div>
    <button id="settings-project-add"></button>
    <div id="settings-projects"></div>
    <button id="settings-database-add"></button>
    <div id="settings-databases"></div>
    <button id="settings-editor-add"></button>
    <div id="settings-editors"></div>
    <button id="settings-docker-add"></button>
    <button id="settings-docker-autopopulate"></button>
    <div id="settings-docker"></div>
    <div id="settings-docker-picker" hidden></div>
    <button id="settings-chat-add"></button>
    <div id="settings-chat"></div>
    <input id="settings-brain-cwd" />
    <select id="settings-brain-account"></select>
    <textarea id="settings-brain-prompt"></textarea>
    <select id="settings-voice-en"></select>
    <button id="settings-voice-en-play"></button>
    <select id="settings-voice-ar"></select>
    <button id="settings-voice-ar-play"></button>
    <div id="settings-voice-note"></div>
    <input id="settings-speak-greeting" type="checkbox" />
    <textarea id="settings-greeting-en"></textarea>
    <textarea id="settings-greeting-ar"></textarea>
    <input id="settings-terminal-font-size" type="number" />
    <input id="settings-allow-popups" type="checkbox" />
    <input id="settings-terminal-links-internal" type="checkbox" />
    <input id="settings-browser-homepage" />
    <label id="settings-workspace-layout-label"></label>
    <select id="settings-workspace-layout"></select>
    <div id="settings-tree-scale-row" hidden>
      <label id="settings-tree-scale-label"></label>
      <select id="settings-tree-scale"></select>
      <div id="settings-tree-scale-note"></div>
    </div>
    <input id="settings-whisper-binary" />
    <input id="settings-whisper-model" />
    <div id="settings-remote-title"></div>
    <div id="settings-remote-owner"></div>
    <label id="settings-remote-enabled-label"></label>
    <input id="settings-remote-enabled" type="checkbox" />
    <span id="settings-remote-state"></span>
    <div id="settings-remote-enable-blocked" hidden></div>
    <label id="settings-remote-idle-label"></label>
    <input id="settings-remote-idle" />
    <div id="settings-remote-idle-note"></div>
    <div id="settings-remote-idle-state" hidden></div>
    <span id="settings-remote-reachable-label"></span>
    <div id="settings-remote-choices"></div>
    <div id="settings-remote-all-note" hidden></div>
    <label id="settings-remote-port-label"></label>
    <input id="settings-remote-port" />
    <div id="settings-remote-port-note"></div>
    <label id="settings-remote-proxy-label"></label>
    <input id="settings-remote-proxy" type="checkbox" />
    <div id="settings-remote-proxy-note"></div>
    <div id="settings-remote-certificate" hidden></div>
    <span id="settings-remote-cert-status"></span>
    <button id="settings-remote-cert-button"></button>
    <div id="settings-remote-cert-error" hidden></div>
    <div id="settings-remote-cert-hint" hidden></div>
    <label id="settings-remote-push-label"></label>
    <input id="settings-remote-push" type="checkbox" />
    <div id="settings-remote-push-note"></div>
    <label id="settings-remote-push-projects-label"></label>
    <input id="settings-remote-push-projects" type="checkbox" />
    <div id="settings-remote-push-projects-note"></div>
    <label id="settings-remote-web-label"></label>
    <input id="settings-remote-web" type="checkbox" />
    <div id="settings-remote-web-note"></div>
    <div id="settings-remote-web-state"></div>
    <label id="settings-remote-tailnet-label"></label>
    <input id="settings-remote-tailnet" type="checkbox" />
    <div id="settings-remote-tailnet-note"></div>
    <div id="settings-remote-tailnet-state"></div>
    <label id="settings-remote-tailnet-relay-label"></label>
    <input id="settings-remote-tailnet-relay" type="checkbox" />
    <div id="settings-remote-tailnet-relay-note"></div>
    <div id="settings-remote-tailnet-background" hidden></div>
    <div id="settings-remote-tailnet-confirm" hidden>
      <div id="settings-remote-tailnet-confirm-text"></div>
      <button id="settings-remote-tailnet-confirm-yes"></button>
      <button id="settings-remote-tailnet-confirm-no"></button>
    </div>
    <div id="settings-remote-tailnet-result" hidden></div>
    <div id="settings-remote-tailnet-command" hidden></div>
    <div id="settings-remote-web-access" hidden>
      <div id="settings-remote-web-url"></div>
      <button id="settings-remote-web-open"></button>
      <canvas id="settings-remote-web-qr"></canvas>
      <div id="settings-remote-web-qr-note"></div>
    </div>
    <div id="settings-remote-problem" hidden></div>
    <div id="settings-remote-group-reach"></div>
    <div id="settings-remote-group-notify"></div>
    <div id="settings-remote-group-elsewhere"></div>
    <div id="settings-remote-group-more"></div>
    <div id="settings-remote-pair-title"></div>
    <div id="settings-remote-pair-reach"></div>
    <button id="settings-remote-new-code"></button>
    <div id="settings-remote-pair-note"></div>
    <div id="settings-remote-pair-code"></div>
    <canvas id="remote-pair-qr" hidden></canvas>
    <div id="settings-remote-pair-fingerprint"></div>
    <div id="settings-remote-pair-expiry"></div>
    <button id="settings-remote-pair-cancel" hidden></button>
    <div id="settings-remote-devices-title"></div>
    <div id="settings-remote-devices"></div>
    <div id="settings-remote-warning"></div>
    <div id="settings-remote-no-credential"></div>`;

  const calls: Recorded[] = [];
  (window as unknown as { jarvis: Record<string, unknown> }).jarvis = {
    onCollab: () => () => {},
    peopleView: () =>
      Promise.resolve({ enabled: false, relay: "none", signedIn: false, replaced: false }),
    // The voice section's note names a macOS preference pane, so these cases
    // are written as a Mac user sees them; the Linux case sets its own.
    platform: "darwin",
    getSettings: () => Promise.resolve(config),
    listVoices: () =>
      Promise.resolve([
        { name: "Alan (neural)", language: "en_GB", upgraded: true, engine: "piper" },
        { name: "Daniel", language: "en_GB", upgraded: false, engine: "say" },
        { name: "Daniel (Enhanced)", language: "en_GB", upgraded: true, engine: "say" },
        { name: "Samantha", language: "en_US", upgraded: false, engine: "say" },
        { name: "Majed", language: "ar_001", upgraded: false, engine: "say" },
      ]),
    previewVoice: (...args: unknown[]) => {
      calls.push({ call: "previewVoice", args });
      return Promise.resolve();
    },
    saveSettings: (draft: unknown) => {
      calls.push({ call: "saveSettings", args: [draft] });
      return Promise.resolve({ ok: true });
    },
    testAgent: (agent: unknown) => {
      calls.push({ call: "testAgent", args: [agent] });
      return Promise.resolve({ id: "x", ok: true, detail: "1.0.0" });
    },
    restartApp: () => {
      calls.push({ call: "restartApp", args: [] });
      return Promise.resolve();
    },
    remoteBindChoices: () =>
      Promise.resolve([
        { address: "127.0.0.1", iface: "lo0", kind: "loopback" },
        { address: "192.168.100.69", iface: "en0", kind: "lan" },
        { address: "100.84.17.203", iface: "utun4", kind: "mesh" },
      ]),
    remoteStatus: () =>
      Promise.resolve({
        enabled: false,
        listening: undefined,
        pairing: { kind: "closed" },
        devices: [],
        problem: undefined,
      }),
    openRemotePairing: () => Promise.resolve({ ok: true, value: undefined }),
    cancelRemotePairing: () => Promise.resolve(),
    decideRemotePairing: () => Promise.resolve(true),
    revokeRemoteDevice: () => Promise.resolve({ ok: true, value: undefined }),
    // Phase 0: every harness starts with an owner password already set, so
    // the Enable switch behaves as it did before the gate existed; the
    // owner-account tests override this.
    ownerStatus: () => Promise.resolve({ hasPassword: true, passkeys: [] }),
    setOwnerPassword: (...args: unknown[]) => {
      calls.push({ call: "setOwnerPassword", args });
      return Promise.resolve({ ok: true });
    },
    deletePasskey: (...args: unknown[]) => {
      calls.push({ call: "deletePasskey", args });
      return Promise.resolve({ ok: true, value: undefined });
    },
    signOutEverywhere: () => {
      calls.push({ call: "signOutEverywhere", args: [] });
      return Promise.resolve();
    },
    onRemoteStatus: () => {},
    openWebClient: () => {
      calls.push({ call: "openWebClient", args: [] });
      return Promise.resolve(true);
    },
    tailscaleCert: () => {
      calls.push({ call: "tailscaleCert", args: [] });
      return Promise.resolve({
        ok: true,
        certPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.crt",
        keyPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.key",
        name: "m1.tailnet.ts.net",
      });
    },
    tailnetEnable: (...args: unknown[]) => {
      calls.push({ call: "tailnetEnable", args });
      return Promise.resolve({ ok: true, commands: [] });
    },
    tailnetDisable: () => {
      calls.push({ call: "tailnetDisable", args: [] });
      return Promise.resolve({ ok: true, commands: [] });
    },
    openTab: (...args: unknown[]) => {
      calls.push({ call: "openTab", args });
      return Promise.resolve();
    },
    dockerContainers: () =>
      Promise.resolve({
        ok: true,
        value: [
          {
            name: "acme-app-1",
            id: "a",
            image: "app:latest",
            state: "running",
            status: "running",
            ports: [],
            composeProject: "acme",
            composeWorkingDir: "/x/projects/acme",
            composeService: "app",
          },
          {
            name: "other-app-1",
            id: "b",
            image: "other:latest",
            state: "running",
            status: "running",
            ports: [],
            composeProject: "other",
            composeWorkingDir: "/x/projects/other",
            composeService: "app",
          },
        ],
      }),
  };
  return { calls, config };
}

function change(element: Element): void {
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const jarvisApi = (): Record<string, unknown> =>
  (window as unknown as { jarvis: Record<string, unknown> }).jarvis;

let nudges = 0;

/** Settings writes a change as it is committed and writes nothing when
 *  nothing changed, so a test that wants to see what the draft holds makes
 *  one unrelated edit — a browser home page, which no startup service reads
 *  — and looks at the write that follows. */
async function nudge(): Promise<void> {
  const field = document.getElementById("settings-browser-homepage") as HTMLInputElement;
  nudges += 1;
  field.value = `https://nudge.test/${nudges}`;
  change(field);
  await flush();
}

beforeEach(() => {
  harness();
  initSettings();
  // terminal-font.ts's state outlives a test: back to the sample's 12.
  setTerminalFontBase(12);
});

describe("openSettings", () => {
  it("draws one row per configured agent", async () => {
    await openSettings();

    expect(document.querySelectorAll("#settings-agents .settings-row")).toHaveLength(2);
  });

  it("draws one row per routing rule", async () => {
    await openSettings();

    expect(document.querySelectorAll("#settings-routing .settings-row")).toHaveLength(1);
  });

  it("draws one row per project", async () => {
    await openSettings();

    expect(document.querySelectorAll("#settings-projects .settings-row")).toHaveLength(1);
  });

  it("populates the brain fields", async () => {
    await openSettings();

    expect((document.getElementById("settings-brain-cwd") as HTMLInputElement).value).toBe(
      "/x/.config/jarvis/brain",
    );
    expect((document.getElementById("settings-brain-prompt") as HTMLTextAreaElement).value).toBe(
      "You are Jarvis.",
    );
    expect((document.getElementById("settings-brain-account") as HTMLSelectElement).value).toBe(
      "claude-main",
    );
  });

  it("populates the whisper fields", async () => {
    await openSettings();

    expect((document.getElementById("settings-whisper-binary") as HTMLInputElement).value).toBe(
      "/opt/whisper/bin",
    );
  });

  // Mirrors parseConfig's own requirement: only an agent with a configDir
  // can be brain.accountId, so the UI cannot even offer one without.
  it("offers only agents with a configDir as the brain account", async () => {
    await openSettings();

    const options = [
      ...(document.getElementById("settings-brain-account") as HTMLSelectElement).options,
    ]
      .map((option) => option.value)
      .filter((value) => value !== "");

    expect(options).toEqual(["claude-main"]);
  });

  it("populates the routing rule's agent select from the current agents", async () => {
    await openSettings();

    const options = [...document.querySelector("#settings-routing select")!.children].map(
      (option) => (option as HTMLOptionElement).value,
    );

    expect(options).toContain("claude-main");
    expect(options).toContain("copilot");
  });
});

describe("settings row editing", () => {
  it("commits an agent field edit into the draft on change, not on input", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    const commandInput = document.querySelectorAll<HTMLInputElement>(
      "#settings-agents .settings-row input",
    )[1] as HTMLInputElement;

    commandInput.value = "claude-main-renamed-command";
    commandInput.dispatchEvent(new Event("input", { bubbles: true }));
    await nudge();

    // The edit is not committed yet — only "input" fired, not "change" —
    // so the draft the next write sends still has the original value.
    const saved = calls.findLast((entry) => entry.call === "saveSettings");
    const sent = saved?.args[0] as JarvisConfig | undefined;
    expect(sent?.registry.agents["claude-main"]?.command).toBe("claude-main");
  });

  it("adds a new blank agent row", async () => {
    await openSettings();

    document.getElementById("settings-agent-add")?.click();

    expect(document.querySelectorAll("#settings-agents .settings-row")).toHaveLength(3);
  });

  it("removes an agent row", async () => {
    await openSettings();
    const removeButtons = document.querySelectorAll<HTMLElement>(
      "#settings-agents .settings-row-remove",
    );

    removeButtons[0]?.click();

    expect(document.querySelectorAll("#settings-agents .settings-row")).toHaveLength(1);
  });

  // The spec's own explicit requirement: deleting an agent must not leave a
  // routing rule or brain.accountId silently pointing at nothing.
  it("blanks a routing rule's target when its agent is deleted", async () => {
    await openSettings();
    const removeButtons = document.querySelectorAll<HTMLElement>(
      "#settings-agents .settings-row-remove",
    );
    // claude-main is the first agent row and is targeted by the one routing
    // rule in the fixture.
    removeButtons[0]?.click();

    const agentSelect = document.querySelector<HTMLSelectElement>("#settings-routing select");
    expect(agentSelect?.value).toBe("");
  });

  it("clears brain.accountId when the agent it names is deleted", async () => {
    await openSettings();
    const removeButtons = document.querySelectorAll<HTMLElement>(
      "#settings-agents .settings-row-remove",
    );
    removeButtons[0]?.click();

    expect((document.getElementById("settings-brain-account") as HTMLSelectElement).value).toBe("");
  });

  it("adds a new blank routing rule", async () => {
    await openSettings();

    document.getElementById("settings-routing-add")?.click();

    expect(document.querySelectorAll("#settings-routing .settings-row")).toHaveLength(2);
  });

  it("adds a new blank project row", async () => {
    await openSettings();

    document.getElementById("settings-project-add")?.click();

    expect(document.querySelectorAll("#settings-projects .settings-row")).toHaveLength(2);
  });

  it("removes a project row", async () => {
    await openSettings();
    document.querySelector<HTMLElement>("#settings-projects .settings-row-remove")?.click();

    expect(document.querySelectorAll("#settings-projects .settings-row")).toHaveLength(0);
  });

  it("renaming a project's name keeps its path", async () => {
    await openSettings();
    const nameInput = document.querySelector<HTMLInputElement>("#settings-projects input")!;

    nameInput.value = "acme-renamed";
    change(nameInput);
    await Promise.resolve();
  });
});

describe("Test button", () => {
  it("calls testAgent with the draft row's own command, without saving", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    const testButtons = [...document.querySelectorAll("#settings-agents button")].filter(
      (button) => button.textContent === "Test",
    );

    (testButtons[0] as HTMLElement).click();
    await Promise.resolve();

    expect(calls.some((entry) => entry.call === "testAgent")).toBe(true);
    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
  });

  it("shows a check mark for a healthy agent", async () => {
    await openSettings();
    const testButtons = [...document.querySelectorAll("#settings-agents button")].filter(
      (button) => button.textContent === "Test",
    );

    (testButtons[0] as HTMLElement).click();
    await Promise.resolve();

    expect(document.querySelector(".settings-test-status")?.textContent).toBe("✓");
  });

  it("shows a cross for an unhealthy agent", async () => {
    harness();
    initSettings();
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["testAgent"] = () =>
      Promise.resolve({ id: "x", ok: false, detail: "command not found" });
    await openSettings();
    const testButtons = [...document.querySelectorAll("#settings-agents button")].filter(
      (button) => button.textContent === "Test",
    );

    (testButtons[0] as HTMLElement).click();
    await Promise.resolve();

    expect(document.querySelector(".settings-test-status")?.textContent).toBe("✗");
  });
});

describe("Save and live apply", () => {
  it("writes nothing when Settings is opened and left alone", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await flush();

    expect(calls.filter((entry) => entry.call === "saveSettings")).toHaveLength(0);
  });

  it("sends the whole draft as soon as a change is committed, with no Save press", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    await nudge();

    const saves = calls.filter((entry) => entry.call === "saveSettings");
    expect(saves).toHaveLength(1);
    expect(savedConfig(saves[0]).browser.homePage).toBe(`https://nudge.test/${nudges}`);
    expect(savedConfig(saves[0]).registry.agents["claude-main"]?.command).toBe("claude-main");
  });

  it("writes once for several edits made in the same turn", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/new/cwd";
    change(cwd);
    await nudge();

    const saves = calls.filter((entry) => entry.call === "saveSettings");
    expect(saves).toHaveLength(1);
    expect(savedConfig(saves[0]).brain.cwd).toBe("/new/cwd");
  });

  // The write that is in flight was built from the draft as it stood then;
  // an edit made before it answers must still reach the file.
  it("saves again when an edit lands while a write is in flight", async () => {
    const { calls } = harness();
    initSettings();
    let release: (() => void) | undefined;
    const sent: JarvisConfig[] = [];
    jarvisApi()["saveSettings"] = (draft: JarvisConfig) => {
      sent.push(structuredClone(draft));
      return new Promise((resolve) => {
        release = () => resolve({ ok: true });
      });
    };
    await openSettings();

    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/first";
    change(cwd);
    await flush();
    cwd.value = "/second";
    change(cwd);
    await flush();
    expect(sent.map((config) => config.brain.cwd)).toEqual(["/first"]);

    release?.();
    await flush();
    expect(sent.map((config) => config.brain.cwd)).toEqual(["/first", "/second"]);
    expect(calls).toHaveLength(0);
    // Let the second write answer too: the module outlives this test, and a
    // write left in flight would hold back every save after it.
    release?.();
    await flush();
  });

  it("shows live apply status without a restart prompt after a successful save", async () => {
    await openSettings();

    await nudge();

    expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(true);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsSavedLive(PRIMARY_LANGUAGE),
    );
  });

  it("keeps a restart option when startup-service settings changed", async () => {
    await openSettings();
    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/new/cwd";
    change(cwd);
    await flush();
    expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(false);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsSavedRestart(PRIMARY_LANGUAGE),
    );
  });

  // The old button vanished on the next edit, so a restart that was still
  // owed stopped being offered the moment anything else was touched.
  it("keeps offering the restart through later edits and a reopen, until the change is undone", async () => {
    await openSettings();
    const restart = () => (document.getElementById("settings-restart") as HTMLElement).hidden;
    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    const original = cwd.value;
    cwd.value = "/new/cwd";
    change(cwd);
    await flush();
    expect(restart()).toBe(false);

    await nudge();
    expect(restart()).toBe(false);

    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["getSettings"] = () => {
      const config = sample();
      config.brain.cwd = "/new/cwd";
      return Promise.resolve(config);
    };
    await openSettings();
    expect(restart()).toBe(false);

    const again = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    again.value = original;
    change(again);
    await flush();
    expect(restart()).toBe(true);
  });

  it("saves a new terminal font size and applies it live, without a restart prompt", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    const input = document.getElementById("settings-terminal-font-size") as HTMLInputElement;
    expect(input.value).toBe("12");

    input.value = "16";
    change(input);
    await flush();

    const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
    expect(saved.terminal.fontSize).toBe(16);
    expect(terminalFontSize()).toBe(16);
    expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(true);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsSavedLive(PRIMARY_LANGUAGE),
    );
  });

  it("puts an out-of-range or fractional font size back rather than keeping it", async () => {
    await openSettings();
    const input = document.getElementById("settings-terminal-font-size") as HTMLInputElement;

    for (const bad of ["99", "2", "", "12.5"]) {
      input.value = bad;
      change(input);
      expect(input.value).toBe("12");
    }
  });

  it("shows the headline and technical detail on a failed save, without a restart prompt", async () => {
    harness();
    initSettings();
    jarvisApi()["saveSettings"] = () =>
      Promise.resolve({
        ok: false,
        text: "Couldn't save settings — see below.",
        detail: "Config `agents.x.command` must be a string",
        language: "en",
      });
    await openSettings();

    await nudge();

    const status = document.getElementById("settings-status");
    expect(status?.textContent).toContain("Couldn't save settings");
    expect(status?.textContent).toContain("Config `agents.x.command` must be a string");
    expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(true);
  });

  // A refused write changed nothing on disk, so the edit is still unsaved:
  // it stays on screen and goes out again with the next change.
  it("keeps a refused edit in the draft and sends it again with the next change", async () => {
    harness();
    initSettings();
    const sent: JarvisConfig[] = [];
    let accept = false;
    jarvisApi()["saveSettings"] = (draft: JarvisConfig) => {
      sent.push(structuredClone(draft));
      return Promise.resolve(
        accept ? { ok: true } : { ok: false, text: "No.", detail: "bad", language: "en" },
      );
    };
    await openSettings();
    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/kept";
    change(cwd);
    await flush();
    expect((document.getElementById("settings-undo") as HTMLButtonElement).disabled).toBe(true);

    accept = true;
    await nudge();
    expect(sent.at(-1)?.brain.cwd).toBe("/kept");
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsSavedRestart(PRIMARY_LANGUAGE),
    );
  });

  it("reports a write that threw as a failed save", async () => {
    harness();
    initSettings();
    jarvisApi()["saveSettings"] = () => Promise.reject(new Error("socket closed"));
    await openSettings();

    await nudge();

    const status = document.getElementById("settings-status");
    expect(status?.textContent).toContain(MESSAGES.settingsSaveFailed(PRIMARY_LANGUAGE));
    expect(status?.textContent).toContain("socket closed");
  });

  it("calls restartApp when the restart button is clicked", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-restart")?.click();
    await Promise.resolve();

    expect(calls.some((entry) => entry.call === "restartApp")).toBe(true);
  });

  it("clears a stale save status when a field is edited again", async () => {
    await openSettings();
    await nudge();
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsSavedLive(PRIMARY_LANGUAGE),
    );

    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/new/cwd";
    change(cwd);

    // Before the write this edit queued has answered.
    expect(document.getElementById("settings-status")?.textContent).toBe("");
  });

  it("writes prayer edits as they are made", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    await savePrayerSettings({ enabled: true });
    await flush();

    expect(savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).prayer).toEqual({
      enabled: true,
    });
  });
});

describe("Undo", () => {
  const undo = () => document.getElementById("settings-undo") as HTMLButtonElement;
  const cwd = () => document.getElementById("settings-brain-cwd") as HTMLInputElement;

  async function edit(value: string): Promise<void> {
    cwd().value = value;
    change(cwd());
    await flush();
  }

  it("is off until something has been changed", async () => {
    await openSettings();
    expect(undo().disabled).toBe(true);
    expect(undo().textContent).toBe(MESSAGES.settingsUndo(PRIMARY_LANGUAGE));

    await edit("/one");
    expect(undo().disabled).toBe(false);
  });

  it("puts the previous value back, on screen and in the file, one change at a time", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    const original = cwd().value;
    await edit("/one");
    await edit("/two");

    undo().click();
    await flush();
    expect(cwd().value).toBe("/one");
    expect(savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).brain.cwd).toBe(
      "/one",
    );

    undo().click();
    await flush();
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsUndone(PRIMARY_LANGUAGE),
    );
    expect(cwd().value).toBe(original);
    expect(savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).brain.cwd).toBe(
      original,
    );
    // Undoing is not itself a step to go back to.
    expect(undo().disabled).toBe(true);
  });

  it("brings back a removed row", async () => {
    await openSettings();
    const rows = () => document.querySelectorAll("#settings-agents .settings-row").length;
    const before = rows();

    // The second agent: no routing rule points at it, so removing it leaves
    // nothing half-filled and the removal is written at once.
    document.querySelectorAll<HTMLElement>("#settings-agents .settings-row-remove")[1]?.click();
    await flush();
    expect(rows()).toBe(before - 1);

    undo().click();
    await flush();
    expect(rows()).toBe(before);
  });

  // `remote` is also written by pairing and the Tailscale switch, so a
  // snapshot's copy can be stale: restoring it could turn the bridge on.
  it("never restores remote access from the snapshot", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await edit("/one");

    const port = document.getElementById("settings-remote-port") as HTMLInputElement;
    port.value = "7799";
    change(port);
    await flush();
    await edit("/two");

    undo().click();
    await flush();
    const written = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
    expect(written.brain.cwd).toBe("/one");
    expect(written.remote.port).toBe(7799);
  });

  it("forgets its steps when Settings is reopened", async () => {
    await openSettings();
    await edit("/one");
    expect(undo().disabled).toBe(false);

    await openSettings();
    expect(undo().disabled).toBe(true);
  });
});

describe("databases section", () => {
  function withConnections(): JarvisConfig {
    return {
      ...sample(),
      databases: {
        acme: [
          {
            id: "main",
            label: "Local",
            engine: "mysql",
            host: "127.0.0.1",
            port: 3306,
            user: "root",
          },
        ],
      },
    };
  }

  it("renders one row per connection", async () => {
    harness(withConnections());
    initSettings();
    await openSettings();

    expect(document.querySelectorAll("#settings-databases .settings-row")).toHaveLength(1);
  });

  it("edits a connection field into the draft", async () => {
    const { calls } = harness(withConnections());
    initSettings();
    await openSettings();

    const host = document.querySelector<HTMLInputElement>(
      '#settings-databases input[data-field="host"]',
    )!;
    host.value = "db.internal";
    change(host);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.databases["acme"]?.[0]?.host).toBe("db.internal");
  });

  it("commits a port as a number, and ignores a non-numeric one", async () => {
    const { calls } = harness(withConnections());
    initSettings();
    await openSettings();

    const port = document.querySelector<HTMLInputElement>(
      '#settings-databases input[data-field="port"]',
    )!;
    port.value = "3307";
    change(port);
    port.value = "not a port";
    change(port);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.databases["acme"]?.[0]?.port).toBe(3307);
  });

  it("removes a connection from its own remove control", async () => {
    harness(withConnections());
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-databases .settings-row-remove")?.click();

    expect(document.querySelectorAll("#settings-databases .settings-row")).toHaveLength(0);
  });

  it("adds a connection with an id that does not collide", async () => {
    harness(withConnections());
    initSettings();
    await openSettings();

    document.getElementById("settings-database-add")?.click();

    const ids = [
      ...document.querySelectorAll<HTMLInputElement>('#settings-databases input[data-field="id"]'),
    ].map((input) => input.value);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
  });

  it("disables + Add connection when no project is configured", async () => {
    harness({ ...sample(), projects: {}, databases: {}, registry: sample().registry });
    initSettings();
    await openSettings();

    expect((document.getElementById("settings-database-add") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("moves a connection between projects through its project select", async () => {
    const config = withConnections();
    config.projects = { acme: "/x/a", storefront: "/x/b" };
    const { calls } = harness(config);
    initSettings();
    await openSettings();

    const select = document.querySelector<HTMLSelectElement>("#settings-databases select")!;
    select.value = "storefront";
    change(select);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.databases["acme"]).toBeUndefined();
    expect(saved.databases["storefront"]?.[0]?.id).toBe("main");
  });

  // A connection keyed to a project that no longer exists is a config
  // parseConfig would reject outright, so the two mutations travel together.
  it("drops a deleted project's connections in the same mutation", async () => {
    const { calls } = harness(withConnections());
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-projects .settings-row-remove")?.click();
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.databases["acme"]).toBeUndefined();
  });

  it("follows a project rename", async () => {
    const { calls } = harness(withConnections());
    initSettings();
    await openSettings();

    const nameInput = document.querySelector<HTMLInputElement>("#settings-projects input")!;
    nameInput.value = "acme-2";
    change(nameInput);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.databases["acme"]).toBeUndefined();
    expect(saved.databases["acme-2"]?.[0]?.id).toBe("main");
  });
});

describe("editor roots section", () => {
  function withRoots(): JarvisConfig {
    return {
      ...sample(),
      editors: { acme: [{ name: "portal-vue", path: "portal-vue" }] },
    };
  }

  async function saved(calls: Recorded[]): Promise<JarvisConfig> {
    await nudge();
    return calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
  }

  it("renders one row per root", async () => {
    harness(withRoots());
    initSettings();
    await openSettings();

    expect(document.querySelectorAll("#settings-editors .settings-row")).toHaveLength(1);
  });

  it("edits a root's path into the draft", async () => {
    const { calls } = harness(withRoots());
    initSettings();
    await openSettings();

    const path = document.querySelector<HTMLInputElement>(
      '#settings-editors input[data-field="path"]',
    )!;
    path.value = "services/api";
    change(path);

    expect((await saved(calls)).editors["acme"]?.[0]?.path).toBe("services/api");
  });

  it("renames a root", async () => {
    const { calls } = harness(withRoots());
    initSettings();
    await openSettings();

    const name = document.querySelector<HTMLInputElement>(
      '#settings-editors input[data-field="name"]',
    )!;
    name.value = "portal";
    change(name);

    expect((await saved(calls)).editors["acme"]?.[0]?.name).toBe("portal");
  });

  // The rule the whole Settings route is built on: a re-render per keystroke
  // takes the focus out of the field mid-word.
  it("commits on change, never on input", async () => {
    const { calls } = harness(withRoots());
    initSettings();
    await openSettings();

    const path = document.querySelector<HTMLInputElement>(
      '#settings-editors input[data-field="path"]',
    )!;
    path.value = "half-typ";
    path.dispatchEvent(new Event("input", { bubbles: true }));

    expect((await saved(calls)).editors["acme"]?.[0]?.path).toBe("portal-vue");
  });

  it("removes a root from its own remove control", async () => {
    harness(withRoots());
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-editors .settings-row-remove")?.click();

    expect(document.querySelectorAll("#settings-editors .settings-row")).toHaveLength(0);
  });

  it("adds a root with a name that does not collide", async () => {
    harness(withRoots());
    initSettings();
    await openSettings();

    document.getElementById("settings-editor-add")?.click();

    const names = [
      ...document.querySelectorAll<HTMLInputElement>('#settings-editors input[data-field="name"]'),
    ].map((input) => input.value);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  it("disables + Add root when no project is configured", async () => {
    harness({ ...sample(), projects: {}, editors: {}, registry: sample().registry });
    initSettings();
    await openSettings();

    expect((document.getElementById("settings-editor-add") as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("moves a root between projects through its project select", async () => {
    const config = withRoots();
    config.projects = { acme: "/x/a", storefront: "/x/b" };
    const { calls } = harness(config);
    initSettings();
    await openSettings();

    const select = document.querySelector<HTMLSelectElement>("#settings-editors select")!;
    select.value = "storefront";
    change(select);

    const config2 = await saved(calls);
    expect(config2.editors["acme"]).toBeUndefined();
    expect(config2.editors["storefront"]?.[0]?.name).toBe("portal-vue");
  });

  // Same reasoning as the databases section: a root keyed to a project that
  // no longer exists is a config parseConfig would refuse to load.
  it("drops a deleted project's roots in the same mutation", async () => {
    const { calls } = harness(withRoots());
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-projects .settings-row-remove")?.click();

    expect((await saved(calls)).editors["acme"]).toBeUndefined();
  });

  it("follows a project rename", async () => {
    const { calls } = harness(withRoots());
    initSettings();
    await openSettings();

    const nameInput = document.querySelector<HTMLInputElement>("#settings-projects input")!;
    nameInput.value = "acme-2";
    change(nameInput);

    const config = await saved(calls);
    expect(config.editors["acme"]).toBeUndefined();
    expect(config.editors["acme-2"]?.[0]?.name).toBe("portal-vue");
  });
});

describe("voice section", () => {
  /** Settings loads the voice list after its first render. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  it("offers the installed voices for each language", async () => {
    harness();
    initSettings();
    await openSettings();
    await settle();

    const english = [...document.querySelectorAll("#settings-voice-en option")].map(
      (o) => o.textContent,
    );
    expect(english).toEqual([
      "Alan (neural) · en_GB",
      "Daniel · en_GB",
      "Daniel (Enhanced) · en_GB",
      "Samantha · en_US",
    ]);

    const arabic = [...document.querySelectorAll("#settings-voice-ar option")].map(
      (o) => o.textContent,
    );
    expect(arabic).toEqual(["Majed · ar_001"]);
  });

  it("selects the configured voice", async () => {
    harness();
    initSettings();
    await openSettings();
    await settle();

    expect((document.getElementById("settings-voice-en") as HTMLSelectElement).value).toBe(
      "Daniel",
    );
  });

  // Opening Settings must not silently rewrite a configured voice to
  // whatever happened to come first in the list.
  it("keeps a configured voice that is not installed selectable", async () => {
    const config = sample();
    config.voice.englishVoice = "Oliver";
    harness(config);
    initSettings();
    await openSettings();
    await settle();

    const select = document.getElementById("settings-voice-en") as HTMLSelectElement;
    expect(select.value).toBe("Oliver");
    expect(select.options[0]?.textContent).toBe("Oliver (not installed)");
  });

  it("plays a sample in the selected voice", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    document.getElementById("settings-voice-en-play")?.click();

    expect(calls).toContainEqual({ call: "previewVoice", args: ["Daniel", "en"] });
  });

  // The difference between a user who thinks the app sounds bad and one who
  // knows there is a better voice a download away.
  it("says how to get better voices when only compact ones are installed", async () => {
    const { calls } = harness();
    void calls;
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["listVoices"] = () =>
      Promise.resolve([{ name: "Daniel", language: "en_GB", upgraded: false, engine: "say" }]);
    initSettings();
    await openSettings();
    await settle();

    expect(document.getElementById("settings-voice-note")?.textContent).toContain("Manage Voices");
  });

  it("says nothing about Manage Voices off macOS, where that screen does not exist", async () => {
    // Every voice on the list there is a Piper model, which has no compact
    // and enhanced versions to choose between. The advice would be directions
    // to a preference pane the user does not have.
    const { calls } = harness();
    void calls;
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["platform"] = "linux";
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["listVoices"] = () =>
      Promise.resolve([{ name: "Daniel", language: "en_GB", upgraded: false, engine: "say" }]);
    initSettings();
    await openSettings();
    await settle();

    expect(document.getElementById("settings-voice-note")?.textContent).toBe("");
  });

  it("says nothing when an upgraded voice is already installed", async () => {
    harness();
    initSettings();
    await openSettings();
    await settle();

    expect(document.getElementById("settings-voice-note")?.textContent).toBe("");
  });

  // The greeting is the only thing the app says unprompted, so this is the
  // switch for a room that has to stay quiet. It silences the speech alone —
  // the text still reaches the conversation panel, which is why there is one
  // toggle here and not two.
  it("shows whether the greeting is spoken", async () => {
    harness();
    initSettings();
    await openSettings();
    await settle();

    expect((document.getElementById("settings-speak-greeting") as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("saves the greeting silenced", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const toggle = document.getElementById("settings-speak-greeting") as HTMLInputElement;
    toggle.checked = false;
    change(toggle);

    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.voice.speakGreeting).toBe(false);
    // Silencing it must not touch the greeting itself.
    expect(saved.voice.greeting.en).not.toBe("");
  });

  it("shows popups as allowed by default", async () => {
    harness();
    initSettings();
    await openSettings();
    await settle();

    expect((document.getElementById("settings-allow-popups") as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("saves popups turned off", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const toggle = document.getElementById("settings-allow-popups") as HTMLInputElement;
    toggle.checked = false;
    change(toggle);

    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.browser.allowPopups).toBe(false);
  });

  it("shows terminal links opening in Jarvis and saves them switched to the system browser", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const toggle = document.getElementById("settings-terminal-links-internal") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    toggle.checked = false;
    change(toggle);

    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.browser.openTerminalLinksInternally).toBe(false);
  });

  it("saves a configured default page and clears it back to unset", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const input = document.getElementById("settings-browser-homepage") as HTMLInputElement;
    input.value = "https://example.com";
    change(input);
    await Promise.resolve();

    let saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.browser.homePage).toBe("https://example.com");

    input.value = "  ";
    change(input);
    await Promise.resolve();

    const saves = calls.filter((entry) => entry.call === "saveSettings");
    saved = saves[saves.length - 1]?.args[0] as JarvisConfig;
    expect(saved.browser.homePage).toBeUndefined();
  });

  it("saves an edited voice and greeting", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const voice = document.getElementById("settings-voice-en") as HTMLSelectElement;
    voice.value = "Daniel (Enhanced)";
    change(voice);
    const greeting = document.getElementById("settings-greeting-en") as HTMLTextAreaElement;
    greeting.value = "Evening, boss.";
    change(greeting);

    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.voice.englishVoice).toBe("Daniel (Enhanced)");
    expect(saved.voice.greeting.en).toBe("Evening, boss.");
  });
});

describe("choosing the engine by choosing a voice", () => {
  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  // The picker is the single control: there is no second switch to get out of
  // step with the name on screen.
  it("switches to the neural engine when its voice is chosen", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();
    await settle();

    const select = document.getElementById("settings-voice-en") as HTMLSelectElement;
    select.value = "Alan (neural)";
    change(select);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.voice.engine).toBe("piper");
  });

  it("switches back to say when a system voice is chosen", async () => {
    const config = sample();
    config.voice.engine = "piper";
    const { calls } = harness(config);
    initSettings();
    await openSettings();
    await settle();

    const select = document.getElementById("settings-voice-en") as HTMLSelectElement;
    select.value = "Samantha";
    change(select);
    await Promise.resolve();

    const saved = calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
    expect(saved.voice.engine).toBe("say");
    expect(saved.voice.englishVoice).toBe("Samantha");
  });

  it("shows the neural voice as selected when it is the engine", async () => {
    const config = sample();
    config.voice.engine = "piper";
    harness(config);
    initSettings();
    await openSettings();
    await settle();

    expect((document.getElementById("settings-voice-en") as HTMLSelectElement).value).toBe(
      "Alan (neural)",
    );
  });
});

describe("Browse beside a path field", () => {
  /** Answers the next picker call, and records what it was asked. */
  function picker(paths: string[]): { asked: unknown[] } {
    const asked: unknown[] = [];
    jarvisApi()["pickFiles"] = (options: unknown) => {
      asked.push(options);
      return Promise.resolve(paths);
    };
    return { asked };
  }

  const browseIn = (selector: string): HTMLButtonElement =>
    document.querySelector<HTMLButtonElement>(`${selector} .settings-browse`)!;

  it("picks a folder for a project, starting from its current path, and saves it", async () => {
    const { calls } = harness();
    initSettings();
    const { asked } = picker(["/x/projects/moved"]);
    await openSettings();

    const button = browseIn("#settings-projects");
    expect(button.textContent).toBe(MESSAGES.settingsBrowse(PRIMARY_LANGUAGE));
    button.click();
    await flush();

    expect(asked).toEqual([{ directory: true, defaultPath: "/x/projects/acme" }]);
    expect(
      savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).projects["acme"],
    ).toBe("/x/projects/moved");
  });

  it("changes nothing when the dialog is cancelled", async () => {
    const { calls } = harness();
    initSettings();
    picker([]);
    await openSettings();

    browseIn("#settings-projects").click();
    await flush();

    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
  });

  it("picks a file, not a folder, for the Whisper binary", async () => {
    const { calls } = harness();
    initSettings();
    const { asked } = picker(["/opt/whisper/whisper-cli"]);
    await openSettings();

    const input = document.getElementById("settings-whisper-binary") as HTMLInputElement;
    document
      .querySelector<HTMLButtonElement>(
        ".settings-path:has(#settings-whisper-binary) .settings-browse",
      )!
      .click();
    await flush();

    expect((asked[0] as { directory: boolean }).directory).toBe(false);
    expect(input.value).toBe("/opt/whisper/whisper-cli");
    expect(
      savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).whisper.binaryPath,
    ).toBe("/opt/whisper/whisper-cli");
  });

  // parseConfig refuses an absolute editor root, and the dialog only ever
  // answers with one.
  it("stores an editor root relative to its project", async () => {
    const config = sample();
    config.editors = { acme: [{ name: "portal-vue", path: "portal-vue" }] };
    const { calls } = harness(config);
    initSettings();
    const { asked } = picker(["/x/projects/acme/apps/web"]);
    await openSettings();

    browseIn("#settings-editors").click();
    await flush();

    expect(asked).toEqual([{ directory: true, defaultPath: "/x/projects/acme" }]);
    expect(
      savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).editors["acme"]?.[0]
        ?.path,
    ).toBe("apps/web");
  });

  it("refuses an editor root outside its project, and says which project", async () => {
    const config = sample();
    config.editors = { acme: [{ name: "portal-vue", path: "portal-vue" }] };
    const { calls } = harness(config);
    initSettings();
    picker(["/x/projects/acme-old/web"]);
    await openSettings();

    browseIn("#settings-editors").click();
    await flush();

    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsBrowseOutsideProject("acme", PRIMARY_LANGUAGE),
    );
  });

  it("relativeToProject is separator-aware on both platforms", () => {
    expect(relativeToProject("/p/acme", "/p/acme")).toBe(".");
    expect(relativeToProject("/p/acme/", "/p/acme")).toBe(".");
    expect(relativeToProject("/p/acme/a/b", "/p/acme/")).toBe("a/b");
    expect(relativeToProject("/p/acme-old", "/p/acme")).toBeUndefined();
    expect(relativeToProject("C:\\p\\acme\\web", "C:\\p\\acme")).toBe("web");
    expect(relativeToProject("/elsewhere", "")).toBeUndefined();
  });
});

describe("the section nav", () => {
  function withNav(): void {
    harness();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<nav>
         <div id="settings-nav-group-app"></div>
         <a class="settings-nav-link settings-nav-link--on" href="#one">One</a>
         <a class="settings-nav-link" href="#two">Two</a>
       </nav>
       <section class="settings-section" id="one"></section>
       <section class="settings-section" id="two"></section>`,
    );
    initSettings();
  }

  const shown = (): string[] =>
    [...document.querySelectorAll(".settings-section--on")].map((section) => section.id);

  it("shows the section whose link starts on, and only that one", () => {
    withNav();
    expect(shown()).toEqual(["one"]);
  });

  it("names each group of links in the app's language", () => {
    withNav();
    expect(document.getElementById("settings-nav-group-app")?.textContent).toBe(
      MESSAGES.settingsNavGroup("app", PRIMARY_LANGUAGE),
    );
    for (const group of ["app", "agents", "projects", "voice", "devices"] as const) {
      expect(MESSAGES.settingsNavGroup(group, "ar")).not.toBe(
        MESSAGES.settingsNavGroup(group, "en"),
      );
    }
  });

  it("swaps to the section a link names, and marks that link current", () => {
    withNav();
    const two = document.querySelector<HTMLAnchorElement>('a[href="#two"]')!;
    two.click();

    expect(shown()).toEqual(["two"]);
    expect(two.getAttribute("aria-current")).toBe("page");
    expect(document.querySelector('a[href="#one"]')?.hasAttribute("aria-current")).toBe(false);
  });
});

describe("settings docker section", () => {
  it("draws one row per configured container", async () => {
    const config = sample();
    config.docker = { acme: [{ name: "app", container: "acme-app-1" }] };
    harness(config);
    initSettings();
    await openSettings();

    expect(document.querySelectorAll("#settings-docker .settings-row")).toHaveLength(1);
  });

  it("pre-ticks only the containers inside the project's directory", async () => {
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();

    const boxes = [
      ...document.querySelectorAll("#settings-docker-picker input[type=checkbox]"),
    ] as HTMLInputElement[];
    expect(boxes.map((box) => box.checked)).toEqual([true, false]);
  });

  // The old picker filed every unmatched container under the first project,
  // so one project and twenty unrelated containers read as twenty of its own.
  it("gives a container outside every project no project at all", async () => {
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();

    const selects = [
      ...document.querySelectorAll("#settings-docker-picker select"),
    ] as HTMLSelectElement[];
    expect(selects.map((select) => select.value)).toEqual(["acme", ""]);
    expect(selects[1]?.selectedOptions[0]?.textContent).toBe(
      MESSAGES.settingsDockerChooseProject(PRIMARY_LANGUAGE),
    );
  });

  it("does not offer a container Settings already lists", async () => {
    const config = sample();
    config.docker = { acme: [{ name: "app", container: "acme-app-1" }] };
    harness(config);
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();

    const names = [...document.querySelectorAll(".settings-docker-pick-name")].map(
      (name) => name.textContent,
    );
    expect(names).toEqual(["other-app-1"]);
  });

  it("refuses a ticked container that has no project, and keeps the checklist open", async () => {
    const config = sample();
    config.projects = { acme: "/x/projects/acme", extra: "/x/projects/extra" };
    const { calls } = harness(config);
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    const boxes = [
      ...document.querySelectorAll("#settings-docker-picker input[type=checkbox]"),
    ] as HTMLInputElement[];
    boxes[1]!.checked = true;
    change(boxes[1]!);
    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    expect((document.getElementById("settings-docker-picker") as HTMLElement).hidden).toBe(false);
    expect(
      document.querySelector("#settings-docker-picker .settings-note--warning")?.textContent,
    ).toBe(MESSAGES.settingsDockerNeedsProject(["other-app-1"], PRIMARY_LANGUAGE));
    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
  });

  it("picking a project ticks the row", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    const select = [
      ...document.querySelectorAll("#settings-docker-picker select"),
    ][1] as HTMLSelectElement;
    select.value = "acme";
    change(select);
    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    expect(
      savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).docker["acme"]?.map(
        (entry) => entry.container,
      ),
    ).toEqual(["acme-app-1", "other-app-1"]);
  });

  it("Cancel closes the checklist and adds nothing", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    document.getElementById("settings-docker-cancel")?.click();
    await flush();

    expect((document.getElementById("settings-docker-picker") as HTMLElement).hidden).toBe(true);
    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
  });

  it("changes nothing until the checklist is confirmed", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    await nudge();

    const saved = calls.findLast((entry) => entry.call === "saveSettings");
    expect(savedConfig(saved).docker).toEqual({});
  });

  it("adds exactly the ticked containers, named after their compose service", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    const saved = calls.findLast((entry) => entry.call === "saveSettings");
    expect(savedConfig(saved).docker).toEqual({
      acme: [{ name: "app", container: "acme-app-1" }],
    });
  });

  // Two compose stacks each with an `app` service, filed under one project:
  // parseConfig rejects duplicate names within a project, so the second one
  // has to be suffixed or Save fails on a config the picker itself wrote.
  it("de-duplicates a display name two ticked containers would share", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();

    const boxes = [
      ...document.querySelectorAll("#settings-docker-picker input[type=checkbox]"),
    ] as HTMLInputElement[];
    boxes[1]!.checked = true;
    change(boxes[1]!);

    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    const saved = calls.findLast((entry) => entry.call === "saveSettings");
    expect(savedConfig(saved).docker).toEqual({
      acme: [
        { name: "app", container: "acme-app-1" },
        { name: "app-2", container: "other-app-1" },
      ],
    });
  });

  // The row "Add by name" creates carries a placeholder; writing that would
  // put a container that does not exist into the Docker tab. It is held
  // until a real container name is typed, then written.
  it("holds a row added by name until its container is filled in", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-add")?.click();
    await flush();
    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
    const status = document.getElementById("settings-status");
    expect(status?.textContent).toBe(MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE));
    expect(status?.classList.contains("settings-status--error")).toBe(false);

    const container = document.querySelector<HTMLInputElement>(
      '#settings-docker input[data-field="container"]',
    )!;
    container.value = "acme-db-1";
    change(container);
    await flush();

    const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
    expect(saved.docker).toEqual({ acme: [{ name: "container-1", container: "acme-db-1" }] });
    expect(() =>
      parseConfig({
        agents: { a: { command: "a" } },
        projects: { acme: "/x/projects/acme" },
        brain: { cwd: "/x/brain" },
        docker: saved.docker,
      }),
    ).not.toThrow();
  });

  it.each([
    ["agent", "settings-agent-add"],
    ["project", "settings-project-add"],
    ["routing rule", "settings-routing-add"],
  ])("does not write a new %s before it is filled in", async (_name, button) => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.getElementById(button)?.click();
    await flush();

    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE),
    );
  });

  // Removing an agent blanks the rules that pointed at it; the parser would
  // refuse that file, so it is held rather than failed.
  it("holds the write when removing an agent leaves a routing rule without one", async () => {
    const { calls } = harness();
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-agents .settings-row-remove")?.click();
    await flush();

    expect(calls.some((entry) => entry.call === "saveSettings")).toBe(false);
    expect(document.getElementById("settings-status")?.textContent).toBe(
      MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE),
    );
  });

  it("keeps a configured container Docker no longer has", async () => {
    const config = sample();
    config.docker = { acme: [{ name: "gone", container: "acme-gone-1" }] };
    const { calls } = harness(config);
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();
    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    const saved = calls.findLast((entry) => entry.call === "saveSettings");
    expect(savedConfig(saved).docker["acme"]).toContainEqual({
      name: "gone",
      container: "acme-gone-1",
    });
  });

  // A container with no matching project directory must never be written
  // to a project the user did not see and could not change — the picker
  // must show, and let the user choose, exactly where it will land.
  it("assigns a manually-ticked unmatched container to the project chosen on its row, not silently to the first one", async () => {
    const config = sample();
    config.projects = { acme: "/x/projects/acme", extra: "/x/projects/extra" };
    const { calls } = harness(config);
    initSettings();
    await openSettings();

    document.getElementById("settings-docker-autopopulate")?.click();
    await flush();

    const boxes = [
      ...document.querySelectorAll("#settings-docker-picker input[type=checkbox]"),
    ] as HTMLInputElement[];
    // other-app-1 (the second container) matches no configured project's
    // directory, so it starts unticked with no project — the user files it
    // explicitly.
    boxes[1]!.checked = true;
    boxes[1]!.dispatchEvent(new Event("change", { bubbles: true }));

    const selects = [
      ...document.querySelectorAll("#settings-docker-picker select"),
    ] as HTMLSelectElement[];
    selects[1]!.value = "extra";
    selects[1]!.dispatchEvent(new Event("change", { bubbles: true }));

    document.getElementById("settings-docker-confirm")?.click();
    await flush();

    const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings")).docker;
    expect(saved["extra"]).toContainEqual({ name: "app", container: "other-app-1" });
    expect(saved["acme"]?.some((entry) => entry.container === "other-app-1")).toBe(false);
  });
});

describe("settings chat section", () => {
  function withChat(): JarvisConfig {
    return {
      ...sample(),
      chat: { acme: [{ name: "Acme", driver: "slack", account: "acme" }] },
    };
  }

  async function saved(calls: Recorded[]): Promise<JarvisConfig> {
    await nudge();
    return calls.findLast((entry) => entry.call === "saveSettings")?.args[0] as JarvisConfig;
  }

  it("renders one row per configured chat", async () => {
    harness(withChat());
    initSettings();
    await openSettings();

    expect(document.querySelectorAll("#settings-chat .settings-row")).toHaveLength(1);
  });

  it("offers every driver the build knows, and no others", async () => {
    harness(withChat());
    initSettings();
    await openSettings();

    const driver = document.querySelector<HTMLSelectElement>(
      '#settings-chat select[data-field="driver"]',
    )!;
    expect([...driver.options].map((option) => option.value)).toEqual(["slack", "teams"]);
  });

  it("switches a project's driver into the draft", async () => {
    const { calls } = harness(withChat());
    initSettings();
    await openSettings();

    const driver = document.querySelector<HTMLSelectElement>(
      '#settings-chat select[data-field="driver"]',
    )!;
    driver.value = "teams";
    change(driver);

    expect((await saved(calls)).chat["acme"]?.[0]?.driver).toBe("teams");
  });

  it("edits an account into the draft", async () => {
    const { calls } = harness(withChat());
    initSettings();
    await openSettings();

    const account = document.querySelector<HTMLInputElement>(
      '#settings-chat input[data-field="account"]',
    )!;
    account.value = "orbit.com";
    change(account);

    expect((await saved(calls)).chat["acme"]?.[0]?.account).toBe("orbit.com");
  });

  // An emptied account means "the provider's own picker", and parseConfig
  // rejects `account: ""` — so clearing the field must drop the key, not
  // save a config the user cannot then load.
  it("drops the account key when the field is cleared", async () => {
    const { calls } = harness(withChat());
    initSettings();
    await openSettings();

    const account = document.querySelector<HTMLInputElement>(
      '#settings-chat input[data-field="account"]',
    )!;
    account.value = "";
    change(account);

    expect((await saved(calls)).chat["acme"]?.[0]).toEqual({
      name: "Acme",
      driver: "slack",
    });
  });

  it("commits on change, never on input", async () => {
    const { calls } = harness(withChat());
    initSettings();
    await openSettings();

    const account = document.querySelector<HTMLInputElement>(
      '#settings-chat input[data-field="account"]',
    )!;
    account.value = "half-typ";
    account.dispatchEvent(new Event("input", { bubbles: true }));

    expect((await saved(calls)).chat["acme"]?.[0]?.account).toBe("acme");
  });

  it("removes a chat from its own remove control", async () => {
    harness(withChat());
    initSettings();
    await openSettings();

    document.querySelector<HTMLElement>("#settings-chat .settings-row-remove")?.click();

    expect(document.querySelectorAll("#settings-chat .settings-row")).toHaveLength(0);
  });

  it("adds a chat with a name that does not collide", async () => {
    harness(withChat());
    initSettings();
    await openSettings();

    document.getElementById("settings-chat-add")?.click();

    const names = [
      ...document.querySelectorAll<HTMLInputElement>('#settings-chat input[data-field="name"]'),
    ].map((input) => input.value);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
  });

  // parseConfig rejects a chat keyed to a project that does not exist, so
  // with no projects there is no valid row to add.
  it("disables + Add chat when no project is configured", async () => {
    harness({ ...sample(), projects: {}, chat: {} });
    initSettings();
    await openSettings();

    expect((document.getElementById("settings-chat-add") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("remote access section", () => {
  /** The address list arrives after the first render, like the voice list. */
  async function settle(): Promise<void> {
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
  }

  async function open(config: JarvisConfig = sample()): Promise<Recorded[]> {
    const { calls } = harness(config);
    initSettings();
    await openSettings();
    await settle();
    return calls;
  }

  /** Opens with a hand-picked address list instead of the default harness's
   *  loopback/en0/utun4 trio — for the cases that care whether a Tailscale
   *  or a Wi-Fi address exists at all. */
  async function openWithChoices(
    choices: BindChoice[],
    config: JarvisConfig = sample(),
  ): Promise<Recorded[]> {
    const { calls } = harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteBindChoices"] = () =>
      Promise.resolve(choices);
    initSettings();
    await openSettings();
    await settle();
    return calls;
  }

  function withRemote(patch: Partial<JarvisConfig["remote"]>): JarvisConfig {
    const config = sample();
    return { ...config, remote: { ...config.remote, ...patch } };
  }

  function radios(): HTMLInputElement[] {
    return [
      ...document.querySelectorAll<HTMLInputElement>(
        '#settings-remote-choices input[type="radio"]',
      ),
    ];
  }

  function radioFor(choice: "tailscale" | "wifi" | "other"): HTMLInputElement {
    const radio = document.querySelector<HTMLInputElement>(
      `#settings-remote-choices input[data-choice="${choice}"]`,
    );
    if (radio === null) throw new Error(`no ${choice} radio`);
    return radio;
  }

  const tailscaleRadio = (): HTMLInputElement => radioFor("tailscale");
  const wifiRadio = (): HTMLInputElement => radioFor("wifi");
  const otherRadio = (): HTMLInputElement => radioFor("other");

  function advancedDetails(): HTMLDetailsElement {
    const details = document.getElementById("settings-remote-advanced");
    if (details === null) throw new Error("no Advanced… disclosure");
    return details as HTMLDetailsElement;
  }

  function otherField(): HTMLInputElement {
    const field = document.querySelector<HTMLInputElement>(
      '#settings-remote-choices input[data-field="bindAddress"]',
    );
    if (field === null) throw new Error("no Other… address field");
    return field;
  }

  /** Clicks Save and returns what the most recent save carried. */
  async function save(calls: Recorded[]): Promise<JarvisConfig> {
    await nudge();
    return savedConfig(calls.filter((entry) => entry.call === "saveSettings").at(-1));
  }

  const text = (id: string): string | null | undefined => document.getElementById(id)?.textContent;

  it("is off, port 7717, no proxy and no push when jarvis.yaml has no remote section", async () => {
    await open();

    expect((document.getElementById("settings-remote-enabled") as HTMLInputElement).checked).toBe(
      false,
    );
    expect(text("settings-remote-state")).toBe(MESSAGES.remoteState(false, PRIMARY_LANGUAGE));
    expect((document.getElementById("settings-remote-port") as HTMLInputElement).value).toBe(
      "7717",
    );
    expect((document.getElementById("settings-remote-proxy") as HTMLInputElement).checked).toBe(
      false,
    );
    expect((document.getElementById("settings-remote-push") as HTMLInputElement).checked).toBe(
      false,
    );
  });

  it("renders exactly two primary radios, Tailscale then Local Wi-Fi, each labelled and with its address", async () => {
    await open();

    const primaries = [
      ...document.querySelectorAll("#settings-remote-choices > .settings-remote-choice--primary"),
    ];
    expect(primaries.map((label) => label.textContent)).toEqual([
      `${MESSAGES.remoteTailscaleLabel(PRIMARY_LANGUAGE)}100.84.17.203`,
      `${MESSAGES.remoteWifiLabel(PRIMARY_LANGUAGE)}192.168.100.69`,
    ]);
  });

  it("pre-selects Tailscale when the saved address is still the config default and this machine has one", async () => {
    await open();

    expect(tailscaleRadio().checked).toBe(true);
    expect(tailscaleRadio().value).toBe("100.84.17.203");
    expect(wifiRadio().checked).toBe(false);
  });

  it("pre-selects Local Wi-Fi when the saved address is the config default and this machine has no Tailscale address", async () => {
    await openWithChoices([
      { address: "127.0.0.1", iface: "lo0", kind: "loopback" },
      { address: "192.168.100.69", iface: "en0", kind: "lan" },
    ]);

    expect(wifiRadio().checked).toBe(true);
    expect(wifiRadio().value).toBe("192.168.100.69");
  });

  it("disables the Tailscale radio and explains why when this machine has no mesh address", async () => {
    await openWithChoices([
      { address: "127.0.0.1", iface: "lo0", kind: "loopback" },
      { address: "192.168.100.69", iface: "en0", kind: "lan" },
    ]);

    expect(tailscaleRadio().disabled).toBe(true);
    expect(text("settings-remote-tailscale-missing")).toBe(
      MESSAGES.remoteTailscaleMissing(PRIMARY_LANGUAGE),
    );
  });

  it("collapses everything else — loopback and Other… — behind Advanced…, closed while a primary is selected", async () => {
    await open();

    expect(advancedDetails().open).toBe(false);
    const rest = [...advancedDetails().querySelectorAll(".settings-remote-choice")].map(
      (label) => label.textContent,
    );
    expect(rest).toEqual([
      `${MESSAGES.remoteBindChoiceLabel("loopback", "lo0", PRIMARY_LANGUAGE)}127.0.0.1`,
      MESSAGES.remoteOtherAddress(PRIMARY_LANGUAGE),
    ]);
    expect(otherField().disabled).toBe(true);
  });

  it("bidi-isolates the OS-given interface name of a choice inside Advanced…", async () => {
    await openWithChoices([
      { address: "127.0.0.1", iface: "lo0", kind: "loopback" },
      { address: "192.168.100.69", iface: "en0", kind: "lan" },
      { address: "100.84.17.203", iface: "utun4", kind: "mesh" },
      { address: "192.168.64.1", iface: "bridge0", kind: "lan" },
    ]);

    const restLabels = advancedDetails().querySelectorAll(".settings-remote-choice");
    const bridgeLabel = restLabels[1];
    const isolated = bridgeLabel?.querySelector('bdi, [dir="auto"]');
    expect(isolated?.textContent).toBe("bridge0");
  });

  it("gives the Other… address field an accessible name of its own", async () => {
    await open();

    expect(otherField().getAttribute("aria-label")).toBe(
      MESSAGES.remoteOtherAddress(PRIMARY_LANGUAGE),
    );
  });

  it("keeps every shown address left-to-right, listed or typed", async () => {
    await open();

    const shown = document.querySelectorAll(
      "#settings-remote-choices .settings-remote-choice .mono",
    );
    expect([...shown].every((element) => (element as HTMLElement).dir === "ltr")).toBe(true);
    expect(otherField().dir).toBe("ltr");
  });

  it("saves the address picked", async () => {
    const calls = await open();

    const wifi = wifiRadio();
    wifi.checked = true;
    change(wifi);

    expect((await save(calls)).remote.bindAddress).toBe("192.168.100.69");
    expect(wifiRadio().checked).toBe(true);
    expect(tailscaleRadio().checked).toBe(false);
  });

  it("shows a configured address this machine does not list under Other…, with Advanced… open", async () => {
    await open(withRemote({ bindAddress: "10.1.2.3" }));

    expect(advancedDetails().open).toBe(true);
    expect(otherRadio().checked).toBe(true);
    expect(otherField().value).toBe("10.1.2.3");
    expect(otherField().disabled).toBe(false);
    expect(tailscaleRadio().checked).toBe(false);
    expect(wifiRadio().checked).toBe(false);
  });

  it("opens Advanced… with the matching rest choice selected, not Other…, when the saved address is loopback's literal on a machine with no Tailscale or Wi-Fi address", async () => {
    await openWithChoices(
      [{ address: "127.0.0.1", iface: "lo0", kind: "loopback" }],
      withRemote({ bindAddress: "127.0.0.1" }),
    );

    expect(advancedDetails().open).toBe(true);
    expect(otherRadio().checked).toBe(false);
    const loopback = document.querySelector<HTMLInputElement>(
      '#settings-remote-advanced input[value="127.0.0.1"]',
    );
    expect(loopback?.checked).toBe(true);
  });

  it("keeps a loopback bind once remote access is on, so an unrelated Save never swaps in the Tailscale address", async () => {
    const calls = await open(withRemote({ enabled: true, bindAddress: "127.0.0.1" }));

    expect(tailscaleRadio().checked).toBe(false);
    expect((await save(calls)).remote.bindAddress).toBe("127.0.0.1");
  });

  it("commits a typed address on change, never on input, and keeps Other… picked", async () => {
    const calls = await open(withRemote({ bindAddress: "10.1.2.3" }));

    const other = otherRadio();
    other.checked = true;
    change(other);
    expect(otherRadio().checked).toBe(true);

    const field = otherField();
    field.value = "10.9.8.7";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    expect((await save(calls)).remote.bindAddress).toBe("10.1.2.3");

    change(field);
    expect((await save(calls)).remote.bindAddress).toBe("10.9.8.7");
    expect(otherRadio().checked).toBe(true);
  });

  it("snaps the Other… field back to the saved address when emptied, like the port field", async () => {
    const calls = await open();

    const other = otherRadio();
    other.checked = true;
    change(other);

    const field = otherField();
    field.value = "10.9.8.7";
    change(field);
    expect((await save(calls)).remote.bindAddress).toBe("10.9.8.7");

    field.value = "";
    change(field);
    expect(field.value).toBe("10.9.8.7");
    expect((await save(calls)).remote.bindAddress).toBe("10.9.8.7");
  });

  it("keeps keyboard focus in the radio group across the rebuild a change triggers", async () => {
    await open();

    const [first, second] = radios();
    if (first === undefined || second === undefined) throw new Error("need two radios");
    const secondAddress = second.value;
    first.focus();

    second.checked = true;
    change(second);

    const rebuilt = radios().find((radio) => radio.value === secondAddress);
    expect(document.activeElement).toBe(rebuilt);
  });

  // Task 4: idleDisableMinutes and push.includeProjectNames are now shown
  // (settings-remote-idle, settings-remote-push-projects) — tls is the one
  // that still isn't, so it carries the "the panel doesn't show it" case.
  it("shows idle auto-disable and project-names on load, and round-trips both plus a still-unshown field through save", async () => {
    const calls = await open(
      withRemote({
        idleDisableMinutes: 30,
        push: { enabled: false, includeProjectNames: true },
        tls: { certPath: "/c", keyPath: "/k" },
      }),
    );

    expect((document.getElementById("settings-remote-idle") as HTMLInputElement).value).toBe("30");
    expect(
      (document.getElementById("settings-remote-push-projects") as HTMLInputElement).checked,
    ).toBe(true);

    // Change a field the panel does show, so the save is not a no-op.
    const port = document.getElementById("settings-remote-port") as HTMLInputElement;
    port.value = "8443";
    change(port);

    const saved = await save(calls);
    expect(saved.remote.idleDisableMinutes).toBe(30);
    expect(saved.remote.push.includeProjectNames).toBe(true);
    expect(saved.remote.tls).toEqual({ certPath: "/c", keyPath: "/k" });
  });

  it("commits the idle minutes on change, ignores a non-numeric one, and never commits on input alone", async () => {
    const calls = await open();
    const idle = document.getElementById("settings-remote-idle") as HTMLInputElement;

    // Typing without a change event (blur/Enter) must not touch the draft —
    // the same discipline the bindAddress field's own test proves.
    idle.value = "45";
    idle.dispatchEvent(new Event("input", { bubbles: true }));
    expect((await save(calls)).remote.idleDisableMinutes).toBe(0);

    change(idle);
    expect(idle.value).toBe("45");
    expect((await save(calls)).remote.idleDisableMinutes).toBe(45);

    idle.value = "abc";
    change(idle);
    expect(idle.value).toBe("45");
    expect((await save(calls)).remote.idleDisableMinutes).toBe(45);
  });

  it("commits the project-names checkbox, independent of whether push itself is enabled", async () => {
    const calls = await open();
    const checkbox = document.getElementById("settings-remote-push-projects") as HTMLInputElement;
    expect(checkbox.disabled).toBe(false);

    checkbox.checked = true;
    change(checkbox);

    expect((await save(calls)).remote.push.includeProjectNames).toBe(true);
  });

  it("warns only for an address that listens on every interface, in any of its spellings", async () => {
    await open();
    expect((document.getElementById("settings-remote-all-note") as HTMLElement).hidden).toBe(true);

    // net.isIP accepts every one of these as "every interface"; the renderer
    // can't import node:net, so the normaliser must recognise each by hand.
    // The last five are less common spellings of the same address (an
    // embedded dotted quad, or the IPv4-mapped unspecified address written
    // out in full) that a naive "0.0.0.0 or ::" check would miss.
    for (const address of [
      "0.0.0.0",
      "::",
      "::ffff:0.0.0.0",
      "0:0:0:0:0:0:0:0",
      "::0.0.0.0",
      "0:0:0:0:0:0:0.0.0.0",
      "::ffff:0:0",
      "0:0:0:0:0:ffff:0.0.0.0",
      "0::ffff:0.0.0.0",
    ]) {
      await open(withRemote({ bindAddress: address }));
      const note = document.getElementById("settings-remote-all-note") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(MESSAGES.remoteAllInterfaces(PRIMARY_LANGUAGE));
    }

    // Non-zero controls: a real address must never trip the warning, even
    // when it is IPv4-mapped, loopback, or shares a prefix with "::".
    for (const address of [
      "100.84.17.203",
      "10.1.2.3",
      "0.0.0.1",
      "::ffff:0.0.0.1",
      "::ffff:0:1",
      "::1",
      "1::",
    ]) {
      await open(withRemote({ bindAddress: address }));
      expect((document.getElementById("settings-remote-all-note") as HTMLElement).hidden).toBe(
        true,
      );
    }
  });

  it("commits a port as a number, and ignores a non-numeric one", async () => {
    const calls = await open();

    const port = document.getElementById("settings-remote-port") as HTMLInputElement;
    port.value = "8443";
    change(port);
    port.value = "84x";
    change(port);

    expect(port.value).toBe("8443");
    expect((await save(calls)).remote.port).toBe(8443);
  });

  it("saves it turned on, with the proxy and push notifications", async () => {
    const calls = await open();

    for (const id of ["settings-remote-enabled", "settings-remote-proxy", "settings-remote-push"]) {
      const toggle = document.getElementById(id) as HTMLInputElement;
      toggle.checked = true;
      change(toggle);
    }

    expect(text("settings-remote-state")).toBe(MESSAGES.remoteState(true, PRIMARY_LANGUAGE));
    const saved = await save(calls);
    expect(saved.remote.enabled).toBe(true);
    expect(saved.remote.sidecarProxy).toBe(true);
    expect(saved.remote.push.enabled).toBe(true);
  });

  it("shows the pairing area disabled while remote access is off, and says why", async () => {
    await open();

    expect(text("settings-remote-pair-title")).toBe(MESSAGES.remotePairTitle(PRIMARY_LANGUAGE));
    const button = document.getElementById("settings-remote-new-code") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe(MESSAGES.remoteNewCode(PRIMARY_LANGUAGE));
    expect(text("settings-remote-pair-note")).toBe(MESSAGES.remotePairSaveFirst(PRIMARY_LANGUAGE));
  });

  function statusOf(patch: Partial<Parameters<typeof withStatus>[0]>) {
    return withStatus(patch);
  }

  function withStatus(patch: {
    enabled?: boolean;
    problem?:
      | "bad-address"
      | "listen-failed"
      | "certificate-failed"
      | "devices-unreadable"
      | "devices-write-failed";
    pairing?:
      | { kind: "closed" }
      | { kind: "open"; uri: string; expiresAt: number; webUri?: string }
      | {
          kind: "confirming";
          requestId: string;
          deviceName: string;
          address: string;
          expiresAt: number;
        };
    devices?: {
      id: string;
      name: string;
      pairedAt: number;
      lastSeenAt: number | undefined;
      connected: boolean;
      client?: "web";
      push?: "ios" | "android";
    }[];
    listening?: {
      host: string;
      port: number;
      fingerprint: string;
      certificate: { source: "self-signed" | "configured"; hostname: string | undefined };
    };
    sidecarProxy?: "off" | "needs-certificate" | "on";
    idle?:
      | { kind: "armed"; disableAt: number }
      | { kind: "disabled"; at: number; afterMinutes: number };
    web?: RemoteStatus["web"];
  }) {
    return {
      enabled: patch.enabled ?? true,
      listening: patch.listening,
      pairing: patch.pairing ?? { kind: "closed" as const },
      devices: patch.devices ?? [],
      problem: patch.problem,
      sidecarProxy: patch.sidecarProxy ?? ("off" as const),
      tailnet: { kind: "off" as const },
      idle: patch.idle,
      ...(patch.web !== undefined ? { web: patch.web } : {}),
    };
  }

  async function openWithStatus(status: ReturnType<typeof withStatus>): Promise<Recorded[]> {
    const config = sample();
    const { calls } = harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(status);
    initSettings();
    await openSettings();
    await settle();
    return calls;
  }

  it("enables New code once remote access is enabled and pairing is closed", async () => {
    await openWithStatus(statusOf({ enabled: true, pairing: { kind: "closed" } }));
    const button = document.getElementById("settings-remote-new-code") as HTMLButtonElement;
    expect(button.disabled).toBe(false);
  });

  it("keeps New code disabled while devices.json is unreadable, even when enabled", async () => {
    await openWithStatus(
      statusOf({ enabled: true, problem: "devices-unreadable", pairing: { kind: "closed" } }),
    );
    const button = document.getElementById("settings-remote-new-code") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
  });

  it("clicking New code calls openRemotePairing, and shows a failure's text in the note", async () => {
    const config = sample();
    const { calls } = harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(statusOf({ enabled: true, pairing: { kind: "closed" } }));
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["openRemotePairing"] = (
      ...args: unknown[]
    ) => {
      calls.push({ call: "openRemotePairing", args });
      return Promise.resolve({ ok: false, text: "T" });
    };
    initSettings();
    await openSettings();
    await settle();

    document.getElementById("settings-remote-new-code")?.dispatchEvent(new Event("click"));
    await Promise.resolve();
    await Promise.resolve();

    expect(calls.some((entry) => entry.call === "openRemotePairing")).toBe(true);
    expect(text("settings-remote-pair-note")).toBe("T");
  });

  it("shows the pairing link and a counting-down expiry while a pairing window is open", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      await openWithStatus(
        statusOf({
          enabled: true,
          pairing: { kind: "open", uri: "jarvis-pair://x", expiresAt: now + 120_000 },
        }),
      );
      expect(text("settings-remote-pair-code")).toBe("jarvis-pair://x");
      expect(text("settings-remote-pair-expiry")).toBe(
        MESSAGES.remotePairExpires(120, PRIMARY_LANGUAGE),
      );
      const cancel = document.getElementById("settings-remote-pair-cancel") as HTMLButtonElement;
      expect(cancel.hidden).toBe(false);

      vi.advanceTimersByTime(1000);
      expect(text("settings-remote-pair-expiry")).toBe(
        MESSAGES.remotePairExpires(119, PRIMARY_LANGUAGE),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("draws the QR from exactly the pairing link, and shows the canvas, while a pairing window is open", async () => {
    const now = Date.now();
    vi.mocked(encodeQr).mockClear();
    vi.mocked(qrToCanvas).mockClear();

    await openWithStatus(
      statusOf({
        enabled: true,
        pairing: { kind: "open", uri: "jarvis-pair://x", expiresAt: now + 120_000 },
      }),
    );

    expect(encodeQr).toHaveBeenCalledWith("jarvis-pair://x");
    expect(qrToCanvas).toHaveBeenCalledTimes(1);
    const canvas = document.getElementById("remote-pair-qr") as HTMLCanvasElement;
    expect(canvas.hidden).toBe(false);
    // The link text stays beside it — unchanged by this task (M4 ruling 34).
    expect(text("settings-remote-pair-code")).toBe("jarvis-pair://x");
  });

  it("clears and hides the QR canvas when there is no pairing link", async () => {
    const clearRect = vi.fn();
    qrCanvasGetContext.mockReturnValueOnce({ clearRect } as unknown as CanvasRenderingContext2D);

    await openWithStatus(statusOf({ enabled: true, pairing: { kind: "closed" } }));

    expect(clearRect).toHaveBeenCalled();
    const canvas = document.getElementById("remote-pair-qr") as HTMLCanvasElement;
    expect(canvas.hidden).toBe(true);
  });

  it("shows the pairing link's certificate fingerprint tail beside the QR, matching the phone's fingerprintTail", async () => {
    const now = Date.now();
    const fingerprint = `${"a".repeat(60)}beef`;
    const uri = `jarvis://pair?v=1&host=127.0.0.1&port=7717&secret=${"s".repeat(43)}&fp=${fingerprint}`;

    await openWithStatus(
      statusOf({
        enabled: true,
        pairing: { kind: "open", uri, expiresAt: now + 120_000 },
      }),
    );

    // Same computation as apps/mobile/src/lib/pair-flow.ts's
    // fingerprintTail (fingerprint.slice(-4)): this checks the desktop
    // shows the *same* tail for the *same* fingerprint the phone's
    // confirm step would show, not merely "some 4 characters".
    const expectedTail = fingerprint.slice(-4);
    expect(expectedTail).toBe("beef");
    expect(text("settings-remote-pair-fingerprint")).toBe(
      MESSAGES.remotePairFingerprintTail(expectedTail, PRIMARY_LANGUAGE),
    );
  });

  it("clears the fingerprint tail when there is no pairing link", async () => {
    await openWithStatus(statusOf({ enabled: true, pairing: { kind: "closed" } }));
    expect(text("settings-remote-pair-fingerprint")).toBe("");
  });

  it("clears the pairing code and expiry, and stops the interval, on a closed status", async () => {
    vi.useFakeTimers();
    try {
      const now = Date.now();
      const config = sample();
      const { calls } = harness(config);
      let status: ReturnType<typeof withStatus> = statusOf({
        enabled: true,
        pairing: { kind: "open", uri: "jarvis-pair://x", expiresAt: now + 120_000 },
      });
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(status);
      initSettings();
      await openSettings();
      await settle();
      expect(text("settings-remote-pair-code")).toBe("jarvis-pair://x");

      const clearSpy = vi.spyOn(globalThis, "clearInterval");
      status = statusOf({ enabled: true, pairing: { kind: "closed" } });
      // A second visit to the route re-pulls remoteStatus() (openSettings'
      // own refresh) and re-renders the pair area from the new value —
      // exactly what happens if the window was paired/expired elsewhere and
      // the user comes back to Settings.
      await openSettings();
      await settle();

      expect(text("settings-remote-pair-code")).toBe("");
      expect(text("settings-remote-pair-expiry")).toBe("");
      expect(
        (document.getElementById("settings-remote-pair-cancel") as HTMLButtonElement).hidden,
      ).toBe(true);
      expect(clearSpy).toHaveBeenCalled();

      // The interval really did stop, not just get cleared once and
      // silently rescheduled: nothing repopulates the expiry text.
      vi.advanceTimersByTime(2000);
      expect(text("settings-remote-pair-expiry")).toBe("");

      void calls;
      clearSpy.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-renders the pair area and device list from an onRemoteStatusChange push while Settings is open", async () => {
    const config = sample();
    harness(config);
    // initRemoteStatus (app.ts's real caller of this push path) also wires
    // the topbar pill and the confirmation dialog — neither exists in this
    // route's own harness, so they're laid down minimally here too.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button id="nav-settings"></button>
       <button id="remote-pill" hidden><span id="remote-pill-text"></span></button>
       <div id="remote-confirm" hidden>
         <div id="remote-confirm-title"></div>
         <div id="remote-confirm-body"></div>
         <div id="remote-confirm-from"></div>
         <button id="remote-confirm-approve"></button>
         <button id="remote-confirm-deny"></button>
       </div>`,
    );
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(statusOf({ enabled: true, pairing: { kind: "closed" } }));
    initSettings();
    await openSettings();
    await settle();
    expect(text("settings-remote-devices")).toBe(MESSAGES.remoteNoDevices(PRIMARY_LANGUAGE));

    // Settings' own initSettings already subscribed onRemoteStatusChange;
    // driving a push through initRemoteStatus (app.ts's real entry point)
    // exercises that same subscription end to end, rather than reaching
    // into settings.ts's internals.
    const { initRemoteStatus } = await import("./remote-status.js");
    let pushed: ((status: ReturnType<typeof statusOf>) => void) | undefined;
    initRemoteStatus({
      remoteStatus: () => Promise.resolve(statusOf({ enabled: true })),
      onRemoteStatus: (cb: (status: ReturnType<typeof statusOf>) => void) => {
        pushed = cb;
      },
      decideRemotePairing: () => Promise.resolve(true),
    });
    await settle();

    pushed?.(
      statusOf({
        enabled: true,
        devices: [
          { id: "d1", name: "Pushed phone", pairedAt: 0, lastSeenAt: undefined, connected: true },
        ],
      }),
    );

    expect(text("settings-remote-devices")).toContain("Pushed phone");
  });

  it.each([
    ["100.64.0.1", "tailscale"],
    ["192.168.1.20", "local"],
    ["127.0.0.1", "this-machine"],
  ] as const)("says what a phone needs before it scans a code for %s", async (host, kind) => {
    const config = sample();
    config.remote.enabled = true;
    config.remote.bindAddress = host;
    harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(statusOf({ enabled: true, devices: [] }));
    initSettings();
    await openSettings();
    await settle();

    const reach = document.getElementById("settings-remote-pair-reach");
    expect(reach?.hidden).toBe(false);
    expect(reach?.textContent).toBe(MESSAGES.remotePairReach(kind, PRIMARY_LANGUAGE));
    expect(reach?.classList.contains("settings-note--warning")).toBe(kind === "this-machine");
  });

  it("lists no paired devices, and says so", async () => {
    await open();

    expect(text("settings-remote-devices-title")).toBe(
      MESSAGES.remoteDevicesTitle(PRIMARY_LANGUAGE),
    );
    expect(text("settings-remote-devices")).toBe(MESSAGES.remoteNoDevices(PRIMARY_LANGUAGE));
  });

  it("lists two devices as two rows, and revoking the second calls revokeRemoteDevice with its id", async () => {
    const config = sample();
    const { calls } = harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(
        statusOf({
          enabled: true,
          devices: [
            { id: "d1", name: "<img src=x>", pairedAt: 0, lastSeenAt: undefined, connected: true },
            { id: "d2", name: "Ali's iPhone", pairedAt: 0, lastSeenAt: 1000, connected: false },
          ],
        }),
      );
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["revokeRemoteDevice"] = (
      ...args: unknown[]
    ) => {
      calls.push({ call: "revokeRemoteDevice", args });
      return Promise.resolve({ ok: true, value: undefined });
    };
    initSettings();
    await openSettings();
    await settle();

    const rows = document.querySelectorAll("#settings-remote-devices .settings-row");
    expect(rows).toHaveLength(2);
    // The name is never innerHTML'd: a device can name itself anything.
    expect(rows[0]?.querySelector("img")).toBeNull();
    expect(rows[0]?.textContent).toContain("<img src=x>");

    const revokeButtons = document.querySelectorAll<HTMLButtonElement>(
      "#settings-remote-devices .settings-add",
    );
    expect(revokeButtons).toHaveLength(2);
    revokeButtons[1]?.click();
    // Asked first: nothing is removed yet, and the limits are said.
    expect(calls.find((entry) => entry.call === "revokeRemoteDevice")).toBeUndefined();
    expect(document.querySelector("#settings-remote-devices .phone-revoke")?.textContent).toContain(
      MESSAGES.phoneUi(PRIMARY_LANGUAGE).revokeAsk("Ali's iPhone"),
    );
    document.querySelector<HTMLButtonElement>(".phone-revoke-yes")?.click();
    await Promise.resolve();

    expect(calls.find((entry) => entry.call === "revokeRemoteDevice")?.args).toEqual(["d2"]);
  });

  it("disables the Revoke button for the round trip, and shows an ok:false failure's text in the row", async () => {
    const config = sample();
    harness(config);
    let resolveRevoke: ((value: { ok: boolean; text?: string }) => void) | undefined;
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(
        statusOf({
          enabled: true,
          devices: [
            { id: "d1", name: "Ali's iPhone", pairedAt: 0, lastSeenAt: undefined, connected: true },
          ],
        }),
      );
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["revokeRemoteDevice"] = () =>
      new Promise((resolve) => {
        resolveRevoke = resolve;
      });
    initSettings();
    await openSettings();
    await settle();

    const revoke = document.querySelector<HTMLButtonElement>(
      "#settings-remote-devices .settings-add",
    );
    if (revoke === null) throw new Error("no revoke button");
    revoke.click();
    const yes = document.querySelector<HTMLButtonElement>(".phone-revoke-yes")!;
    // The only paired phone: removing it closes the bridge, and that is said.
    expect(document.querySelector(".phone-revoke")?.textContent).toContain(
      MESSAGES.phoneUi(PRIMARY_LANGUAGE).revokeOnlyPhone,
    );
    yes.click();
    expect(yes.disabled).toBe(true);

    resolveRevoke?.({ ok: false, text: "T" });
    await Promise.resolve();
    await Promise.resolve();

    expect(yes.disabled).toBe(false);
    expect(document.querySelector("#settings-remote-devices .settings-row")?.textContent).toContain(
      "T",
    );
  });

  describe("browser access (Phase 1)", () => {
    const ORIGIN = "https://laptop.tail1234.ts.net:7718";
    const WEB_ON = { kind: "on" as const, port: 7718, origin: ORIGIN };

    it("the switch shows the draft, and a change is what Save carries", async () => {
      const calls = await open();
      const toggle = document.getElementById("settings-remote-web") as HTMLInputElement;
      expect(toggle.checked).toBe(false);
      expect(text("settings-remote-web-label")).toBe(MESSAGES.remoteWebLabel(PRIMARY_LANGUAGE));

      toggle.checked = true;
      change(toggle);

      expect((await save(calls)).remote.web.enabled).toBe(true);
    });

    it("the state line comes from the bridge's status, and nothing else shows while it is not on", async () => {
      await openWithStatus(statusOf({ web: { kind: "needs-certificate" } }));
      expect(text("settings-remote-web-state")).toBe(
        MESSAGES.remoteWebState("needs-certificate", PRIMARY_LANGUAGE),
      );
      expect((document.getElementById("settings-remote-web-access") as HTMLElement).hidden).toBe(
        true,
      );
      expect(text("settings-remote-web-url")).toBe("");
    });

    it("while on, shows the root URL, draws it as a QR, and Open asks main to open it", async () => {
      vi.mocked(encodeQr).mockClear();
      const calls = await openWithStatus(statusOf({ web: WEB_ON }));

      expect(text("settings-remote-web-state")).toBe(
        MESSAGES.remoteWebState("on", PRIMARY_LANGUAGE),
      );
      expect((document.getElementById("settings-remote-web-access") as HTMLElement).hidden).toBe(
        false,
      );
      expect(text("settings-remote-web-url")).toBe(`${ORIGIN}/`);
      expect(encodeQr).toHaveBeenCalledWith(`${ORIGIN}/`);
      expect(text("settings-remote-web-qr-note")).toBe(
        MESSAGES.remoteWebQrNote(false, PRIMARY_LANGUAGE),
      );

      (document.getElementById("settings-remote-web-open") as HTMLButtonElement).click();
      expect(calls.filter((entry) => entry.call === "openWebClient")).toHaveLength(1);
    });

    it("while a pairing window is open, the link and QR are the browser pairing link", async () => {
      vi.mocked(encodeQr).mockClear();
      const webUri = `${ORIGIN}/pair#v=2&host=100.64.0.1`;
      await openWithStatus(
        statusOf({
          web: WEB_ON,
          pairing: {
            kind: "open",
            uri: "jarvis://pair?v=2",
            expiresAt: Date.now() + 60_000,
            webUri,
          },
        }),
      );

      expect(text("settings-remote-web-url")).toBe(webUri);
      expect(encodeQr).toHaveBeenCalledWith(webUri);
      expect(text("settings-remote-web-qr-note")).toBe(
        MESSAGES.remoteWebQrNote(true, PRIMARY_LANGUAGE),
      );
    });

    it("labels each paired device as a browser or the app", async () => {
      const device = { pairedAt: 1, lastSeenAt: undefined, connected: false };
      await openWithStatus(
        statusOf({
          devices: [
            { id: "a", name: "Chrome", client: "web", ...device },
            { id: "b", name: "Pixel", ...device },
          ],
        }),
      );
      const rows = [...document.querySelectorAll("#settings-remote-devices .settings-row")];
      expect(rows[0]?.textContent).toContain(
        MESSAGES.remoteWebDeviceClient("web", PRIMARY_LANGUAGE),
      );
      expect(rows[1]?.textContent).toContain(
        MESSAGES.remoteWebDeviceClient("app", PRIMARY_LANGUAGE),
      );
    });
  });

  it("shows a problem note, hidden when there is none", async () => {
    const config = sample();
    harness(config);
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
      Promise.resolve(statusOf({ enabled: true, problem: "devices-unreadable" }));
    initSettings();
    await openSettings();
    await settle();

    const problem = document.getElementById("settings-remote-problem") as HTMLElement;
    expect(problem.hidden).toBe(false);
    expect(problem.textContent).toBe(
      MESSAGES.remoteProblem("devices-unreadable", PRIMARY_LANGUAGE),
    );
  });

  describe("the certificate note (Task 4 rule 5)", () => {
    it("shows nothing while not listening", async () => {
      await openWithStatus(statusOf({}));
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(true);
      expect(note.textContent).toBe("");
    });

    // Review round 1, Important #1: the bridge reports "needs-certificate"
    // for the whole time the proxy toggle is on and the bridge simply is
    // not listening yet (disabled, or enabled with zero paired devices) —
    // not only for a live self-signed/no-SAN certificate. Before the fix
    // this rendered "the certificate is self-signed or has no DNS name"
    // about a certificate nobody was serving; `listening === undefined`
    // must win first and hide the note instead.
    it("shows nothing while not listening, even when status.sidecarProxy is needs-certificate", async () => {
      await openWithStatus(statusOf({ sidecarProxy: "needs-certificate" }));
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(true);
      expect(note.textContent).toBe("");
    });

    it("shows the real-certificate line for a configured certificate with a DNS name", async () => {
      await openWithStatus(
        statusOf({
          sidecarProxy: "on",
          listening: {
            host: "127.0.0.1",
            port: 7717,
            fingerprint: "ab",
            certificate: { source: "configured", hostname: "mac.tail.ts.net" },
          },
        }),
      );
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(
        MESSAGES.remoteCertificateReal("mac.tail.ts.net", PRIMARY_LANGUAGE),
      );
      expect(note.className).not.toContain("settings-note--warning");
    });

    it("shows the self-signed line while listening on a self-signed certificate and the proxy is off", async () => {
      await openWithStatus(
        statusOf({
          listening: {
            host: "127.0.0.1",
            port: 7717,
            fingerprint: "ab",
            certificate: { source: "self-signed", hostname: undefined },
          },
        }),
      );
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(MESSAGES.remoteCertificateSelfSigned(PRIMARY_LANGUAGE));
    });

    // M5: rule 5 routes a *configured* certificate with no DNS SAN to the
    // same self-signed line as an actually self-signed one — "real" means
    // both configured AND carrying a hostname.
    it("shows the self-signed line for a configured certificate with no DNS name", async () => {
      await openWithStatus(
        statusOf({
          listening: {
            host: "127.0.0.1",
            port: 7717,
            fingerprint: "ab",
            certificate: { source: "configured", hostname: undefined },
          },
        }),
      );
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(MESSAGES.remoteCertificateSelfSigned(PRIMARY_LANGUAGE));
    });

    it("shows the needs-certificate warning only when status.sidecarProxy is needs-certificate", async () => {
      await openWithStatus(
        statusOf({
          sidecarProxy: "needs-certificate",
          listening: {
            host: "127.0.0.1",
            port: 7717,
            fingerprint: "ab",
            certificate: { source: "self-signed", hostname: undefined },
          },
        }),
      );
      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(MESSAGES.remoteProxyNeedsCertificate(PRIMARY_LANGUAGE));
      expect(note.className).toContain("settings-note--warning");
    });

    // M4: the bracketed claim this test used to carry ("render the warning
    // from the toggle/draft instead of status.sidecarProxy") was not
    // exercised by any test — `sample()`'s draft always has the toggle off.
    // This is that actual case: the draft's toggle is on (an unsaved
    // change, or one the bridge hasn't caught up to yet) but the bridge's
    // own status says the proxy is off — status must win, both for the
    // warning (none shown) and for which certificate line is shown.
    it("renders from status, not the draft's toggle, when the two disagree", async () => {
      const config = sample();
      config.remote = { ...config.remote, sidecarProxy: true };
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(
          statusOf({
            sidecarProxy: "off",
            listening: {
              host: "127.0.0.1",
              port: 7717,
              fingerprint: "ab",
              certificate: { source: "self-signed", hostname: undefined },
            },
          }),
        );
      initSettings();
      await openSettings();
      await settle();

      const note = document.getElementById("settings-remote-certificate") as HTMLElement;
      expect(note.hidden).toBe(false);
      expect(note.textContent).toBe(MESSAGES.remoteCertificateSelfSigned(PRIMARY_LANGUAGE));
      expect(note.className).not.toContain("settings-note--warning");
    });
  });

  describe("the Tailscale certificate row", () => {
    function els() {
      return {
        status: document.getElementById("settings-remote-cert-status") as HTMLElement,
        button: document.getElementById("settings-remote-cert-button") as HTMLButtonElement,
        error: document.getElementById("settings-remote-cert-error") as HTMLElement,
        hint: document.getElementById("settings-remote-cert-hint") as HTMLElement,
      };
    }

    it("no certificate: 'Certificate: none' and the Get button", async () => {
      const config = withRemote({ tls: {} });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      const { status, button } = els();
      expect(status.textContent).toBe(MESSAGES.remoteCertNone(PRIMARY_LANGUAGE));
      expect(button.textContent).toBe(MESSAGES.remoteCertGetButton(PRIMARY_LANGUAGE));
    });

    it("a certificate this app issued (under .../tls/<name>.crt): names it, and shows Renew", async () => {
      const config = withRemote({
        tls: {
          certPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.crt",
          keyPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.key",
        },
      });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      const { status, button } = els();
      expect(status.textContent).toBe(
        MESSAGES.remoteCertNamed("m1.tailnet.ts.net", PRIMARY_LANGUAGE),
      );
      expect(button.textContent).toBe(MESSAGES.remoteCertRenewButton(PRIMARY_LANGUAGE));
    });

    it("a hand-configured certificate elsewhere: shows the raw path, and Renew", async () => {
      const config = withRemote({
        tls: { certPath: "/etc/ssl/mac.crt", keyPath: "/etc/ssl/mac.key" },
      });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      const { status, button } = els();
      expect(status.textContent).toBe(
        MESSAGES.remoteCertPath("/etc/ssl/mac.crt", PRIMARY_LANGUAGE),
      );
      expect(button.textContent).toBe(MESSAGES.remoteCertRenewButton(PRIMARY_LANGUAGE));
    });

    it("hints to get a certificate when bindAddress is a Tailscale address and none is configured", async () => {
      const config = withRemote({ bindAddress: "100.84.17.203", tls: {} });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      const { hint } = els();
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toBe(MESSAGES.remoteCertHint(PRIMARY_LANGUAGE));
    });

    it("no hint on a Tailscale address once a certificate is configured", async () => {
      const config = withRemote({
        bindAddress: "100.84.17.203",
        tls: { certPath: "/etc/ssl/mac.crt", keyPath: "/etc/ssl/mac.key" },
      });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      expect(els().hint.hidden).toBe(true);
    });

    it("no hint on a non-Tailscale address, even with no certificate", async () => {
      const config = withRemote({ bindAddress: "192.168.1.20", tls: {} });
      harness(config);
      initSettings();
      await openSettings();
      await settle();

      expect(els().hint.hidden).toBe(true);
    });

    it("clicking Get: busy state, then a reloaded settings on success — status and the sidecar-proxy switch update", async () => {
      const config = withRemote({ tls: {}, sidecarProxy: false });
      const { calls } = harness(config);
      const reloaded = withRemote({
        tls: {
          certPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.crt",
          keyPath: "/x/.config/jarvis/tls/m1.tailnet.ts.net.key",
        },
        sidecarProxy: true,
      });
      let getSettingsCalls = 0;
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["getSettings"] = () => {
        getSettingsCalls += 1;
        return Promise.resolve(getSettingsCalls === 1 ? config : reloaded);
      };
      initSettings();
      await openSettings();
      await settle();

      const { button, status } = els();
      button.click();
      // Busy immediately, before the promise resolves.
      expect(button.disabled).toBe(true);
      expect(button.textContent).toBe(MESSAGES.remoteCertBusy("get", PRIMARY_LANGUAGE));

      await settle();

      expect(calls.some((c) => c.call === "tailscaleCert")).toBe(true);
      expect(getSettingsCalls).toBe(2);
      expect(status.textContent).toBe(
        MESSAGES.remoteCertNamed("m1.tailnet.ts.net", PRIMARY_LANGUAGE),
      );
      expect(button.textContent).toBe(MESSAGES.remoteCertRenewButton(PRIMARY_LANGUAGE));
      expect(button.disabled).toBe(false);
      expect((document.getElementById("settings-remote-proxy") as HTMLInputElement).checked).toBe(
        true,
      );
    });

    it("clicking Renew calls the same channel as Get (no argument selects which)", async () => {
      const config = withRemote({
        tls: { certPath: "/etc/ssl/mac.crt", keyPath: "/etc/ssl/mac.key" },
      });
      const { calls } = harness(config);
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();

      const call = calls.find((c) => c.call === "tailscaleCert");
      expect(call?.args).toEqual([]);
    });

    it("no-tailscale: shows 'Install Tailscale on this Mac', button re-enabled and unchanged", async () => {
      const config = withRemote({ tls: {} });
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["tailscaleCert"] = () =>
        Promise.resolve({ ok: false, kind: "no-tailscale", detail: "not installed" });
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();

      const { status, button, error } = els();
      expect(error.hidden).toBe(false);
      expect(error.textContent).toBe(MESSAGES.remoteCertNoTailscale(PRIMARY_LANGUAGE));
      expect(button.disabled).toBe(false);
      expect(button.textContent).toBe(MESSAGES.remoteCertGetButton(PRIMARY_LANGUAGE));
      expect(status.textContent).toBe(MESSAGES.remoteCertNone(PRIMARY_LANGUAGE));
    });

    it("not-connected: shows 'Connect Tailscale first'", async () => {
      const config = withRemote({ tls: {} });
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["tailscaleCert"] = () =>
        Promise.resolve({ ok: false, kind: "not-connected", detail: "stopped" });
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();

      expect(els().error.textContent).toBe(MESSAGES.remoteCertNotConnected(PRIMARY_LANGUAGE));
    });

    it("failed: shows the generic text plus the CLI's own detail", async () => {
      const config = withRemote({ tls: {} });
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["tailscaleCert"] = () =>
        Promise.resolve({ ok: false, kind: "failed", detail: "some CLI error" });
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();

      expect(els().error.textContent).toBe(
        `${MESSAGES.remoteCertFailed(PRIMARY_LANGUAGE)} some CLI error`,
      );
    });

    it("https-disabled: renders a clickable link that opens the Tailscale admin console through openTab, never window.open", async () => {
      const config = withRemote({ tls: {} });
      const { calls } = harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["tailscaleCert"] = () =>
        Promise.resolve({ ok: false, kind: "https-disabled", detail: "does not support…" });
      const windowOpen = vi.spyOn(window, "open").mockImplementation(() => null);
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();

      const { error } = els();
      expect(error.hidden).toBe(false);
      const parts = MESSAGES.remoteCertHttpsDisabled(PRIMARY_LANGUAGE);
      expect(error.textContent).toBe(`${parts.before}${parts.link}${parts.after}`);
      const link = error.querySelector(".settings-link-button") as HTMLButtonElement;
      expect(link).not.toBeNull();
      expect(link.tagName).toBe("BUTTON");
      expect(link.textContent).toBe(parts.link);

      link.click();
      await settle();

      expect(windowOpen).not.toHaveBeenCalled();
      const openTabCall = calls.find((c) => c.call === "openTab");
      expect(openTabCall?.args).toEqual([
        PERSONAL_PROJECT,
        "https://login.tailscale.com/admin/dns",
      ]);
      windowOpen.mockRestore();
    });

    it("a stale error clears on the next click", async () => {
      const config = withRemote({ tls: {} });
      harness(config);
      let first = true;
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["tailscaleCert"] = () => {
        const outcome = first
          ? { ok: false, kind: "no-tailscale", detail: "x" }
          : {
              ok: true,
              certPath: "/x/.config/jarvis/tls/m.crt",
              keyPath: "/x/.config/jarvis/tls/m.key",
              name: "m",
            };
        first = false;
        return Promise.resolve(outcome);
      };
      initSettings();
      await openSettings();
      await settle();

      els().button.click();
      await settle();
      expect(els().error.hidden).toBe(false);

      els().button.click();
      // Cleared synchronously, before the second call resolves.
      expect(els().error.hidden).toBe(true);
      await settle();
    });
  });

  describe("the idle auto-disable state line (Task 4 rule 4)", () => {
    it("hides the line when status.idle is undefined", async () => {
      await openWithStatus(statusOf({ enabled: true }));
      const state = document.getElementById("settings-remote-idle-state") as HTMLElement;
      expect(state.hidden).toBe(true);
      expect(state.textContent).toBe("");
    });

    it("shows the armed line with the formatted disable time", async () => {
      const disableAt = Date.UTC(2026, 0, 1, 12, 0, 0);
      await openWithStatus(statusOf({ enabled: true, idle: { kind: "armed", disableAt } }));
      const state = document.getElementById("settings-remote-idle-state") as HTMLElement;
      expect(state.hidden).toBe(false);
      expect(state.textContent).toBe(MESSAGES.remoteIdleArmed(disableAt, PRIMARY_LANGUAGE));
    });

    // Ruling 5 [bite-proof: skip the draft flip; a subsequent save writes
    // `enabled: true`]: the bridge already closed its own listener before
    // this status arrived, so the panel must catch the draft — and the
    // switch the user sees — up to that fact, not just describe it in a note.
    it("shows the disabled line and flips the draft's enabled switch off when the draft still says on", async () => {
      const at = Date.UTC(2026, 0, 1, 12, 0, 0);
      const config = withRemote({ enabled: true });
      const { calls } = harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(
          statusOf({ enabled: true, idle: { kind: "disabled", at, afterMinutes: 30 } }),
        );
      initSettings();
      await openSettings();
      await settle();

      const enabledCheckbox = document.getElementById(
        "settings-remote-enabled",
      ) as HTMLInputElement;
      expect(enabledCheckbox.checked).toBe(false);
      expect(text("settings-remote-state")).toBe(MESSAGES.remoteState(false, PRIMARY_LANGUAGE));
      const state = document.getElementById("settings-remote-idle-state") as HTMLElement;
      expect(state.hidden).toBe(false);
      expect(state.textContent).toBe(MESSAGES.remoteIdleDisabled(at, 30, PRIMARY_LANGUAGE));

      // The flip reached the draft, not only the checkbox on screen — a
      // save now really writes enabled: false.
      expect((await save(calls)).remote.enabled).toBe(false);
    });

    it("makes no change and does not loop when the draft is already off", async () => {
      const at = Date.UTC(2026, 0, 1, 12, 0, 0);
      const config = withRemote({ enabled: false });
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(
          statusOf({ enabled: false, idle: { kind: "disabled", at, afterMinutes: 30 } }),
        );
      initSettings();
      await openSettings();
      await settle();

      // A runaway re-render loop would call renderRemotePairArea (and so
      // $("settings-remote-idle-state")) far more than the small, fixed
      // number of times a single openSettings() legitimately does (once
      // from renderSettings, once from the post-refresh re-render).
      const getSpy = vi.spyOn(document, "getElementById");
      await openSettings();
      await settle();
      const idleStateReads = getSpy.mock.calls.filter(
        ([id]) => id === "settings-remote-idle-state",
      ).length;
      getSpy.mockRestore();

      expect(idleStateReads).toBeGreaterThan(0);
      expect(idleStateReads).toBeLessThan(10);
      const enabledCheckbox = document.getElementById(
        "settings-remote-enabled",
      ) as HTMLInputElement;
      expect(enabledCheckbox.checked).toBe(false);
    });
  });

  describe("a device's push status (ruling h)", () => {
    it("shows a third note naming the platform when the device has registered for push", async () => {
      const config = sample();
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(
          statusOf({
            enabled: true,
            devices: [
              {
                id: "d1",
                name: "Ali's iPhone",
                pairedAt: 0,
                lastSeenAt: undefined,
                connected: true,
                push: "ios",
              },
            ],
          }),
        );
      initSettings();
      await openSettings();
      await settle();

      const row = document.querySelector("#settings-remote-devices .settings-row");
      expect(row?.textContent).toContain(MESSAGES.remoteDevicePush("ios", PRIMARY_LANGUAGE));
    });

    it("adds no node at all for a device with no push registration", async () => {
      const config = sample();
      harness(config);
      (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteStatus"] = () =>
        Promise.resolve(
          statusOf({
            enabled: true,
            devices: [
              {
                id: "d1",
                name: "Ali's iPhone",
                pairedAt: 0,
                lastSeenAt: undefined,
                connected: true,
              },
            ],
          }),
        );
      initSettings();
      await openSettings();
      await settle();

      const row = document.querySelector("#settings-remote-devices .settings-row");
      // name, state, client (Phase 1), revoke, failure — not the 6 a
      // push-registered device's row has.
      expect(row?.children).toHaveLength(5);
    });
  });

  it("keeps focus in the Other… field across a bind-choices rebuild (Minor A)", async () => {
    await open();
    otherRadio().checked = true;
    change(otherRadio());
    otherField().focus();
    expect(document.activeElement).toBe(otherField());

    // Typing a new address commits on "change" and rebuilds the whole
    // group from scratch — before the fix, that rebuild always snapped
    // focus onto the checked *radio*, even though it started in this field.
    otherField().value = "10.0.0.9";
    change(otherField());

    expect(document.activeElement).toBe(otherField());
  });

  it("carries the warning and the no-credential line", async () => {
    await open();

    expect(text("settings-remote-warning")).toBe(MESSAGES.remoteWarning(PRIMARY_LANGUAGE));
    expect(text("settings-remote-no-credential")).toBe(
      MESSAGES.remoteNoCredential(PRIMARY_LANGUAGE),
    );
    expect(text("settings-remote-title")).toBe(MESSAGES.remoteTitle(PRIMARY_LANGUAGE));
  });

  it("still renders when the address listing fails, with the configured address under Other…", async () => {
    harness();
    initSettings();
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["remoteBindChoices"] = () =>
      Promise.reject(new Error("no listing"));
    await openSettings();
    await settle();

    // Tailscale, Local Wi-Fi (both disabled — the list is empty) and Other….
    expect(radios()).toHaveLength(3);
    expect(tailscaleRadio().disabled).toBe(true);
    expect(wifiRadio().disabled).toBe(true);
    expect(otherRadio().checked).toBe(true);
    expect(otherField().value).toBe("127.0.0.1");
  });

  // The thing that matters end to end: what the panel saves, parseConfig loads.
  it("saves a draft parseConfig accepts", async () => {
    const calls = await open();
    const lan = radios().find((radio) => radio.value === "192.168.100.69");
    if (lan === undefined) throw new Error("no lan radio");
    lan.checked = true;
    change(lan);

    const saved = await save(calls);
    const reparsed = parseConfig({
      agents: saved.registry.agents,
      brain: { cwd: saved.brain.cwd },
      remote: saved.remote,
    });
    expect(reparsed.remote.bindAddress).toBe("192.168.100.69");
  });

  // Task 1 review requirement: toRawConfig treats a draft missing `remote`
  // as default, so a save that silently dropped the key would erase a
  // hand-written remote: section. The draft must carry it through untouched.
  it("carries a hand-written remote section through an unrelated field's save", async () => {
    const calls = await open(withRemote({ port: 8443 }));

    const cwd = document.getElementById("settings-brain-cwd") as HTMLInputElement;
    cwd.value = "/new/cwd";
    change(cwd);

    expect((await save(calls)).remote.port).toBe(8443);
  });
});

describe("Settings: owner account (Phase 0)", () => {
  const jarvis = () => (window as unknown as { jarvis: Record<string, unknown> }).jarvis;
  const input = (id: string) => document.getElementById(id) as HTMLInputElement | null;
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement | null;
  const PASSWORD = "a long owner password";

  function withOwner(status: { hasPassword: boolean; passkeys?: unknown[] }): void {
    jarvis()["ownerStatus"] = () =>
      Promise.resolve({ hasPassword: status.hasPassword, passkeys: status.passkeys ?? [] });
  }

  it("without a password: the Enable switch is disabled with an explanation, and the set form has only new + confirm password fields", async () => {
    harness();
    withOwner({ hasPassword: false });
    initSettings();
    await openSettings();

    expect(input("settings-remote-enabled")?.disabled).toBe(true);
    const blocked = document.getElementById("settings-remote-enable-blocked");
    expect(blocked?.hidden).toBe(false);
    expect(blocked?.textContent).toBe(MESSAGES.remoteOwnerEnableBlocked(PRIMARY_LANGUAGE));

    expect(input("settings-remote-owner-current")).toBeNull();
    for (const id of ["settings-remote-owner-new", "settings-remote-owner-confirm"]) {
      expect(input(id)?.type).toBe("password");
      expect(input(id)?.autocomplete).toBe("new-password");
    }
    expect(button("settings-remote-owner-submit")?.textContent).toBe(
      MESSAGES.remoteOwnerSetButton(PRIMARY_LANGUAGE),
    );
    expect(document.getElementById("settings-remote-owner-passkeys")).toBeNull();
  });

  it("a mismatched confirm never calls setOwnerPassword, says so, and clears both fields", async () => {
    const { calls } = harness();
    withOwner({ hasPassword: false });
    initSettings();
    await openSettings();

    (input("settings-remote-owner-new") as HTMLInputElement).value = PASSWORD;
    (input("settings-remote-owner-confirm") as HTMLInputElement).value = `${PASSWORD}x`;
    button("settings-remote-owner-submit")?.click();

    expect(calls.some((entry) => entry.call === "setOwnerPassword")).toBe(false);
    expect(document.getElementById("settings-remote-owner-message")?.textContent).toBe(
      MESSAGES.remoteOwnerError("mismatch", PRIMARY_LANGUAGE),
    );
    expect(input("settings-remote-owner-new")?.value).toBe("");
    expect(input("settings-remote-owner-confirm")?.value).toBe("");
  });

  it("setting the first password calls setOwnerPassword(undefined, pw), clears the fields, and unlocks the Enable switch", async () => {
    const { calls } = harness();
    let hasPassword = false;
    jarvis()["ownerStatus"] = () => Promise.resolve({ hasPassword, passkeys: [] });
    jarvis()["setOwnerPassword"] = (...args: unknown[]) => {
      calls.push({ call: "setOwnerPassword", args });
      hasPassword = true;
      return Promise.resolve({ ok: true });
    };
    initSettings();
    await openSettings();

    (input("settings-remote-owner-new") as HTMLInputElement).value = PASSWORD;
    (input("settings-remote-owner-confirm") as HTMLInputElement).value = PASSWORD;
    button("settings-remote-owner-submit")?.click();
    expect(input("settings-remote-owner-new")?.value ?? "").toBe("");
    await flush();
    await flush();

    expect(calls.find((entry) => entry.call === "setOwnerPassword")?.args).toEqual([
      undefined,
      PASSWORD,
    ]);
    expect(input("settings-remote-enabled")?.disabled).toBe(false);
    expect(document.getElementById("settings-remote-enable-blocked")?.hidden).toBe(true);
    expect(document.getElementById("settings-remote-owner-message")?.textContent).toBe(
      MESSAGES.remoteOwnerSaved(PRIMARY_LANGUAGE),
    );
    expect(document.getElementById("settings-remote-owner")?.textContent).not.toContain(PASSWORD);
  });

  it("shows the bridge's error code as bilingual text", async () => {
    harness();
    withOwner({ hasPassword: false });
    jarvis()["setOwnerPassword"] = () => Promise.resolve({ ok: false, code: "too-short" });
    initSettings();
    await openSettings();

    (input("settings-remote-owner-new") as HTMLInputElement).value = "short";
    (input("settings-remote-owner-confirm") as HTMLInputElement).value = "short";
    button("settings-remote-owner-submit")?.click();
    await flush();
    await flush();

    expect(document.getElementById("settings-remote-owner-message")?.textContent).toBe(
      MESSAGES.remoteOwnerError("too-short", PRIMARY_LANGUAGE),
    );
    expect(input("settings-remote-enabled")?.disabled).toBe(true);
  });

  it("with a password: Change password opens a form with the current field, and submit sends (current, next)", async () => {
    const { calls } = harness();
    withOwner({ hasPassword: true });
    initSettings();
    await openSettings();

    expect(input("settings-remote-owner-new")).toBeNull();
    button("settings-remote-owner-change")?.click();
    expect(input("settings-remote-owner-current")?.type).toBe("password");

    (input("settings-remote-owner-current") as HTMLInputElement).value = "the old password";
    (input("settings-remote-owner-new") as HTMLInputElement).value = PASSWORD;
    (input("settings-remote-owner-confirm") as HTMLInputElement).value = PASSWORD;
    button("settings-remote-owner-submit")?.click();
    await flush();

    expect(calls.find((entry) => entry.call === "setOwnerPassword")?.args).toEqual([
      "the old password",
      PASSWORD,
    ]);
  });

  it("lists passkeys as rows (label never parsed as markup) and Delete calls deletePasskey with its id", async () => {
    const { calls } = harness();
    withOwner({
      hasPassword: true,
      passkeys: [
        { id: "cred-1", label: "<b>Chrome</b>", createdAt: 0 },
        { id: "cred-2", label: "Safari", createdAt: 1000 },
      ],
    });
    initSettings();
    await openSettings();

    const rows = document.querySelectorAll("#settings-remote-owner-passkeys .settings-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector("b")).toBeNull();
    expect(rows[0]?.textContent).toContain("<b>Chrome</b>");

    button("settings-remote-owner-passkey-delete-cred-2")?.click();
    await flush();
    expect(calls.find((entry) => entry.call === "deletePasskey")?.args).toEqual(["cred-2"]);
  });

  it("a remote:update push with a new ownerVersion redraws the passkey list without wiping an open password form", async () => {
    harness();
    let passkeys: unknown[] = [];
    jarvis()["ownerStatus"] = () => Promise.resolve({ hasPassword: true, passkeys });
    // initRemoteStatus also draws the topbar pill and the confirm dialog.
    document.body.insertAdjacentHTML(
      "beforeend",
      `<button id="remote-pill" hidden><span id="remote-pill-text"></span></button>
       <div id="remote-confirm" hidden>
         <div id="remote-confirm-title"></div>
         <div id="remote-confirm-body"></div>
         <div id="remote-confirm-from"></div>
         <button id="remote-confirm-approve"></button>
         <button id="remote-confirm-deny"></button>
       </div>`,
    );
    initSettings();
    await openSettings();
    const { initRemoteStatus } = await import("./remote-status.js");
    type Pushed = Parameters<
      Parameters<Parameters<typeof initRemoteStatus>[0]["onRemoteStatus"]>[0]
    >[0];
    let push: ((status: Pushed) => void) | undefined;
    initRemoteStatus({
      remoteStatus: () => new Promise(() => {}),
      onRemoteStatus: (cb) => {
        push = cb;
      },
      decideRemotePairing: () => Promise.resolve(true),
    });
    const status = (ownerVersion: number): Pushed => ({
      enabled: true,
      listening: undefined,
      pairing: { kind: "closed" },
      devices: [],
      problem: undefined,
      sidecarProxy: "off",
      tailnet: { kind: "off" },
      ownerVersion,
    });
    push?.(status(101));
    await flush();
    button("settings-remote-owner-change")?.click();
    (input("settings-remote-owner-current") as HTMLInputElement).value = "typed so far";

    passkeys = [{ id: "cred-new", label: "Phone passkey", createdAt: 0 }];
    push?.(status(102));
    await flush();

    const rows = document.querySelectorAll("#settings-remote-owner-passkeys .settings-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Phone passkey");
    expect(input("settings-remote-owner-current")?.value).toBe("typed so far");
  });

  it("Sign out everywhere calls signOutEverywhere", async () => {
    const { calls } = harness();
    withOwner({ hasPassword: true });
    initSettings();
    await openSettings();

    button("settings-remote-owner-signout")?.click();
    await flush();
    await flush();

    expect(calls.some((entry) => entry.call === "signOutEverywhere")).toBe(true);
    expect(document.getElementById("settings-remote-owner-message")?.textContent).toBe(
      MESSAGES.remoteOwnerSignedOut(PRIMARY_LANGUAGE),
    );
  });

  it("upgrade case: enabled in config with no password leaves the switch able to turn off, then locks it", async () => {
    const config = sample();
    config.remote.enabled = true;
    harness(config);
    withOwner({ hasPassword: false });
    initSettings();
    await openSettings();

    const toggle = input("settings-remote-enabled") as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.disabled).toBe(false);
    expect(document.getElementById("settings-remote-enable-blocked")?.hidden).toBe(false);

    toggle.checked = false;
    change(toggle);
    expect(toggle.disabled).toBe(true);
  });
});

describe("reviews section", () => {
  function withReviewsDom(config: JarvisConfig = sample()): Recorded[] {
    const { calls } = harness(config);
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="settings-reviews-title"></div><div id="settings-reviews"></div>`,
    );
    const jarvis = (window as unknown as { jarvis: Record<string, unknown> }).jarvis;
    jarvis["reviewsStatus"] = () => {
      calls.push({ call: "reviewsStatus", args: [] });
      return Promise.resolve({
        gh: { kind: "logged-out" },
        enabled: true,
        repoErrors: { "me/rafiq": "boom" },
        paused: [],
        repos: ["me/empty", "me/jarvis", "me/rafiq"],
      });
    };
    jarvis["reviewsList"] = () =>
      Promise.resolve([
        {
          pr: {
            repo: "me/jarvis",
            number: 18,
            title: "x",
            headRef: "b",
            author: "me",
            url: "",
            isDraft: false,
            role: "mine",
          },
          link: { kind: "none" },
          queued: 0,
          delivered: 0,
          waitReason: null,
          lastActivity: 0,
        },
      ]);
    jarvis["reviewsPollNow"] = () => {
      calls.push({ call: "reviewsPollNow", args: [] });
      return Promise.resolve();
    };
    jarvis["openTerminal"] = (...args: unknown[]) => {
      calls.push({ call: "openTerminal", args });
      return Promise.resolve({ ok: true, value: "tab-9" });
    };
    jarvis["sendTerminalInput"] = (...args: unknown[]) => {
      calls.push({ call: "sendTerminalInput", args });
      return Promise.resolve();
    };
    initSettings();
    return calls;
  }

  async function saved(calls: Recorded[]): Promise<JarvisConfig> {
    await nudge();
    return savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
  }

  it("saves reviews.authors as an array from a change event", async () => {
    const calls = withReviewsDom();
    await openSettings();
    const authors = document.querySelector<HTMLInputElement>("#settings-reviews-authors");
    expect(authors).not.toBeNull();
    authors!.value = " colleague, @other ,, ";
    change(authors!);

    const config = await saved(calls);
    expect(config.reviews?.authors).toEqual(["colleague", "other"]);
  });

  it("commits the interval, required text and toggles on change", async () => {
    const calls = withReviewsDom();
    await openSettings();
    const interval = document.querySelector<HTMLInputElement>("#settings-reviews-interval")!;
    interval.value = "90";
    change(interval);
    const require = document.querySelector<HTMLInputElement>("#settings-reviews-require")!;
    require.value = "@jarvis";
    change(require);
    const bots = document.querySelector<HTMLInputElement>("#settings-reviews-ignore-bots")!;
    bots.checked = false;
    change(bots);
    const push = document.querySelector<HTMLInputElement>("#settings-reviews-push")!;
    push.checked = false;
    change(push);

    const config = await saved(calls);
    expect(config.reviews?.intervalSeconds).toBe(90);
    expect(config.reviews?.requireText).toBe("@jarvis");
    expect(config.reviews?.ignoreBots).toBe(false);
    expect(config.reviews?.notify).toEqual({
      comment: false,
      queued: false,
      requested: false,
      ciFailed: true,
      approved: true,
      conflicts: true,
      stale: true,
    });
  });

  it("saves the four new notification switches and quiet hours", async () => {
    const calls = withReviewsDom();
    await openSettings();
    const ci = document.querySelector<HTMLInputElement>("#settings-reviews-notify-ci")!;
    ci.checked = false;
    change(ci);
    const quiet = document.querySelector<HTMLInputElement>("#settings-reviews-quiet")!;
    quiet.checked = true;
    change(quiet);
    const from = document.querySelector<HTMLInputElement>("#settings-reviews-quiet-from")!;
    from.value = "23:00";
    change(from);

    const config = await saved(calls);
    expect(config.reviews?.notify.ciFailed).toBe(false);
    expect(config.reviews?.notify.stale).toBe(true);
    expect(config.reviews?.quietHours).toEqual({ from: "23:00", to: "08:00" });
  });

  it("lists repos it has seen and saves a toggled-off one as false", async () => {
    const calls = withReviewsDom();
    await openSettings();
    await flush();
    const boxes = [
      ...document.querySelectorAll<HTMLInputElement>("#settings-reviews input[data-repo]"),
    ];
    expect(boxes.map((box) => box.dataset["repo"])).toEqual(["me/empty", "me/jarvis", "me/rafiq"]);
    boxes[0]!.checked = false;
    change(boxes[0]!);

    const config = await saved(calls);
    expect(config.reviews?.repos).toEqual({ "me/empty": false });
  });

  it("shows the gh state, and Check again polls before re-reading it", async () => {
    const calls = withReviewsDom();
    await openSettings();
    await flush();
    expect(document.getElementById("settings-reviews-gh")?.textContent).toBe("gh not signed in");

    document.getElementById("settings-reviews-check")?.click();
    await flush();
    const order = calls.map((entry) => entry.call).filter((c) => c.startsWith("reviews"));
    expect(order.slice(-2)).toEqual(["reviewsPollNow", "reviewsStatus"]);
  });

  it("Check again inside the cooldown says so instead of doing nothing", async () => {
    withReviewsDom();
    await openSettings();
    await flush();
    (window as unknown as { jarvis: Record<string, unknown> }).jarvis["reviewsPollNow"] = () =>
      Promise.resolve({ ran: false, retryAt: Date.now() + 10_000 });
    document.getElementById("settings-reviews-check")?.click();
    await flush();
    expect(document.getElementById("settings-reviews-check-note")?.textContent).toMatch(
      /Just checked/,
    );
  });

  it("Run gh auth login opens a Terminal tab with the command typed but not run", async () => {
    const calls = withReviewsDom();
    await openSettings();
    document.getElementById("settings-reviews-login")?.click();
    await flush();

    expect(calls.find((entry) => entry.call === "openTerminal")?.args).toEqual(["acme"]);
    expect(calls.find((entry) => entry.call === "sendTerminalInput")?.args).toEqual([
      "tab-9",
      "gh auth login",
    ]);
  });
});

describe("keep awake section", () => {
  function withAwakeDom(platform = "darwin"): Recorded[] {
    const { calls } = harness();
    document.body.insertAdjacentHTML(
      "beforeend",
      `<div id="settings-awake-title"></div><div id="settings-awake"></div>`,
    );
    const jarvis = (window as unknown as { jarvis: Record<string, unknown> }).jarvis;
    jarvis["platform"] = platform;
    initSettings();
    return calls;
  }

  async function saved(calls: Recorded[]): Promise<JarvisConfig> {
    await nudge();
    return savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
  }

  it("draws the mode, the fallback switch and the idle seconds from the draft", async () => {
    withAwakeDom();
    await openSettings();
    expect(document.getElementById("settings-awake-title")?.textContent).toBe(
      MESSAGES.awakeSettingsTitle(PRIMARY_LANGUAGE),
    );
    const mode = document.querySelector<HTMLSelectElement>("#settings-awake-mode")!;
    expect(mode.value).toBe("off");
    expect([...mode.options].map((o) => o.textContent)).toEqual([
      MESSAGES.awakeModeName("off", PRIMARY_LANGUAGE),
      MESSAGES.awakeModeName("on", PRIMARY_LANGUAGE),
      MESSAGES.awakeModeName("agents", PRIMARY_LANGUAGE),
    ]);
    expect(document.querySelector<HTMLInputElement>("#settings-awake-simulate")!.checked).toBe(
      false,
    );
    expect(document.querySelector<HTMLInputElement>("#settings-awake-idle")!.value).toBe("240");
  });

  it("saves the mode, the fallback and a clamped idle threshold", async () => {
    const calls = withAwakeDom();
    await openSettings();
    const mode = document.querySelector<HTMLSelectElement>("#settings-awake-mode")!;
    mode.value = "agents";
    change(mode);
    const simulate = document.querySelector<HTMLInputElement>("#settings-awake-simulate")!;
    simulate.checked = true;
    change(simulate);
    const idle = document.querySelector<HTMLInputElement>("#settings-awake-idle")!;
    idle.value = "5";
    change(idle);
    expect(idle.value).toBe("60");

    const config = await saved(calls);
    expect(config.awake).toEqual({ mode: "agents", simulateInput: true, idleSeconds: 60 });
  });

  it("follows a mode flipped elsewhere into an untouched field, so Save keeps it", async () => {
    const calls = withAwakeDom();
    document.body.insertAdjacentHTML("beforeend", `<button id="awake-button"></button>`);
    let push: ((status: unknown) => void) | undefined;
    const off = {
      mode: "off",
      active: false,
      reason: "off",
      simulateInput: false,
      inputState: "idle",
    } as const;
    await initKeepAwake({
      awakeStatus: async () => off,
      setAwake: async () => off,
      onAwakeChanged: (cb) => {
        push = cb as (status: unknown) => void;
      },
    });
    await openSettings();
    const idle = document.querySelector<HTMLInputElement>("#settings-awake-idle")!;
    idle.value = "300";
    change(idle);
    push?.({ ...off, mode: "on", active: true, reason: "on" });
    expect(document.querySelector<HTMLSelectElement>("#settings-awake-mode")!.value).toBe("on");
    expect(document.getElementById("settings-awake-status")?.textContent).toBe(
      MESSAGES.awakeSettingsStatus(
        { ...off, mode: "on", active: true, reason: "on" },
        PRIMARY_LANGUAGE,
      ),
    );

    const config = await saved(calls);
    expect(config.awake).toEqual({ mode: "on", simulateInput: false, idleSeconds: 300 });
  });

  it("a pushed mode change keeps an idle-seconds edit still being typed", async () => {
    withAwakeDom();
    document.body.insertAdjacentHTML("beforeend", `<button id="awake-button"></button>`);
    let push: ((status: unknown) => void) | undefined;
    const off = {
      mode: "off",
      active: false,
      reason: "off",
      simulateInput: false,
      inputState: "idle",
    } as const;
    await initKeepAwake({
      awakeStatus: async () => off,
      setAwake: async () => off,
      onAwakeChanged: (cb) => {
        push = cb as (status: unknown) => void;
      },
    });
    await openSettings();
    const idle = document.querySelector<HTMLInputElement>("#settings-awake-idle")!;
    idle.value = "777"; // typed, not yet committed
    push?.({ ...off, mode: "on", active: true, reason: "on", simulateInput: true });
    expect(document.querySelector("#settings-awake-idle")).toBe(idle);
    expect(idle.value).toBe("777");
    expect(document.querySelector<HTMLSelectElement>("#settings-awake-mode")!.value).toBe("on");
    expect(document.querySelector<HTMLInputElement>("#settings-awake-simulate")!.checked).toBe(
      true,
    );
  });

  it("the simulate switch clears the save status, like every other field", async () => {
    withAwakeDom();
    await openSettings();
    document.getElementById("settings-status")!.textContent = "Saved.";
    const simulate = document.querySelector<HTMLInputElement>("#settings-awake-simulate")!;
    simulate.checked = true;
    change(simulate);
    expect(document.getElementById("settings-status")?.textContent).toBe("");
  });

  it("disables the fallback off macOS and says so", async () => {
    withAwakeDom("win32");
    await openSettings();
    expect(document.querySelector<HTMLInputElement>("#settings-awake-simulate")!.disabled).toBe(
      true,
    );
    expect(document.getElementById("settings-awake")?.textContent).toContain(
      MESSAGES.awakeSettingsMacOnly(PRIMARY_LANGUAGE),
    );
  });
});

describe("Tailscale access", () => {
  const jarvis = () => (window as unknown as { jarvis: Record<string, unknown> }).jarvis;
  const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const toggle = () => el<HTMLInputElement>("settings-remote-tailnet");
  const relay = () => el<HTMLInputElement>("settings-remote-tailnet-relay");
  const CERT = { certPath: "/x/tls/m.crt", keyPath: "/x/tls/m.key" };
  const PAIRED = [
    { id: "d1", name: "Phone", pairedAt: 1, lastSeenAt: undefined, connected: false },
  ];
  const CLOSED: RemoteStatus = {
    enabled: true,
    listening: undefined,
    pairing: { kind: "closed" },
    devices: [],
    problem: undefined,
    sidecarProxy: "off",
    tailnet: { kind: "off" },
  };
  const LISTENING = (source: "self-signed" | "configured"): RemoteStatus["listening"] => ({
    host: "100.84.17.203",
    port: 7717,
    fingerprint: "ab",
    certificate: { source, hostname: source === "configured" ? "m.ts.net" : undefined },
  });

  function configWith(patch: Partial<JarvisConfig["remote"]>, daemon = true): JarvisConfig {
    const config = sample();
    config.remote = { ...config.remote, ...patch };
    config.daemon = { enabled: daemon };
    return config;
  }

  async function open(
    config: JarvisConfig = configWith({}),
    status: Partial<RemoteStatus> = {},
  ): Promise<Recorded[]> {
    const { calls } = harness(config);
    jarvis()["remoteStatus"] = () => Promise.resolve({ ...CLOSED, ...status });
    initSettings();
    await openSettings();
    await flush();
    return calls;
  }

  function flip(on: boolean): void {
    toggle().checked = on;
    change(toggle());
  }

  describe("what it says", () => {
    const STATES: RemoteStatus["tailnet"][] = [
      { kind: "off" },
      { kind: "on" },
      { kind: "blocked", reason: "no-owner-password" },
      { kind: "blocked", reason: "no-certificate" },
      { kind: "blocked", reason: "bad-bind" },
      { kind: "blocked", reason: "funnel" },
      { kind: "blocked", reason: "relay-missing" },
      { kind: "blocked", reason: "unverified" },
    ];

    it.each(STATES)("shows the bridge's state %j", async (tailnet) => {
      await open(configWith({ tailnet: { enabled: true, relay: false } }), { tailnet });
      expect(el("settings-remote-tailnet-state").textContent).toBe(
        MESSAGES.remoteTailnetState(tailnet, PRIMARY_LANGUAGE),
      );
    });

    it.each(["ar", "en"] as const)(
      "the background note names General as Settings does, in %s",
      (language) => {
        const words = MESSAGES.remoteTailnetBackgroundOff(language).split(/[\s.،]+/);
        expect(words).toContain(MESSAGES.daemonGeneral(language));
      },
    );

    it.each(["ar", "en"] as const)("every state has its own text in %s", (language) => {
      const texts = STATES.map((state) => MESSAGES.remoteTailnetState(state, language));
      expect(texts.every((text) => text.length > 0)).toBe(true);
      expect(new Set(texts).size).toBe(STATES.length);
    });

    it("every state differs between Arabic and English", () => {
      for (const state of STATES) {
        expect(MESSAGES.remoteTailnetState(state, "ar")).not.toBe(
          MESSAGES.remoteTailnetState(state, "en"),
        );
      }
    });

    it("a status from a daemon older than the switch reads as off", async () => {
      const { tailnet: _none, ...older } = CLOSED;
      harness(configWith({}));
      jarvis()["remoteStatus"] = () => Promise.resolve(older);
      initSettings();
      await openSettings();
      await flush();
      expect(el("settings-remote-tailnet-state").textContent).toBe(
        MESSAGES.remoteTailnetState({ kind: "off" }, PRIMARY_LANGUAGE),
      );
    });

    it("says plainly who can try the password, in both languages", async () => {
      await open();
      expect(el("settings-remote-tailnet-note").textContent).toBe(
        MESSAGES.remoteTailnetNote(PRIMARY_LANGUAGE),
      );
      expect(MESSAGES.remoteTailnetNote("en")).toMatch(/any device.*Tailscale network.*password/i);
      expect(MESSAGES.remoteTailnetNote("en")).toMatch(/limited/);
      expect(MESSAGES.remoteTailnetNote("en")).toMatch(/alert/);
      expect(MESSAGES.remoteTailnetNote("ar")).toContain("Tailscale");
    });

    it("the relay note says a USB phone over adb reverse is dropped, in both languages", async () => {
      await open();
      expect(el("settings-remote-tailnet-relay-note").textContent).toBe(
        MESSAGES.remoteTailnetRelayNote(PRIMARY_LANGUAGE),
      );
      expect(MESSAGES.remoteTailnetRelayNote("en")).toContain("adb reverse");
      expect(MESSAGES.remoteTailnetRelayNote("ar")).toContain("adb reverse");
    });

    it("notes when the background service is off, and only then", async () => {
      await open(configWith({}, false));
      expect(el("settings-remote-tailnet-background").hidden).toBe(false);
      expect(el("settings-remote-tailnet-background").textContent).toBe(
        MESSAGES.remoteTailnetBackgroundOff(PRIMARY_LANGUAGE),
      );

      await open(configWith({}, true));
      expect(el("settings-remote-tailnet-background").hidden).toBe(true);
    });

    it("the switch and the relay choice read the config", async () => {
      await open(configWith({ tailnet: { enabled: true, relay: true } }));
      expect(toggle().checked).toBe(true);
      expect(relay().checked).toBe(true);
      // The relay is chosen before enabling; while on it is not a live choice.
      expect(relay().disabled).toBe(true);
    });

    it("cannot be turned on with no owner password, but can be turned off", async () => {
      harness(configWith({}));
      jarvis()["ownerStatus"] = () => Promise.resolve({ hasPassword: false, passkeys: [] });
      initSettings();
      await openSettings();
      await flush();
      expect(toggle().disabled).toBe(true);

      harness(configWith({ tailnet: { enabled: true, relay: false } }));
      jarvis()["ownerStatus"] = () => Promise.resolve({ hasPassword: false, passkeys: [] });
      initSettings();
      await openSettings();
      await flush();
      expect(toggle().disabled).toBe(false);
    });
  });

  describe("turning it on", () => {
    it("with no paired device goes straight to the channel, with the relay choice", async () => {
      const calls = await open();
      relay().checked = true;
      change(relay());

      flip(true);
      await flush();

      expect(calls.filter((c) => c.call === "tailnetEnable")).toEqual([
        { call: "tailnetEnable", args: [{ relay: true }] },
      ]);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(true);
    });

    it("never writes the relay choice into the draft a save sends", async () => {
      const calls = await open();
      relay().checked = true;
      change(relay());

      await nudge();

      const saved = savedConfig(calls.findLast((c) => c.call === "saveSettings"));
      expect(saved.remote.tailnet).toEqual({ enabled: false, relay: false });
    });

    it.each<[string, Partial<JarvisConfig["remote"]>, RemoteStatus["listening"]]>([
      ["a pinned, self-signed pairing", { bindAddress: "100.84.17.203" }, LISTENING("self-signed")],
      ["no certificate configured", { bindAddress: "100.84.17.203", tls: {} }, undefined],
      ["a LAN pairing", { bindAddress: "192.168.100.69", tls: CERT }, LISTENING("configured")],
    ])("warns first when a device is paired over %s", async (_name, remote, listening) => {
      const calls = await open(configWith(remote), { devices: PAIRED, listening });

      flip(true);
      await flush();

      expect(calls.some((c) => c.call === "tailnetEnable")).toBe(false);
      expect(toggle().checked).toBe(false);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(false);
      expect(el("settings-remote-tailnet-confirm-text").textContent).toBe(
        MESSAGES.remoteTailnetPairAgain(PRIMARY_LANGUAGE),
      );
    });

    it("warns when relay would move the bind away from a Tailscale address", async () => {
      const calls = await open(configWith({ bindAddress: "100.84.17.203", tls: CERT }), {
        devices: PAIRED,
        listening: LISTENING("configured"),
      });
      relay().checked = true;
      change(relay());

      flip(true);
      await flush();

      expect(calls.some((c) => c.call === "tailnetEnable")).toBe(false);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(false);
    });

    it("does not warn when neither the certificate nor the bind changes", async () => {
      const calls = await open(configWith({ bindAddress: "100.84.17.203", tls: CERT }), {
        devices: PAIRED,
        listening: LISTENING("configured"),
      });

      flip(true);
      await flush();

      expect(calls.some((c) => c.call === "tailnetEnable")).toBe(true);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(true);
    });

    it("the warning's Confirm enables, its Cancel leaves everything", async () => {
      const calls = await open(configWith({ bindAddress: "192.168.100.69" }), { devices: PAIRED });

      flip(true);
      await flush();
      el("settings-remote-tailnet-confirm-no").click();
      await flush();
      expect(calls.some((c) => c.call === "tailnetEnable")).toBe(false);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(true);
      expect(toggle().checked).toBe(false);

      flip(true);
      await flush();
      el("settings-remote-tailnet-confirm-yes").click();
      await flush();
      expect(calls.filter((c) => c.call === "tailnetEnable")).toHaveLength(1);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(true);
    });

    it("the warning's text exists in both languages", () => {
      expect(MESSAGES.remoteTailnetPairAgain("en")).toMatch(/pair again/i);
      expect(MESSAGES.remoteTailnetPairAgain("ar")).not.toBe(MESSAGES.remoteTailnetPairAgain("en"));
    });

    it("a refusal shows its text and command, and the switch stays off", async () => {
      await open();
      jarvis()["tailnetEnable"] = () =>
        Promise.resolve({
          ok: false,
          text: "Refused here",
          language: "en",
          commands: ["tailscale serve --tcp=7718 off"],
        });

      flip(true);
      await flush();

      expect(toggle().checked).toBe(false);
      expect(toggle().disabled).toBe(false);
      expect(el("settings-remote-tailnet-result").textContent).toBe("Refused here");
      expect(el("settings-remote-tailnet-result").hidden).toBe(false);
      expect(el("settings-remote-tailnet-command").textContent).toBe(
        "tailscale serve --tcp=7718 off",
      );
      expect(el("settings-remote-tailnet-command").hidden).toBe(false);
    });

    it("is disabled for the round trip", async () => {
      await open();
      let finish: (value: unknown) => void = () => {};
      jarvis()["tailnetEnable"] = () =>
        new Promise((resolve) => {
          finish = resolve;
        });

      flip(true);

      expect(toggle().disabled).toBe(true);
      expect(relay().disabled).toBe(true);
      finish({ ok: true, commands: [] });
      await flush();
      await flush();
      expect(toggle().disabled).toBe(false);
    });

    it("a rejected call says so, and leaves the switch where it was", async () => {
      await open();
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      jarvis()["tailnetEnable"] = () => Promise.reject(new Error("socket gone"));

      flip(true);
      await flush();

      expect(toggle().checked).toBe(false);
      expect(toggle().disabled).toBe(false);
      expect(el("settings-remote-tailnet-result").textContent).toBe(
        MESSAGES.remoteTailnetFailed(PRIMARY_LANGUAGE),
      );
    });

    it("on success re-reads remote from the file, and keeps an edit made just before it", async () => {
      const config = configWith({});
      const after = configWith({
        enabled: true,
        bindAddress: "100.84.17.203",
        web: { enabled: true },
        tls: CERT,
        tailnet: { enabled: true, relay: false },
      });
      const calls = await open(config);
      jarvis()["getSettings"] = () => Promise.resolve(after);
      const brain = el<HTMLTextAreaElement>("settings-brain-prompt");
      brain.value = "typed just before";
      change(brain);

      flip(true);
      await flush();
      await flush();

      expect(toggle().checked).toBe(true);
      expect(el<HTMLInputElement>("settings-remote-enabled").checked).toBe(true);
      expect(el<HTMLInputElement>("settings-remote-web").checked).toBe(true);

      await nudge();
      const saved = savedConfig(calls.findLast((c) => c.call === "saveSettings"));
      expect(saved.remote.tailnet).toEqual({ enabled: true, relay: false });
      expect(saved.remote.bindAddress).toBe("100.84.17.203");
      expect(saved.brain.systemPrompt).toBe("typed just before");
    });
  });

  describe("saving, while a change is in flight", () => {
    const saves = (calls: Recorded[]): number =>
      calls.filter((c) => c.call === "saveSettings").length;

    /** An unrelated edit, committed but not waited on. */
    function edit(): void {
      const field = el<HTMLInputElement>("settings-browser-homepage");
      field.value = "https://held.test/";
      change(field);
    }

    it.each([
      ["disable", "tailnetDisable", true],
      ["enable", "tailnetEnable", false],
    ] as const)(
      "during a %s, holds an edit and writes it once the change answers",
      async (_name, channel, on) => {
        const calls = await open(configWith({ tailnet: { enabled: on, relay: false } }));
        let finish: (value: unknown) => void = () => {};
        jarvis()[channel] = () =>
          new Promise((resolve) => {
            finish = resolve;
          });

        flip(!on);
        edit();
        await flush();
        // Not only the automatic write: any other route to the same function.
        await saveSettings();
        expect(saves(calls)).toBe(0);

        finish({ ok: true, commands: [] });
        await flush();
        await flush();
        expect(saves(calls)).toBe(1);
        expect(savedConfig(calls.findLast((c) => c.call === "saveSettings")).browser.homePage).toBe(
          "https://held.test/",
        );
      },
    );

    it("holds an edit until the re-read has answered", async () => {
      const calls = await open(configWith({ tailnet: { enabled: true, relay: false } }));
      let answer: (value: JarvisConfig) => void = () => {};
      jarvis()["getSettings"] = () =>
        new Promise((resolve) => {
          answer = resolve;
        });

      flip(false);
      await flush();
      edit();
      await flush();

      expect(saves(calls)).toBe(0);
      answer(configWith({ tailnet: { enabled: false, relay: false } }));
      await flush();
      expect(saves(calls)).toBe(1);
    });

    it("saves again after a refusal", async () => {
      const calls = await open();
      jarvis()["tailnetEnable"] = () =>
        Promise.resolve({ ok: false, text: "No", language: "en", commands: [] });

      flip(true);
      await flush();
      edit();
      await flush();

      expect(saves(calls)).toBe(1);
    });
  });

  describe("a change that took, whose re-read failed", () => {
    function rereadFails(): void {
      vi.spyOn(console, "error").mockImplementationOnce(() => {});
      jarvis()["getSettings"] = () => Promise.reject(new Error("socket gone"));
    }

    it("a disable does not claim failure, and shows the commands", async () => {
      await open(configWith({ tailnet: { enabled: true, relay: true } }));
      rereadFails();
      jarvis()["tailnetDisable"] = () =>
        Promise.resolve({ ok: true, commands: ["tailscale serve --tcp=7717 off"] });

      flip(false);
      await flush();
      await flush();

      expect(toggle().checked).toBe(false);
      expect(toggle().disabled).toBe(false);
      const result = el("settings-remote-tailnet-result").textContent;
      expect(result).toContain(MESSAGES.remoteTailnetForwardLeft(PRIMARY_LANGUAGE));
      expect(result).toContain(MESSAGES.remoteTailnetNotRefreshed(PRIMARY_LANGUAGE));
      expect(result).not.toContain(MESSAGES.remoteTailnetFailed(PRIMARY_LANGUAGE));
      expect(el("settings-remote-tailnet-command").textContent).toBe(
        "tailscale serve --tcp=7717 off",
      );
    });

    it("writes nothing until a re-read succeeds, and says so: the draft's address and certificate are old", async () => {
      const calls = await open();
      rereadFails();

      flip(true);
      await flush();
      await flush();

      await nudge();
      await saveSettings();
      expect(calls.some((c) => c.call === "saveSettings")).toBe(false);
      expect(el("settings-status").textContent).toBe(MESSAGES.settingsSavePaused(PRIMARY_LANGUAGE));

      const after = configWith({ bindAddress: "100.84.17.203", tls: CERT });
      jarvis()["getSettings"] = () => Promise.resolve(after);
      await openSettings();
      await flush();

      await nudge();
      const saved = savedConfig(calls.findLast((c) => c.call === "saveSettings"));
      expect(saved.remote.bindAddress).toBe("100.84.17.203");
    });

    it("a later change whose re-read succeeds lets edits be written again", async () => {
      const calls = await open();
      rereadFails();
      flip(true);
      await flush();
      await flush();

      jarvis()["getSettings"] = () =>
        Promise.resolve(configWith({ tailnet: { enabled: false, relay: false } }));
      flip(false);
      await flush();
      await flush();

      await nudge();
      expect(calls.some((c) => c.call === "saveSettings")).toBe(true);
    });

    it("a reopen whose read fails too still writes nothing", async () => {
      const calls = await open();
      rereadFails();
      flip(true);
      await flush();
      await flush();

      await openSettings().catch(() => {});
      await flush();

      await nudge();
      expect(calls.some((c) => c.call === "saveSettings")).toBe(false);

      jarvis()["getSettings"] = () => Promise.resolve(configWith({}));
      await openSettings();
      await flush();
    });

    it("an enable shows on, with the relay it asked for", async () => {
      await open();
      rereadFails();
      relay().checked = true;
      change(relay());

      flip(true);
      await flush();
      await flush();

      expect(toggle().checked).toBe(true);
      expect(relay().checked).toBe(true);
      expect(el("settings-remote-tailnet-result").textContent).toBe(
        MESSAGES.remoteTailnetNotRefreshed(PRIMARY_LANGUAGE),
      );
      expect(el("settings-remote-tailnet-command").hidden).toBe(true);
    });
  });

  describe("turning it off", () => {
    const ON = () => configWith({ tailnet: { enabled: true, relay: true } });

    it("calls the channel at once, with no warning", async () => {
      const calls = await open(ON(), { devices: PAIRED });

      flip(false);
      await flush();

      expect(calls.filter((c) => c.call === "tailnetDisable")).toHaveLength(1);
      expect(el("settings-remote-tailnet-confirm").hidden).toBe(true);
    });

    it("a restore that was not confirmed has its own text, not the one about removing", async () => {
      await open(ON());
      jarvis()["getSettings"] = () =>
        Promise.resolve(configWith({ tailnet: { enabled: false, relay: true } }));
      jarvis()["tailnetDisable"] = () =>
        Promise.resolve({
          ok: true,
          commands: ["tailscale serve --bg --tcp=7717 tcp://127.0.0.1:7717"],
          restoring: true,
        });

      flip(false);
      await flush();
      await flush();

      const text = MESSAGES.remoteTailnetRestoreLeft(PRIMARY_LANGUAGE);
      expect(el("settings-remote-tailnet-result").textContent).toBe(text);
      expect(text).not.toBe(MESSAGES.remoteTailnetForwardLeft(PRIMARY_LANGUAGE));
      expect(MESSAGES.remoteTailnetRestoreLeft("ar")).not.toBe(
        MESSAGES.remoteTailnetRestoreLeft("en"),
      );
      expect(el("settings-remote-tailnet-command").textContent).toContain("--tcp=7717");
    });

    it("shows the warning when the running bridge did not take the change", async () => {
      await open(ON());
      const warning = MESSAGES.remoteTailnetNotApplied("off", PRIMARY_LANGUAGE);
      jarvis()["getSettings"] = () =>
        Promise.resolve(configWith({ tailnet: { enabled: false, relay: true } }));
      jarvis()["tailnetDisable"] = () => Promise.resolve({ ok: true, commands: [], warning });

      flip(false);
      await flush();
      await flush();

      expect(el("settings-remote-tailnet-result").hidden).toBe(false);
      expect(el("settings-remote-tailnet-result").textContent).toBe(warning);
    });

    it("shows the exact command for a forward Tailscale did not confirm removing", async () => {
      await open(ON());
      jarvis()["getSettings"] = () =>
        Promise.resolve(configWith({ tailnet: { enabled: false, relay: true } }));
      jarvis()["tailnetDisable"] = () =>
        Promise.resolve({
          ok: true,
          commands: ["tailscale serve --tcp=7717 off", "tailscale serve --tcp=7718 off"],
        });

      flip(false);
      await flush();
      await flush();

      expect(toggle().checked).toBe(false);
      expect(el("settings-remote-tailnet-result").textContent).toBe(
        MESSAGES.remoteTailnetForwardLeft(PRIMARY_LANGUAGE),
      );
      expect(
        [...el("settings-remote-tailnet-command").children].map((row) => row.textContent),
      ).toEqual(["tailscale serve --tcp=7717 off", "tailscale serve --tcp=7718 off"]);
    });
  });
});

describe("Settings → Tracker host", () => {
  const addTrackerHost = (): HTMLElement => {
    const host = document.createElement("div");
    host.id = "settings-tracker";
    document.body.append(host);
    return host;
  };

  it("mounts the tracker once, however often Settings redraws", async () => {
    harness();
    addTrackerHost();
    initSettings();
    const before = tracker.mounts;
    await openSettings();
    expect(tracker.mounts).toBe(before + 1);
    // A draft edit redraws the whole page (renderSettings); the tracker stays as it is.
    document.querySelector<HTMLElement>("#settings-agents .settings-row-remove")?.click();
    await flush();
    expect(document.querySelectorAll("#settings-agents .settings-row")).toHaveLength(1);
    expect(tracker.mounts).toBe(before + 1);
    expect(document.getElementById("tracker-inner")).not.toBeNull();
  });

  it("reloads the tracker each time Settings is reopened, not on the first open", async () => {
    harness();
    addTrackerHost();
    initSettings();
    const before = tracker.reloads;
    await openSettings();
    expect(tracker.reloads).toBe(before);
    await openSettings();
    expect(tracker.reloads).toBe(before + 1);
  });

  it("never runs the jarvis.yaml autosave for a click or change inside the tracker", async () => {
    harness();
    addTrackerHost();
    initSettings();
    await openSettings();
    // A row still being filled in makes every autosave say so in the status line.
    document.getElementById("settings-docker-add")?.click();
    await flush();
    const status = document.getElementById("settings-status") as HTMLElement;
    expect(status.textContent).toBe(MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE));
    status.textContent = "";
    document.getElementById("tracker-inner")?.click();
    change(document.getElementById("tracker-inner-box") as HTMLElement);
    await flush();
    expect(status.textContent).toBe("");
    // The same event outside the tracker still saves.
    document
      .getElementById("settings-tools")
      ?.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(status.textContent).toBe(MESSAGES.settingsUnfinishedRow(PRIMARY_LANGUAGE));
  });

  it("adds no Tracker button to a project row when the bridge has no tracker API", async () => {
    harness();
    addTrackerHost();
    initSettings();
    await openSettings();
    const rows = document.querySelectorAll("#settings-projects .settings-row");
    expect(rows.length).toBeGreaterThan(0);
    expect(document.querySelector("#settings-projects .settings-project-tracker")).toBeNull();
    // name, path, spacer, remove: nothing added between them.
    for (const row of rows) expect(row.children).toHaveLength(4);
  });
});

describe("Settings, General: the Workspace layout", () => {
  const select = (): HTMLSelectElement =>
    document.getElementById("settings-workspace-layout") as HTMLSelectElement;

  async function open(config: JarvisConfig): Promise<Recorded[]> {
    const { calls } = harness(config);
    initSettings();
    await openSettings();
    await flush();
    return calls;
  }

  it("names the choice and its two layouts", async () => {
    await open(sample());

    expect(document.getElementById("settings-workspace-layout-label")?.textContent).toBe(
      MESSAGES.settingsWorkspaceLayout(PRIMARY_LANGUAGE),
    );
    expect([...select().options].map((option) => [option.value, option.textContent])).toEqual([
      ["horizontal", MESSAGES.settingsWorkspaceLayoutOption("horizontal", PRIMARY_LANGUAGE)],
      ["vertical", MESSAGES.settingsWorkspaceLayoutOption("vertical", PRIMARY_LANGUAGE)],
    ]);
  });

  it("shows the saved layout", async () => {
    await open({ ...sample(), workspace: { layout: "vertical", treeScale: 100 } });

    expect(select().value).toBe("vertical");
  });

  it("saves the chosen layout without asking for a restart", async () => {
    const calls = await open(sample());
    expect(select().value).toBe("horizontal");

    select().value = "vertical";
    change(select());
    await flush();

    const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
    expect(saved.workspace.layout).toBe("vertical");
    expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(true);
  });

  describe("the tree size", () => {
    const row = () => document.getElementById("settings-tree-scale-row") as HTMLElement;
    const size = () => document.getElementById("settings-tree-scale") as HTMLSelectElement;
    const offered = () => [...size().options].map((option) => Number(option.value));
    const steps = [80, 90, 100, 110, 120, 130, 140, 150, 160, 170, 180, 190, 200];
    const vertical = (treeScale: number): JarvisConfig => ({
      ...sample(),
      workspace: { layout: "vertical", treeScale },
    });

    it("offers 80% to 200% in steps of 10, with a name and a hint", async () => {
      await open(vertical(150));

      expect(offered()).toEqual(steps);
      expect(size().value).toBe("150");
      expect(size().selectedOptions[0]?.textContent).toBe(
        MESSAGES.settingsTreeScaleOption(150, PRIMARY_LANGUAGE),
      );
      expect(document.getElementById("settings-tree-scale-label")?.textContent).toBe(
        MESSAGES.settingsTreeScale(PRIMARY_LANGUAGE),
      );
      expect(document.getElementById("settings-tree-scale-note")?.textContent).toBe(
        MESSAGES.settingsTreeScaleNote(PRIMARY_LANGUAGE),
      );
    });

    it("has its words in both languages", () => {
      expect(MESSAGES.settingsTreeScale("ar")).not.toBe(MESSAGES.settingsTreeScale("en"));
      expect(MESSAGES.settingsTreeScaleNote("ar")).not.toBe(MESSAGES.settingsTreeScaleNote("en"));
      expect(MESSAGES.settingsTreeScaleOption(90, "ar")).toContain("90");
      expect(MESSAGES.settingsTreeScaleOption(90, "en")).toBe("90%");
    });

    it("is there only while the draft's layout is Vertical", async () => {
      await open(sample());
      expect(row().hidden).toBe(true);
      select().value = "vertical";
      change(select());
      expect(row().hidden).toBe(false);
      select().value = "horizontal";
      change(select());
      expect(row().hidden).toBe(true);
    });

    it("saves the chosen size without asking for a restart", async () => {
      const calls = await open(vertical(100));

      size().value = "160";
      change(size());
      await flush();

      const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
      expect(saved.workspace).toEqual({ layout: "vertical", treeScale: 160 });
      expect((document.getElementById("settings-restart") as HTMLElement).hidden).toBe(true);
    });

    it("keeps the size when the layout goes back to Horizontal", async () => {
      const calls = await open(vertical(150));

      select().value = "horizontal";
      change(select());
      await flush();

      const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
      expect(saved.workspace).toEqual({ layout: "horizontal", treeScale: 150 });
    });

    it("shows a hand-written size in its place, and keeps it until changed", async () => {
      const calls = await open(vertical(125));
      expect(offered()).toEqual([...steps, 125].sort((a, b) => a - b));
      expect(size().value).toBe("125");

      select().value = "horizontal";
      change(select());
      await flush();
      const saved = savedConfig(calls.findLast((entry) => entry.call === "saveSettings"));
      expect(saved.workspace.treeScale).toBe(125);
    });
  });
});
