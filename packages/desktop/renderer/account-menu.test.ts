// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const holds = vi.hoisted(() => ({ calls: [] as [string, boolean][] }));
vi.mock("./views.js", () => ({
  setHostedOverlay: (name: string, open: boolean) => holds.calls.push([name, open]),
}));

import {
  ACCOUNT_MENU_HOLD,
  githubProfileUrl,
  mountAccountMenu,
  shortFingerprint,
} from "./account-menu.js";
import { announceDnd } from "./dnd.js";
import { MESSAGES } from "../src/messages.js";

const html = readFileSync("packages/desktop/renderer/index.html", "utf8");
const topbar = html.match(/<div class="topbar">[\s\S]*?\n {2}<\/div>/)?.[0] ?? "";
const menuMarkup = html.match(/<div id="account-menu"[\s\S]*?\n {2}<\/div>/)?.[0] ?? "";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

const SIGNED_IN = {
  state: "signed-in" as const,
  login: "alice",
  name: "Alice Test",
  avatarUrl: "https://avatars.githubusercontent.com/u/1",
  fp: "SHA256:Xk3fAbCdEfGhIjKlMnOpQrStUvWxYz0123pL9Q",
  keyPublished: true,
  rendezvous: "ready" as const,
};

function build(status: unknown = SIGNED_IN) {
  const handlers: { collab?: (u: unknown) => void; call?: (e: unknown) => void } = {};
  const api = {
    collabStatus: vi.fn(async () => status),
    collabSignIn: vi.fn(async () => ({
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
    })),
    collabSignOut: vi.fn(async () => undefined),
    callStatus: vi.fn(async () => ({ dnd: false, calls: [], history: [] })),
    callSetDnd: vi.fn(async ({ on }: { on: boolean }) => ({ dnd: on, calls: [], history: [] })),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      handlers.collab = cb;
    }),
    onCall: vi.fn((cb: (e: unknown) => void) => {
      handlers.call = cb;
    }),
    plansOpenLink: vi.fn(async () => undefined),
    collabMyAvatar: vi.fn(async (): Promise<string | undefined> => undefined),
  };
  const opts = { onAddPerson: vi.fn(), onOpenSettings: vi.fn(), language: "en" as const };
  return { api, handlers, opts };
}

const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;
const key = (target: HTMLElement, k: string): void => {
  target.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
};

beforeEach(() => {
  document.body.innerHTML = `<div id="app">${topbar}${menuMarkup}</div>`;
  holds.calls = [];
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the top bar's right end (markup)", () => {
  it("reads call pill · presence · divider · Inbox · History · avatar / Sign in", () => {
    const group = document.querySelector(".topbar .status-group") as HTMLElement;
    const order = [...group.children].map((el) => el.id || el.className);
    expect(order).toEqual([
      "call-pill",
      "presence-stack",
      "topbar-divider",
      "inbox-button",
      "history-button",
      "account-button",
      "signin-chip",
    ]);
  });

  it("has no Available chip and no machine facts any more", () => {
    expect(html).not.toContain('id="my-status"');
    for (const id of ["header-cpu", "voice-state", "running-pill", "clock-time", "awake-button"]) {
      expect(document.querySelector(`.topbar #${id}`), id).toBeNull();
    }
  });

  it("keeps the menu outside the topbar, which clips overflow", () => {
    expect(document.querySelector(".topbar #account-menu")).toBeNull();
    expect($("account-menu").getAttribute("role")).toBe("menu");
    expect($("account-button").getAttribute("aria-haspopup")).toBe("menu");
  });
});

