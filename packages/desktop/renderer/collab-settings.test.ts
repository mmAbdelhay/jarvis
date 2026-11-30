// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@jarvis/core";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import { renderCollabSettings } from "./collab-settings.js";
import { DND_EVENT, announceDnd } from "./dnd.js";

type Api = Parameters<typeof renderCollabSettings>[1];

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
  login: "Me",
  avatarUrl: "x",
  fp: "SHA256:abcdef",
  keyPublished: true,
  rendezvous: "ready",
};

function makeApi(status: CollabStatus, contacts: Contact[] = [], dnd = false) {
  let push: ((u: CollabUpdate) => void) | undefined;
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
  };
  return { api: api as unknown as Api & typeof api, push: (u: CollabUpdate) => push?.(u) };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

let root: HTMLElement;
let writeText: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.body.innerHTML = '<div id="root"></div>';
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

async function mount(status: CollabStatus, contacts: Contact[] = [], dnd = false) {
  const h = makeApi(status, contacts, dnd);
  const openView = vi.fn();
  const dispose = renderCollabSettings(root, h.api, { openView });
  await flush();
  return { ...h, dispose, openView };
}

describe("Collaboration settings", () => {
  it("shows identity, verified line, device key with Copy, and Sign out", async () => {
    const h = await mount(signedIn);
    expect(root.textContent).toContain("@Me");
    expect(root.textContent).toContain("Signed in with GitHub · key published and verified");
    expect(root.textContent).toContain("SHA256:abcdef");
    button("Copy").click();
    expect(writeText).toHaveBeenCalledWith("SHA256:abcdef");
    button("Sign out").click();
    expect(h.api.collabSignOut).toHaveBeenCalled();
    h.dispose();
  });

  it("warns when the key is not published", async () => {
    await mount({ ...signedIn, keyPublished: false });
    expect(root.textContent).toContain("Key not published");
  });

  it("signed out offers Sign in with GitHub", async () => {
    const h = await mount({ state: "signed-out" });
    button("Sign in with GitHub").click();
    expect(h.api.collabSignIn).toHaveBeenCalled();
    expect(root.querySelector("#settings-collab-dnd")).not.toBeNull();
  });

  it("shows the sign-in code while signing in", async () => {
    await mount({
      state: "signing-in",
      userCode: "AB12-CD34",
      verificationUri: "https://github.com/login/device",
    });
    expect(root.textContent).toContain("AB12-CD34");
  });

  it("DND toggle reflects the status and calls callSetDnd", async () => {
    const h = await mount(signedIn, [], true);
    const box = () =>
      root.querySelector<HTMLInputElement>("#settings-collab-dnd") as HTMLInputElement;
    expect(box().checked).toBe(true);
    box().checked = false;
    box().dispatchEvent(new Event("change"));
    await flush();
    expect(h.api.callSetDnd).toHaveBeenCalledWith({ on: false });
    expect(box().checked).toBe(false);
  });

  it("follows a Do Not Disturb change announced elsewhere (the top bar)", async () => {
    await mount(signedIn);
    announceDnd(true);
    expect(root.querySelector<HTMLInputElement>("#settings-collab-dnd")?.checked).toBe(true);
    expect(DND_EVENT).toBe("jarvis:dnd");
  });

  it("lists only blocked contacts, with Unblock", async () => {
    const h = await mount(signedIn, [
      contact(),
      contact({ login: "sara", displayLogin: "Sara", state: "active" }),
    ]);
    expect(root.textContent).toContain("@Gaber");
    expect(root.textContent).not.toContain("@Sara");
    button("Unblock").click();
    expect(h.api.collabUnblock).toHaveBeenCalledWith({ login: "gaber" });
  });

  it("says nobody is blocked when the list is empty", async () => {
    await mount(signedIn, [contact({ state: "active" })]);
    expect(root.textContent).toContain("Nobody is blocked.");
  });

  it("the moved note links to People and Workspace", async () => {
    const h = await mount(signedIn);
    expect(root.textContent).toContain(
      "Rooms, chat, calls and live sessions moved to People and Workspace",
    );
    button("People").click();
    button("Workspace").click();
    expect(h.openView.mock.calls).toEqual([["people"], ["workspace"]]);
  });

  it("strips bidi marks from a blocked login and never builds markup from it", async () => {
    await mount(signedIn, [contact({ displayLogin: "a‮b<b>x</b>" })]);
    expect(root.querySelector("b")).toBeNull();
    expect(root.textContent).not.toContain("‮");
  });

  it("updates the blocked list on a contacts push", async () => {
    const h = await mount(signedIn);
    h.push({ contacts: [contact()] });
    expect(root.textContent).toContain("@Gaber");
  });
});
