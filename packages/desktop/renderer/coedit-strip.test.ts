// @vitest-environment jsdom
import type { Contact } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoeditStatus } from "../src/core/collab-coedit.js";
import { type CoeditStripApi, mountCoeditStrip } from "./coedit-strip.js";
import { showView } from "./views.js";

const EMPTY: CoeditStatus = { owned: [], joined: [], invitations: [] };
const KEY = "github.com/o/app";

const contact = (login: string, over: Partial<Contact> = {}): Contact =>
  ({
    login,
    displayLogin: login,
    fp: "f",
    mbox: "m",
    state: "active",
    roles: { [KEY]: "live-edit" },
    addedAt: 1,
    ...over,
  }) as Contact;

const owned = (over = {}): CoeditStatus["owned"][number] => ({
  sid: "s1",
  project: "app",
  projectKey: KEY,
  files: ["README.md", "src/a.ts"],
  participants: [{ login: "bob", state: "joined", color: 1 }],
  conflicts: [],
  problems: [],
  ...over,
});

function setup(status: CoeditStatus = EMPTY, contacts: Contact[] = [contact("carol")]) {
  let pushCoedit: ((s: CoeditStatus) => void) | undefined;
  let pushCollab: ((u: unknown) => void) | undefined;
  const api = {
    coeditStatus: vi.fn(async () => status),
    coeditStart: vi.fn(async (_i: unknown) => ({ ok: true, sid: "s1" }) as never),
    coeditInvite: vi.fn(async (_i: unknown) => ({ ok: true }) as never),
    coeditKick: vi.fn(async (_i: unknown) => ({ ok: true })),
    coeditEnd: vi.fn(async (_i: unknown) => ({ ok: true })),
    coeditJoin: vi.fn(async (_i: unknown) => ({ ok: true }) as never),
    coeditLeave: vi.fn(async (_i: unknown) => ({ ok: true })),
    coeditOpen: vi.fn(async (_i: unknown) => ({ ok: true }) as never),
    collabProjects: vi.fn(async () => [{ name: "app", key: KEY }, { name: "nokey" }]),
    collabContacts: vi.fn(async () => contacts),
    collabStatus: vi.fn(async () => ({ state: "signed-in", login: "me" }) as never),
    onCoedit: vi.fn((cb: (s: CoeditStatus) => void) => {
      pushCoedit = cb;
    }),
    onCollab: vi.fn((cb: (u: unknown) => void) => {
      pushCollab = cb;
    }),
  };
  const host = document.createElement("div");
  host.hidden = true;
  document.body.append(host);
  const onLayout = vi.fn();
  const handle = mountCoeditStrip(host, api as unknown as CoeditStripApi, onLayout);
  return {
    api,
    host,
    onLayout,
    handle,
    push: (s: CoeditStatus) => pushCoedit?.(s),
    pushCollab: (u: unknown) => pushCollab?.(u),
  };
}

const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};
const buttonByText = (host: HTMLElement, text: string): HTMLButtonElement => {
  const b = [...host.querySelectorAll("button")].find((x) => x.textContent === text);
  if (b === undefined) throw new Error(`no button ${text}`);
  return b;
};

beforeEach(() => {
  document.body.innerHTML = '<div id="view-workspace"></div>';
  showView("workspace");
});
afterEach(() => vi.restoreAllMocks());

