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
import { resetStatusDialog } from "./status-dialog.js";
import { resetStatusStore } from "./status-ui.js";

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

type Mine = {
  chosen: string;
  shown: string;
  auto?: string;
  message?: { emoji?: string; text: string };
  until?: number;
  autoReply?: string;
};

function build(status: unknown = SIGNED_IN) {
  const handlers: {
    collab?: (u: unknown) => void;
    call?: (e: unknown) => void;
    status?: (u: unknown) => void;
  } = {};
  // A stand-in for the core's status service: what status:get answers, status:set changes.
  const fake: { mine: Mine } = { mine: { chosen: "available", shown: "available" } };
  const snap = () => ({ mine: { ...fake.mine }, contacts: {} });
  const api = {
    statusGet: vi.fn(async () => snap()),
    statusSet: vi.fn(async (input: Record<string, unknown>) => {
      if (input["reset"] === true) fake.mine = { chosen: "available", shown: "available" };
      else {
        const next: Mine = { ...fake.mine, chosen: String(input["status"]) };
        next.shown = next.chosen;
        delete next.auto;
        if (input["message"] === null) delete next.message;
        else if (input["message"] !== undefined) next.message = input["message"] as Mine["message"];
        if (input["until"] === null) delete next.until;
        else if (typeof input["until"] === "number") next.until = input["until"];
        fake.mine = next;
      }
      return snap();
    }),
    onStatus: vi.fn((cb: (u: unknown) => void) => {
      handlers.status = cb;
    }),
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
  return { api, handlers, opts, fake, snap };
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
  resetStatusDialog();
  resetStatusStore();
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
    expect($("account-dot").classList.contains("status-ic--available")).toBe(true);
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
    expect(document.activeElement?.id).toBe("account-status-available");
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
    expect(document.activeElement?.id).toBe("account-status-busy");
    for (let i = 0; i < 5; i++) key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-status-ooo");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-set-message");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-reset-status");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-copy-key");
    key(menu, "End");
    expect(document.activeElement?.id).toBe("account-sign-out");
    key(menu, "ArrowDown");
    expect(document.activeElement?.id).toBe("account-status-available");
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
    await mounted();
    const group = $("account-status-available").parentElement as HTMLElement;
    // A fieldset: the group role, natively.
    expect(group.tagName).toBe("FIELDSET");
    expect(group.getAttribute("aria-labelledby")).toBe("account-status-label");
    const rows = [...group.querySelectorAll('[role="menuitemradio"]')];
    expect(rows.map((r) => r.id)).toEqual([
      "account-status-available",
      "account-status-busy",
      "account-status-dnd",
      "account-status-brb",
      "account-status-away",
      "account-status-offline",
      "account-status-ooo",
    ]);
    expect(rows.map((r) => r.textContent)).toEqual([
      "Available",
      "Busycalls still ring",
      "Do not disturbno rings",
      "Be right back",
      "Appear away",
      "Appear offline",
      "Out of office",
    ]);
    // Each row's icon is the design's: green check, red, red minus, amber clocks, grey ✕, purple →.
    expect(
      rows.map((r) =>
        r.querySelector(".status-ic")?.className.replace("status-ic status-ic--", ""),
      ),
    ).toEqual(["available", "busy", "dnd", "brb", "away", "offline", "ooo"]);
    expect($("account-status-busy").querySelector(".status-ic svg")).toBeNull();
    expect($("account-status-available").getAttribute("aria-checked")).toBe("true");
  });
});

