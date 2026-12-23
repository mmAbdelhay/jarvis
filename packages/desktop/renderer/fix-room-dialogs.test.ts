// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MESSAGES } from "../src/messages.js";
import {
  type FixApi,
  forgetPushOutcomes,
  noteFixConnect,
  openConnectPicker,
  openFixRoomDialog,
  pushOutcomeText,
  pushRequestCard,
} from "./fix-room-dialogs.js";

const flush = async (): Promise<void> => {
  for (let i = 0; i < 15; i++) await Promise.resolve();
};

const member = (login: string, over: Record<string, unknown> = {}) => ({
  login,
  reason: "reviewer",
  role: "ok",
  checked: true,
  ...over,
});

const options = (over: Record<string, unknown> = {}) => ({
  sessions: [
    {
      id: "s1",
      label: "api",
      owner: "jarvis",
      state: "waiting",
      agoMs: 12 * 60_000,
      branch: "fix/a",
    },
    { id: "s2", label: "notes", owner: "terminal", state: "running", agoMs: 3 * 60_000 },
    { id: "s3", label: "tests", owner: "jarvis", state: "running", agoMs: 60_000, branch: "x" },
  ],
  accounts: [
    { agentId: "a1", label: "Home", isDefault: true },
    { agentId: "a2", label: "work", isDefault: false },
  ],
  defaultWorktree: "fix/login-bug",
  brief: "Read the findings in the room.",
  ...over,
});

function build(over: Record<string, unknown> = {}) {
  const api = {
    fixroomOpenOptions: vi.fn(async () => ({
      members: [
        member("gaber"),
        member("noor", { reason: "in-thread", role: "needs-agent-chat", checked: false }),
        member("lina", { reason: "added", role: "not-in-chat", checked: false }),
      ],
    })),
    fixroomOpen: vi.fn(async () => ({ team: "j-0123456789ab" })),
    fixroomConnectOptions: vi.fn(async () => options()),
    fixroomConnect: vi.fn(async () => ({ sessionId: "s1", phase: "started" })),
    fixroomDecidePush: vi.fn(async () => ({ ok: true })),
    collabProjects: vi.fn(async () => [{ name: "api", key: "github.com/acme/api" }]),
    collabSetRole: vi.fn(async () => undefined),
    ...over,
  };
  return api as unknown as FixApi & typeof api;
}

const text = (): string => document.body.textContent ?? "";
const button = (label: string): HTMLButtonElement => {
  const b = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find((x) =>
    (x.textContent ?? "").trim().startsWith(label),
  );
  if (b === undefined) throw new Error(`no button ${label}`);
  return b;
};
const T = MESSAGES.fixRoomUi("en");

