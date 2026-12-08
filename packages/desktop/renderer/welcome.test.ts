// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PrerequisiteStatus } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WELCOME_DONE_KEY } from "./welcome-model.js";

// The wizard's own markup, taken from index.html so this tests the page that
// ships rather than a copy of it.
const html = readFileSync(join(process.cwd(), "packages/desktop/renderer/index.html"), "utf8");
const overlay = (() => {
  const start = html.indexOf('<div id="welcome-overlay"');
  const end = html.indexOf('<script type="module"', start);
  return html.slice(start, end);
})();

const SETUP = `
  <div id="setup-overlay" hidden>
    <h2 id="setup-title"></h2><button id="setup-skip"></button><p id="setup-intro"></p>
    <p id="setup-notice" hidden></p><div id="setup-list"></div><pre id="setup-output" hidden></pre>
    <button id="setup-install"></button>
  </div>`;

const status = (
  id: PrerequisiteStatus["id"],
  installed: boolean,
  installable = !installed,
): PrerequisiteStatus => ({ id, installed, installable });

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const click = (id: string) => (document.getElementById(id) as HTMLElement).click();
const visible = (id: string) => document.getElementById(id)?.hidden === false;
const nextLabel = () => document.getElementById("wz-next-text")?.textContent?.trim();
const onStep = () =>
  document.querySelector<HTMLElement>("#wz-stage .wz-step.on")?.dataset["step"] as string;

function bridge(statuses: PrerequisiteStatus[]) {
  const config = {
    registry: { agents: { claude: { command: "claude" } } },
    projects: { existing: "/h/projects/existing" } as Record<string, string>,
    remote: { enabled: false },
  };
  const api = {
    platform: "darwin" as NodeJS.Platform,
    checkPrerequisites: vi.fn(async () => statuses),
    installPrerequisite: vi.fn(async (_id: string) => ({ ok: true })),
    onInstallOutput: vi.fn(),
    scanProjects: vi.fn(async () => ({
      roots: ["~/projects"],
      projects: [
        { name: "alpha", path: "/h/projects/alpha", branch: "main", modifiedMs: 300 },
        { name: "beta", path: "/h/projects/beta", branch: "dev", modifiedMs: 200 },
        { name: "gamma", path: "/h/projects/gamma", branch: "x", modifiedMs: 100 },
        { name: "existing", path: "/h/projects/existing", branch: "m", modifiedMs: 900 },
      ],
    })),
    pickFiles: vi.fn(async () => [] as string[]),
    pathForFile: vi.fn(() => ""),
    getSettings: vi.fn(async () => structuredClone(config)),
    saveSettings: vi.fn(async (next: typeof config) => {
      config.projects = { ...next.projects };
      return { ok: true };
    }),
    listVoices: vi.fn(async () => []),
    previewVoice: vi.fn(async () => undefined),
    chatArmClip: vi.fn(async () => false),
    collabStatus: vi.fn(async () => ({ state: "signed-out" })),
    collabSignIn: vi.fn(async () => ({
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
    })),
    collabCancelSignIn: vi.fn(async () => undefined),
    onCollab: vi.fn(),
    plansOpenLink: vi.fn(async () => undefined),
    openRemotePairing: vi.fn(async () => ({ ok: true })),
    cancelRemotePairing: vi.fn(async () => undefined),
    remoteStatus: vi.fn(async () => ({ enabled: false, pairing: { kind: "closed" } })),
    ownerStatus: vi.fn(async () => ({ hasPassword: true, passkeys: [] })),
    setOwnerPassword: vi.fn(async () => ({ ok: true })),
  };
  return { api, config };
}

async function load() {
  vi.resetModules();
  const welcome = await import("./welcome.js");
  return welcome;
}

