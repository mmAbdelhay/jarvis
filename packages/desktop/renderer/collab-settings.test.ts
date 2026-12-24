// @vitest-environment jsdom
import { soundVolume, timeFormatPref } from "./chat-prefs.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@jarvis/core";
import type {
  CollabNetworkInfo,
  CollabRelayEvent,
  NetworkResult,
} from "../src/core/collab-network-settings.js";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import type { DiscoveryEvent, DiscoveryStatus } from "../src/core/collab-discovery.js";
import { openCollabSettings, renderCollabSettings } from "./collab-settings.js";
import { DND_EVENT, announceDnd } from "./dnd.js";
import { initStatusStore, resetStatusStore } from "./status-ui.js";
import { resetStatusDialog } from "./status-dialog.js";

type Api = Parameters<typeof renderCollabSettings>[1];

const CF_URL = "wss://jarvis-relay.alice.workers.dev/v1/mailbox";
const TOKEN = "cf-secret-token-123";

function contact(over: Partial<Contact> = {}): Contact {
  return {
    login: "gaber",
    displayLogin: "Gaber",
    fp: "SHA256:xyz",
    mbox: "a".repeat(32),
    state: "blocked",
    roles: {},
    addedAt: 1,
    ...over,
  };
}

const signedIn: CollabStatus = {
  state: "signed-in",
  login: "Alice",
  name: "Alice Test",
  avatarUrl: "x",
  fp: "SHA256:Xk3fQm7vAbCdEfGhIjKlMnOpQrJ2pL9Q",
  keyPublished: true,
  rendezvous: "ready",
};

function netInfo(over: Partial<CollabNetworkInfo> = {}): CollabNetworkInfo {
  return {
    home: "ready",
    tailscale: { state: "not-running" },
    token: {
      url: "https://dash.cloudflare.com/profile/api-tokens?x=1",
      addByHand: ["Realtime: Edit"],
    },
    githubApp: { builtIn: true, restartNeeded: false },
    allowGuard: false,
    ...over,
  };
}

const cfConnected = (): CollabNetworkInfo =>
  netInfo({
    network: "cloudflare",
    relayUrl: CF_URL,
    homeUrl: CF_URL,
    cloudflare: { relayUrl: CF_URL, setupAt: Date.now(), latencyMs: 38, turn: "on" },
  });

function makeApi(
  status: CollabStatus,
  info: CollabNetworkInfo = netInfo(),
  contacts: Contact[] = [],
  dnd = false,
  discovery: DiscoveryStatus = { on: false, state: "off" },
) {
  let push: ((u: CollabUpdate) => void) | undefined;
  let relay: ((e: CollabRelayEvent) => void) | undefined;
  let github: ((e: DiscoveryEvent) => void) | undefined;
  const ok = (i: CollabNetworkInfo): NetworkResult => ({ ok: true, info: i });
  const api = {
    collabStatus: vi.fn(async () => status),
    collabSignIn: vi.fn(async () => status),
    collabCancelSignIn: vi.fn(async () => {}),
    collabSignOut: vi.fn(async () => {}),
    collabContacts: vi.fn(async () => contacts),
    collabUnblock: vi.fn(async (_i: { login: string }) => {}),
    callStatus: vi.fn(async () => ({ calls: [], history: [], dnd })),
    callSetDnd: vi.fn(async (i: { on: boolean }) => ({ calls: [], history: [], dnd: i.on })),
    onCollab: vi.fn((cb: (u: CollabUpdate) => void) => {
      push = cb;
    }),
    onCall: vi.fn(),
    collabNetwork: vi.fn(async () => info),
    collabSetNetwork: vi.fn(async (_i: unknown): Promise<NetworkResult> => ok(info)),
    collabCloudflareSetup: vi.fn(
      async (_i: { token: string }): Promise<NetworkResult> => ok(cfConnected()),
    ),
    collabCloudflareChoose: vi.fn(async () => {}),
    collabCloudflareRetest: vi.fn(async (): Promise<NetworkResult> => ok(cfConnected())),
    collabCloudflareRemove: vi.fn(async (_i: { token: string }) => ok(netInfo())),
    collabTestRelay: vi.fn(async () => ({ ok: true as const, latencyMs: 61 })),
    collabSetClientId: vi.fn(async () =>
      ok(netInfo({ githubApp: { builtIn: true, custom: "Ov23liX", restartNeeded: true } })),
    ),
    collabSetGuard: vi.fn(async () => ok(netInfo({ allowGuard: true }))),
    onCollabRelay: vi.fn((cb: (e: CollabRelayEvent) => void) => {
      relay = cb;
    }),
    plansOpenLink: vi.fn(async () => {}),
    restartApp: vi.fn(async () => {}),
    collabDiscovery: vi.fn(async () => discovery),
    collabSetDiscoverable: vi.fn(
      async (i: { on: boolean }): Promise<DiscoveryStatus> =>
        i.on ? { on: true, state: "needs-permission" } : { on: false, state: "off" },
    ),
    collabDiscoveryAllow: vi.fn(
      async (): Promise<DiscoveryStatus> => ({
        on: true,
        state: "authorizing",
        userCode: "GIST-1234",
        verificationUri: "https://github.com/login/device",
      }),
    ),
    collabDiscoveryCancel: vi.fn(
      async (): Promise<DiscoveryStatus> => ({ on: true, state: "needs-permission" }),
    ),
    collabDiscoveryUpdate: vi.fn(async (): Promise<DiscoveryStatus> => discovery),
    onCollabGithub: vi.fn((cb: (e: DiscoveryEvent) => void) => {
      github = cb;
    }),
  };
  return {
    api: api as unknown as Api & typeof api,
    push: (u: CollabUpdate) => push?.(u),
    relay: (e: CollabRelayEvent) => relay?.(e),
    github: (e: DiscoveryEvent) => github?.(e),
  };
}

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

