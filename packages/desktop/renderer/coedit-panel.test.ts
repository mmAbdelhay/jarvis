// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CoeditStatus } from "../src/core/collab-coedit.js";
import { renderCoeditPanel } from "./coedit-panel.js";

type Api = Parameters<typeof renderCoeditPanel>[1];

const EMPTY: CoeditStatus = { owned: [], joined: [], invitations: [] };

function makeApi(status: CoeditStatus = EMPTY) {
  let push: ((s: CoeditStatus) => void) | undefined;
  const api = {
    coeditStatus: vi.fn(async () => status),
    coeditStart: vi.fn(
      async (_i: { project: string; files: string[] | "open" }) =>
        ({ ok: true, sid: "s1" }) as { ok: true; sid: string } | { ok: false; reason: string },
    ),
    coeditInvite: vi.fn(
      async (_i: { sid: string; login: string }) =>
        ({ ok: true }) as { ok: true } | { ok: false; reason: string },
    ),
    coeditKick: vi.fn(async (_i: { sid: string; login: string }) => ({ ok: true })),
    coeditEnd: vi.fn(async (_i: { sid: string }) => ({ ok: true })),
    coeditJoin: vi.fn(
      async (_i: { sid: string }) => ({ ok: true }) as { ok: true } | { ok: false; reason: string },
    ),
    coeditLeave: vi.fn(async (_i: { sid: string }) => ({ ok: true })),
    coeditOpen: vi.fn(
      async (_i: { sid: string; file: string }) =>
        ({ ok: true }) as { ok: true } | { ok: false; reason: string },
    ),
    collabProjects: vi.fn(async () => [
      { name: "app", key: "github.com/o/app" },
      { name: "nokey" },
    ]),
    onCoedit: vi.fn((cb: (s: CoeditStatus) => void) => {
      push = cb;
    }),
  };
  return { api: api as unknown as Api & typeof api, push: (s: CoeditStatus) => push?.(s) };
}

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const owned: CoeditStatus = {
  owned: [
    {
      sid: "s1",
      project: "app",
      projectKey: "github.com/o/app",
      files: ["src/a.ts", "b.md"],
      participants: [
        { login: "bob", state: "joined", color: 1 },
        { login: "carol", state: "invited", color: 2 },
      ],
      conflicts: ["b.md"],
      problems: [],
    },
  ],
  joined: [],
  invitations: [],
};

let root: HTMLElement;
let dispose: (() => void) | undefined;
beforeEach(() => {
  root = document.createElement("section");
  document.body.append(root);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  root.remove();
});

function buttonNamed(label: string, scope: ParentNode = root): HTMLButtonElement {
  const b = [...scope.querySelectorAll("button")].find((x) => x.textContent === label);
  if (b === undefined) throw new Error(`no button ${label}`);
  return b;
}

