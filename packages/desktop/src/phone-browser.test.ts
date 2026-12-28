import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { INVOKE_CHANNELS } from "./channels.js";
import { createDispatchTable, type DispatchDeps, type Origin } from "./dispatch.js";
import { listenForScripts } from "./phone-browser-node.js";
import {
  browserUrl,
  type CdpTransport,
  createPhoneBrowser,
  fileName,
  profileKey,
} from "./phone-browser.js";
import { auditPolicyFor, isRemoteAllowed } from "./remote-policy.js";

// The phone's browser runs on Linux: file modes and unix sockets.
const onWindows = process.platform === "win32";

type Sent = { id: number; method: string; params: Record<string, unknown>; sessionId?: string };

/** A DevTools peer: answers every call, keeps what it was told, and speaks when a test asks. */
function fakeChromium() {
  const sent: Sent[] = [];
  let message: (text: string) => void = () => {};
  let exit: () => void = () => {};
  const answers = new Map<string, (params: Sent) => unknown>();
  let targets = 0;
  const peer = {
    sent,
    killed: false,
    exited: false,
    args: [] as string[],
    answer(method: string, result: (call: Sent) => unknown) {
      answers.set(method, result);
    },
    emit(method: string, params: object, sessionId?: string) {
      message(JSON.stringify({ method, params, sessionId }));
    },
    openPage(url = "about:blank") {
      const n = ++targets;
      peer.emit("Target.attachedToTarget", {
        sessionId: `s${n}`,
        targetInfo: { targetId: `t${n}`, type: "page", url, title: "" },
      });
      return { targetId: `t${n}`, sessionId: `s${n}` };
    },
    of: (method: string) => sent.filter((c) => c.method === method),
    die() {
      if (peer.exited) return;
      peer.exited = true;
      exit();
    },
    transport: {
      send(text: string) {
        const call = JSON.parse(text) as Sent;
        sent.push(call);
        queueMicrotask(() => {
          if (call.method === "Target.createTarget") peer.openPage();
          if (call.method === "Target.closeTarget") {
            const session = `s${String(call.params["targetId"]).slice(1)}`;
            peer.emit("Target.detachedFromTarget", { sessionId: session });
          }
          const result = answers.get(call.method)?.(call) ?? {};
          message(JSON.stringify({ id: call.id, result }));
          if (call.method === "Browser.close") peer.die();
        });
      },
      onMessage: (l: (text: string) => void) => {
        message = l;
      },
      onExit: (l: () => void) => {
        exit = l;
      },
      kill() {
        peer.killed = true;
        peer.die();
      },
    } satisfies CdpTransport,
  };
  return peer;
}

type Peer = ReturnType<typeof fakeChromium>;

let dir: string;
let project: string;
let peers: Peer[];
let installed: boolean;
let clock: number;
const browsers: { kill(): void }[] = [];

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "jpb-")));
  project = join(dir, "project");
  await mkdir(project);
  peers = [];
  installed = true;
  clock = 1_000_000;
});
afterEach(async () => {
  for (const b of browsers.splice(0)) b.kill();
  vi.useRealTimers();
  await rm(dir, { recursive: true, force: true });
});

function make() {
  const browser = createPhoneBrowser({
    projects: () => ({ demo: project, other: dir }),
    root: join(dir, "state"),
    chromium: "/usr/bin/chromium",
    installed: () => installed,
    launch(args) {
      const peer = fakeChromium();
      peer.args = args;
      peer.answer("Browser.getVersion", () => ({ userAgent: "X HeadlessChrome/1" }));
      peers.push(peer);
      return peer.transport;
    },
    now: () => clock,
    frameWaitMs: 20,
  });
  browsers.push(browser);
  return browser;
}

const VIEW = { width: 400, height: 800, scale: 2 };
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function opened() {
  const browser = make();
  expect(await browser.open("demo", VIEW)).toMatchObject({ ok: true });
  await settle();
  return { browser, peer: peers[0] as Peer };
}

function ok<T>(result: T): Extract<T, { ok: true }> {
  expect(result).toMatchObject({ ok: true });
  return result as Extract<T, { ok: true }>;
}