let root: HTMLElement;
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML =
    '<a id="settings-nav-collab" class="settings-nav-link" href="#settings-section-collab">Collaboration</a><div id="root"></div>';
  root = document.getElementById("root") as HTMLElement;
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
});
afterEach(() => vi.restoreAllMocks());

const button = (label: string): HTMLButtonElement => {
  const found = [...root.querySelectorAll("button")].find((b) => b.textContent === label);
  if (!found) throw new Error(`no button ${label}`);
  return found;
};
const $ = <T extends HTMLElement = HTMLElement>(sel: string): T => {
  const found = root.querySelector<T>(sel);
  if (!found) throw new Error(`no ${sel}`);
  return found;
};
const chipText = (cardHeadingId: string): string =>
  root
    .querySelector(`#${cardHeadingId}`)
    ?.closest(".cs-card")
    ?.querySelector(".cs-chip-host")
    ?.textContent?.trim() ?? "";

async function mount(
  status: CollabStatus,
  info: CollabNetworkInfo = netInfo(),
  contacts: Contact[] = [],
  dnd = false,
  discovery?: DiscoveryStatus,
) {
  const h = makeApi(status, info, contacts, dnd, discovery);
  const openView = vi.fn();
  const dispose = renderCollabSettings(root, h.api, { openView });
  await flush();
  return { ...h, dispose, openView };
}

describe("Settings → Collaboration: page", () => {
  it("has the header with People and Workspace links, and every section", async () => {
    const { openView } = await mount(signedIn, cfConnected());
    expect($("h1").textContent).toBe("Collaboration");
    root.querySelector<HTMLButtonElement>("#settings-collab-go-people")?.click();
    root.querySelector<HTMLButtonElement>("#settings-collab-go-workspace")?.click();
    expect(openView.mock.calls).toEqual([["people"], ["workspace"]]);
    const headings = [...root.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).toEqual([
      "Your identity",
      "How people reach you",
      "Availability",
      "Blocked people",
    ]);
    expect($("#cs-h-adv").textContent).toBe("Advanced");
  });

  it("the settings nav item gets a green pip when connected, amber while connecting", async () => {
    const h = await mount(signedIn, cfConnected());
    const pip = document.querySelector<HTMLElement>("#settings-nav-collab .cs-pip");
    expect(pip?.hidden).toBe(false);
    expect(pip?.classList.contains("cs-pip--warn")).toBe(false);
    h.api.collabNetwork.mockResolvedValue({ ...cfConnected(), home: "connecting" });
    h.push({ ...signedIn, rendezvous: "connecting" });
    await flush();
    expect(pip?.classList.contains("cs-pip--warn")).toBe(true);
    h.dispose();
    expect(document.querySelector("#settings-nav-collab .cs-pip")).toBeNull();
  });

  it("openCollabSettings opens Settings, then the Collaboration section", () => {
    const order: string[] = [];
    document.body.insertAdjacentHTML("beforeend", '<button id="nav-settings"></button>');
    document
      .getElementById("nav-settings")
      ?.addEventListener("click", () => order.push("settings"));
    document
      .getElementById("settings-nav-collab")
      ?.addEventListener("click", () => order.push("collab"));
    openCollabSettings();
    expect(order).toEqual(["settings", "collab"]);
  });
});

describe("Settings → Collaboration: your identity", () => {
  it("signed in: name, login, Verified, device key with Copy, On GitHub, Sign out", async () => {
    const h = await mount(signedIn);
    expect(chipText("cs-h-id")).toBe("Verified");
    expect($(".cs-idname").textContent).toBe("Alice Test");
    expect($(".cs-idlogin").textContent).toBe("@Alice · github.com/Alice");
    expect($(".cs-kv code").textContent).toContain("…");
    $("#cs-copy-fp").click();
    expect(writeText).toHaveBeenCalledWith(signedIn.fp);
    await flush();
    expect($("#cs-copy-fp").textContent).toBe("Copied");
    expect(root.textContent).toContain("Published as a signing key");
    $("#cs-sign-out").click();
    expect(h.api.collabSignOut).toHaveBeenCalled();
  });

  it("signed in with the key not published: a warning chip and line", async () => {
    await mount({ ...signedIn, keyPublished: false });
    expect(chipText("cs-h-id")).toBe("Key not published");
    expect(root.textContent).toContain("Not published");
  });

  it("signed out: the explanation and Sign in with GitHub", async () => {
    const h = await mount({ state: "signed-out" });
    expect(chipText("cs-h-id")).toBe("Signed out");
    expect(root.textContent).toContain("Sign in once.");
    $("#cs-sign-in").click();
    expect(h.api.collabSignIn).toHaveBeenCalled();
  });

  it("waiting for the code: code, Copy code, open GitHub, Cancel", async () => {
    const h = await mount({
      state: "signing-in",
      userCode: "WDJB-MJHT",
      verificationUri: "https://github.com/login/device",
    });
    expect(chipText("cs-h-id")).toBe("Waiting for GitHub");
    expect($("#cs-device-code").textContent).toBe("WDJB-MJHT");
    button("Copy code").click();
    expect(writeText).toHaveBeenCalledWith("WDJB-MJHT");
    button("Open github.com/login/device ↗").click();
    expect(h.api.plansOpenLink).toHaveBeenCalledWith("https://github.com/login/device");
    button("Cancel").click();
    expect(h.api.collabCancelSignIn).toHaveBeenCalled();
  });

  it("GitHub app: closed by default with the built-in app; Use this app shows the restart banner", async () => {
    const h = await mount(signedIn);
    const fold = $<HTMLDetailsElement>("#cs-github-app");
    expect(fold.open).toBe(false);
    expect(fold.textContent).toContain("Using Jarvis's built-in GitHub app");
    expect(root.querySelector("#cs-restart")).toBeNull();
    $<HTMLInputElement>("#cs-client-id").value = "Ov23liX";
    $("#cs-save-client-id").click();
    await flush();
    expect(h.api.collabSetClientId).toHaveBeenCalledWith({ clientId: "Ov23liX" });
    expect($("#cs-restart").textContent).toContain("Restart Jarvis to use your own GitHub app.");
    button("Restart now").click();
    expect(h.api.restartApp).toHaveBeenCalled();
    expect(fold.textContent).toContain("Using your own GitHub app");
    button("Use the built-in app").click();
    expect(h.api.collabSetClientId).toHaveBeenLastCalledWith({ clientId: null });
  });

  it("no GitHub app at all: the fold starts open with the explanation", async () => {
    await mount(
      { state: "unconfigured" },
      netInfo({ githubApp: { builtIn: false, restartNeeded: false } }),
    );
    expect(chipText("cs-h-id")).toBe("Not set up");
    expect($<HTMLDetailsElement>("#cs-github-app").open).toBe(true);
    expect(root.textContent).toContain("No GitHub app yet");
    expect($<HTMLButtonElement>("#cs-sign-in").disabled).toBe(true);
  });
});