describe("the avatar and the Sign in chip", () => {
  it("shows neither until the first status arrives", () => {
    const { api, opts } = build();
    api.collabStatus.mockReturnValue(new Promise(() => {}));
    mountAccountMenu(api as never, opts);
    expect($("account-button").hidden).toBe(true);
    expect($("signin-chip").hidden).toBe(true);
  });

  it("signed in: the avatar with my initials, its label naming me and my status", async () => {
    const { api, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    expect($("account-button").hidden).toBe(false);
    expect($("signin-chip").hidden).toBe(true);
    expect($("account-avatar").textContent).toBe("A");
    expect($("account-button").getAttribute("aria-label")).toBe("@alice, Available. Account menu");
    expect($("account-dot").classList.contains("account-dot--dnd")).toBe(false);
  });

  it("signed out: the Sign in chip opens Collaboration settings and starts sign-in", async () => {
    const { api, opts } = build({ state: "signed-out" });
    mountAccountMenu(api as never, opts);
    await flush();
    expect($("account-button").hidden).toBe(true);
    expect($("signin-chip").hidden).toBe(false);
    $("signin-chip").click();
    expect(opts.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(api.collabSignIn).toHaveBeenCalledTimes(1);
  });

  it("unconfigured: the chip only opens the settings page, which says why", async () => {
    const { api, opts } = build({ state: "unconfigured" });
    mountAccountMenu(api as never, opts);
    await flush();
    $("signin-chip").click();
    expect(opts.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(api.collabSignIn).not.toHaveBeenCalled();
  });

  it("follows status pushes", async () => {
    const { api, handlers, opts } = build({ state: "signed-out" });
    mountAccountMenu(api as never, opts);
    await flush();
    handlers.collab?.(SIGNED_IN);
    expect($("account-button").hidden).toBe(false);
    expect($("signin-chip").hidden).toBe(true);
    handlers.collab?.({ contacts: [] });
    expect($("account-button").hidden).toBe(false);
  });
});

describe("the account menu", () => {
  async function mounted() {
    const built = build();
    mountAccountMenu(built.api as never, built.opts);
    await flush();
    return built;
  }

  it("opens on click, under a hosted-overlay hold, with focus on its first item", async () => {
    await mounted();
    $("account-button").click();
    expect($("account-menu").hidden).toBe(false);
    expect($("account-button").getAttribute("aria-expanded")).toBe("true");
    expect(holds.calls).toEqual([[ACCOUNT_MENU_HOLD, true]]);
    expect(document.activeElement?.id).toBe("account-available");
  });

  it("shows who I am, verified, and my key shortened in <bdi> with the whole key in its title", async () => {
    await mounted();
    $("account-button").click();
    expect($("account-name").textContent).toBe("Alice Test");
    expect($("account-login").querySelector("bdi")?.textContent).toBe("@alice");
    expect($("account-verified").textContent).toBe("Verified on GitHub");
    expect($("account-fp").querySelector("bdi")?.textContent).toBe("SHA256:Xk3f…pL9Q");
    expect($("account-fp").title).toBe(SIGNED_IN.fp);
  });

  it("a key that is not published says so instead of Verified", async () => {
    const { api, opts } = build({ ...SIGNED_IN, keyPublished: false });
    mountAccountMenu(api as never, opts);
    await flush();
    expect($("account-verified").textContent).toBe("Key not published");
    expect($("account-verified").classList.contains("account-verified--warn")).toBe(true);
  });

  it("arrows move between items and wrap; Esc closes, releases the hold and refocuses the avatar", async () => {
    await mounted();
    $("account-button").click();
    const menu = $("account-menu");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-dnd");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-copy-key");
    key(menu, "End");
    expect(document.activeElement?.id).toBe("account-sign-out");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-available");
    key(menu, "ArrowUp");
    expect(document.activeElement?.id).toBe("account-sign-out");
    key(menu, "Escape");
    expect(menu.hidden).toBe(true);
    expect($("account-button").getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement?.id).toBe("account-button");
    expect(holds.calls).toEqual([
      [ACCOUNT_MENU_HOLD, true],
      [ACCOUNT_MENU_HOLD, false],
    ]);
  });

  it("ArrowDown on the avatar opens it too; ArrowUp opens on the last item", async () => {
    await mounted();
    key($("account-button"), "ArrowUp");
    expect($("account-menu").hidden).toBe(false);
    expect(document.activeElement?.id).toBe("account-sign-out");
  });

  it("a click outside closes it and releases the hold", async () => {
    await mounted();
    $("account-button").click();
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect($("account-menu").hidden).toBe(true);
    expect(holds.calls.at(-1)).toEqual([ACCOUNT_MENU_HOLD, false]);
  });

  it("closes, releasing the hold, when I am signed out while it is open", async () => {
    const { handlers } = await mounted();
    $("account-button").click();
    handlers.collab?.({ state: "signed-out" });
    expect($("account-menu").hidden).toBe(true);
    expect(holds.calls.at(-1)).toEqual([ACCOUNT_MENU_HOLD, false]);
    expect($("signin-chip").hidden).toBe(false);
  });

  it("Add person and Collaboration settings close it and call through", async () => {
    const { opts } = await mounted();
    $("account-button").click();
    $("account-add-person").click();
    expect(opts.onAddPerson).toHaveBeenCalledTimes(1);
    expect($("account-menu").hidden).toBe(true);
    $("account-button").click();
    $("account-settings").click();
    expect(opts.onOpenSettings).toHaveBeenCalledTimes(1);
    expect(holds.calls.at(-1)).toEqual([ACCOUNT_MENU_HOLD, false]);
  });

  it("View on GitHub opens my profile outside the app", async () => {
    const { api } = await mounted();
    $("account-button").click();
    $("account-github").click();
    expect(api.plansOpenLink).toHaveBeenCalledWith("https://github.com/alice");
  });

  it("Sign out signs out", async () => {
    const { api } = await mounted();
    $("account-button").click();
    $("account-sign-out").click();
    expect(api.collabSignOut).toHaveBeenCalledTimes(1);
    expect($("account-menu").hidden).toBe(true);
  });

  it("Copy copies the whole key", async () => {
    await mounted();
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    $("account-button").click();
    $("account-copy-key").click();
    await flush();
    expect(writeText).toHaveBeenCalledWith(SIGNED_IN.fp);
    expect($("account-copy-key").textContent).toBe("Copied");
    // Announced, since a button's own text change is not.
    expect($("account-copy-status").textContent).toBe("Copied");
    expect($("account-copy-status").getAttribute("aria-live")).toBe("polite");
  });

  it("Tab closes it and hands focus back to the avatar, so Tab carries on from there", async () => {
    await mounted();
    $("account-button").click();
    key($("account-menu"), "Tab");
    expect($("account-menu").hidden).toBe(true);
    expect(document.activeElement?.id).toBe("account-button");
    expect(holds.calls.at(-1)).toEqual([ACCOUNT_MENU_HOLD, false]);
  });

  it("Esc closes it even when focus has left the menu", async () => {
    await mounted();
    $("account-button").click();
    (document.activeElement as HTMLElement).blur();
    key(document.body, "Escape");
    expect($("account-menu").hidden).toBe(true);
    expect(document.activeElement?.id).toBe("account-button");
  });

  it("groups the status radios under their label", async () => {
    const group = $("account-available").parentElement as HTMLElement;
    // A fieldset: the group role, natively.
    expect(group.tagName).toBe("FIELDSET");
    expect(group.getAttribute("aria-labelledby")).toBe("account-status-label");
    expect(group.contains($("account-dnd"))).toBe(true);
  });
});

describe("Do Not Disturb from the menu", () => {
  it("uses the same setting as Settings: callSetDnd, then the shared announcement", async () => {
    const { api, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    const heard: boolean[] = [];
    document.addEventListener("jarvis:dnd", (e) => heard.push((e as CustomEvent<boolean>).detail));
    $("account-button").click();
    $("account-dnd").click();
    await flush();
    expect(api.callSetDnd).toHaveBeenCalledWith({ on: true });
    expect(heard).toEqual([true]);
    expect($("account-dnd").getAttribute("aria-checked")).toBe("true");
    expect($("account-available").getAttribute("aria-checked")).toBe("false");
    expect($("account-dot").classList.contains("account-dot--dnd")).toBe(true);
    expect($("account-button").getAttribute("aria-label")).toBe(
      "@alice, Do Not Disturb. Account menu",
    );
    // Picking a status keeps the menu open.
    expect($("account-menu").hidden).toBe(false);
  });

  it("picking the status already on does nothing", async () => {
    const { api, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    $("account-button").click();
    $("account-available").click();
    expect(api.callSetDnd).not.toHaveBeenCalled();
  });

  it("follows the Settings toggle and re-reads after a call push", async () => {
    const { api, handlers, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    announceDnd(true);
    expect($("account-dot").classList.contains("account-dot--dnd")).toBe(true);
    handlers.call?.({ type: "ended" });
    await flush();
    expect($("account-dot").classList.contains("account-dot--dnd")).toBe(false);
    const reads = api.callStatus.mock.calls.length;
    handlers.call?.({ type: "signal" });
    await flush();
    expect(api.callStatus.mock.calls.length).toBe(reads);
  });
});

describe("helpers", () => {
  it("shortFingerprint keeps the algorithm, a few characters and the last four", () => {
    expect(shortFingerprint("SHA256:Xk3fAbCdEfGhIjKlMnOpQrStUvWxYz0123pL9Q")).toBe(
      "SHA256:Xk3f…pL9Q",
    );
    expect(shortFingerprint("short")).toBe("short");
  });

  it("githubProfileUrl accepts only GitHub logins", () => {
    expect(githubProfileUrl("alice-b")).toBe("https://github.com/alice-b");
    expect(githubProfileUrl("../evil")).toBeUndefined();
    expect(githubProfileUrl("a b")).toBeUndefined();
  });
});

describe("my GitHub photo", () => {
  const PHOTO = "data:image/png;base64,iVBORw0KGgo=";

  it("asks main once per avatarUrl and lays the photo over the initials in both avatars", async () => {
    const { api, handlers, opts } = build();
    api.collabMyAvatar.mockResolvedValue(PHOTO);
    mountAccountMenu(api as never, opts);
    await flush();
    for (const id of ["account-avatar", "account-menu-avatar"]) {
      const art = $(id).querySelector(".collab-av") as HTMLElement;
      const img = art.querySelector("img") as HTMLImageElement;
      expect(img.getAttribute("src")).toBe(PHOTO);
      expect(img.alt).toBe("");
      // The initials stay underneath as the fallback.
      expect(art.textContent).toBe("A");
    }
    handlers.collab?.(SIGNED_IN);
    await flush();
    expect(api.collabMyAvatar).toHaveBeenCalledTimes(1);
    handlers.collab?.({ ...SIGNED_IN, avatarUrl: "https://avatars.githubusercontent.com/u/2" });
    await flush();
    expect(api.collabMyAvatar).toHaveBeenCalledTimes(2);
  });

  it("keeps the initials when there is no photo, or it is not a data: image", async () => {
    for (const answer of [
      undefined,
      "https://avatars.githubusercontent.com/u/1",
      "data:image/svg+xml;base64,PHN2Zz4=",
    ]) {
      document.body.innerHTML = `<div id="app">${topbar}${menuMarkup}</div>`;
      const { api, opts } = build();
      api.collabMyAvatar.mockResolvedValue(answer);
      mountAccountMenu(api as never, opts);
      await flush();
      expect($("account-avatar").querySelector("img"), String(answer)).toBeNull();
      expect($("account-avatar").textContent).toBe("A");
    }
  });

  it("an image that fails to decode removes itself, leaving the initials", async () => {
    const { api, opts } = build();
    api.collabMyAvatar.mockResolvedValue(PHOTO);
    mountAccountMenu(api as never, opts);
    await flush();
    const img = $("account-avatar").querySelector("img") as HTMLImageElement;
    img.dispatchEvent(new Event("error"));
    expect($("account-avatar").querySelector("img")).toBeNull();
    expect($("account-avatar").textContent).toBe("A");
  });

  it("is not asked for while signed out", async () => {
    const { api, opts } = build({ state: "signed-out" });
    mountAccountMenu(api as never, opts);
    await flush();
    expect(api.collabMyAvatar).not.toHaveBeenCalled();
  });
});

describe("the presence count", () => {
  it("reads N online, with Arabic singular, dual and plural forms", () => {
    expect(MESSAGES.presenceCount(2, "en")).toBe("2 online");
    expect(MESSAGES.presenceCount(1, "ar")).toBe("متصل واحد");
    expect(MESSAGES.presenceCount(2, "ar")).toBe("متصلان");
    expect(MESSAGES.presenceCount(5, "ar")).toBe("5 متصلين");
    expect(MESSAGES.presenceCount(11, "ar")).toBe("11 متصلًا");
  });
});