describe("addresses", () => {
  it("takes http, https and about:blank", () => {
    expect(browserUrl("uat.example.com/x")).toBe("https://uat.example.com/x");
    expect(browserUrl("localhost:8000/a")).toBe("http://localhost:8000/a");
    expect(browserUrl("127.0.0.1:3000")).toBe("http://127.0.0.1:3000/");
    expect(browserUrl("example.com:8443")).toBe("https://example.com:8443/");
    expect(browserUrl(" about:blank ")).toBe("about:blank");
  });
  it.each([
    "file:///etc/passwd",
    "javascript:alert(1)",
    "data:text/html,x",
    "chrome://settings",
    "view-source:https://a.b",
    "about:config",
    "ftp://a.b",
    "two words",
    "",
  ])("refuses %s", (address) => {
    expect(browserUrl(address)).toBeUndefined();
  });
  it("makes a page's file name safe", () => {
    expect(fileName("../../etc/passwd")).toBe("passwd");
    expect(fileName("..\\.bashrc")).toBe("bashrc");
    expect(fileName("...")).toBe("download");
    expect(fileName("a\u202eb.txt")).toBe("ab.txt");
  });
});

describe("starting", () => {
  it.skipIf(onWindows)("speaks over a pipe only, with a private profile per project", async () => {
    const { browser, peer } = await opened();
    expect(peer.args).toContain("--remote-debugging-pipe");
    expect(peer.args.join(" ")).not.toMatch(/remote-debugging-port|ignore-certificate/);
    const profile = join(dir, "state/profiles", profileKey("demo"));
    expect(peer.args).toContain(`--user-data-dir=${profile}`);
    expect((await stat(profile)).mode & 0o777).toBe(0o700);
    expect(peer.of("Network.setUserAgentOverride")[0]?.params).toEqual({ userAgent: "X Chrome/1" });
    expect(peer.of("Emulation.setDeviceMetricsOverride")[0]?.params).toMatchObject({
      width: 400,
      deviceScaleFactor: 2,
    });
    expect(await readFile(join(project, "downloads/.gitignore"), "utf8")).toBe("*\n");
    await browser.dispose();
  });

  it("says the pack is missing and starts nothing", async () => {
    installed = false;
    expect(await make().open("demo", VIEW)).toEqual({ ok: false, reason: "no-pack" });
    expect(peers).toHaveLength(0);
  });

  it("refuses a project it does not have and a size that is none", async () => {
    const browser = make();
    expect(await browser.open("nope", VIEW)).toEqual({ ok: false, reason: "no-project" });
    expect(await browser.open("__proto__", VIEW)).toEqual({ ok: false, reason: "no-project" });
    expect(await browser.open("demo", { width: 1 })).toEqual({ ok: false, reason: "invalid" });
  });

  it("closes one project's Chromium before starting another's", async () => {
    const { browser, peer } = await opened();
    await browser.open("other", VIEW);
    expect(peer.of("Browser.close")).toHaveLength(1);
    expect(peers).toHaveLength(2);
    await browser.dispose();
    expect(peers[1]?.exited).toBe(true);
    expect(await browser.open("demo", VIEW)).toEqual({ ok: false, reason: "not-running" });
  });
});

describe("frames", () => {
  const cast = (peer: Peer, id: number, data: string) =>
    peer.emit(
      "Page.screencastFrame",
      { data, sessionId: id, metadata: { deviceWidth: 400, deviceHeight: 800 } },
      "s1",
    );

  it("holds one frame and acknowledges it when the app takes it", async () => {
    const { browser, peer } = await opened();
    const first = ok(await browser.frame("demo", 0));
    expect(peer.of("Page.startScreencast")[0]?.params).toMatchObject({ format: "jpeg" });
    cast(peer, 1, "AAAA");
    expect(peer.of("Page.screencastFrameAck")).toHaveLength(0);
    // A second one replaces the first; only the newest is ever held.
    cast(peer, 2, "BBBB");
    const next = ok(await browser.frame("demo", first.revision));
    expect(next.frame).toEqual({ data: "BBBB", width: 400, height: 800 });
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(peer.of("Page.screencastFrameAck").map((c) => c.params["sessionId"])).toEqual([1, 2]);
    // Nothing newer: the call waits, then answers without a picture.
    expect(ok(await browser.frame("demo", next.revision)).frame).toBeNull();
    await browser.dispose();
  });

  it("never sends a frame the bridge could not carry", async () => {
    const { browser, peer } = await opened();
    await browser.frame("demo", 0);
    cast(peer, 1, "A".repeat(1_000_000));
    expect(ok(await browser.frame("demo", 0)).frame).toBeNull();
    expect(peer.of("Page.startScreencast").at(-1)?.params["quality"]).toBe(40);
    await browser.dispose();
  });

  it("says the browser is not running for another project", async () => {
    const { browser } = await opened();
    expect(ok(await browser.frame("other", 0)).state.running).toBe(false);
    await browser.dispose();
  });
});