describe("Settings → Collaboration: how people reach you", () => {
  it("three choice cards as a radio group, the active one checked", async () => {
    await mount(signedIn, cfConnected());
    const radios = [...root.querySelectorAll<HTMLElement>('[role="radio"]')];
    expect(radios.map((r) => r.dataset["mode"])).toEqual(["cloudflare", "tailscale", "custom"]);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["true", "false", "false"]);
    expect(radios[0]?.textContent).toContain("Recommended");
  });

  it("Cloudflare not set up: three steps, the prefilled key link, the Realtime note", async () => {
    const h = await mount(signedIn);
    expect(chipText("cs-h-net")).toBe("Not set up");
    const panel = $("#cs-cf-setup");
    expect(panel.querySelectorAll(".cs-step")).toHaveLength(3);
    expect(panel.textContent).toContain("Realtime: Edit");
    button("Create the key ↗").click();
    expect(h.api.plansOpenLink).toHaveBeenCalledWith(
      "https://dash.cloudflare.com/profile/api-tokens?x=1",
    );
    expect(panel.textContent).toContain("then forgets it");
  });

  it("the key field is a password input, emptied before the call, never shown or kept", async () => {
    let release: (r: NetworkResult) => void = () => undefined;
    const h = await mount(signedIn);
    h.api.collabCloudflareSetup.mockImplementation(
      () =>
        new Promise<NetworkResult>((r) => {
          release = r;
        }),
    );
    const input = $<HTMLInputElement>("#cs-cf-token");
    expect(input.type).toBe("password");
    expect(input.autocomplete).toBe("off");
    input.value = TOKEN;
    $("#cs-cf-setup-go").click();
    expect(input.value).toBe("");
    expect(h.api.collabCloudflareSetup).toHaveBeenCalledWith({ token: TOKEN });
    // innerHTML never shows a live .value, so check the attribute and every field's value too.
    expect(root.innerHTML).not.toContain(TOKEN);
    expect(input.getAttribute("value")).toBeNull();
    expect([...root.querySelectorAll("input")].map((i) => i.value)).not.toContain(TOKEN);
    expect(chipText("cs-h-net")).toBe("Setting up…");
    release({ ok: true, info: cfConnected() });
    await flush();
    expect(root.innerHTML).not.toContain(TOKEN);
  });

  it("setting up: progress events drive the checklist and the bar", async () => {
    const h = await mount(signedIn);
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    h.api.collabCloudflareSetup.mockImplementation(() => new Promise<NetworkResult>(() => {}));
    $("#cs-cf-setup-go").click();
    h.relay({
      type: "setup",
      progress: { step: "checked-key", state: "done", detail: "Alice's Account" },
    });
    h.relay({ type: "setup", progress: { step: "deployed", state: "done", detail: CF_URL } });
    h.relay({ type: "setup", progress: { step: "turn", state: "working" } });
    const rows = [...root.querySelectorAll<HTMLElement>("#cs-cf-running .cs-ck")];
    expect(rows.map((r) => r.textContent)).toEqual([
      'Key checked: account "Alice\'s Account"',
      "Relay deployed as jarvis-relay",
      "Turning on the call fallback…",
      "Testing the connection",
      "Forgetting the key",
    ]);
    expect(rows[3]?.classList.contains("cs-ck--dim")).toBe(true);
    expect($<HTMLElement>("#cs-cf-running .cs-bar > i").style.width).toBe("40%");
  });

  it("several accounts: a picker, and the choice goes back over its channel", async () => {
    const h = await mount(signedIn);
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    h.api.collabCloudflareSetup.mockImplementation(() => new Promise<NetworkResult>(() => {}));
    $("#cs-cf-setup-go").click();
    h.relay({
      type: "choose-account",
      accounts: [
        { id: "a1", name: "Work" },
        { id: "a2", name: "Home" },
      ],
    });
    expect($("#cs-accounts").textContent).toContain("several Cloudflare accounts");
    button("Home").click();
    expect(h.api.collabCloudflareChoose).toHaveBeenCalledWith({ accountId: "a2" });
    expect(root.querySelector("#cs-accounts")).toBeNull();
  });

  it("a failed setup names the problem, shows Cloudflare's words, and Try again", async () => {
    const h = await mount(signedIn);
    h.api.collabCloudflareSetup.mockResolvedValue({
      ok: false,
      code: "no-permission",
      step: "deployed",
      detail: "10000: Authentication error",
      partial: { scriptUploaded: false },
    });
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    $("#cs-cf-setup-go").click();
    await flush();
    const err = $("#cs-cf-error");
    expect(err.textContent).toContain("missing a permission");
    expect(err.textContent).toContain("Cloudflare: 10000: Authentication error");
    expect(root.querySelector('[data-step="deployed"] .cs-m--bad')).not.toBeNull();
    $("#cs-cf-try-again").click();
    expect(root.querySelector("#cs-cf-setup")).not.toBeNull();
  });

  it("a failed connection test: Try again re-runs only the test, with no key, and switches", async () => {
    const h = await mount(signedIn);
    h.api.collabCloudflareSetup.mockResolvedValue({
      ok: false,
      code: "dns-not-ready",
      step: "tested",
      partial: { scriptUploaded: true, relayUrl: CF_URL },
    });
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    $("#cs-cf-setup-go").click();
    await flush();
    const err = $("#cs-cf-error");
    expect(err.textContent).toContain("can't look up the new address yet (DNS cache)");
    expect(err.textContent).not.toContain("connect-failed");
    let release: (r: NetworkResult) => void = () => undefined;
    h.api.collabCloudflareRetest.mockImplementation(
      () =>
        new Promise<NetworkResult>((r) => {
          release = r;
        }),
    );
    $("#cs-cf-try-again").click();
    expect(h.api.collabCloudflareRetest).toHaveBeenCalledOnce();
    expect(h.api.collabCloudflareSetup).toHaveBeenCalledOnce();
    // Still the checklist (not the key form), the test row working again, no error.
    expect(root.querySelector("#cs-cf-running")).not.toBeNull();
    expect(root.querySelector("#cs-cf-setup")).toBeNull();
    expect(root.querySelector("#cs-cf-error")).toBeNull();
    release({ ok: true, info: cfConnected() });
    await flush();
    expect(root.querySelector("#cs-cf-connected")).not.toBeNull();
  });

  it("a relay that refused the sign-in: Try again goes back to the key form", async () => {
    const h = await mount(signedIn);
    h.api.collabCloudflareSetup.mockResolvedValue({
      ok: false,
      code: "relay-refused",
      step: "tested",
      partial: { scriptUploaded: true, relayUrl: CF_URL },
    });
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    $("#cs-cf-setup-go").click();
    await flush();
    $("#cs-cf-try-again").click();
    expect(h.api.collabCloudflareRetest).not.toHaveBeenCalled();
    expect(root.querySelector("#cs-cf-setup")).not.toBeNull();
  });

  it("a mailbox taken by another session or a non-relay address: Try again goes back to the key form", async () => {
    for (const detail of ["replaced", "not-a-relay"]) {
      root.innerHTML = "";
      const h = await mount(signedIn);
      h.api.collabCloudflareSetup.mockResolvedValue({
        ok: false,
        code: "unreachable",
        step: "tested",
        detail,
        partial: { scriptUploaded: true, relayUrl: CF_URL },
      });
      $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
      $("#cs-cf-setup-go").click();
      await flush();
      $("#cs-cf-try-again").click();
      expect(h.api.collabCloudflareRetest).not.toHaveBeenCalled();
      expect(root.querySelector("#cs-cf-setup")).not.toBeNull();
    }
  });

  it("a deployed but untested relay can be tested again from the setup page", async () => {
    const h = await mount(signedIn, netInfo({ cloudflarePending: { relayUrl: CF_URL } }));
    expect($("#cs-cf-pending").textContent).toContain("no key needed");
    $("#cs-cf-retest").click();
    expect(h.api.collabCloudflareRetest).toHaveBeenCalledOnce();
    await flush();
    expect(root.querySelector("#cs-cf-connected")).not.toBeNull();
  });

  it("signed out: setup is off until sign-in", async () => {
    await mount({ state: "signed-out" });
    expect($<HTMLButtonElement>("#cs-cf-setup-go").disabled).toBe(true);
    expect(root.textContent).toContain("Sign in with GitHub first");
  });

  it("Cloudflare connected: address, latency, call fallback, key forgotten, Test, Remove", async () => {
    const h = await mount(signedIn, cfConnected());
    expect(chipText("cs-h-net")).toBe("Connected");
    const panel = $("#cs-cf-connected");
    expect(panel.querySelector(".cs-addr")?.textContent).toBe("jarvis-relay.alice.workers.dev");
    expect(panel.querySelector(".cs-meta")?.textContent).toMatch(/set up today at/);
    const facts = [...panel.querySelectorAll(".cs-fact")].map((f) => f.textContent);
    expect(facts).toEqual(["Latency38 ms", "Call fallbackOn", "Access keyForgotten"]);
    $("#cs-cf-test").click();
    expect(h.api.collabTestRelay).toHaveBeenCalledWith({});
  });

  it("Cloudflare connected without TURN: Off with the reason", async () => {
    const info = cfConnected();
    info.cloudflare = {
      ...(info.cloudflare as NonNullable<typeof info.cloudflare>),
      turn: { off: "no-permission" },
    };
    await mount(signedIn, info);
    expect($("#cs-cf-connected").textContent).toContain("The key had no Realtime: Edit permission");
  });

  it("Remove asks for a key again, emptied before the call", async () => {
    const h = await mount(signedIn, cfConnected());
    $("#cs-cf-remove").click();
    const input = $<HTMLInputElement>("#cs-cf-remove-token");
    expect(input.type).toBe("password");
    input.value = TOKEN;
    $("#cs-cf-remove-go").click();
    expect(input.value).toBe("");
    expect(h.api.collabCloudflareRemove).toHaveBeenCalledWith({ token: TOKEN });
    await flush();
    expect(root.querySelector("#cs-cf-setup")).not.toBeNull();
  });

  it("choosing Tailscale switches over its channel; running shows the address, steps and rule", async () => {
    const running = netInfo({
      network: "tailscale",
      tailscale: { state: "running", ip: "100.101.23.4", port: 8787, hostname: "alice-mbp" },
    });
    const h = await mount(signedIn, cfConnected());
    h.api.collabSetNetwork.mockResolvedValue({ ok: true, info: running });
    $("#cs-choice-tailscale").click();
    expect(h.api.collabSetNetwork).toHaveBeenCalledWith({ network: "tailscale" });
    await flush();
    const panel = $("#cs-ts-running");
    expect(panel.querySelector(".cs-addr")?.textContent).toBe("100.101.23.4:8787");
    expect(panel.textContent).toContain("this Mac is alice-mbp");
    const shown = $("#cs-ts-rule").textContent ?? "";
    expect(shown).toContain('{"src": ["autogroup:member"], "dst": ["*"], "ip": ["*"]},');
    expect(shown).toContain(
      '{"src": ["autogroup:shared"], "dst": ["100.101.23.4"], "ip": ["tcp:8787", "udp:*"]}',
    );
    // grants syntax: the legacy ACL fields are rejected inside "grants".
    expect(shown).not.toContain('"action"');
    expect(shown).not.toContain('"proto"');
    expect(panel.textContent).toContain('"grants": [ ... ]');
    expect(panel.textContent).toContain('{"src":["*"],"dst":["*"],"ip":["*"]}');
    expect($("#cs-ts-rule .cs-c").textContent).toContain("only Jarvis on alice-mbp");
    expect($("#cs-ts-rule").textContent).not.toContain('"alice-mbp:');
    $("#cs-ts-copy-rule").click();
    const copiedRule = String(writeText.mock.calls[0]?.[0]);
    expect(copiedRule).toContain("autogroup:shared");
    expect(copiedRule).toContain('"dst": ["100.101.23.4"], "ip": ["tcp:8787", "udp:*"]');
    expect(copiedRule).not.toContain('"action"');
    expect(copiedRule.split("\n")[0]).toContain("alice-mbp");
    expect(panel.querySelector(".cs-callout--warn")?.textContent).toContain("every app on it");
  });

  it("without the Mac's name the rule still uses the IP, and the comment has no name", async () => {
    await mount(
      signedIn,
      netInfo({
        network: "tailscale",
        tailscale: { state: "running", ip: "100.64.0.9", port: 9000 },
      }),
    );
    expect($("#cs-ts-rule").textContent).toContain(
      '"dst": ["100.64.0.9"], "ip": ["tcp:9000", "udp:*"]',
    );
  });

  it("Tailscale not running: nothing switches; Get Tailscale and Check again", async () => {
    const h = await mount(signedIn, cfConnected());
    h.api.collabSetNetwork.mockResolvedValue({
      ok: false,
      code: "tailscale-not-running",
      tailscale: { state: "not-running" },
    });
    $("#cs-choice-tailscale").click();
    await flush();
    expect($("#cs-ts-missing").textContent).toContain("Tailscale isn't running");
    // The panel says Tailscale is not running; the header keeps the connection in use.
    expect(chipText("cs-h-net")).toBe("Connected");
    expect($("#cs-choice-cloudflare").getAttribute("aria-checked")).toBe("true");
    $("#cs-ts-check").click();
    expect(h.api.collabSetNetwork).toHaveBeenCalledTimes(2);
  });

  it("custom: Test and Save call their channels with the typed address", async () => {
    const h = await mount(signedIn, cfConnected());
    $("#cs-choice-custom").click();
    expect(h.api.collabSetNetwork).not.toHaveBeenCalled();
    const input = $<HTMLInputElement>("#cs-custom-url");
    input.value = "wss://relay.example.com";
    input.dispatchEvent(new Event("input"));
    $("#cs-custom-test").click();
    expect(h.api.collabTestRelay).toHaveBeenCalledWith({ url: "wss://relay.example.com" });
    await flush();
    expect($("#cs-custom").textContent).toContain("Reachable · 61 ms");
    $("#cs-custom-save").click();
    expect(h.api.collabSetNetwork).toHaveBeenCalledWith({
      network: "custom",
      rendezvousUrl: "wss://relay.example.com",
    });
  });

  it("arrow keys only move and show a panel; Enter/click commits the switch", async () => {
    const h = await mount(signedIn, cfConnected());
    const cf = $("#cs-choice-cloudflare");
    cf.focus();
    cf.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(document.activeElement).toBe($("#cs-choice-tailscale"));
    // Previewing only: checked stays on the method in use; the tab stop moves with focus.
    const ts = $("#cs-choice-tailscale");
    expect(ts.getAttribute("aria-checked")).toBe("false");
    expect(ts.classList.contains("cs-choice--previewing")).toBe(true);
    expect(ts.tabIndex).toBe(0);
    expect(cf.getAttribute("aria-checked")).toBe("true");
    expect(cf.classList.contains("cs-choice--on")).toBe(true);
    expect(cf.tabIndex).toBe(-1);
    expect(chipText("cs-h-net")).toBe("Connected");
    expect(h.api.collabSetNetwork).not.toHaveBeenCalled();
    expect($("#cs-ts-missing").textContent).toContain("Use Tailscale");
    $("#cs-choice-tailscale").dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
    expect(h.api.collabSetNetwork).not.toHaveBeenCalled();
    $("#cs-choice-custom").click();
    $("#cs-choice-tailscale").click();
    expect(h.api.collabSetNetwork).toHaveBeenCalledWith({ network: "tailscale" });
  });

  it("the header chip follows the connection in use, never the card being looked at", async () => {
    const h = await mount(signedIn, cfConnected());
    expect(chipText("cs-h-net")).toBe("Connected");
    $("#cs-choice-custom").click();
    expect($("#cs-custom")).toBeTruthy();
    expect(chipText("cs-h-net")).toBe("Connected");
    expect($("#cs-choice-custom").getAttribute("aria-checked")).toBe("false");
    // The real state changes while another card is shown: the header follows it.
    h.api.collabNetwork.mockResolvedValue({ ...cfConnected(), home: "connecting" });
    h.push({ ...signedIn, rendezvous: "connecting" });
    await flush();
    expect(chipText("cs-h-net")).toBe("Connecting…");
  });

  it('a failed setup leaves the header on the connection in use, not "Setting up…"', async () => {
    const custom = netInfo({
      network: "custom",
      rendezvousUrl: "wss://r.example.com/v1/mailbox",
      homeUrl: "wss://r.example.com/v1/mailbox",
    });
    const h = await mount(signedIn, custom);
    expect(chipText("cs-h-net")).toBe("Connected");
    $("#cs-choice-cloudflare").click();
    h.api.collabCloudflareSetup.mockResolvedValue({
      ok: false,
      code: "relay-refused",
      step: "tested",
    });
    $<HTMLInputElement>("#cs-cf-token").value = TOKEN;
    $("#cs-cf-setup-go").click();
    expect(chipText("cs-h-net")).toBe("Setting up…");
    await flush();
    expect($("#cs-cf-error").textContent).toContain("refused Jarvis's sign-in");
    expect(chipText("cs-h-net")).toBe("Connected");
  });

  it("a typed key is cleared when leaving the Cloudflare card and on dispose", async () => {
    const h = await mount(signedIn);
    const input = $<HTMLInputElement>("#cs-cf-token");
    input.value = TOKEN;
    $("#cs-choice-custom").click();
    expect(input.value).toBe("");
    $("#cs-choice-cloudflare").click();
    const again = $<HTMLInputElement>("#cs-cf-token");
    again.value = TOKEN;
    h.dispose();
    expect(again.value).toBe("");
  });

  it("choosing Cloudflare with a stored relay switches back to it", async () => {
    const h = await mount(
      signedIn,
      netInfo({
        network: "custom",
        rendezvousUrl: "wss://r.example.com/v1/mailbox",
        relayUrl: CF_URL,
      }),
    );
    $("#cs-choice-cloudflare").click();
    expect(h.api.collabSetNetwork).toHaveBeenCalledWith({ network: "cloudflare" });
  });

  it("a status push does not wipe a half-typed address", async () => {
    const h = await mount(
      signedIn,
      netInfo({ network: "custom", rendezvousUrl: "wss://a/v1/mailbox" }),
    );
    const input = $<HTMLInputElement>("#cs-custom-url");
    input.value = "wss://half";
    input.dispatchEvent(new Event("input"));
    h.push({ ...signedIn, rendezvous: "connecting" });
    await flush();
    expect($<HTMLInputElement>("#cs-custom-url").value).toBe("wss://half");
    expect($<HTMLInputElement>("#cs-custom-url")).toBe(input);
  });
});

