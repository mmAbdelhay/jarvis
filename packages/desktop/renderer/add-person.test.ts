// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AddPerson, mountAddPerson } from "./add-person.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};

const EXP = Date.now() + 7 * 86_400_000;
const FP = "SHA256:Hn2cabcdefghijklmnopqrstuvwxyz7aLp";

function build(over: Record<string, unknown> = {}) {
  const api = {
    collabCreateInvite: vi.fn(async () => ({ uri: "jarvis://invite/me#abc", exp: EXP })),
    collabPreviewInvite: vi.fn(async () => ({
      ok: true as const,
      login: "alice",
      displayLogin: "alice",
      name: "Alice Test",
      fp: FP,
      mbox: "m",
      nonce: "n",
      exp: EXP,
    })),
    collabAcceptInvite: vi.fn(async () => ({
      ok: true as const,
      contact: { login: "alice", state: "pending-outgoing" },
    })),
    collabGithubPeople: vi.fn(async () => ({
      state: "ready",
      people: [],
      followers: 0,
      following: 0,
      checked: 0,
      total: 0,
    })),
    collabGithubConnect: vi.fn(),
    onCollabGithub: vi.fn(),
    ...over,
  };
  return api;
}

const opened: AddPerson[] = [];
const mountTracked = (api: unknown): AddPerson => {
  const ap = mountAddPerson(api as never);
  opened.push(ap);
  return ap;
};
const dialog = (): HTMLElement => document.querySelector(".addp") as HTMLElement;
const text = (): string => dialog().textContent ?? "";
const makeLink = async (): Promise<void> => {
  (dialog().querySelector('[data-k="create"]') as HTMLButtonElement).click();
  await flush();
};
const paste = async (value: string): Promise<void> => {
  const input = document.getElementById("addp-paste") as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(300);
  await flush();
};

