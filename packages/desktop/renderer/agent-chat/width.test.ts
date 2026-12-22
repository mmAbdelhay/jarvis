// @vitest-environment jsdom
//
// The chat column's width: the header button that steps it, where it shows,
// and how one choice reaches every open chat.
import { beforeEach, describe, expect, it } from "vitest";
import type { AgentChatOptions } from "../agent-chat.js";
import { agentView, memoryStorage, open, type Setup, setup, settle, tab } from "./fixture.js";

const KEY = "jarvis.agentChatWidth";
const button = (s: Setup): HTMLButtonElement => s.q<HTMLButtonElement>(".ac-width-toggle");
const width = (s: Setup): string | undefined => s.q<HTMLElement>(".agent-chat").dataset["width"];

async function openAt(px: number, overrides: Partial<AgentChatOptions> = {}): Promise<Setup> {
  const s = await open(agentView(), overrides);
  Object.defineProperty(s.host, "clientWidth", { configurable: true, get: () => px });
  s.chat.refresh();
  await settle();
  return s;
}

beforeEach(() => {
  document.body.replaceChildren();
});

describe("the chat width button", () => {
  it("steps Normal, Wide, Full and back, naming the current width", async () => {
    const s = await openAt(1600);
    expect(width(s)).toBe("normal");
    expect(button(s).title).toBe("Chat width: Normal");
    button(s).click();
    expect(width(s)).toBe("wide");
    expect(button(s).title).toBe("Chat width: Wide");
    expect(button(s).getAttribute("aria-label")).toBe("Chat width: Wide");
    button(s).click();
    expect(width(s)).toBe("full");
    expect(button(s).title).toBe("Chat width: Full");
    button(s).click();
    expect(width(s)).toBe("normal");
  });

  it("sits just before the side panel's button", async () => {
    const s = await openAt(1600);
    expect(button(s).nextElementSibling?.classList.contains("ac-panel-toggle")).toBe(true);
  });

  it("shows in Chat only", async () => {
    const s = setup({}, agentView());
    s.chat.focused();
    await settle();
    expect(button(s).hidden).toBe(true);
    tab(s.host, "chat").click();
    expect(button(s).hidden).toBe(false);
    tab(s.host, "term").click();
    expect(button(s).hidden).toBe(true);
  });

  it("is hidden in a pane no wider than the normal column, where it would do nothing", async () => {
    expect(button(await openAt(820)).hidden).toBe(true);
    expect(button(await openAt(821)).hidden).toBe(false);
  });
});

describe("remembering the chat width", () => {
  it("saves the choice, and a new chat starts with it", async () => {
    const storage = memoryStorage();
    const first = await openAt(1600, { storage });
    button(first).click();
    expect(storage.store.get(KEY)).toBe("wide");
    expect(width(await openAt(1600, { storage }))).toBe("wide");
  });

  it("falls back to Normal on a stored value it does not know", async () => {
    const s = await openAt(1600, { storage: memoryStorage({ [KEY]: "huge" }) });
    expect(width(s)).toBe("normal");
  });

  it("still changes the width when nothing can be stored", async () => {
    const refuse = (): never => {
      throw new Error("no storage");
    };
    const storage = { ...memoryStorage(), getItem: refuse, setItem: refuse };
    const s = await openAt(1600, { storage });
    button(s).click();
    expect(width(s)).toBe("wide");
  });

  it("applies to every open chat at once", async () => {
    const a = await openAt(1600);
    const b = await openAt(1600);
    button(a).click();
    expect(width(b)).toBe("wide");
    expect(button(b).title).toBe("Chat width: Wide");
  });

  it("follows a choice made in another window, until the chat is gone", async () => {
    const s = await openAt(1600);
    const panel = s.q<HTMLElement>(".agent-chat");
    window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: "full" }));
    expect(panel.dataset["width"]).toBe("full");
    window.dispatchEvent(new StorageEvent("storage", { key: "other", newValue: "wide" }));
    expect(panel.dataset["width"]).toBe("full");
    s.chat.dispose();
    window.dispatchEvent(new StorageEvent("storage", { key: KEY, newValue: "wide" }));
    expect(panel.dataset["width"]).toBe("full");
  });
});