describe("Live session panel", () => {
  it("starts a session for a keyed project with the files open in the editor", async () => {
    const { api } = makeApi();
    dispose = renderCoeditPanel(root, api);
    await flush();
    const select = root.querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.value)).toEqual(["app"]);
    buttonNamed("Start live session").click();
    await flush();
    expect(api.coeditStart).toHaveBeenCalledWith({ project: "app", files: "open" });
  });

  it("starts with an explicit list of paths, one per line", async () => {
    const { api } = makeApi();
    dispose = renderCoeditPanel(root, api);
    await flush();
    const area = root.querySelector("textarea") as HTMLTextAreaElement;
    area.value = " src/a.ts \n\n b.md";
    area.dispatchEvent(new Event("input"));
    buttonNamed("Start live session").click();
    await flush();
    expect(api.coeditStart).toHaveBeenCalledWith({ project: "app", files: ["src/a.ts", "b.md"] });
  });

  it("gives the project select, the paths box and the invite input the themed class (UI-9)", async () => {
    const { api } = makeApi(owned);
    dispose = renderCoeditPanel(root, api);
    await flush();
    const controls = [...root.querySelectorAll("select, input, textarea")];
    expect(controls.map((c) => c.tagName).sort()).toEqual(["INPUT", "SELECT", "TEXTAREA"]);
    for (const c of controls) expect(c.classList.contains("collab-control")).toBe(true);
  });

  it("shows why a start was refused", async () => {
    const { api } = makeApi();
    api.coeditStart.mockResolvedValueOnce({ ok: false, reason: "already-sharing" });
    dispose = renderCoeditPanel(root, api);
    await flush();
    buttonNamed("Start live session").click();
    await flush();
    expect(root.textContent).toContain("already being shared");
  });

  it("tells the owner what an unanswered invitation needs", async () => {
    const o = owned.owned[0] as CoeditStatus["owned"][number];
    const { api } = makeApi({
      ...owned,
      owned: [
        {
          ...o,
          participants: [
            { login: "bob", state: "invited", color: 1, unanswered: true },
            { login: "carol", state: "invited", color: 2 },
          ],
        },
      ],
    });
    dispose = renderCoeditPanel(root, api);
    await flush();
    const rowOf = (login: string) =>
      [...root.querySelectorAll(".settings-row")].find((r) => r.textContent?.includes(login));
    expect(rowOf("@bob")?.textContent).toContain(
      "invited — @bob must allow you (chat) on this project to see invites",
    );
    expect(rowOf("@carol")?.textContent).not.toContain("must allow");
  });

  it("lists an owned session's files, participants and conflicts with invite, kick and end", async () => {
    const { api } = makeApi(owned);
    dispose = renderCoeditPanel(root, api);
    await flush();
    expect(root.textContent).toContain("src/a.ts");
    expect(root.textContent).toContain("@bob");
    expect(root.textContent).toContain("invited");
    expect(root.textContent).toContain("Changed on disk: b.md");
    const bobRow = [...root.querySelectorAll(".settings-row")].find((r) =>
      r.textContent?.includes("@bob"),
    ) as HTMLElement;
    buttonNamed("Kick", bobRow).click();
    await flush();
    expect(api.coeditKick).toHaveBeenCalledWith({ sid: "s1", login: "bob" });

    const input = root.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = "dave";
    input.dispatchEvent(new Event("input"));
    buttonNamed("Invite").click();
    await flush();
    expect(api.coeditInvite).toHaveBeenCalledWith({ sid: "s1", login: "dave" });

    buttonNamed("End session").click();
    await flush();
    expect(api.coeditEnd).toHaveBeenCalledWith({ sid: "s1" });
  });

  it("says when the owner's own edits were not shared", async () => {
    const first = owned.owned[0] as CoeditStatus["owned"][number];
    const { api } = makeApi({
      ...owned,
      owned: [{ ...first, problems: [{ file: "src/a.ts", reason: "too-large" }] }],
    });
    dispose = renderCoeditPanel(root, api);
    await flush();
    expect(root.textContent).toContain("Some edits weren't shared: src/a.ts (too large)");
  });

  it("refuses to send an invite for something that is not a GitHub login", async () => {
    const { api } = makeApi(owned);
    dispose = renderCoeditPanel(root, api);
    await flush();
    const input = root.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = "not a login!";
    input.dispatchEvent(new Event("input"));
    buttonNamed("Invite").click();
    await flush();
    expect(api.coeditInvite).not.toHaveBeenCalled();
    expect(root.textContent).toContain("GitHub login");
  });

  it("shows an invite refusal reason", async () => {
    const { api } = makeApi(owned);
    api.coeditInvite.mockResolvedValueOnce({ ok: false, reason: "no-role" });
    dispose = renderCoeditPanel(root, api);
    await flush();
    const input = root.querySelector('input[type="text"]') as HTMLInputElement;
    input.value = "dave";
    input.dispatchEvent(new Event("input"));
    buttonNamed("Invite").click();
    await flush();
    expect(root.textContent).toContain("live-edit role");
  });

  it("joins an invitation and leaves a joined session", async () => {
    const { api, push } = makeApi({
      owned: [],
      joined: [],
      invitations: [
        {
          sid: "s9",
          owner: "alice",
          projectKey: "github.com/o/app",
          files: ["a.ts"],
          expiresAt: Date.now() + 60_000,
        },
      ],
    });
    dispose = renderCoeditPanel(root, api);
    await flush();
    expect(root.textContent).toContain("@alice");
    buttonNamed("Join").click();
    await flush();
    expect(api.coeditJoin).toHaveBeenCalledWith({ sid: "s9" });

    push({
      owned: [],
      joined: [
        {
          sid: "s9",
          owner: "alice",
          me: "bob",
          projectKey: "github.com/o/app",
          files: ["a.ts"],
          color: 1,
          peers: [{ login: "alice", color: 0 }],
          ready: true,
          problems: [{ file: "a.ts", reason: "unsynced" }],
        },
      ],
      invitations: [],
    });
    expect(root.textContent).toContain("Editing with @alice");
    expect(root.textContent).toContain("Edits waiting: a.ts (not taken by the owner");
    buttonNamed("Leave").click();
    await flush();
    expect(api.coeditLeave).toHaveBeenCalledWith({ sid: "s9" });
  });

  it("lists the owner and the other participants as also here, never this laptop (UI-5)", async () => {
    const { api } = makeApi({
      owned: [],
      joined: [
        {
          sid: "s9",
          owner: "alice",
          me: "bob",
          projectKey: "github.com/o/app",
          files: ["a.ts"],
          color: 1,
          peers: [
            { login: "Bob", color: 1 },
            { login: "alice", color: 0 },
            { login: "carol", color: 2 },
          ],
          ready: true,
          problems: [],
        },
      ],
      invitations: [],
    });
    dispose = renderCoeditPanel(root, api);
    await flush();
    const note = [...root.querySelectorAll(".settings-note")].find((n) =>
      n.textContent?.startsWith("Also here"),
    );
    expect(note?.textContent).toBe("Also here: @alice, @carol");
  });

  it("opens a shared file in the editor from its name, with a hint when it can't (UX-6)", async () => {
    const { api } = makeApi({
      owned: [],
      joined: [
        {
          sid: "s9",
          owner: "alice",
          me: "bob",
          projectKey: "github.com/o/app",
          files: ["src/a.ts", "b.md"],
          color: 1,
          peers: [],
          ready: true,
          problems: [],
        },
      ],
      invitations: [],
    });
    dispose = renderCoeditPanel(root, api);
    await flush();
    buttonNamed("src/a.ts").click();
    await flush();
    expect(api.coeditOpen).toHaveBeenCalledWith({ sid: "s9", file: "src/a.ts" });
    expect(root.textContent).not.toContain("Open Jarvis's editor");

    api.coeditOpen.mockResolvedValueOnce({ ok: false, reason: "failed" });
    buttonNamed("b.md").click();
    await flush();
    expect(api.coeditOpen).toHaveBeenLastCalledWith({ sid: "s9", file: "b.md" });
    expect(root.textContent).toContain(
      "Couldn't open it. Open Jarvis's editor; shared files open automatically.",
    );
  });

  it("shows a join refusal", async () => {
    const { api } = makeApi({
      owned: [],
      joined: [],
      invitations: [
        { sid: "s9", owner: "alice", projectKey: "k/a", files: [], expiresAt: Date.now() + 1 },
      ],
    });
    api.coeditJoin.mockResolvedValueOnce({ ok: false, reason: "no-local-project" });
    dispose = renderCoeditPanel(root, api);
    await flush();
    buttonNamed("Join").click();
    await flush();
    expect(root.textContent).toContain("checkout of this project");
  });

  it("renders hostile logins and paths as inert, cleaned text", async () => {
    const { api, push } = makeApi();
    dispose = renderCoeditPanel(root, api);
    await flush();
    push({
      owned: [],
      joined: [],
      invitations: [
        {
          sid: "s9",
          owner: "ev\u202Eil",
          projectKey: "<img src=x onerror=alert(1)>",
          files: ["<b>x</b>"],
          expiresAt: Date.now() + 1,
        },
      ],
    });
    expect(root.querySelector("img")).toBeNull();
    expect(root.querySelector("b")).toBeNull();
    expect(root.textContent).toContain("@evil");
    expect(root.textContent).not.toContain("\u202E");
    expect(root.textContent).toContain("<img src=x onerror=alert(1)>");
  });

  it("stops rendering once disposed", async () => {
    const { api, push } = makeApi();
    dispose = renderCoeditPanel(root, api);
    await flush();
    dispose();
    dispose = undefined;
    const before = root.innerHTML;
    push(owned);
    expect(root.innerHTML).toBe(before);
  });
});