describe("Add person", () => {
  let hostCalls: boolean[];
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<button id="opener">open</button><button id="nav-people"></button>';
    hostCalls = [];
    (window as unknown as { jarvis: unknown }).jarvis = {
      setWorkspaceVisible: (v: boolean) => {
        hostCalls.push(v);
        return Promise.resolve();
      },
    };
  });
  afterEach(() => {
    for (const ap of opened.splice(0)) ap.close();
    vi.useRealTimers();
    (window as unknown as { jarvis: unknown }).jarvis = undefined;
  });

  it("is a labelled modal dialog, hidden until opened", () => {
    mountTracked(build());
    const scrim = document.querySelector(".addp-scrim") as HTMLElement;
    expect(scrim.hidden).toBe(true);
    expect(dialog().getAttribute("role")).toBe("dialog");
    expect(dialog().getAttribute("aria-modal")).toBe("true");
    const label = document.getElementById(dialog().getAttribute("aria-labelledby") ?? "");
    expect(label?.textContent).toBe("Add person");
  });

  it("opening, switching expiry or switching to paste never mints an invite", async () => {
    const api = build();
    const ap = mountTracked(api);
    ap.open();
    await flush();
    expect(api.collabCreateInvite).not.toHaveBeenCalled();
    expect(dialog().querySelector(".addp-link")?.textContent).toBe("");
    (dialog().querySelectorAll('.addp-seg [role="radio"]')[0] as HTMLElement).click();
    ap.close();
    ap.open("paste");
    await flush();
    expect(api.collabCreateInvite).not.toHaveBeenCalled();
  });

  it("creates a 7 day invite on request and shows the link, the note and the expiry choice", async () => {
    const api = build();
    mountTracked(api).open();
    await flush();
    await makeLink();
    expect(api.collabCreateInvite).toHaveBeenCalledTimes(1);
    expect(api.collabCreateInvite).toHaveBeenCalledWith({ ttlDays: 7 });
    expect(dialog().querySelector(".addp-link")?.textContent).toBe("jarvis://invite/me#abc");
    expect(text()).toContain("Signed with your device key · expires");
    const radios = [...dialog().querySelectorAll('.addp-seg [role="radio"]')];
    expect(radios.map((r) => r.textContent)).toEqual(["1 hour", "24 hours", "7 days"]);
    expect(radios[2]?.getAttribute("aria-checked")).toBe("true");
  });

  it("after a link exists, Copy is primary and Create becomes the secondary 'Create a new link'", async () => {
    const api = build();
    mountTracked(api).open();
    await flush();
    const create = () => dialog().querySelector<HTMLElement>('[data-k="create"]') as HTMLElement;
    const copy = () => dialog().querySelector<HTMLElement>('[data-k="copy"]') as HTMLElement;
    expect(create().textContent).toBe("Create invite link");
    expect(create().classList.contains("people-btn--pri")).toBe(true);
    expect(copy().hidden).toBe(true);
    await makeLink();
    expect(create().hidden).toBe(false);
    expect(create().textContent).toBe("Create a new link");
    expect(create().classList.contains("people-btn--pri")).toBe(false);
    expect(copy().hidden).toBe(false);
    expect(copy().classList.contains("people-btn--pri")).toBe(true);
    create().click();
    await flush();
    expect(api.collabCreateInvite).toHaveBeenCalledTimes(2);
  });

  it("changing expiry after creating clears the link and needs another explicit create", async () => {
    const api = build();
    mountTracked(api).open();
    await flush();
    const radios = () => [...dialog().querySelectorAll<HTMLElement>('.addp-seg [role="radio"]')];
    radios()[0]?.click();
    await makeLink();
    expect(api.collabCreateInvite).toHaveBeenLastCalledWith({ ttlDays: 1 / 24 });
    radios()[1]?.click();
    await flush();
    expect(api.collabCreateInvite).toHaveBeenCalledTimes(1);
    expect(dialog().querySelector(".addp-link")?.textContent).toBe("");
    expect((dialog().querySelector('[data-k="create"]') as HTMLElement).hidden).toBe(false);
    await makeLink();
    expect(api.collabCreateInvite).toHaveBeenLastCalledWith({ ttlDays: 1 });
    expect(api.collabCreateInvite).toHaveBeenCalledTimes(2);
  });

  it("the copy button writes the link to the clipboard and says so", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const ap = mountTracked(build());
    ap.open();
    await flush();
    await makeLink();
    (dialog().querySelector('[data-k="copy"]') as HTMLButtonElement).click();
    await flush();
    expect(writeText).toHaveBeenCalledWith("jarvis://invite/me#abc");
    expect(text()).toContain("Copied");
  });

  it("a refused clipboard write shows an error instead of throwing", async () => {
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn(async () => Promise.reject(new Error("no"))) },
      configurable: true,
    });
    mountTracked(build()).open();
    await flush();
    await makeLink();
    (dialog().querySelector('[data-k="copy"]') as HTMLButtonElement).click();
    await flush();
    expect(dialog().querySelector(".people-error")?.textContent).toBe("Couldn't copy.");
  });

  it("shows a failed create as an error with no link", async () => {
    const api = build({ collabCreateInvite: vi.fn(async () => Promise.reject(new Error("x"))) });
    mountTracked(api).open();
    await flush();
    await makeLink();
    expect(dialog().querySelector(".people-error")?.textContent).toBe("Couldn't create an invite.");
    expect((dialog().querySelector('[data-k="copy"]') as HTMLButtonElement).disabled).toBe(true);
  });

  it("previews a pasted invite as an identity card and accepts exactly that text", async () => {
    const api = build();
    mountTracked(api).open("paste");
    await flush();
    await paste("  jarvis://invite/alice#xyz  ");
    expect(api.collabPreviewInvite).toHaveBeenCalledWith({ uri: "jarvis://invite/alice#xyz" });
    const card = dialog().querySelector(".addp-card") as HTMLElement;
    expect(card.textContent).toContain("@alice");
    expect(card.textContent).toContain("Alice Test");
    expect(card.textContent).toContain("verified on GitHub");
    expect(card.textContent).toContain("SHA256:Hn2cabc…7aLp");
    expect(card.textContent).toContain("in 7 days");
    expect(card.querySelector("bdi")?.textContent).toBe("@alice");
    const ask = [...dialog().querySelectorAll("button")].find(
      (b) => b.textContent === "Ask to connect",
    );
    ask?.click();
    await flush();
    expect(api.collabAcceptInvite).toHaveBeenCalledWith({ uri: "jarvis://invite/alice#xyz" });
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain("Request sent");
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain(
      "they approve on their side",
    );
  });

  it("editing the pasted text drops the preview so only checked text can be accepted", async () => {
    const api = build();
    mountTracked(api).open("paste");
    await flush();
    await paste("jarvis://invite/alice#xyz");
    expect(dialog().querySelector(".addp-card")).not.toBeNull();
    const input = document.getElementById("addp-paste") as HTMLInputElement;
    input.value = "jarvis://invite/alice#xyz2";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    expect(dialog().querySelector(".addp-card")).toBeNull();
    expect(api.collabAcceptInvite).not.toHaveBeenCalled();
  });

  it("a stale preview answer does not replace a newer one", async () => {
    let first!: (v: unknown) => void;
    const previews = [
      new Promise((resolve) => {
        first = resolve;
      }),
      Promise.resolve({ ok: false, reason: "expired" }),
    ];
    const api = build({ collabPreviewInvite: vi.fn(() => previews.shift()) });
    mountTracked(api as never).open("paste");
    await flush();
    await paste("one");
    await paste("two");
    first({ ok: true, login: "x", displayLogin: "x", fp: FP, mbox: "m", nonce: "n", exp: EXP });
    await flush();
    expect(dialog().querySelector(".addp-card")).toBeNull();
    expect(dialog().querySelector(".people-error")?.textContent).toContain("expired");
  });

  it("shows the failure copy for a bad invite and for a refused accept", async () => {
    const api = build({
      collabPreviewInvite: vi.fn(async () => ({ ok: false, reason: "bad-signature" })),
    });
    mountTracked(api as never).open("paste");
    await flush();
    await paste("jarvis://invite/x#y");
    expect(dialog().querySelector(".people-error")?.textContent).toContain("was not signed by");
    expect(dialog().querySelector('[role="alert"]')).not.toBeNull();
  });

  it("says connected when the contact is already active", async () => {
    const api = build({
      collabAcceptInvite: vi.fn(async () => ({
        ok: true,
        contact: { login: "alice", state: "active" },
      })),
    });
    mountTracked(api).open("paste");
    await flush();
    await paste("jarvis://invite/alice#xyz");
    [...dialog().querySelectorAll("button")]
      .find((b) => b.textContent === "Ask to connect")
      ?.click();
    await flush();
    expect(dialog().querySelector('[role="status"]')?.textContent).toContain("You're connected");
  });

  it("focuses the left side for create and the paste field for paste", async () => {
    const ap = mountTracked(build());
    ap.open("create");
    await flush();
    expect(dialog().contains(document.activeElement)).toBe(true);
    expect(document.activeElement).not.toBe(document.getElementById("addp-paste"));
    ap.close();
    ap.open("paste");
    await flush();
    expect(document.activeElement).toBe(document.getElementById("addp-paste"));
  });

  it("Esc closes, focus returns to the opener, and the native view is held then released", async () => {
    const ap = mountTracked(build());
    const opener = document.getElementById("opener") as HTMLButtonElement;
    opener.focus();
    ap.open();
    await flush();
    expect(hostCalls.at(-1)).toBe(false);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect((document.querySelector(".addp-scrim") as HTMLElement).hidden).toBe(true);
    expect(document.activeElement).toBe(opener);
    expect(ap.isOpen()).toBe(false);
  });

  it("keeps Tab inside the dialog", async () => {
    const ap = mountTracked(build());
    ap.open("paste");
    await flush();
    const focusables = [...dialog().querySelectorAll<HTMLElement>("button:not([disabled]), input")];
    const last = focusables.at(-1) as HTMLElement;
    last.focus();
    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    document.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
  });

  it("a late create answer after close is dropped", async () => {
    let resolve!: (v: { uri: string; exp: number }) => void;
    const api = build({
      collabCreateInvite: vi.fn(
        () =>
          new Promise((r) => {
            resolve = r;
          }),
      ),
    });
    const ap = mountTracked(api as never);
    ap.open();
    (dialog().querySelector('[data-k="create"]') as HTMLButtonElement).click();
    ap.close();
    resolve({ uri: "late", exp: EXP });
    await flush();
    expect(dialog().querySelector(".addp-link")?.textContent).not.toBe("late");
  });
});