describe("coedit strip visibility", () => {
  it("is hidden when no Editor tab of the project is up", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show(undefined);
    expect(t.host.hidden).toBe(true);
    expect(t.host.childElementCount).toBe(0);
  });

  it("is hidden for another project's session", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("nokey");
    expect(t.host.hidden).toBe(true);
  });

  it("is hidden when the route is not Workspace, and back when it returns", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("app");
    expect(t.host.hidden).toBe(false);
    showView("settings");
    t.handle.show("app");
    expect(t.host.hidden).toBe(true);
    showView("workspace");
    t.handle.show("app");
    expect(t.host.hidden).toBe(false);
  });

  it("calls onLayout when it appears and when it disappears, not on a same-state render", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.onLayout.mockClear();
    t.handle.show("app");
    expect(t.onLayout).toHaveBeenCalledTimes(1);
    t.push({ ...EMPTY, owned: [owned({ files: ["x"] })] });
    expect(t.onLayout).toHaveBeenCalledTimes(1);
    t.handle.show(undefined);
    expect(t.onLayout).toHaveBeenCalledTimes(2);
  });

  it("calls onLayout when the host's height changes", async () => {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(cb: () => void) {
          callbacks.push(cb);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("app");
    t.onLayout.mockClear();
    for (const cb of callbacks) cb();
    expect(t.onLayout).toHaveBeenCalledTimes(1);
    vi.unstubAllGlobals();
  });

  it("subscribes once however many times the tab is shown", async () => {
    const t = setup();
    await settle();
    for (let i = 0; i < 4; i++) {
      t.handle.show("app");
      t.handle.show(undefined);
    }
    expect(t.api.onCoedit).toHaveBeenCalledTimes(1);
    expect(t.api.onCollab).toHaveBeenCalledTimes(1);
  });

  it("shows the share control when signed in and the project has a remote, not otherwise", async () => {
    const t = setup();
    await settle();
    t.handle.show("app");
    expect(t.host.textContent).toContain("Share for live editing");
    t.handle.show("nokey");
    expect(t.host.hidden).toBe(true);
  });
});

describe("owner strip", () => {
  it("shows participants, files, and kicks after confirming", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("app");
    expect(t.host.textContent).toContain("Live session");
    expect(t.host.textContent).toContain("@bob");
    expect(t.host.textContent).toContain("README.md");
    expect(t.host.querySelector("bdi")).not.toBeNull();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    buttonByText(t.host, "Kick").click();
    expect(t.api.coeditKick).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    buttonByText(t.host, "Kick").click();
    expect(t.api.coeditKick).toHaveBeenCalledWith({ sid: "s1", login: "bob" });
  });

  it("stops sharing after confirming", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("app");
    vi.spyOn(window, "confirm").mockReturnValue(true);
    buttonByText(t.host, "Stop sharing").click();
    expect(t.api.coeditEnd).toHaveBeenCalledWith({ sid: "s1" });
  });

  it("opens a shared file from its chip", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] });
    await settle();
    t.handle.show("app");
    (t.host.querySelector(".coedit-file") as HTMLButtonElement).click();
    expect(t.api.coeditOpen).toHaveBeenCalledWith({ sid: "s1", file: "README.md" });
  });

  it("invites only active live-edit contacts not already in the session", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] }, [
      contact("carol"),
      contact("bob"),
      contact("dave", { roles: { [KEY]: "chat" } }),
      contact("erin", { state: "pending-incoming" }),
    ]);
    await settle();
    t.handle.show("app");
    buttonByText(t.host, "Invite").click();
    const opts = [...t.host.querySelectorAll("option")].map((o) => o.value);
    expect(opts).toEqual(["carol"]);
    buttonByText(t.host, "Send invite").click();
    expect(t.api.coeditInvite).toHaveBeenCalledWith({ sid: "s1", login: "carol" });
  });

  it("uses the contacts a push carries, so the picker is never stale", async () => {
    const t = setup({ ...EMPTY, owned: [owned()] }, [contact("carol", { roles: {} })]);
    await settle();
    t.handle.show("app");
    buttonByText(t.host, "Invite").click();
    expect(t.host.textContent).toContain("Nobody has the live-edit role");
    // The re-read is still stale; the push carries the fresh list.
    t.pushCollab({ contacts: [contact("carol")] });
    expect([...t.host.querySelectorAll("option")].map((o) => o.value)).toEqual(["carol"]);
    await settle();
    expect(t.api.collabContacts).toHaveBeenCalledTimes(2);
  });

  it("starts a session from the open files, or from chosen paths", async () => {
    const t = setup();
    await settle();
    t.handle.show("app");
    buttonByText(t.host, "Share open files").click();
    expect(t.api.coeditStart).toHaveBeenCalledWith({ project: "app", files: "open" });
    buttonByText(t.host, "Choose paths").click();
    const area = t.host.querySelector("textarea") as HTMLTextAreaElement;
    area.value = "a.ts\n b.ts \n";
    area.dispatchEvent(new Event("input"));
    buttonByText(t.host, "Share these paths").click();
    expect(t.api.coeditStart).toHaveBeenLastCalledWith({ project: "app", files: ["a.ts", "b.ts"] });
  });

  it("explains a refused start", async () => {
    const t = setup();
    t.api.coeditStart.mockResolvedValueOnce({ ok: false, reason: "no-files" } as never);
    await settle();
    t.handle.show("app");
    buttonByText(t.host, "Share open files").click();
    await settle();
    expect(t.host.textContent).toContain("No files to share");
  });
});

