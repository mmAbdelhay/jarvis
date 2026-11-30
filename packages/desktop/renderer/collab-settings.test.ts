// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Contact } from "@jarvis/core";
import type { IncomingRequest, Presence } from "../src/core/collab-peer.js";
import type { CollabStatus, CollabUpdate } from "../src/core/collab-service.js";
import { renderCollabSettings } from "./collab-settings.js";

type Api = Parameters<typeof renderCollabSettings>[1];

const DAY = 86_400_000;

const preview = {
  ok: true as const,
  login: "gaber",
  displayLogin: "Gaber",
  fp: "SHA256:xyz",
  mbox: "a".repeat(32),
  nonce: "n".repeat(22),
  exp: Date.now() + 7 * DAY,
};

function contact(over: Partial<Contact> = {}): Contact {
  return {
    login: "gaber",
    displayLogin: "Gaber",
    fp: "SHA256:xyz",
    mbox: "a".repeat(32),
    state: "pending-outgoing",
    roles: {},
    addedAt: 1,
    ...over,
  };
}

function makeApi(
  status: CollabStatus,
  contacts: Contact[] = [],
  requests: IncomingRequest[] = [],
  presence: Presence = {},
) {
  let push: ((u: CollabUpdate) => void) | undefined;
  const api = {
    collabStatus: vi.fn(async () => status),
    collabSignIn: vi.fn(async () => status),
    collabCancelSignIn: vi.fn(async () => {}),
    collabSignOut: vi.fn(async () => {}),
    collabCreateInvite: vi.fn(async () => ({
      uri: "jarvis://invite#abc.def",
      exp: Date.now() + 7 * DAY,
    })),
    collabPreviewInvite: vi.fn(async () => preview as never),
    collabAcceptInvite: vi.fn(async () => ({ ok: true as const, contact: contact() })),
    collabContacts: vi.fn(async () => contacts),
    collabSetRole: vi.fn(
      async (_i: { login: string; projectId: string; role: string | null }) => {},
    ),
    collabProjects: vi.fn(async () => [] as { name: string; key?: string }[]),
    collabRemoveContact: vi.fn(async () => {}),
    collabBlock: vi.fn(async () => {}),
    collabRequests: vi.fn(async () => requests),
    collabApprove: vi.fn(async (_i: { login: string }) => {}),
    collabDecline: vi.fn(async (_i: { login: string }) => {}),
    collabPresence: vi.fn(async () => presence),
    onCollab: vi.fn((cb: (u: CollabUpdate) => void) => {
      push = cb;
    }),
  };
  return { api: api as unknown as Api & typeof api, push: (u: CollabUpdate) => push?.(u) };
}

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};
const signedIn: CollabStatus = {
  state: "signed-in",
  login: "Me",
  avatarUrl: "x",
  fp: "SHA256:abcdef",
  keyPublished: true,
  rendezvous: "unconfigured",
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

async function mount(
  status: CollabStatus,
  contacts: Contact[] = [],
  requests: IncomingRequest[] = [],
  presence: Presence = {},
) {
  const h = makeApi(status, contacts, requests, presence);
  const dispose = renderCollabSettings(root, h.api);
  await flush();
  return { ...h, dispose };
}

describe("renderCollabSettings status lines", () => {
  it("unconfigured", async () => {
    await mount({ state: "unconfigured" });
    expect(root.textContent).toContain("Add collab.githubClientId to jarvis.yaml");
    expect(root.textContent).toContain("Collaboration guide");
  });

  it("signed-out shows a sign-in button and any error", async () => {
    const { api } = await mount({ state: "signed-out", error: "boom" });
    expect(root.textContent).toContain("boom");
    button("Sign in with GitHub").click();
    expect(api.collabSignIn).toHaveBeenCalled();
  });

  it("signing-in shows the code, copy and cancel", async () => {
    const { api } = await mount({
      state: "signing-in",
      userCode: "ABCD-1234",
      verificationUri: "https://github.com/login/device",
    });
    expect(root.textContent).toContain("ABCD-1234");
    expect(root.textContent).toContain("github.com/login/device");
    button("Copy").click();
    expect(writeText).toHaveBeenCalledWith("ABCD-1234");
    button("Cancel").click();
    expect(api.collabCancelSignIn).toHaveBeenCalled();
  });

  it("signed-in shows login and published key, and signs out", async () => {
    const { api } = await mount(signedIn);
    expect(root.textContent).toContain("@Me");
    expect(root.textContent).toContain("key SHA256:abcdef published ✓");
    button("Sign out").click();
    expect(api.collabSignOut).toHaveBeenCalled();
  });

  it("signed-in with unpublished key says so", async () => {
    await mount({ ...signedIn, keyPublished: false });
    expect(root.textContent).toContain("not published");
    expect(root.textContent).toContain(
      "key not published — it may be attached to another GitHub account",
    );
  });

  it("editing the pasted link after a Check drops the verified line", async () => {
    await mount(signedIn);
    const input = root.querySelector("input") as HTMLInputElement;
    input.value = "jarvis://invite#abc.def";
    button("Check").click();
    await flush();
    expect(root.textContent).toContain("verified on GitHub");
    const again = root.querySelector("input") as HTMLInputElement;
    again.value = "jarvis://invite#abc.deX";
    again.dispatchEvent(new Event("input"));
    expect(root.textContent).not.toContain("verified on GitHub");
    expect(() => button("Add")).toThrow();
  });

  it("labels the unverified display name", async () => {
    const { api } = await mount(signedIn);
    api.collabPreviewInvite.mockResolvedValueOnce({
      ok: true,
      login: "gaber",
      displayLogin: "Gaber",
      name: "Gaby",
      fp: "SHA256:x",
      mbox: "m",
      nonce: "n",
      exp: Date.now() + 86_400_000,
    } as never);
    (root.querySelector("input") as HTMLInputElement).value = "jarvis://invite#abc.def";
    button("Check").click();
    await flush();
    expect(root.textContent).toContain("(name they gave: Gaby)");
  });

  it("pushes re-render the status and contacts", async () => {
    const { push } = await mount({ state: "signed-out" });
    push({ state: "unconfigured" });
    expect(root.textContent).toContain("collab.githubClientId");
    push({ contacts: [contact()] });
    expect(root.textContent).toContain("@Gaber");
  });
});

describe("invites", () => {
  it("creates an invite link, copies it and shows expiry", async () => {
    const { api } = await mount(signedIn);
    button("Create invite link").click();
    await flush();
    expect(api.collabCreateInvite).toHaveBeenCalledWith({});
    expect(root.textContent).toContain("jarvis://invite#abc.def");
    expect(root.textContent).toContain("expires in 7 days");
    const copies = [...root.querySelectorAll("button")].filter((b) => b.textContent === "Copy");
    copies[copies.length - 1]?.click();
    expect(writeText).toHaveBeenCalledWith("jarvis://invite#abc.def");
  });

  it("shows an inline error when creating fails, with no unhandled rejection", async () => {
    const { api } = await mount(signedIn);
    api.collabCreateInvite.mockRejectedValueOnce(new Error("Error invoking: signed out"));
    button("Create invite link").click();
    await flush();
    expect(root.textContent).toContain("Couldn't create an invite");
  });

  it("disables invite creation when signed out", async () => {
    await mount({ state: "signed-out" });
    expect(button("Create invite link").disabled).toBe(true);
  });

  it("Check shows the verified line, then Add accepts and the contact is pending", async () => {
    const { api } = await mount(signedIn);
    const input = root.querySelector("input") as HTMLInputElement;
    input.value = "  jarvis://invite#abc.def ";
    button("Check").click();
    await flush();
    expect(api.collabPreviewInvite).toHaveBeenCalledWith({ uri: "jarvis://invite#abc.def" });
    expect(root.textContent).toContain("@Gaber — verified on GitHub ✓");
    button("Add").click();
    await flush();
    expect(api.collabAcceptInvite).toHaveBeenCalledWith({ uri: "jarvis://invite#abc.def" });
    expect(root.textContent).toContain("pending — waiting for them");
    expect(root.querySelector("input")?.value).toBe("");
  });

  const reasons: Array<[string, string]> = [
    ["malformed", "That isn't a complete Jarvis invite link."],
    ["expired", "This invite has expired; ask for a new one."],
    ["too-long", "This invite's expiry is too far away; ask for a new one."],
    ["self", "That's your own invite."],
    ["already-contact", "Already in your contacts."],
    ["blocked", "You blocked this person."],
    ["unknown-key", "This invite's key isn't on @Gaber's GitHub account any more."],
    ["bad-signature", "This invite was not signed by @Gaber — don't trust it."],
    ["github-unreachable", "Couldn't reach GitHub to check this invite; try again."],
  ];
  it.each(reasons)("failure %s shows its plain-words copy", async (reason, copy) => {
    const { api } = await mount(signedIn);
    api.collabPreviewInvite.mockResolvedValueOnce({ ok: false, reason } as never);
    const payload = btoa(JSON.stringify({ v: 1, login: "Gaber" }))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=+$/, "");
    (root.querySelector("input") as HTMLInputElement).value = `jarvis://invite#${payload}.sig`;
    button("Check").click();
    await flush();
    expect(root.textContent).toContain(copy);
    expect([...root.querySelectorAll("button")].some((b) => b.textContent === "Add")).toBe(false);
  });

  it("a rejected preview shows an inline error", async () => {
    const { api } = await mount(signedIn);
    api.collabPreviewInvite.mockRejectedValueOnce(new Error("bad payload"));
    (root.querySelector("input") as HTMLInputElement).value = "x";
    button("Check").click();
    await flush();
    expect(root.textContent).toContain("Couldn't check that invite");
  });

  it("a rejected accept shows an inline error", async () => {
    const { api } = await mount(signedIn);
    (root.querySelector("input") as HTMLInputElement).value = "x";
    button("Check").click();
    await flush();
    api.collabAcceptInvite.mockRejectedValueOnce(new Error("nope"));
    button("Add").click();
    await flush();
    expect(root.textContent).toContain("Couldn't add that contact");
  });

  it("a rejected sign-in shows an inline error", async () => {
    const { api } = await mount({ state: "signed-out" });
    api.collabSignIn.mockRejectedValueOnce(new Error("x"));
    button("Sign in with GitHub").click();
    await flush();
    expect(root.textContent).toContain("Couldn't start sign-in");
  });

  it("strips bidi and control characters from the invite's name and renders no markup", async () => {
    const { api } = await mount(signedIn);
    api.collabPreviewInvite.mockResolvedValueOnce({
      ...preview,
      name: "Eve‮gnp.exe\nX<img src=x onerror=alert(1)>",
    } as never);
    (root.querySelector("input") as HTMLInputElement).value = "x";
    button("Check").click();
    await flush();
    const text = root.textContent ?? "";
    expect(text).not.toContain("‮");
    expect(text).not.toContain("\n");
    expect(text).toContain("Evegnp.exe X<img src=x onerror=alert(1)>");
    expect(root.querySelector("img")).toBeNull();
  });
});