beforeEach(() => {
  document.body.innerHTML = "";
  forgetPushOutcomes();
});
afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("open dialog", () => {
  const start = async (api: FixApi, over: Record<string, unknown> = {}) => {
    const fail = vi.fn();
    const onOpened = vi.fn();
    openFixRoomDialog(api, {
      conv: "d1",
      root: "m1",
      repo: "acme/api",
      number: 412,
      fail,
      onOpened,
      ...over,
    });
    await flush();
    return { fail, onOpened };
  };

  it("says it only works while your Jarvis is online, and names the room", async () => {
    await start(build());
    expect(text()).toContain("Works only while your Jarvis is online.");
    expect(text()).toContain("Open fix room for acme/api#412");
  });

  it("not-in-chat rows cannot be checked", async () => {
    await start(build());
    const row = [...document.querySelectorAll<HTMLElement>(".fixroom-member")].find((r) =>
      r.textContent?.includes("@lina"),
    );
    const box = row?.querySelector<HTMLInputElement>("input[type=checkbox]");
    expect(box?.disabled).toBe(true);
    expect(box?.checked).toBe(false);
    expect(row?.textContent).toContain("not in this chat");
    box?.click();
    expect(box?.checked).toBe(false);
  });

  it("creates the room with only the checked members", async () => {
    const api = build();
    const { onOpened } = await start(api);
    button("Create room").click();
    await flush();
    expect(api.fixroomOpen).toHaveBeenCalledWith({
      conv: "d1",
      root: "m1",
      members: ["gaber"],
    });
    expect(onOpened).toHaveBeenCalledWith("j-0123456789ab");
  });

  it("Raise role… asks first, then raises the role on the project the repo belongs to", async () => {
    const api = build();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    await start(api);
    button("Raise role…").click();
    await flush();
    expect(confirm).toHaveBeenCalledOnce();
    expect(api.collabSetRole).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    button("Raise role…").click();
    await flush();
    expect(api.collabSetRole).toHaveBeenCalledWith({
      login: "noor",
      projectId: "github.com/acme/api",
      role: "agent-chat",
    });
  });

  it("shows a typed error line and never the raw error", async () => {
    const api = build({ fixroomOpen: vi.fn(async () => ({ error: "members-changed" })) });
    await start(api);
    button("Create room").click();
    await flush();
    expect(text()).toContain(T.connectError("members-changed"));
    expect(text()).not.toContain("members-changed");
  });

  it("reports a refused options read through fail and closes", async () => {
    const api = build({ fixroomOpenOptions: vi.fn(async () => ({ error: "not-tracked" })) });
    const { fail } = await start(api);
    expect(fail).toHaveBeenCalledWith(T.connectError("not-tracked"));
    expect(document.querySelector(".fixroom-dialog")).toBeNull();
  });
});

