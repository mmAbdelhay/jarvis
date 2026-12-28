// @vitest-environment jsdom
// Settings → Phone access → "Set up a phone".
import type { PartsFound, PartsView, PhonePartState, PhoneSetupView } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { forgetTalk, renderPhoneAssistant, stepOf } from "./phone-assistant.js";

const text = MESSAGES.assistantUi("en");
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
const part = (name: "base" | "php" | "browser", packedBytes: number) => ({
  name,
  version: "1",
  downloadBytes: packedBytes * 2,
  packedBytes,
  unpackedBytes: packedBytes * 3,
  built: false,
});
const empty: PhoneSetupView = {
  catalog: [part("base", 500e6), part("php", 200e6), part("browser", 300e6)],
  phones: [],
  build: { running: false, parts: [] },
};
const accounts: PartsView = {
  accounts: [
    { id: "claude-shop", cli: "claude" },
    { id: "copilot-shop", cli: "copilot" },
  ],
  projects: [{ name: "api", held: true }],
  saved: null,
};
const found: PartsFound = {
  parts: [
    {
      id: "pack:php",
      kind: "ready",
      pack: "php",
      uses: [{ by: "project", project: "api", sign: "composer.json" }],
    },
  ],
  fresh: ["pack:php"],
  guides: {},
};

let host: HTMLElement;
let view: PhoneSetupView;
const jarvis = {
  partsView: vi.fn(async () => accounts),
  partsFind: vi.fn(async () => found),
  partsSave: vi.fn(async () => ({ ok: true })),
  partsTalk: vi.fn(),
  phoneSetupView: vi.fn(async () => structuredClone(view)),
  phoneSetupBuild: vi.fn(async (_packs: string[]) => {}),
  phoneSetupSend: vi.fn(async (_phone: string) => {}),
  phoneSetupCancel: vi.fn(async () => {}),
};
const saved = vi.fn();
const buttons = () => [...host.querySelectorAll("button")];
const press = async (label: string) => {
  const node = buttons().find((b) => b.textContent === label || b.ariaLabel === label);
  if (node === undefined) throw new Error(`no button "${label}" in: ${host.textContent}`);
  node.click();
  await flush();
};
const open = async (over: Partial<PhoneSetupView> = {}) => {
  view = { ...empty, ...over };
  await renderPhoneAssistant(host, structuredClone(view), saved);
};
const built = (...states: [("base" | "php")?, PhonePartState?][]) => ({
  running: false,
  parts: states.map(([name = "base", state = { state: "ready", bytes: 1 }]) => ({ name, state })),
});

beforeEach(() => {
  vi.clearAllMocks();
  forgetTalk();
  host = document.createElement("div");
  document.body.replaceChildren(host);
  (window as unknown as { jarvis: unknown }).jarvis = jarvis;
  jarvis.partsTalk.mockResolvedValue({ say: "Do you edit?", chips: ["Yes"], add: [], remove: [] });
});
afterEach(() => document.body.replaceChildren());