describe("contacts", () => {
  it("lists contacts with states and removes / blocks them", async () => {
    const { api } = await mount(signedIn, [
      contact(),
      contact({ login: "z", displayLogin: "Z", state: "active" }),
    ]);
    expect(root.textContent).toContain("@Gaber");
    expect(root.textContent).toContain("pending — waiting for them");
    expect(root.textContent).toContain("connected");
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    const remove = [...root.querySelectorAll("button")].find((b) => b.textContent === "Remove");
    remove?.click();
    expect(confirm).toHaveBeenLastCalledWith("Remove @Gaber from your contacts?");
    expect(api.collabRemoveContact).toHaveBeenCalledWith({ login: "gaber" });
    const block = [...root.querySelectorAll("button")].find((b) => b.textContent === "Block");
    block?.click();
    expect(confirm).toHaveBeenLastCalledWith(
      "Block @Gaber? They won't be able to message, call or join your rooms.",
    );
    expect(api.collabBlock).toHaveBeenCalledWith({ login: "gaber" });
  });

  it("does nothing when Remove or Block is not confirmed (UX-7)", async () => {
    const { api } = await mount(signedIn, [contact()]);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    button("Remove").click();
    button("Block").click();
    await flush();
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(api.collabRemoveContact).not.toHaveBeenCalled();
    expect(api.collabBlock).not.toHaveBeenCalled();
  });

  it("sanitises a contact's name and shows an inline error on a rejected remove", async () => {
    const { api } = await mount(signedIn, [contact({ name: "A‮B" })]);
    expect(root.textContent).not.toContain("‮");
    api.collabRemoveContact.mockRejectedValueOnce(new Error("x"));
    vi.spyOn(window, "confirm").mockReturnValue(true);
    button("Remove").click();
    await flush();
    expect(root.textContent).toContain("Couldn't update that contact");
  });
});