describe("connect picker", () => {
  const start = async (api: FixApi) => {
    const fail = vi.fn();
    const onConnected = vi.fn();
    openConnectPicker(api, {
      team: "j-0123456789ab",
      title: "Fix · acme/api#412",
      fail,
      onConnected,
    });
    await flush();
    return { fail, onConnected };
  };

  it("labels sessions name · branch · age, with a terminal badge", async () => {
    await start(build());
    expect(text()).toContain("api · fix/a · 12m ago");
    const row = [...document.querySelectorAll<HTMLOptionElement>("option")].find((o) =>
      o.textContent?.startsWith("notes"),
    );
    expect(row?.textContent).toContain("terminal");
  });

  it("picker refuses to submit with no target", async () => {
    const api = build({
      fixroomConnectOptions: vi.fn(async () => options({ sessions: [] })),
    });
    await start(api);
    // With nothing to resume the picker starts on "new"; choosing "existing" leaves no target.
    (document.querySelector("input[value=existing]") as HTMLInputElement).click();
    button("Connect").click();
    await flush();
    expect(api.fixroomConnect).not.toHaveBeenCalled();
    expect(text()).toContain(T.noTarget);
  });

  it("marks the default account and does not gate it", async () => {
    await start(build());
    (document.querySelector("input[value=new]") as HTMLInputElement).click();
    const opts = [...document.querySelectorAll<HTMLOptionElement>(".fixroom-account option")];
    expect(opts.map((o) => o.textContent)).toEqual(["Home (default)", "work"]);
    expect(opts.every((o) => !o.disabled)).toBe(true);
    expect(text()).not.toContain("needs room access");
  });

  it("asks before restarting a Jarvis-owned session, then connects it", async () => {
    const api = build();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { onConnected } = await start(api);
    button("Connect").click();
    await flush();
    expect(confirm).toHaveBeenCalledWith("Restart into room (keeps context)?");
    expect(api.fixroomConnect).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    button("Connect").click();
    await flush();
    expect(api.fixroomConnect).toHaveBeenCalledWith({
      team: "j-0123456789ab",
      target: { kind: "existing", sessionId: "s1" },
    });
    expect(onConnected).toHaveBeenCalled();
  });

  it("does not ask about a terminal session, and shows the quit-it wording", async () => {
    const api = build({
      fixroomConnect: vi.fn(async () => ({ sessionId: "s2", phase: "waiting-exit" })),
    });
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
    await start(api);
    const sel = document.querySelector(".fixroom-session") as HTMLSelectElement;
    sel.value = "s2";
    sel.dispatchEvent(new Event("change"));
    expect(text()).toContain(T.quitTitle);
    button("Connect").click();
    await flush();
    expect(confirm).not.toHaveBeenCalled();
    expect(text()).toContain(T.phaseWaitingExit);
  });

  it("shows the idle phase for a busy session", async () => {
    const api = build({
      fixroomConnect: vi.fn(async () => ({ sessionId: "s3", phase: "waiting-idle" })),
    });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await start(api);
    const sel = document.querySelector(".fixroom-session") as HTMLSelectElement;
    sel.value = "s3";
    sel.dispatchEvent(new Event("change"));
    expect(text()).toContain(T.busy);
    button("Connect").click();
    await flush();
    expect(text()).toContain(T.phaseWaitingIdle);
  });

  it("sends the edited brief for a new session", async () => {
    const api = build();
    await start(api);
    (document.querySelector("input[value=new]") as HTMLInputElement).click();
    const brief = document.querySelector(".fixroom-brief") as HTMLTextAreaElement;
    expect(brief.value).toBe("Read the findings in the room.");
    brief.value = "Only fix #3.";
    (document.querySelector(".fixroom-account") as HTMLSelectElement).value = "a2";
    button("Connect").click();
    await flush();
    expect(api.fixroomConnect).toHaveBeenCalledWith({
      team: "j-0123456789ab",
      target: { kind: "new", agentId: "a2", worktree: "fix/login-bug", brief: "Only fix #3." },
    });
  });

  it("names the field that is missing and hints the worktree name", async () => {
    const api = build({
      fixroomConnectOptions: vi.fn(async () => options({ defaultWorktree: "" })),
    });
    await start(api);
    (document.querySelector("input[value=new]") as HTMLInputElement).click();
    const wt = document.querySelector(".fixroom-worktree") as HTMLInputElement;
    expect(wt.placeholder).toBe("e.g. fix-api-7");
    button("Connect").click();
    await flush();
    expect(text()).toContain("Enter a worktree name");
    expect(api.fixroomConnect).not.toHaveBeenCalled();
    wt.value = "fix-api-7";
    (document.querySelector(".fixroom-brief") as HTMLTextAreaElement).value = "";
    button("Connect").click();
    await flush();
    expect(text()).toContain("Write a brief");
    expect(MESSAGES.fixRoomUi("ar").needWorktree).toBe("أدخل اسم شجرة العمل");
  });

  it("shows an error line for unknown-transcript and every connect code", async () => {
    const api = build({ fixroomConnect: vi.fn(async () => ({ error: "unknown-transcript" })) });
    vi.spyOn(window, "confirm").mockReturnValue(true);
    await start(api);
    button("Connect").click();
    await flush();
    expect(text()).toContain(T.connectError("unknown-transcript"));
    expect(text()).not.toContain("unknown-transcript");
    for (const code of [
      "unknown-transcript",
      "not-claude",
      "session-live",
      "rooms-off",
      "no-checkout",
      "start-failed",
      "kill-timeout",
      "cancelled",
      "fork-pr",
      "pr-head-unknown",
      "pr-head-mismatch",
      "branch-diverged",
      "worktree-dirty",
      "fetch-failed",
      "invalid-branch",
      "open-failed",
      "not-signed-in",
    ]) {
      expect(T.connectError(code), code).not.toBe(MESSAGES.fixRoomUi("en").connectError("zzz"));
      expect(MESSAGES.fixRoomUi("ar").connectError(code), `ar ${code}`).not.toBe(
        MESSAGES.fixRoomUi("ar").connectError("zzz"),
      );
    }
    expect(T.connectError("fork-pr")).toBe("Fork PRs aren't supported yet");
    expect(T.connectError("pr-head-mismatch")).toBe("The PR moved — refresh and try again");
  });
});

