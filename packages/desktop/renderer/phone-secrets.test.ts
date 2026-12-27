// @vitest-environment jsdom
// Settings → Phone access → Secrets on phone.
import type { SecretsDesktopView } from "@jarvis/wire";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { everything, renderPhoneSecrets } from "./phone-secrets.js";

const ui = MESSAGES.secretsUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const view: SecretsDesktopView = {
  projects: [
    {
      project: "shop",
      allowed: true,
      on: true,
      files: [
        { path: ".env", ticked: false, production: false },
        { path: ".env.production", ticked: false, production: true },
      ],
    },
  ],
  setup: {
    on: false,
    agents: [],
    shell: [],
    folders: {},
    git: false,
    available: { agents: [], shell: [], folders: [], git: false },
    skipped: [],
    hooks: [],
  },
  signins: { github: [], npm: false, composer: false, env: [] },
  accounts: [{ login: "renew", sendable: false }],
  phones: [
    {
      deviceId: "d1",
      name: "Galaxy",
      removed: false,
      waiting: [{ id: "npm", kind: "npm", target: "npm" }],
      kept: [],
    },
  ],
};

const secretsSetProject = vi.fn(async () => view);
let host: HTMLElement;

beforeEach(async () => {
  vi.clearAllMocks();
  host = document.createElement("div");
  document.body.replaceChildren(host);
  (window as unknown as { jarvis: object }).jarvis = {
    partsView: async () => ({ accounts: [], projects: [], saved: null }),
    phoneSetupView: vi.fn(async () => ({
      catalog: [],
      phones: [],
      build: { running: false, parts: [] },
    })),
    secretsView: async () => view,
    secretsSetProject,
  };
  await renderPhoneSecrets(host);
});

const box = (name: string) =>
  [...host.querySelectorAll("label")]
    .find((label) => label.querySelector("bdi")?.textContent === name)
    ?.querySelector("input") as HTMLInputElement;

describe("secrets on phone", () => {
  it("shows what is waiting to be deleted and who signs in on the phone", () => {
    expect(host.textContent).toContain(ui.waiting("Galaxy"));
    expect(host.textContent).toContain(ui.signInOnPhone);
  });

  it("ticks a file", async () => {
    box(".env").click();
    expect(secretsSetProject).toHaveBeenCalledWith("shop", { files: [".env"] });
    await flush();
  });

  it("asks a second time for a production file", () => {
    box(".env.production").click();
    expect(secretsSetProject).not.toHaveBeenCalled();
    expect(box(".env.production").checked).toBe(false);
    [...host.querySelectorAll("button")]
      .find((b) => b.textContent === ui.confirmProduction(".env.production"))
      ?.click();
    expect(secretsSetProject).toHaveBeenCalledWith("shop", {
      files: [".env.production"],
      confirmed: [".env.production"],
    });
  });
});

describe("send everything", () => {
  const setup: SecretsDesktopView["setup"] = {
    on: true,
    agents: ["acme"],
    shell: ["mine"],
    folders: { globex: ["skills"] },
    git: false,
    available: {
      agents: [
        { id: "acme", cli: "claude", command: "claude-acme", folder: "~/.claude-acme" },
        { id: "globex", cli: "claude", command: "claude-globex", folder: "~/.claude-globex" },
      ],
      shell: [
        { name: "gs", kind: "alias" },
        { name: "key", kind: "export", problem: "secret" },
      ],
      folders: [
        { id: "acme", cli: "claude", folder: "~/.claude-acme", parts: ["skills", "memories"] },
        { id: "globex", cli: "claude", folder: "~/.claude-globex", parts: ["skills", "tools"] },
      ],
      git: true,
    },
    skipped: [],
    hooks: [],
  };

  it("ticks all of the ticked accounts only, and nothing that cannot go", () => {
    expect(everything(setup)).toEqual({
      on: true,
      agents: ["acme"],
      shell: ["mine", "gs"],
      folders: { globex: ["skills"], acme: ["skills", "memories"] },
      git: true,
    });
  });

  it("is one button, gone once everything is ticked", async () => {
    const text = MESSAGES.setupUi("en");
    const secretsSetTerminal = vi.fn(async (patch: object) => ({
      ...view,
      setup: { ...setup, ...patch },
    }));
    Object.assign(window.jarvis, {
      partsView: async () => ({ accounts: [], projects: [], saved: null }),
      phoneSetupView: vi.fn(async () => ({
        catalog: [],
        phones: [],
        build: { running: false, parts: [] },
      })),
      secretsView: async () => ({ ...view, setup }),
      secretsSetTerminal,
    });
    await renderPhoneSecrets(host);
    const button = () =>
      [...host.querySelectorAll("button")].find((b) => b.textContent === text.everything);
    button()?.click();
    expect(secretsSetTerminal).toHaveBeenCalledWith(everything(setup));
    await flush();
    expect(button()).toBeUndefined();
    expect(host.textContent).toContain(text.everythingOn);
  });
});
