// @vitest-environment jsdom
// Settings → Phone access → "Build your phone".
import type { PartsChoices, PartsFound, PartsView } from "@jarvis/wire";
import { beforeEach, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import { renderPhoneBuilder } from "./phone-builder.js";

const text = MESSAGES.builderUi("en");
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const view: PartsView = {
  accounts: [
    { id: "claude-shop", cli: "claude" },
    { id: "copilot-shop", cli: "copilot" },
  ],
  projects: [
    { name: "api", held: true },
    { name: "client", held: false },
  ],
  saved: null,
};
const skill = (name: string, sign: string) =>
  ({ by: "skill", account: "claude-shop", name, sign }) as const;
const found: PartsFound = {
  parts: [
    {
      id: "pack:php",
      kind: "ready",
      pack: "php",
      uses: [{ by: "project", project: "api", sign: "composer.json" }],
    },
    {
      id: "apt:pandoc",
      kind: "own",
      package: { from: "apt", name: "pandoc" },
      uses: [skill("notes", "pandoc"), skill("report", "pandoc")],
    },
    { id: "docker", kind: "replaced", uses: [skill("start", "docker")] },
  ],
  fresh: ["pack:php", "apt:pandoc", "docker"],
  guides: {
    "claude-shop": {
      guide: { lines: [{ id: "skill:start", skill: "start", text: "No Docker here." }] },
      changes: [],
    },
  },
};

let host: HTMLElement;
let save: ReturnType<typeof vi.fn>;
let find: ReturnType<typeof vi.fn>;
const saved = vi.fn();
const sent = () => save.mock.lastCall?.[0] as PartsChoices;
const press = async (label: string) => {
  const button = [...host.querySelectorAll("button")].find((b) => b.textContent === label);
  (button as HTMLButtonElement).click();
  await flush();
  await flush();
};
const open = async (over: Partial<PartsView> = {}) => {
  save = vi.fn(async () => ({ ok: true }));
  find = vi.fn(async () => structuredClone(found));
  window.jarvis = {
    partsView: async () => ({ ...view, ...over }),
    partsFind: find,
    partsSave: save,
  } as unknown as typeof window.jarvis;
  await renderPhoneBuilder(host, saved);
};

beforeEach(() => {
  saved.mockClear();
  host = document.createElement("div");
  document.body.replaceChildren(host);
});

it("takes every suggestion with one press, and never a Live only project", async () => {
  await open();
  await press(text.quick);
  expect(find).toHaveBeenCalledWith({
    accounts: ["claude-shop", "copilot-shop"],
    projects: ["api"],
  });
  expect(sent().ticked).toEqual(["pack:php", "apt:pandoc"]);
  expect(saved).toHaveBeenCalledWith(["claude-shop", "copilot-shop"]);
  expect(host.textContent).toContain(text.sent);
});

it("says what stops working without a part, and sends only the ticked ones", async () => {
  await open();
  await press(text.choose);
  expect(save).not.toHaveBeenCalled();
  expect(host.textContent).toContain(text.size(276, 1));
  const row = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("pandoc"));
  row?.querySelector("input")?.click();
  await flush();
  expect(host.textContent).toContain(text.stops(2));
  expect(host.textContent).toContain(text.size(276, 0));
  await press(text.send);
  expect(sent().ticked).toEqual(["pack:php"]);
});

it("keeps a line I wrote, also when a tick changes, and can go back", async () => {
  await open();
  await press(text.choose);
  const area = () => host.querySelector("textarea") as HTMLTextAreaElement;
  area().value = "Use my script.";
  area().dispatchEvent(new Event("input"));
  (host.querySelector('input[type="checkbox"]') as HTMLInputElement).click();
  await flush();
  expect(area().value).toBe("Use my script.");
  await press(text.undo);
  expect(area().value).toBe("No Docker here.");
});

it("comes back to what was saved, and shows only what is new", async () => {
  await open({
    saved: {
      accounts: ["claude-shop"],
      projects: ["api"],
      parts: found.parts,
      ticked: ["pack:php"],
      guides: {},
    },
  });
  expect(host.textContent).toContain(text.summary(1, 0));
  find.mockResolvedValueOnce({ ...structuredClone(found), fresh: [] });
  await press(text.again);
  expect(host.textContent).toContain(text.none);
});

it("offers the first page again when looking fails", async () => {
  await open();
  find.mockRejectedValueOnce(new Error("x"));
  await press(text.quick);
  expect(host.textContent).toContain(text.failed);
  expect(host.textContent).toContain(text.quick);
});

const suggestion: PartsFound["parts"][number] = {
  id: "apt:graphviz",
  kind: "own",
  package: { from: "apt", name: "graphviz" },
  uses: [{ ...skill("draw", "graphviz"), reason: "Draws diagrams" }],
};
const openAsk = async (answer: unknown) => {
  await open();
  const ask = vi.fn(async () => answer);
  Object.assign(window.jarvis, { partsAsk: ask, partsCancel: vi.fn(async () => undefined) });
  find.mockImplementation(async (input: { extra?: PartsFound["parts"] }) => ({
    ...structuredClone(found),
    parts: [...structuredClone(found.parts), ...(input.extra ?? [])],
  }));
  await press(text.choose);
  return ask;
};

it("asks an account only when pressed, and shows what it says unticked", async () => {
  const ask = await openAsk({
    parts: [suggestion],
    accounts: [{ id: "claude-shop", state: "ok" }],
  });
  expect(ask).not.toHaveBeenCalled();
  await press(text.ask("claude-shop"));
  expect(ask).toHaveBeenCalledWith({
    accounts: ["claude-shop", "copilot-shop"],
    projects: ["api"],
  });
  const row = [...host.querySelectorAll("label")].find((l) => l.textContent?.includes("graphviz"));
  expect(row?.querySelector("input")?.checked).toBe(false);
  expect(row?.textContent).toContain(text.byAi);
  expect(row?.textContent).toContain("Draws diagrams");
  await press(text.send);
  expect(sent().ticked).toEqual(["pack:php", "apt:pandoc"]);
});

it("says in one line that an account did not answer, and keeps the list", async () => {
  await openAsk({ parts: [], accounts: [{ id: "claude-shop", state: "failed" }] });
  await press(text.ask("claude-shop"));
  expect(host.textContent).toContain(text.askState.failed("claude-shop"));
  expect(host.textContent).toContain("pandoc");
});

it("can cancel while asking", async () => {
  const ask = await openAsk(undefined);
  ask.mockImplementation(() => new Promise(() => {}));
  await press(text.ask("claude-shop"));
  await press(text.cancelAsk);
  expect(window.jarvis.partsCancel).toHaveBeenCalled();
});