describe("the talk", () => {
  it("asks nothing before the person begins", async () => {
    await open();
    expect(jarvis.partsFind).not.toHaveBeenCalled();
    expect(jarvis.partsTalk).not.toHaveBeenCalled();
  });

  it("shows what was found, changes the list by what is said and by hand", async () => {
    await open();
    await press(text.begin);
    expect(host.textContent).toContain(text.read(2, 1));
    expect(host.textContent).toContain("Do you edit?");
    expect(host.textContent).toContain(text.total(700, 1400));

    const reason = "You test pages";
    jarvis.partsTalk.mockResolvedValue({
      say: "Added.",
      chips: [],
      add: [
        {
          id: "pack:browser",
          kind: "ready",
          pack: "browser",
          uses: [{ by: "account", account: "claude-shop", sign: "browser", reason }],
        },
      ],
      remove: [],
    });
    await press("Yes");
    const said = jarvis.partsTalk.mock.lastCall?.[0];
    expect(said.account).toBe("claude-shop");
    expect(said.talk.at(-1)).toEqual({ me: true, text: "Yes" });
    expect(host.textContent).toContain(reason);
    expect(host.textContent).toContain(text.total(1000, 2000));

    await press(text.removeName(MESSAGES.builderUi("en").packs.php));
    await press(text.build);
    expect(jarvis.partsSave).toHaveBeenCalledWith(
      expect.objectContaining({ ticked: ["pack:browser"] }),
    );
    expect(jarvis.phoneSetupBuild).toHaveBeenCalledWith(["browser"]);
    expect(saved).toHaveBeenCalledWith(["claude-shop", "copilot-shop"]);
  });

  it("goes on by hand when the account does not answer, and asks again on a press", async () => {
    jarvis.partsTalk.mockResolvedValue({ failed: "no-answer" });
    await open();
    await press(text.begin);
    expect(host.textContent).toContain(text.noAnswer);
    expect(buttons().some((b) => b.textContent === text.build && !b.disabled)).toBe(true);
    await press(text.again);
    expect(jarvis.partsTalk).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(jarvis.partsTalk.mock.lastCall)).not.toContain(text.noAnswer);
  });

  it("drops a line that looks like a password", async () => {
    await open();
    await press(text.begin);
    jarvis.partsTalk.mockResolvedValue({ failed: "secret" });
    const input = host.querySelector<HTMLInputElement>(".phone-assistant-say input");
    if (input === null) throw new Error("no field");
    input.value = "my-password";
    input.form?.requestSubmit();
    await flush();
    expect(host.textContent).toContain(text.secretSaid);
    expect(host.textContent).not.toContain("my-password");
  });
});

describe("the build and the phone", () => {
  it("offers another try or going on without a part that failed", async () => {
    const failed: PhonePartState = { state: "failed", file: "mysql.tar.xz", offline: false };
    await open({ build: built(["base"], ["php", failed]) });
    expect(host.textContent).toContain(text.gone("mysql.tar.xz"));
    await press(text.again);
    expect(jarvis.phoneSetupBuild).toHaveBeenLastCalledWith(["php"]);
    await press(text.leave);
    expect(jarvis.phoneSetupBuild).toHaveBeenLastCalledWith([]);
  });

  it("does not offer to leave the base out", async () => {
    await open({ build: built(["base", { state: "failed", offline: true }]) });
    expect(host.textContent).toContain(text.offline);
    expect(buttons().map((b) => b.textContent)).not.toContain(text.leave);
  });

  it("sends to the phone that is plugged in", async () => {
    await open({
      build: built(["base"]),
      phones: [{ id: "s1", maker: "Maker", model: "Phone 1" }],
    });
    await press(text.send);
    expect(jarvis.phoneSetupSend).toHaveBeenCalledWith("s1");
  });

  it("gives a phone that only says Android a readable name", async () => {
    await open({
      build: built(["base"]),
      phones: [{ id: "s1", maker: "MAKER", model: "MAKER_Android" }],
    });
    expect(host.textContent).toContain("Maker phone");
    expect(host.textContent).not.toContain("MAKER_Android");
  });

  it("says why it stopped and lets the person try again", async () => {
    await open({
      build: built(["base"]),
      phones: [{ id: "s1", maker: "Maker", model: "Phone 1" }],
      send: { step: "stopped", why: "space" },
    });
    expect(host.textContent).toContain(text.problems.space);
    expect(buttons().map((b) => b.textContent)).toContain(text.send);
  });

  it("goes back to the cable for another phone", async () => {
    await open({ build: built(["base"]), send: { step: "ready" } });
    expect(host.textContent).toContain(text.readyTitle);
    await press(text.another);
    expect(host.textContent).toContain(text.plugTitle);
  });

  it("knows the step from the core alone, as Settings may have been closed", () => {
    const step = (over: Partial<PhoneSetupView>, talking = false) =>
      stepOf({ ...empty, ...over }, talking);
    expect(step({})).toBe(0);
    expect(step({ build: { running: true, parts: [] } })).toBe(1);
    expect(step({ build: built(["base"]) })).toBe(2);
    expect(step({ build: built(["base"]) }, true)).toBe(0);
    expect(step({ build: built(["base"]), send: { step: "unplugged" } })).toBe(3);
    expect(step({ build: built(["base"]), send: { step: "ready" } })).toBe(4);
  });
});