describe("Settings → Collaboration: redraws keep what the person is doing", () => {
  it("a home-state push keeps focus and the typed key in the Cloudflare field", async () => {
    const h = await mount(signedIn, netInfo({ home: "connecting" }));
    const input = $<HTMLInputElement>("#cs-cf-token");
    input.focus();
    input.value = "half-typed";
    h.api.collabNetwork.mockResolvedValue(netInfo({ home: "ready" }));
    h.push({ ...signedIn, rendezvous: "ready" });
    await flush();
    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("half-typed");
  });

  it("Copy rule keeps the rule open; the meta line codes only the Mac's name", async () => {
    await mount(
      signedIn,
      netInfo({
        network: "tailscale",
        tailscale: { state: "running", ip: "100.64.0.1", port: 8787, hostname: "alice-mbp" },
      }),
    );
    const fold = $<HTMLDetailsElement>("#cs-ts-rule").closest("details") as HTMLDetailsElement;
    fold.open = true;
    fold.dispatchEvent(new Event("toggle"));
    $("#cs-ts-copy-rule").click();
    await flush();
    expect(($("#cs-ts-rule").closest("details") as HTMLDetailsElement).open).toBe(true);
    expect($("#cs-ts-copy-rule").textContent).toBe("Copied");
    const codes = [...root.querySelectorAll("#cs-ts-running .cs-meta bdi")].map(
      (b) => b.textContent,
    );
    expect(codes).toEqual(["alice-mbp"]);
  });

  it("typing a client id survives a push", async () => {
    const h = await mount(signedIn);
    const input = $<HTMLInputElement>("#cs-client-id");
    input.focus();
    input.value = "Ov23";
    h.push({ ...signedIn, rendezvous: "connecting" });
    await flush();
    expect(document.activeElement).toBe(input);
  });

  it("empty parts take no room (restart banner, errors)", async () => {
    await mount(signedIn);
    const hidden = [...root.children].filter((c) => (c as HTMLElement).hidden);
    expect(hidden).toHaveLength(2);
  });

  it("with a built-in app, an unconfigured status shows its error, not 'no GitHub app'", async () => {
    await mount({ state: "unconfigured", error: "Collaboration is off: db" }, netInfo());
    expect(root.textContent).toContain("Collaboration is off: db");
    expect(root.textContent).not.toContain("no GitHub app to sign in with");
    expect($<HTMLDetailsElement>("#cs-github-app").open).toBe(false);
  });
});