describe("push request card", () => {
  const req = (over: Record<string, unknown> = {}) => ({
    id: "r".repeat(8),
    team: "j-0123456789ab",
    sessionId: "s1",
    agent: "you-agent",
    branch: "fix/login-bug",
    head: "c04e8aa1234567890",
    commits: 3,
    tasks: [3, 5],
    at: 1,
    text: "x",
    ...over,
  });

  it("says what is asked, with Push and Not yet, and Push pushes", async () => {
    const api = build();
    const fail = vi.fn();
    const card = pushRequestCard(api, req(), { fail, onDecided: vi.fn() });
    document.body.append(card);
    expect(card.textContent).toContain(
      "you-agent wants to push 3 commits to fix/login-bug (fixes #3, #5)",
    );
    (card.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    await flush();
    expect(api.fixroomDecidePush).toHaveBeenCalledWith({ id: "r".repeat(8), push: true });
    expect(card.textContent).toContain("Pushed c04e8aa · re-check asked");
    expect(card.querySelector("button")).toBeNull();
  });

  it("shows a typed message when the push moved or was refused", async () => {
    const api = build({
      fixroomDecidePush: vi.fn(async () => ({ error: "moved", reason: "secret detail" })),
    });
    const card = pushRequestCard(api, req(), { fail: vi.fn(), onDecided: vi.fn() });
    document.body.append(card);
    (card.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    await flush();
    expect(card.textContent).toContain("New commits since the request — Jarvis will ask again");
    expect(card.textContent).not.toContain("secret detail");
    const refused = MESSAGES.fixRoomUi("en").pushError("rejected");
    expect(refused).toBe("GitHub refused the push (someone pushed first?)");
  });

  it("Not yet declines without pushing", async () => {
    const api = build();
    const card = pushRequestCard(api, req(), { fail: vi.fn(), onDecided: vi.fn() });
    document.body.append(card);
    (card.querySelector(".fixroom-push-no") as HTMLButtonElement).click();
    await flush();
    expect(api.fixroomDecidePush).toHaveBeenCalledWith({ id: "r".repeat(8), push: false });
    expect(card.textContent).not.toContain("Pushed");
  });
});

describe("push outcomes survive a redraw", () => {
  const req = {
    id: "slowpush1",
    agent: "you-agent",
    branch: "fix/a",
    head: "c04e8aa1234567890",
    commits: 2,
    tasks: [1],
  };
  const slow = () => {
    let settle: (v: unknown) => void = () => undefined;
    const api = build({
      fixroomDecidePush: vi.fn(
        () =>
          new Promise((resolve) => {
            settle = resolve;
          }),
      ),
    });
    return { api, settle: (v: unknown) => settle(v) };
  };

  it("shows Pushed … on the redrawn card when the answer comes after the list changed", async () => {
    const { api, settle } = slow();
    const fail = vi.fn();
    const first = pushRequestCard(api, req, { fail, onDecided: vi.fn() });
    document.body.append(first);
    (first.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    // The pending list changed while Jarvis pushes: the card is drawn again from scratch.
    first.remove();
    const again = pushRequestCard(api, req, { fail, onDecided: vi.fn() });
    document.body.append(again);
    expect((again.querySelector(".fixroom-push-go") as HTMLButtonElement).disabled).toBe(true);
    settle({ ok: true });
    await flush();
    expect(again.textContent).toContain("Pushed c04e8aa · re-check asked");
    expect(pushOutcomeText("slowpush1")).toBe("Pushed c04e8aa · re-check asked");
    expect(fail).not.toHaveBeenCalled();
  });

  it("says GitHub refused and offers the buttons again, also through fail", async () => {
    const { api, settle } = slow();
    const fail = vi.fn();
    const card = pushRequestCard(api, req, { fail, onDecided: vi.fn() });
    document.body.append(card);
    (card.querySelector(".fixroom-push-go") as HTMLButtonElement).click();
    card.remove();
    const again = pushRequestCard(api, req, { fail, onDecided: vi.fn() });
    document.body.append(again);
    settle({ error: "rejected", reason: "remote: secret" });
    await flush();
    expect(again.textContent).toContain("GitHub refused the push (someone pushed first?)");
    expect(again.textContent).not.toContain("secret");
    expect((again.querySelector(".fixroom-push-go") as HTMLButtonElement).disabled).toBe(false);
    expect(fail).toHaveBeenCalledWith("GitHub refused the push (someone pushed first?)");
  });
});

describe("connect result reaches the waiting picker", () => {
  const waiting = async (phase: string) => {
    const api = build({
      fixroomConnect: vi.fn(async () => ({ sessionId: "s2", phase })),
    });
    openConnectPicker(api, { team: "j-0123456789ab", title: "Fix", fail: vi.fn() });
    await flush();
    const sel = document.querySelector(".fixroom-session") as HTMLSelectElement;
    sel.value = "s2";
    sel.dispatchEvent(new Event("change"));
    button("Connect").click();
    await flush();
  };

  it("closes on success", async () => {
    await waiting("waiting-exit");
    expect(text()).toContain(T.phaseWaitingExit);
    expect(noteFixConnect({ sessionId: "s2" })).toBe(true);
    expect(document.querySelector(".fixroom-picker")).toBeNull();
  });

  it("shows the typed error and lets the person try again", async () => {
    await waiting("waiting-idle");
    expect(noteFixConnect({ sessionId: "s2", error: "kill-timeout" })).toBe(true);
    expect(text()).toContain(T.connectError("kill-timeout"));
    expect(button("Connect").disabled).toBe(false);
  });

  it("is not consumed when no picker waits", () => {
    expect(noteFixConnect({ sessionId: "nobody", error: "start-failed" })).toBe(false);
  });
});

describe("picker and dialog details", () => {
  it("defaults to a new session when there is none to resume", async () => {
    const api = build({ fixroomConnectOptions: vi.fn(async () => options({ sessions: [] })) });
    openConnectPicker(api, { team: "j-0123456789ab", title: "Fix", fail: vi.fn() });
    await flush();
    expect((document.querySelector("input[value=new]") as HTMLInputElement).checked).toBe(true);
    button("Connect").click();
    await flush();
    expect(api.fixroomConnect).toHaveBeenCalledWith({
      team: "j-0123456789ab",
      target: {
        kind: "new",
        agentId: "a1",
        worktree: "fix/login-bug",
        brief: "Read the findings in the room.",
      },
    });
  });

  it("labels us PR author only when our own gh data says so", async () => {
    const api = build({
      fixroomOpenOptions: vi.fn(async () => ({ self: "author", members: [member("gaber")] })),
    });
    openFixRoomDialog(api, {
      conv: "d1",
      root: "m1",
      repo: "acme/api",
      number: 412,
      fail: vi.fn(),
      onOpened: vi.fn(),
    });
    await flush();
    expect(text()).toContain("You · PR author · host");
    expect(MESSAGES.fixRoomUi("ar").reason("first-tracker")).toBe("أول من تتبّع");
  });

  it("localises the host chip and offers + Add a contact", async () => {
    const addContact = vi.fn();
    openFixRoomDialog(build(), {
      conv: "d1",
      root: "m1",
      repo: "acme/api",
      number: 412,
      fail: vi.fn(),
      onOpened: vi.fn(),
      addContact,
    });
    await flush();
    // The fixture's options carry no `self`: we host as whoever tracked first, not as the author.
    expect(text()).toContain(`· ${T.reason("first-tracker")} · ${T.hostChip}`);
    expect(text()).not.toContain("PR author");
    button("+ Add a contact").click();
    expect(addContact).toHaveBeenCalled();
  });
});