describe("input", () => {
  it("maps a tap from fractions of the picture, and inserts Arabic as text", async () => {
    const { browser, peer } = await opened();
    ok(await browser.tap("demo", 0.5, 0.25));
    expect(peer.of("Input.dispatchMouseEvent").map((c) => c.params["type"])).toEqual([
      "mouseMoved",
      "mousePressed",
      "mouseReleased",
    ]);
    expect(peer.of("Input.dispatchMouseEvent")[1]?.params).toMatchObject({ x: 200, y: 200 });
    ok(await browser.text("demo", "مرحبا"));
    expect(peer.of("Input.insertText")[0]?.params).toEqual({ text: "مرحبا" });
    ok(await browser.key("demo", "Backspace", 3));
    expect(peer.of("Input.dispatchKeyEvent")).toHaveLength(6);
    ok(await browser.key("demo", "Enter", undefined));
    expect(peer.of("Input.dispatchKeyEvent")[6]?.params).toMatchObject({ text: "\r" });
    await browser.dispose();
  });

  it("limits every argument", async () => {
    const { browser } = await opened();
    const invalid = { ok: false, reason: "invalid" };
    expect(await browser.text("demo", "x".repeat(10_001))).toEqual(invalid);
    expect(await browser.text("demo", 7)).toEqual(invalid);
    expect(await browser.key("demo", "F12", 1)).toEqual(invalid);
    expect(await browser.key("demo", "Enter", 201)).toEqual(invalid);
    expect(await browser.tap("demo", 2, 0)).toEqual(invalid);
    expect(await browser.scroll("demo", 0, 0, 0, Number.NaN)).toEqual(invalid);
    expect(await browser.navigate("demo", "file:///etc/passwd")).toEqual(invalid);
    expect(await browser.tab("demo", "select", "nope")).toEqual(invalid);
    expect(await browser.dialog("demo", "yes", undefined)).toEqual(invalid);
    expect(await browser.text("other", "x")).toEqual({ ok: false, reason: "not-running" });
    await browser.dispose();
  });

  it("puts nothing typed into an error", async () => {
    const { browser, peer } = await opened();
    const logged = [vi.spyOn(console, "log"), vi.spyOn(console, "error")];
    peer.transport.send = () => {
      throw new Error("write failed: hunter2");
    };
    const result = await browser.text("demo", "hunter2");
    expect(JSON.stringify(result)).not.toContain("hunter2");
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
    peer.die();
  });
});