describe("statuses from the menu", () => {
  async function mounted(mine?: Mine) {
    const built = build();
    if (mine !== undefined) built.fake.mine = mine;
    mountAccountMenu(built.api as never, built.opts);
    await flush();
    return built;
  }

  it("a status applies at once and the check moves; the menu stays open", async () => {
    const { api } = await mounted();
    $("account-button").click();
    $("account-status-brb").click();
    await flush();
    expect(api.statusSet).toHaveBeenCalledWith({ status: "brb" });
    expect($("account-status-brb").getAttribute("aria-checked")).toBe("true");
    expect($("account-status-available").getAttribute("aria-checked")).toBe("false");
    expect($("account-dot").classList.contains("status-ic--brb")).toBe(true);
    expect($("account-button").getAttribute("aria-label")).toBe(
      "@alice, Be right back. Account menu",
    );
    expect($("account-menu").hidden).toBe(false);
  });

  it("says when Away is automatic", async () => {
    await mounted({ chosen: "available", shown: "away", auto: "idle" });
    expect($("account-button").getAttribute("aria-label")).toBe(
      "@alice, Away, automatically, after 10 minutes idle. Account menu",
    );
    expect($("account-dot").classList.contains("status-ic--away")).toBe(true);
    expect($("account-status-available").getAttribute("aria-checked")).toBe("true");
  });

  it("follows a status push (In a call)", async () => {
    const { handlers } = await mounted();
    handlers.status?.({
      mine: { chosen: "available", shown: "in-call", auto: "call" },
      contacts: {},
    });
    expect($("account-dot").classList.contains("status-ic--in-call")).toBe(true);
    expect($("account-button").getAttribute("aria-label")).toContain("In a call");
  });

  it("shows my message in a chip; its ✕ clears it", async () => {
    const { api } = await mounted({
      chosen: "busy",
      shown: "busy",
      message: { emoji: "📅", text: "In a meeting" },
      until: Date.now() + 60_000,
    });
    $("account-button").click();
    expect($("account-msg").hidden).toBe(false);
    expect($("account-msg-text").textContent).toBe("📅 In a meeting");
    expect($("account-msg-clear").getAttribute("aria-label")).toBe("Clear status message");
    $("account-msg-clear").click();
    await flush();
    expect(api.statusSet).toHaveBeenCalledWith({ status: "busy", message: null, until: null });
    expect($("account-msg").hidden).toBe(true);
  });

  it("Reset status goes back to Available with no message", async () => {
    const { api } = await mounted({ chosen: "ooo", shown: "ooo", message: { text: "Away" } });
    $("account-button").click();
    $("account-reset-status").click();
    await flush();
    expect(api.statusSet).toHaveBeenCalledWith({ reset: true });
    expect($("account-status-available").getAttribute("aria-checked")).toBe("true");
  });

  it("Out of office opens the dialog with the automatic reply; Save sends it all", async () => {
    const { api } = await mounted();
    $("account-button").click();
    $("account-status-ooo").click();
    expect($("account-menu").hidden).toBe(true);
    expect(api.statusSet).not.toHaveBeenCalled();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg).not.toBeNull();
    expect(dlg.querySelector(".status-dlg-h")?.textContent).toBe("Out of office");
    expect(($("status-dlg-reply").closest(".status-f") as HTMLElement).hidden).toBe(false);
    expect(document.activeElement?.id).toBe("status-dlg-text");
    (dlg.querySelector(".status-emoji") as HTMLInputElement).value = "🌴";
    ($("status-dlg-text") as HTMLInputElement).value = "Back on Sunday";
    $("status-dlg-switch").click();
    expect($("status-dlg-switch").getAttribute("aria-checked")).toBe("true");
    ($("status-dlg-reply") as HTMLTextAreaElement).value = "I'm out until Sunday.";
    const never = [...dlg.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (b) => b.textContent === "Never",
    );
    never?.click();
    (dlg.querySelector(".status-btn--primary") as HTMLButtonElement).click();
    await flush();
    expect(api.statusSet).toHaveBeenCalledWith({
      status: "ooo",
      message: { emoji: "🌴", text: "Back on Sunday" },
      until: null,
      autoReply: "I'm out until Sunday.",
    });
    expect((dlg.parentElement as HTMLElement).hidden).toBe(true);
  });

  it("Set status message… keeps my status and has no automatic reply", async () => {
    const { api } = await mounted({ chosen: "busy", shown: "busy" });
    $("account-button").click();
    $("account-set-message").click();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dlg.querySelector(".status-dlg-h")?.textContent).toBe("Busy");
    expect(($("status-dlg-reply").closest(".status-f") as HTMLElement).hidden).toBe(true);
    ($("status-dlg-text") as HTMLInputElement).value = "In a meeting";
    const hour = [...dlg.querySelectorAll<HTMLElement>('[role="radio"]')].find(
      (b) => b.textContent === "1 hour",
    );
    hour?.click();
    expect(hour?.getAttribute("aria-checked")).toBe("true");
    const before = Date.now();
    (dlg.querySelector(".status-btn--primary") as HTMLButtonElement).click();
    await flush();
    const sent = api.statusSet.mock.calls.at(-1)?.[0] as Record<string, unknown>;
    expect(sent["status"]).toBe("busy");
    expect(sent["message"]).toEqual({ text: "In a meeting" });
    expect(sent["until"]).toBeGreaterThanOrEqual(before + 3_600_000 - 5);
    expect("autoReply" in sent).toBe(false);
  });

  it("the dialog's Cancel and Esc change nothing", async () => {
    const { api } = await mounted();
    $("account-button").click();
    $("account-set-message").click();
    const dlg = document.querySelector('[role="dialog"]') as HTMLElement;
    key(dlg, "Escape");
    expect((dlg.parentElement as HTMLElement).hidden).toBe(true);
    expect(api.statusSet).not.toHaveBeenCalled();
  });
});

describe("Do Not Disturb from the menu", () => {
  it("the Do not disturb status is the Settings setting: the shared announcement follows", async () => {
    const { api, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    const heard: boolean[] = [];
    document.addEventListener("jarvis:dnd", (e) => heard.push((e as CustomEvent<boolean>).detail));
    $("account-button").click();
    $("account-status-dnd").click();
    await flush();
    expect(api.statusSet).toHaveBeenCalledWith({ status: "dnd" });
    expect(heard).toEqual([true]);
    expect($("account-status-dnd").getAttribute("aria-checked")).toBe("true");
    expect($("account-status-available").getAttribute("aria-checked")).toBe("false");
    expect($("account-dot").classList.contains("status-ic--dnd")).toBe(true);
    expect($("account-button").getAttribute("aria-label")).toBe(
      "@alice, Do not disturb. Account menu",
    );
    // Picking a status keeps the menu open.
    expect($("account-menu").hidden).toBe(false);
  });

  it("picking the status already on does nothing", async () => {
    const { api, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    $("account-button").click();
    $("account-status-available").click();
    expect(api.statusSet).not.toHaveBeenCalled();
  });

  it("follows the Settings toggle: it re-reads the status", async () => {
    const { api, fake, opts } = build();
    mountAccountMenu(api as never, opts);
    await flush();
    fake.mine = { chosen: "dnd", shown: "dnd" };
    announceDnd(true);
    await flush();
    expect($("account-dot").classList.contains("status-ic--dnd")).toBe(true);
    expect(api.callSetDnd).not.toHaveBeenCalled();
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
    expect(githubProfileUrl("sam_acme")).toBe("https://github.com/sam_acme");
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