describe("Settings → Collaboration: availability, blocked, advanced", () => {
  it("DND switch toggles over callSetDnd and follows DND changes from elsewhere", async () => {
    const h = await mount(signedIn);
    const sw = $("#settings-collab-dnd");
    expect(sw.getAttribute("role")).toBe("switch");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    sw.click();
    expect(h.api.callSetDnd).toHaveBeenCalledWith({ on: true });
    await flush();
    expect($("#settings-collab-dnd").getAttribute("aria-checked")).toBe("true");
    document.dispatchEvent(new CustomEvent(DND_EVENT, { detail: false }));
    expect($("#settings-collab-dnd").getAttribute("aria-checked")).toBe("false");
    announceDnd(true);
    expect($("#settings-collab-dnd").getAttribute("aria-checked")).toBe("true");
  });

  it("shows my status and opens the status dialog; DND stays its shortcut", async () => {
    let push: ((u: unknown) => void) | undefined;
    initStatusStore({
      statusGet: vi.fn(async () => ({
        mine: { chosen: "busy", shown: "busy", message: { text: "In a meeting" } },
        contacts: {},
      })),
      statusSet: vi.fn(),
      onStatus: vi.fn((cb: (u: unknown) => void) => {
        push = cb;
      }),
    } as never);
    await flush();
    await mount(signedIn);
    expect(root.querySelector(".cs-status-now")?.textContent).toBe("Busy · In a meeting");
    push?.({ mine: { chosen: "ooo", shown: "ooo" }, contacts: {} });
    expect(root.querySelector(".cs-status-now")?.textContent).toBe("Out of office");
    $("#settings-collab-status").click();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.querySelector(".status-dlg-h")?.textContent).toBe("Out of office");
    expect($("#settings-collab-dnd").getAttribute("role")).toBe("switch");
    resetStatusDialog();
    resetStatusStore();
  });

  it("blocked people with Unblock; empty when none", async () => {
    const h = await mount(signedIn, netInfo(), [
      contact(),
      contact({ login: "x", state: "active" }),
    ]);
    const rows = root.querySelectorAll(".cs-person");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.querySelector("bdi")?.textContent).toBe("@Gaber");
    button("Unblock").click();
    expect(h.api.collabUnblock).toHaveBeenCalledWith({ login: "gaber" });
    h.push({ contacts: [] });
    expect(root.textContent).toContain("Nobody is blocked.");
  });

  it("Advanced: the guard switch writes over its channel", async () => {
    const h = await mount(signedIn);
    const sw = $("#cs-guard");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    sw.click();
    expect(h.api.collabSetGuard).toHaveBeenCalledWith({ on: true });
    await flush();
    expect($("#cs-guard").getAttribute("aria-checked")).toBe("true");
  });

  it("logins from other people are text, never markup", async () => {
    await mount(signedIn, netInfo(), [contact({ displayLogin: "<img src=x onerror=alert(1)>" })]);
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("Settings → Collaboration: Let people find me on GitHub", () => {
  const sw = () => $<HTMLButtonElement>("#cs-discoverable");

  it("is shown signed in only, as a labelled switch, off by default", async () => {
    await mount({ state: "signed-out" });
    expect(root.querySelector("#cs-discoverable")).toBeNull();
    root.replaceChildren();
    await mount(signedIn);
    expect(sw().getAttribute("role")).toBe("switch");
    expect(sw().getAttribute("aria-checked")).toBe("false");
    const label = document.getElementById(sw().getAttribute("aria-labelledby") ?? "");
    expect(label?.textContent).toBe("Let people find me on GitHub");
    expect(root.textContent).toContain("No projects, contacts or messages.");
    expect(root.querySelector("#cs-disc-perm")).toBeNull();
  });

  it("turning it on without the gist scope shows the permission callout; Allow shows a code", async () => {
    const h = await mount(signedIn);
    sw().click();
    await flush();
    expect(h.api.collabSetDiscoverable).toHaveBeenCalledWith({ on: true });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    expect($("#cs-disc-perm").textContent).toContain("needs permission to create gists");
    $("#cs-disc-allow").click();
    await flush();
    expect(h.api.collabDiscoveryAllow).toHaveBeenCalled();
    expect($("#cs-disc-device-code").textContent).toBe("GIST-1234");
    button("Open github.com/login/device").click();
    expect(h.api.plansOpenLink).toHaveBeenCalledWith("https://github.com/login/device");
    button("Cancel").click();
    await flush();
    expect(h.api.collabDiscoveryCancel).toHaveBeenCalled();
  });

  it("published: the gist link, View and Update now", async () => {
    const h = await mount(signedIn, netInfo(), [], false, {
      on: true,
      state: "published",
      gistUrl: "https://gist.github.com/Alice/abc123",
      updatedAt: Date.now(),
    });
    expect(sw().getAttribute("aria-checked")).toBe("true");
    const pub = $("#cs-disc-published");
    expect(pub.textContent).toContain("Published");
    expect(pub.querySelector("code bdi")?.textContent).toBe("gist.github.com/Alice/abc123");
    button("View").click();
    expect(h.api.plansOpenLink).toHaveBeenCalledWith("https://gist.github.com/Alice/abc123");
    button("Update now").click();
    await flush();
    expect(h.api.collabDiscoveryUpdate).toHaveBeenCalled();
  });

  it("View opens only our gist's page", async () => {
    const h = await mount(signedIn, netInfo(), [], false, {
      on: true,
      state: "published",
      gistUrl: "https://evil.example.com/x",
      updatedAt: Date.now(),
    });
    button("View").click();
    expect(h.api.plansOpenLink).not.toHaveBeenCalled();
  });

  it("switched off with the card still up: the remove callout, and errors show while off", async () => {
    const h = await mount(signedIn, netInfo(), [], false, {
      on: false,
      state: "needs-permission",
      error: "remove-permission",
    });
    expect(sw().getAttribute("aria-checked")).toBe("false");
    expect($("#cs-disc-perm").textContent).toContain("permission to remove your card");
    $("#cs-disc-allow").click();
    await flush();
    expect(h.api.collabDiscoveryAllow).toHaveBeenCalled();
    h.github({
      type: "discovery",
      status: { on: false, state: "error", error: "other-account", cardLogin: "OldMe" },
    });
    expect(root.textContent).toContain("still published on @OldMe's GitHub account");
    h.github({ type: "discovery", status: { on: false, state: "error", error: "github" } });
    expect(root.querySelector(".cs-disc-retry")).not.toBeNull();
  });

  it("the switch text says followers can learn this computer's IP addresses", async () => {
    await mount(signedIn);
    expect(root.textContent).toContain("can learn this computer's IP addresses");
  });

  it("follows pushes, and names an error in words", async () => {
    const h = await mount(signedIn);
    h.github({ type: "discovery", status: { on: true, state: "error", error: "no-relay" } });
    expect(root.textContent).toContain("Set up how people reach you first");
    h.github({
      type: "discovery",
      status: { on: true, state: "needs-permission", error: "wrong-account" },
    });
    expect($("#cs-disc-perm").textContent).toContain("signed in as @Alice");
  });
});

describe("Settings → Collaboration: Chat card (beta 5)", () => {
  it("toggles message previews in notifications", async () => {
    const h = makeApi(signedIn, cfConnected(), [], false);
    const chatSetPrefs = vi.fn(
      async (input: {
        previews?: boolean;
        sounds?: boolean;
        images?: boolean;
        volume?: number;
        timeFormat?: "auto" | "12h" | "24h";
      }) => ({
        ok: true,
        previews: input.previews ?? true,
        sounds: input.sounds ?? true,
        images: input.images ?? true,
        volume: input.volume ?? 80,
        timeFormat: input.timeFormat ?? ("auto" as const),
      }),
    );
    const api = {
      ...h.api,
      chatGifStatus: vi.fn(async () => ({ configured: false })),
      collabSetGiphyKey: vi.fn(async () => ({ ok: true, configured: true })),
      chatPrefs: vi.fn(async () => ({
        previews: true,
        sounds: true,
        images: true,
        volume: 80,
        timeFormat: "auto" as const,
      })),
      chatSetPrefs,
      collabTestNotification: vi.fn(async () => ({ supported: true })),
    };
    renderCollabSettings(root, api, { openView: vi.fn() });
    await flush();
    const sw = root.querySelector<HTMLButtonElement>("#cs-previews") as HTMLButtonElement;
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(root.querySelector("#cs-previews-t")?.textContent).toBe(
      "Show message previews in notifications",
    );
    sw.click();
    await flush();
    expect(chatSetPrefs).toHaveBeenCalledWith({ previews: false });
    expect(sw.getAttribute("aria-checked")).toBe("false");
    const sounds = root.querySelector<HTMLButtonElement>("#cs-sounds") as HTMLButtonElement;
    expect(root.querySelector("#cs-sounds-t")?.textContent).toBe("Notification sounds");
    sounds.click();
    await flush();
    expect(chatSetPrefs).toHaveBeenLastCalledWith({ sounds: false });
    expect(sounds.getAttribute("aria-checked")).toBe("false");
    const images = root.querySelector<HTMLButtonElement>("#cs-images") as HTMLButtonElement;
    expect(root.querySelector("#cs-images-t")?.textContent).toBe(
      "Accept images from contacts automatically",
    );
    expect(root.textContent).toContain(
      "New images from contacts: PNG, JPEG, GIF or WebP up to 8 MiB. Other files still ask.",
    );
    expect(images.getAttribute("aria-checked")).toBe("true");
    images.click();
    await flush();
    expect(chatSetPrefs).toHaveBeenLastCalledWith({ images: false });
    expect(images.getAttribute("aria-checked")).toBe("false");
    root.querySelector<HTMLButtonElement>("#cs-test-notification")?.click();
    await flush();
    expect(api.collabTestNotification).toHaveBeenCalled();
    expect(root.textContent).toContain("Sent. If it didn't appear");
  });

  it("sets the notification volume and the time format, and the window follows at once", async () => {
    const h = makeApi(signedIn, cfConnected(), [], false);
    const chatSetPrefs = vi.fn(async (input: Record<string, unknown>) => ({
      ok: true,
      previews: true,
      sounds: true,
      images: true,
      volume: (input["volume"] as number | undefined) ?? 65,
      timeFormat: (input["timeFormat"] as "auto" | "12h" | "24h" | undefined) ?? ("12h" as const),
    }));
    const api = {
      ...h.api,
      chatGifStatus: vi.fn(async () => ({ configured: false })),
      collabSetGiphyKey: vi.fn(async () => ({ ok: true, configured: true })),
      chatPrefs: vi.fn(async () => ({
        previews: true,
        sounds: true,
        images: true,
        volume: 65,
        timeFormat: "12h" as const,
      })),
      chatSetPrefs,
    };
    renderCollabSettings(root, api, { openView: vi.fn() });
    await flush();
    const volume = root.querySelector<HTMLInputElement>("#cs-volume") as HTMLInputElement;
    expect(root.querySelector("#cs-volume-t")?.textContent).toBe("Notification volume");
    expect(volume.value).toBe("65");
    expect(soundVolume()).toBe(65);
    const time = root.querySelector<HTMLSelectElement>("#cs-time-format") as HTMLSelectElement;
    expect([...time.options].map((o) => o.textContent)).toEqual([
      "Automatic (system)",
      "12-hour",
      "24-hour",
    ]);
    expect(time.value).toBe("12h");
    volume.value = "30";
    volume.dispatchEvent(new Event("input", { bubbles: true }));
    expect(soundVolume()).toBe(30);
    volume.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(chatSetPrefs).toHaveBeenLastCalledWith({ volume: 30 });
    time.value = "24h";
    time.dispatchEvent(new Event("change", { bubbles: true }));
    await flush();
    expect(chatSetPrefs).toHaveBeenLastCalledWith({ timeFormat: "24h" });
    expect(timeFormatPref()).toBe("24h");
  });
});