describe("pages", () => {
  it("opens a popup as the tab on show, and never leaves the browser without one", async () => {
    const { browser, peer } = await opened();
    peer.openPage("https://pop.example/");
    await settle();
    const update = ok(await browser.frame("demo", 0));
    expect(update.state.tabs).toHaveLength(2);
    expect(update.state.activeTab).toBe("t2");
    ok(await browser.tab("demo", "close", "t2"));
    await settle();
    ok(await browser.tab("demo", "close", "t1"));
    await settle();
    expect(ok(await browser.frame("demo", 0)).state.tabs).toHaveLength(1);
    await browser.dispose();
  });

  it("shows a certificate refusal and never overrides it", async () => {
    const { browser, peer } = await opened();
    peer.emit(
      "Network.loadingFailed",
      { type: "Document", errorText: "net::ERR_CERT_AUTHORITY_INVALID" },
      "s1",
    );
    peer.emit(
      "Page.frameNavigated",
      { frame: { url: "chrome-error://chromewebdata/", unreachableUrl: "https://bad.example/" } },
      "s1",
    );
    const { state } = ok(await browser.frame("demo", 0));
    expect(state.notice).toMatchObject({
      kind: "certificate",
      detail: "net::ERR_CERT_AUTHORITY_INVALID",
    });
    expect(state.url).toBe("https://bad.example/");
    expect(peer.sent.some((c) => /Security\./.test(c.method))).toBe(false);
    await browser.dispose();
  });

  it("leaves a page that is not web", async () => {
    const { browser, peer } = await opened();
    peer.emit("Page.frameNavigated", { frame: { url: "file:///etc/passwd" } }, "s1");
    await settle();
    expect(peer.of("Page.navigate").at(-1)?.params).toEqual({ url: "about:blank" });
    await browser.dispose();
  });

  it("answers a dialog", async () => {
    const { browser, peer } = await opened();
    peer.emit("Page.javascriptDialogOpening", { type: "prompt", message: "name?" }, "s1");
    expect(ok(await browser.frame("demo", 0)).state.dialog).toMatchObject({ type: "prompt" });
    ok(await browser.dialog("demo", true, "me"));
    expect(peer.of("Page.handleJavaScriptDialog")[0]?.params).toEqual({
      accept: true,
      promptText: "me",
    });
    await browser.dispose();
  });

  it("still shows a dialog the page opened right after the answered one", async () => {
    const { browser, peer } = await opened();
    peer.emit("Page.javascriptDialogOpening", { type: "confirm", message: "Delete?" }, "s1");
    peer.answer("Page.handleJavaScriptDialog", () => {
      peer.emit("Page.javascriptDialogClosed", {}, "s1");
      peer.emit("Page.javascriptDialogOpening", { type: "alert", message: "Deleted" }, "s1");
      return {};
    });
    ok(await browser.dialog("demo", true, undefined));
    expect(ok(await browser.frame("demo", 0)).state.dialog).toMatchObject({ message: "Deleted" });
    await browser.dispose();
  });

  it("keeps a download under its own safe name in the project", async () => {
    const { browser, peer } = await opened();
    const folder = join(project, "downloads");
    await writeFile(join(folder, "report.pdf"), "old");
    await writeFile(join(folder, "guid1"), "new");
    peer.emit("Browser.downloadWillBegin", { guid: "guid1", suggestedFilename: "../report.pdf" });
    peer.emit("Browser.downloadProgress", { guid: "guid1", state: "completed" });
    await vi.waitFor(async () => {
      expect(ok(await browser.frame("demo", 0)).state.notice).toMatchObject({
        kind: "downloaded",
        detail: "report (2).pdf",
      });
    }, 10_000);
    expect(await readFile(join(folder, "report (2).pdf"), "utf8")).toBe("new");
    await browser.dispose();
  });

  it("saves nothing when the repository made downloads a link", async () => {
    await mkdir(join(project, ".git"), { recursive: true });
    await symlink(".git", join(project, "downloads"));
    const { browser, peer } = await opened();
    const allowed = peer.of("Browser.setDownloadBehavior").map((c) => c.params);
    expect(JSON.stringify(allowed)).not.toContain('"allow');
    await browser.dispose();
  });

  it("uploads only files that are really inside the project", async () => {
    const { browser, peer } = await opened();
    await writeFile(join(project, "in.txt"), "x");
    await writeFile(join(dir, "secret.txt"), "x");
    await symlink(join(dir, "secret.txt"), join(project, "link.txt"));
    const chooser = () =>
      peer.emit("Page.fileChooserOpened", { mode: "selectSingle", backendNodeId: 9 }, "s1");
    chooser();
    for (const path of ["../secret.txt", "link.txt", join(dir, "secret.txt")]) {
      expect((await browser.upload("demo", [path])).ok).toBe(false);
    }
    expect(peer.of("DOM.setFileInputFiles")).toHaveLength(0);
    ok(await browser.upload("demo", ["in.txt"]));
    expect(peer.of("DOM.setFileInputFiles")[0]?.params).toEqual({
      files: [join(project, "in.txt")],
      backendNodeId: 9,
    });
    const listed = ok(await browser.files("demo", ""));
    expect(listed.files.map((f) => f.name)).toContain("in.txt");
    expect((await browser.files("demo", "..")).ok).toBe(false);
    await browser.dispose();
  });
});

describe("stopping", () => {
  it("closes after ten minutes nobody looked, unless kept", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const { browser, peer } = await opened();
    ok(await browser.keep("demo", true));
    clock += 3_600_000;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(peer.exited).toBe(false);
    ok(await browser.keep("demo", false));
    clock += 601_000;
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(peer.of("Browser.close")).toHaveLength(1);
  });

  it("clears a project's sign-in, not its downloads", async () => {
    const { browser } = await opened();
    const profile = join(dir, "state/profiles", profileKey("demo"));
    await writeFile(join(profile, "Cookies"), "x");
    ok(await browser.clear("demo"));
    expect(existsSync(profile)).toBe(false);
    expect(existsSync(join(project, "downloads"))).toBe(true);
    await browser.dispose();
  });
});