describe("dispose", () => {
  it("ignores pushes after dispose and empties nothing it does not own", async () => {
    const { push, dispose } = await mount({ state: "signed-out" });
    dispose();
    push({ state: "unconfigured" });
    expect(root.textContent).not.toContain("collab.githubClientId");
  });
});

describe("fix round 1", () => {
  it("falls back to 'that person' for an invalid claimed login", async () => {
    const { api } = await mount(signedIn);
    api.collabPreviewInvite.mockResolvedValueOnce({ ok: false, reason: "unknown-key" } as never);
    const payload = btoa(JSON.stringify({ login: "bad login<b>" })).replace(/=+$/, "");
    (root.querySelector("input") as HTMLInputElement).value = `jarvis://invite#${payload}.sig`;
    button("Check").click();
    await flush();
    expect(root.textContent).toContain("isn't on that person's GitHub");
  });

  it("keeps long status errors and clears the inline error on the next action", async () => {
    const long = "e".repeat(200);
    const { api } = await mount({ state: "signed-out", error: long });
    expect(root.textContent).toContain(long);
    api.collabSignIn.mockRejectedValueOnce(new Error("x"));
    button("Sign in with GitHub").click();
    await flush();
    expect(root.textContent).toContain("Couldn't start sign-in");
    api.collabSignIn.mockResolvedValueOnce({ state: "signed-out" });
    button("Sign in with GitHub").click();
    await flush();
    expect(root.textContent).not.toContain("Couldn't start sign-in");
  });
});