describe("participant strip", () => {
  const joined = {
    sid: "j1",
    owner: "alice",
    me: "Bob",
    projectKey: KEY.toUpperCase(),
    files: ["README.md"],
    color: 1,
    peers: [
      { login: "bob", color: 2 },
      { login: "sara", color: 3 },
    ],
    ready: true,
    problems: [],
  };

  it("lists the owner and others in Also here, never yourself, and leaves", async () => {
    const t = setup({ ...EMPTY, joined: [joined] });
    await settle();
    t.handle.show("app");
    expect(t.host.textContent).toContain("Editing with @alice");
    const here = [...t.host.querySelectorAll(".collab-av[aria-label]")].map((a) =>
      a.getAttribute("aria-label"),
    );
    expect(here).toEqual(["@sara"]);
    expect(t.host.textContent).not.toContain("@bob");
    buttonByText(t.host, "Leave").click();
    expect(t.api.coeditLeave).toHaveBeenCalledWith({ sid: "j1" });
  });

  it("opens a shared file from its chip", async () => {
    const t = setup({ ...EMPTY, joined: [joined] });
    await settle();
    t.handle.show("app");
    (t.host.querySelector(".coedit-file") as HTMLButtonElement).click();
    expect(t.api.coeditOpen).toHaveBeenCalledWith({ sid: "j1", file: "README.md" });
  });

  it("shows a pending invitation with Join, only for its own project", async () => {
    const inv = { sid: "i1", owner: "alice", projectKey: KEY, files: ["a", "b"], expiresAt: 1 };
    const t = setup({ ...EMPTY, invitations: [inv] });
    await settle();
    t.handle.show("app");
    expect(t.host.textContent).toContain("@alice invites you to edit");
    expect(t.host.textContent).toContain("2 files");
    buttonByText(t.host, "Join").click();
    expect(t.api.coeditJoin).toHaveBeenCalledWith({ sid: "i1" });
    t.handle.show("nokey");
    expect(t.host.hidden).toBe(true);
  });

  it("hides the share row while I am a participant or invited for this project", async () => {
    const inv = { sid: "i1", owner: "alice", projectKey: KEY, files: ["a"], expiresAt: 1 };
    const a = setup({ ...EMPTY, invitations: [inv] });
    await settle();
    a.handle.show("app");
    expect(a.host.textContent).not.toContain("Share for live editing");
    document.body.innerHTML = '<div id="view-workspace"></div>';
    const b = setup({ ...EMPTY, joined: [joined] });
    await settle();
    b.handle.show("app");
    expect(b.host.textContent).not.toContain("Share for live editing");
  });

  it("never offers the owner controls to a participant", async () => {
    const t = setup({ ...EMPTY, joined: [joined] });
    await settle();
    t.handle.show("app");
    expect(t.host.textContent).not.toContain("Kick");
    expect(t.host.textContent).not.toContain("Stop sharing");
  });
});