describe("lending a profile to a script", () => {
  const ask = (path: string, request: object) =>
    new Promise<{ socket: ReturnType<typeof connect>; answer: Record<string, unknown> }>(
      (resolve, reject) => {
        const socket = connect(path, () => socket.write(`${JSON.stringify(request)}\n`));
        socket.setEncoding("utf8");
        socket.once("data", (d) => resolve({ socket, answer: JSON.parse(String(d)) }));
        socket.once("error", reject);
      },
    );

  it.skipIf(onWindows)(
    "closes the browser, lends the profile, and takes it back when the script is gone",
    async () => {
      const { browser, peer } = await opened();
      // A short path: a unix socket's name has a small limit.
      const folder = join(dir, "s");
      const server = await listenForScripts(browser, folder);
      expect((await stat(join(folder, "control.sock"))).mode & 0o777).toBe(0o600);
      await mkdir(join(project, "tests"));
      const { socket, answer } = await ask(join(folder, "control.sock"), {
        op: "acquire",
        cwd: join(project, "tests"),
      });
      expect(peer.of("Browser.close")).toHaveLength(1);
      expect(answer).toMatchObject({
        ok: true,
        project: "demo",
        profile: join(dir, "state/profiles", profileKey("demo")),
        options: { executablePath: "/usr/bin/chromium", headless: true },
      });
      expect((answer["options"] as { args: string[] }).args).toContain("--restore-last-session");
      expect(await browser.open("demo", VIEW)).toEqual({ ok: false, reason: "in-use" });
      expect(await browser.clear("demo")).toEqual({ ok: false, reason: "in-use" });
      const second = await ask(join(folder, "control.sock"), { op: "acquire", project: "demo" });
      expect(second.answer).toEqual({ ok: false, reason: "in-use" });
      socket.destroy();
      await settle();
      expect(await browser.open("demo", VIEW)).toMatchObject({ ok: true });
      server.close();
      await browser.dispose();
    },
  );
});

describe("what a program asks of the phone app", () => {
  it.skipIf(onWindows)("hands a link and a text on, and refuses other requests", async () => {
    const { browser } = await opened();
    const folder = join(dir, "o");
    const seen: unknown[] = [];
    const server = await listenForScripts(browser, folder, (request) => seen.push(request));
    const ask = (request: object) =>
      new Promise<string>((resolve, reject) => {
        const socket = connect(join(folder, "control.sock"), () =>
          socket.write(`${JSON.stringify(request)}\n`),
        );
        socket.setEncoding("utf8");
        socket.once("data", (d) => resolve(String(d).trim()));
        socket.once("error", reject);
      });
    expect(await ask({ op: "open", url: "https://github.com/login/device" })).toBe('{"ok":true}');
    expect(await ask({ op: "copy", text: "AB12" })).toBe('{"ok":true}');
    expect(await ask({ op: "open", url: "http://x" })).toBe('{"ok":false}');
    expect(seen).toEqual([
      { kind: "link", value: "https://github.com/login/device" },
      { kind: "text", value: "AB12" },
    ]);
    server.close();
    await browser.dispose();
  });
});

describe("the phoneBrowser:* channels", () => {
  const channels = Object.values(INVOKE_CHANNELS).filter((c) => c.startsWith("phoneBrowser:"));
  type Table = Record<string, (args: unknown[], origin: Origin) => unknown>;
  const phone: Origin = { kind: "remote", deviceId: "d", deviceName: "Jarvis app" };
  const refused = { ok: false, reason: "not-available" };

  it("answers only the paired app, and only where the browser exists", async () => {
    const open = vi.fn(async () => ({ ok: true }));
    const service = { open } as unknown as DispatchDeps["phoneBrowser"];
    const table = createDispatchTable({
      phoneBrowser: service,
      tracker: {},
    } as DispatchDeps) as Table;
    const laptop = createDispatchTable({ tracker: {} } as DispatchDeps) as Table;
    expect(channels).toHaveLength(15);
    for (const channel of channels) {
      expect(await laptop[channel]?.(["demo"], phone)).toEqual(refused);
      expect(await table[channel]?.(["demo"], { kind: "desktop" } as Origin)).toEqual(refused);
    }
    expect(open).not.toHaveBeenCalled();
    await table["phoneBrowser:open"]?.(["demo", VIEW], phone);
    expect(open).toHaveBeenCalledWith("demo", VIEW);
  });

  it("audits the kind of action, and never each keystroke", () => {
    for (const channel of channels) expect(isRemoteAllowed(channel)).toBe(true);
    for (const name of ["text", "key", "tap", "scroll"]) {
      expect(auditPolicyFor(`phoneBrowser:${name}`, () => false)).toBe("first-per-key");
    }
    expect(auditPolicyFor("phoneBrowser:frame", () => false)).toBe("never");
    expect(auditPolicyFor("phoneBrowser:clear", () => false)).toBe("always");
  });
});