describe("renderCollabSettings requests, presence, rendezvous", () => {
  const req: IncomingRequest = {
    login: "sara",
    displayLogin: "Sara",
    fp: "SHA256:s",
    receivedAt: 1,
  };

  it("hides the Requests heading when there are none", async () => {
    await mount(signedIn);
    expect(root.textContent).not.toContain("Requests");
  });

  it("renders a request and approve calls the channel", async () => {
    const { api } = await mount(signedIn, [], [req]);
    expect(root.textContent).toContain("@Sara wants to connect");
    button("Approve").click();
    expect(api.collabApprove).toHaveBeenCalledWith({ login: "sara" });
  });

  it("decline calls the channel; buttons disable while in flight", async () => {
    const { api } = await mount(signedIn, [], [req]);
    let release: () => void = () => {};
    api.collabDecline.mockImplementationOnce(() => new Promise<void>((r) => (release = r)));
    button("Decline").click();
    expect(button("Approve").disabled).toBe(true);
    expect(button("Decline").disabled).toBe(true);
    release();
    await flush();
    expect(button("Approve").disabled).toBe(false);
  });

  it("shows an inline error when approve fails", async () => {
    const { api } = await mount(signedIn, [], [req]);
    api.collabApprove.mockRejectedValueOnce(new Error("x"));
    button("Approve").click();
    await flush();
    expect(root.textContent).toContain("Couldn't update that request.");
  });

  it("push updates requests and presence", async () => {
    const { push } = await mount(signedIn, [contact({ state: "active" })]);
    push({ requests: [req] });
    expect(root.textContent).toContain("@Sara wants to connect");
    push({ presence: { gaber: "online" } });
    const dot = root.querySelector("[aria-label='online']");
    expect(dot?.textContent).toBe("●");
  });

  it("shows an offline dot by default", async () => {
    await mount(signedIn, [contact({ state: "active" })]);
    expect(root.querySelector("[aria-label='offline']")?.textContent).toBe("○");
  });

  it.each([
    ["ready", "Online"],
    ["connecting", "Connecting…"],
    ["offline", "Offline — can't reach the rendezvous"],
    ["unconfigured", "No rendezvous configured"],
    ["replaced", "Another Jarvis is using this identity on the rendezvous"],
  ] as const)("rendezvous %s reads %s", async (rendezvous, text) => {
    await mount({ ...signedIn, rendezvous } as CollabStatus);
    expect(root.textContent).toContain(text);
  });

  it("asks for presence on open and every 60 s, and stops on dispose", async () => {
    vi.useFakeTimers();
    try {
      const { api, dispose } = await mount(signedIn);
      expect(api.collabPresence).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      expect(api.collabPresence).toHaveBeenCalledTimes(2);
      dispose();
      vi.advanceTimersByTime(120_000);
      expect(api.collabPresence).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("renderCollabSettings per-project roles", () => {
  const active = contact({ state: "active", roles: { "github.com/o/app": "viewer" } });

  it("offers Projects… only on active contacts", async () => {
    await mount(signedIn, [contact({ state: "pending-outgoing" })]);
    expect(() => button("Projects…")).toThrow();
  });

  it("the role select calls setRole with the project key", async () => {
    const { api } = await mount(signedIn, [active]);
    api.collabProjects.mockResolvedValue([{ name: "app", key: "github.com/o/app" }]);
    button("Projects…").click();
    await flush();
    const select = root.querySelector("select") as HTMLSelectElement;
    expect(select.value).toBe("viewer");
    expect([...select.options].map((o) => o.value)).toEqual([
      "",
      "viewer",
      "chat",
      "agent-chat",
      "propose-edits",
      "live-edit",
    ]);
    select.value = "agent-chat";
    select.dispatchEvent(new Event("change"));
    expect(api.collabSetRole).toHaveBeenCalledWith({
      login: "gaber",
      projectId: "github.com/o/app",
      role: "agent-chat",
    });
    expect((root.querySelector("select") as HTMLSelectElement).value).toBe("agent-chat");
    expect(root.querySelector("select")?.getAttribute("aria-label")).toBe("Role for app");
    await flush();
    select.value = "";
    select.dispatchEvent(new Event("change"));
    expect(api.collabSetRole).toHaveBeenLastCalledWith({
      login: "gaber",
      projectId: "github.com/o/app",
      role: null,
    });
  });

  it("shows the hint once the pushed contact carries agent-chat", async () => {
    const { api, push } = await mount(signedIn, [active]);
    api.collabProjects.mockResolvedValue([{ name: "app", key: "github.com/o/app" }]);
    button("Projects…").click();
    await flush();
    push({ contacts: [{ ...active, roles: { "github.com/o/app": "agent-chat" } }] });
    expect(root.textContent).toContain("Let @Gaber's agents join rooms for app");
  });

  it("closes the projects block when the contact stops being active", async () => {
    const { api, push } = await mount(signedIn, [active]);
    api.collabProjects.mockResolvedValue([{ name: "app", key: "github.com/o/app" }]);
    button("Projects…").click();
    await flush();
    push({ contacts: [{ ...active, state: "blocked" }] });
    expect(root.querySelector("select")).toBeNull();
  });

  it("a project with no remote shows that rooms are unavailable and has no select", async () => {
    const { api } = await mount(signedIn, [active]);
    api.collabProjects.mockResolvedValue([{ name: "local-only" }]);
    button("Projects…").click();
    await flush();
    expect(root.textContent).toContain("local-only");
    expect(root.textContent).toContain("No git remote — rooms unavailable");
    expect(root.querySelector("select")).toBeNull();
  });
});

describe("calls (B2)", () => {
  async function mountWithCalls(contacts: Contact[]) {
    const h = makeApi(signedIn, contacts);
    const start = vi.fn();
    const dispose = renderCollabSettings(root, h.api, { start });
    await flush();
    return { ...h, start, dispose };
  }

  it("offers Call and Video only on active contacts, and only with calling wired", async () => {
    await mount(signedIn, [contact({ state: "active" })]);
    expect(() => button("Call")).toThrow();
    root.replaceChildren();
    const { start } = await mountWithCalls([
      contact({ state: "active" }),
      contact({ login: "pending", displayLogin: "pending" }),
    ]);
    expect(
      [...root.querySelectorAll("button")].filter((b) => b.textContent === "Call"),
    ).toHaveLength(1);
    button("Call").click();
    expect(start).toHaveBeenCalledWith(["gaber"], "audio");
    button("Video").click();
    expect(start).toHaveBeenLastCalledWith(["gaber"], "video");
  });

  it("starts a group call with two or three ticked contacts", async () => {
    const people = ["a", "b", "c", "d"].map((l) =>
      contact({ login: l, displayLogin: l, state: "active" }),
    );
    const { start } = await mountWithCalls(people);
    expect(() => button("Group voice call")).toThrow();
    const boxes = () => [...root.querySelectorAll<HTMLInputElement>("input.call-pick")];
    expect(boxes()).toHaveLength(4);
    boxes()[0]!.click();
    boxes()[1]!.click();
    button("Group video call").click();
    expect(start).toHaveBeenCalledWith(["a", "b"], "video");
    boxes()[2]!.click();
    // Three others plus me is the R-B2-2 maximum of four.
    expect(boxes()[3]!.disabled).toBe(true);
  });
});