describe("the welcome wizard", () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = `${SETUP}${overlay}`;
    // jsdom has no canvas; the field must cope, as it does in every other test document.
    HTMLCanvasElement.prototype.getContext = (() => null) as never;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does nothing on a document without its markup", async () => {
    document.body.innerHTML = "<div></div>";
    const { api } = bridge([]);
    const welcome = await load();
    expect(() => welcome.initWelcome(api as never)).not.toThrow();
    expect(await welcome.openWelcomeOrSetup(api as never, true)).toBe("none");
  });

  it("opens on a first run, in place of the setup screen", async () => {
    const { api } = bridge([status("agent", false)]);
    const welcome = await load();
    (window as unknown as { jarvis: unknown }).jarvis = api;
    welcome.initWelcome(api as never);
    expect(await welcome.openWelcomeOrSetup(api as never, true)).toBe("welcome");
    expect(visible("welcome-overlay")).toBe(true);
    expect(document.getElementById("setup-overlay")?.hidden).toBe(true);
    expect(onStep()).toBe("welcome");
    expect(nextLabel()).toBe("Get started");
    welcome.closeWelcome();
  });

  it("never reopens by itself once completed, but a missing required tool still opens setup", async () => {
    localStorage.setItem(WELCOME_DONE_KEY, "1");
    const { api } = bridge([status("agent", false)]);
    const welcome = await load();
    welcome.initWelcome(api as never);
    expect(await welcome.openWelcomeOrSetup(api as never, true)).toBe("setup");
    expect(visible("welcome-overlay")).toBe(false);
    expect(visible("setup-overlay")).toBe(true);
  });

  it("opens nothing on a later launch with nothing missing", async () => {
    const { api } = bridge([status("agent", true)]);
    const welcome = await load();
    welcome.initWelcome(api as never);
    expect(await welcome.openWelcomeOrSetup(api as never, false)).toBe("none");
    expect(visible("welcome-overlay")).toBe(false);
  });

  it("walks the steps with the right buttons and labels", async () => {
    const { api } = bridge([
      status("agent", true),
      status("whisper", false),
      status("code-server", false),
      status("dbgate", false),
    ]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    await settle();
    const seen: [string, string | undefined, boolean][] = [];
    const skipHidden = () =>
      document.getElementById("wz-skip")?.classList.contains("wz-invisible") === true;
    seen.push([onStep(), nextLabel(), skipHidden()]);
    for (let i = 0; i < 7; i += 1) {
      click("wz-next");
      await settle();
      await settle();
      seen.push([onStep(), nextLabel(), skipHidden()]);
    }
    expect(seen.map(([step]) => step)).toEqual([
      "welcome",
      "agents",
      "voice",
      "projects",
      "tools",
      "people",
      "phone",
      "done",
    ]);
    const labels = Object.fromEntries(seen.map(([step, label]) => [step, label]));
    expect(labels).toMatchObject({
      welcome: "Get started",
      agents: "Continue",
      voice: "Continue",
      projects: "Add 2 projects",
      tools: "Install 2 tools",
      people: "Continue",
      phone: "Continue",
      done: "Open Jarvis",
    });
    const skippable = seen.filter(([, , hidden]) => !hidden).map(([step]) => step);
    expect(skippable).toEqual(["people", "phone"]);
    welcome.closeWelcome();
  });

  it("adds the preselected projects through the settings write, and queues the chosen tools", async () => {
    const { api, config } = bridge([
      status("agent", true),
      status("code-server", false),
      status("dbgate", false),
    ]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    for (let i = 0; i < 3; i += 1) {
      click("wz-next");
      await settle();
    }
    expect(onStep()).toBe("projects");
    await settle();
    await settle();
    const rows = [...document.querySelectorAll("#wz-projects .wz-row")];
    // existing is already added: locked and not counted; the two newest others are ticked.
    expect(rows.map((row) => row.querySelector("b")?.textContent)).toEqual([
      "alpha",
      "beta",
      "gamma",
      "existing",
    ]);
    expect(rows[3]?.textContent).toContain("Added");
    expect(rows[0]?.querySelector(".wz-check--on")).not.toBeNull();
    expect(rows[1]?.querySelector(".wz-check--on")).not.toBeNull();
    expect(rows[2]?.querySelector(".wz-check--on")).toBeNull();
    expect(document.getElementById("wz-projects")?.textContent).toContain("Found in ~/projects");

    click("wz-next");
    await settle();
    await settle();
    expect(api.saveSettings).toHaveBeenCalledTimes(1);
    expect(config.projects).toEqual({
      existing: "/h/projects/existing",
      alpha: "/h/projects/alpha",
      beta: "/h/projects/beta",
    });
    expect(onStep()).toBe("tools");

    click("wz-next");
    await settle();
    await settle();
    expect(api.installPrerequisite.mock.calls.map(([id]) => id)).toContain("code-server");
    welcome.closeWelcome();
  });

  it("stays on Projects and says so when the write fails", async () => {
    const { api } = bridge([status("agent", true)]);
    api.saveSettings = vi.fn(async () => ({ ok: false, detail: "disk full" })) as never;
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    for (let i = 0; i < 4; i += 1) {
      click("wz-next");
      await settle();
      await settle();
    }
    expect(onStep()).toBe("projects");
    expect(document.getElementById("wz-projects")?.textContent).toContain("disk full");
    welcome.closeWelcome();
  });

  it("closing it counts as having seen it, hides it, and stops the particle loop", async () => {
    const cancel = vi.fn();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 7),
    );
    vi.stubGlobal("cancelAnimationFrame", cancel);
    const { api } = bridge([status("agent", true)]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    click("wz-close");
    expect(visible("welcome-overlay")).toBe(false);
    expect(localStorage.getItem(WELCOME_DONE_KEY)).toBe("1");
    expect(cancel).toHaveBeenCalledWith(7);
    vi.unstubAllGlobals();
  });

  it("Escape goes back and stops at the first step; Enter advances; typing is left alone", async () => {
    const { api } = bridge([status("agent", true)]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    const press = (key: string, target: EventTarget = document.body) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
    press("Enter");
    await settle();
    expect(onStep()).toBe("agents");
    press("ArrowLeft");
    expect(onStep()).toBe("welcome");
    press("Enter");
    await settle();
    press("Escape");
    expect(onStep()).toBe("welcome");
    // Nowhere to go back to: a stray Escape does not dismiss the wizard for good.
    press("Escape");
    expect(visible("welcome-overlay")).toBe(true);
    expect(localStorage.getItem(WELCOME_DONE_KEY)).toBeNull();
    const input = document.createElement("input");
    document.body.append(input);
    press("Enter", input);
    await settle();
    expect(onStep()).toBe("welcome");
    click("wz-close");
    expect(visible("welcome-overlay")).toBe(false);
  });

  it("opens again when Settings asks, even after completion", async () => {
    localStorage.setItem(WELCOME_DONE_KEY, "1");
    const { api } = bridge([status("agent", true)]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const welcome = await load();
    welcome.initWelcome(api as never);
    window.dispatchEvent(new Event("jarvis:show-welcome"));
    await settle();
    expect(visible("welcome-overlay")).toBe(true);
    welcome.closeWelcome();
  });

  it("puts focus on the primary button so Enter works after Settings opened it", async () => {
    const { api } = bridge([status("agent", true)]);
    (window as unknown as { jarvis: unknown }).jarvis = api;
    const settingsButton = document.createElement("button");
    document.body.append(settingsButton);
    settingsButton.focus();
    const welcome = await load();
    welcome.initWelcome(api as never);
    await welcome.openWelcome(api as never);
    expect(document.activeElement?.id).toBe("wz-next");
    welcome.closeWelcome();
  });

  describe("the Phone step", () => {
    async function toPhone(api: ReturnType<typeof bridge>["api"]) {
      (window as unknown as { jarvis: unknown }).jarvis = api;
      const welcome = await load();
      welcome.initWelcome(api as never);
      await welcome.openWelcome(api as never);
      for (let i = 0; i < 6; i += 1) {
        click("wz-next");
        await settle();
      }
      await settle();
      await settle();
      expect(onStep()).toBe("phone");
      return welcome;
    }
    const phone = () => document.getElementById("wz-phone") as HTMLElement;
    // Saves that switched the bridge on (the Projects step also saves, on the way here).
    const turnedOn = (api: ReturnType<typeof bridge>["api"]): number =>
      api.saveSettings.mock.calls.filter(([config]) => config.remote.enabled).length;

    it("will not offer to turn phone access on when the owner account cannot be read", async () => {
      const { api } = bridge([status("agent", true)]);
      api.ownerStatus = vi.fn(async () => {
        throw new Error("down");
      }) as never;
      const welcome = await toPhone(api);
      expect((phone().querySelector(".wz-gh") as HTMLButtonElement).disabled).toBe(true);
      expect(turnedOn(api)).toBe(0);
      welcome.closeWelcome();
    });

    it("asks for a matching password of 12 or more characters before turning it on", async () => {
      const { api } = bridge([status("agent", true)]);
      api.ownerStatus = vi.fn(async () => ({ hasPassword: false, passkeys: [] })) as never;
      const welcome = await toPhone(api);
      const [first, second] = [...phone().querySelectorAll<HTMLInputElement>("input")];
      const turnOn = phone().querySelector(".wz-gh") as HTMLButtonElement;

      (first as HTMLInputElement).value = "short";
      turnOn.click();
      await settle();
      expect(phone().textContent).toContain("at least 12");

      const [a, b] = [...phone().querySelectorAll<HTMLInputElement>("input")];
      (a as HTMLInputElement).value = "a-long-enough-password";
      (b as HTMLInputElement).value = "something-else-entirely";
      (phone().querySelector(".wz-gh") as HTMLButtonElement).click();
      await settle();
      expect(phone().textContent).toContain("do not match");
      expect(api.setOwnerPassword).not.toHaveBeenCalled();
      expect(second).toBeDefined();

      const [c, d] = [...phone().querySelectorAll<HTMLInputElement>("input")];
      (c as HTMLInputElement).value = "a-long-enough-password";
      (d as HTMLInputElement).value = "a-long-enough-password";
      (phone().querySelector(".wz-gh") as HTMLButtonElement).click();
      await settle();
      await settle();
      expect(api.setOwnerPassword).toHaveBeenCalledWith(undefined, "a-long-enough-password");
      expect(turnedOn(api)).toBe(1);
      expect(api.openRemotePairing).toHaveBeenCalled();
      welcome.closeWelcome();
    });
  });
});
