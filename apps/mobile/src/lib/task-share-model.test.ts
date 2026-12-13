import type { Point } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import {
  assignOptions,
  cardFrom,
  failureText,
  controlsFor,
  filterTasks,
  openSharedCount,
  ownerOptions,
  parseShareInfo,
  parseShares,
  parseShareTargets,
  parseSources,
  parseTaskView,
  parseTaskViews,
  pickConversation,
  refusalOf,
  type ShareInfo,
  shareArgs,
  shareChips,
  shareFor,
  shareOutcome,
  sharedGroups,
  type TaskView,
  taskCardModel,
  taskFilterCount,
  turnLine,
  withAssignee,
} from "./task-share-model";

const share = (over: Partial<ShareInfo> = {}): ShareInfo => ({
  taskId: "t1",
  role: "owner",
  owner: "me-login",
  state: "active",
  pending: 0,
  conv: "c1",
  root: "r1",
  ...over,
});

const point = (id: string, over: Partial<Point> = {}): Point => ({
  id,
  listId: "l",
  title: id,
  priority: 2,
  status: "todo",
  createdAt: 1,
  updatedAt: 1,
  tags: [],
  ...over,
});

const task = (over: Partial<TaskView> = {}): TaskView => ({
  taskId: "t1",
  conv: "c1",
  root: "r1",
  title: "Fix login",
  status: "doing",
  owner: "gaber",
  subtasks: { done: 2, total: 5 },
  waiting: "none",
  pending: 0,
  state: "active",
  unreachable: [],
  role: "mirror",
  ...over,
});

describe("parsing the wire", () => {
  it("keeps a valid share and drops a malformed one", () => {
    expect(parseShareInfo({ ...share(), extra: 1 })).toEqual(share());
    expect(parseShareInfo({ ...share(), role: "boss" })).toBeUndefined();
    expect(parseShareInfo({ ...share(), conv: "" })).toBeUndefined();
    expect(parseShares({ a: share(), b: "junk" })).toEqual({ a: share() });
    expect(parseShares(undefined)).toEqual({});
  });
  it("keeps sources and rebuilds tasks, skipping bad entries", () => {
    expect(parseSources({ a: { conv: "c", messageId: "m", x: 1 }, b: { conv: "c" } })).toEqual({
      a: { conv: "c", messageId: "m" },
    });
    expect(parseTaskView(task())).toEqual(task());
    expect(parseTaskView({ ...task(), status: "weird" })).toBeUndefined();
    expect(parseTaskViews([task(), 3])).toEqual([task()]);
    expect(parseTaskViews("x")).toBeUndefined();
  });
  it("reads share targets", () => {
    expect(
      parseShareTargets({
        convs: [{ conv: "c", title: "Gaber", members: [{ login: "gaber", reachable: true }, 1] }],
      }),
    ).toEqual({
      convs: [{ conv: "c", title: "Gaber", members: [{ login: "gaber", reachable: true }] }],
    });
  });
});

describe("refusalOf", () => {
  it("words a known code and shows anything else as sent", () => {
    expect(refusalOf("todos:share: tooLarge", "en")).toEqual({
      code: "tooLarge",
      text: "This point is too large to share.",
    });
    expect(
      refusalOf("Error invoking remote method 'todos:share': Error: todos:share: deep", "en").code,
    ).toBe("deep");
    expect(refusalOf("todos:share: boom", "en")).toEqual({ text: "boom" });
    expect(refusalOf("todos:share: notOwner", "ar").text).not.toBe(
      refusalOf("todos:share: notOwner", "en").text,
    );
  });
});

describe("share badges", () => {
  it("says from @owner for a mirror and with @assignee for mine", () => {
    expect(shareChips(share({ role: "mirror", owner: "gaber" }))).toEqual([
      { kind: "from", login: "gaber" },
    ]);
    expect(shareChips(share({ assignee: "gaber" }))).toEqual([{ kind: "with", login: "gaber" }]);
    expect(shareChips(share())).toEqual([{ kind: "shared" }]);
  });
  it("shows the waiting state while my edits are unconfirmed, and stopped over it", () => {
    expect(shareChips(share({ pending: 2, assignee: "sara" }))).toEqual([
      { kind: "waiting" },
      { kind: "with", login: "sara" },
    ]);
    expect(shareChips(share({ state: "unshared", pending: 2 }))[0]).toEqual({ kind: "stopped" });
  });
});

describe("which controls a role and state allow", () => {
  it("lets the owner of an active share do everything", () => {
    expect(controlsFor(point("a"), share())).toMatchObject({
      canShare: false,
      showRows: true,
      canAssign: true,
      canMakeOwner: true,
      canUnshare: true,
      readOnly: false,
      tagsLocked: false,
    });
  });
  it("gives a mirror no owner controls and locks its tags; a stopped mirror is read-only", () => {
    const live = controlsFor(point("a"), share({ role: "mirror" }));
    expect(live).toMatchObject({ canAssign: true, canMakeOwner: false, canUnshare: false });
    expect(live.tagsLocked).toBe(true);
    expect(live.readOnly).toBe(false);
    expect(controlsFor(point("a"), share({ role: "mirror", state: "unshared" })).readOnly).toBe(
      true,
    );
  });
  it("offers Share only on an unshared top-level point; an ended owner share counts as none", () => {
    expect(controlsFor(point("a"), undefined).canShare).toBe(true);
    expect(controlsFor(point("a", { parentId: "p" }), undefined).canShare).toBe(false);
    const ended = { a: share({ state: "unshared" }) };
    expect(shareFor(ended, [point("a")], point("a"))).toBeUndefined();
  });
  it("finds a sub-task's sharing through its parent", () => {
    const shares = { p: share() };
    const pts = [point("p"), point("s", { parentId: "p" })];
    expect(shareFor(shares, pts, pts[1] as Point)?.taskId).toBe("t1");
  });
});

describe("the Shared pill", () => {
  it("groups top-level shared points and counts the open live ones", () => {
    const pts = [
      point("a"),
      point("b", { status: "done" }),
      point("c"),
      point("d"),
      point("s", { parentId: "a" }),
    ];
    const shares = {
      a: share(),
      b: share({ role: "mirror", owner: "gaber" }),
      c: share({ role: "mirror", state: "unshared" }),
      s: share(),
    };
    const g = sharedGroups(pts, shares);
    expect(g.open.map((p) => p.id)).toEqual(["a"]);
    expect(g.done.map((p) => p.id)).toEqual(["b"]);
    expect(g.stopped.map((p) => p.id)).toEqual(["c"]);
    expect(openSharedCount(pts, shares)).toBe(1);
  });
});

describe("the share sheet", () => {
  const targets = {
    convs: [
      { conv: "dm", title: "Gaber", members: [{ login: "gaber", reachable: true }] },
      {
        conv: "grp",
        title: "Backend",
        members: [
          { login: "gaber", reachable: true },
          { login: "sara", reachable: false },
        ],
      },
      { conv: "dm2", title: "Sara", members: [{ login: "sara", reachable: false }] },
    ],
  };
  it("assigns a direct message's other person and nobody in a group or an unreachable one", () => {
    expect(pickConversation(targets, "dm")).toEqual({ conv: "dm", assignee: "gaber", owner: "me" });
    expect(pickConversation(targets, "grp").assignee).toBe("");
    expect(pickConversation(targets, "dm2").assignee).toBe("");
  });
  it("keeps the owner as me without an assignee, and builds the call", () => {
    const d = withAssignee({ conv: "dm", assignee: "gaber", owner: "assignee" }, "");
    expect(d.owner).toBe("me");
    expect(shareArgs("p", { conv: "dm", assignee: "gaber", owner: "assignee" }, true)).toEqual({
      pointId: "p",
      conv: "dm",
      assignee: "gaber",
      owner: "assignee",
      confirmDeep: true,
    });
    expect(shareArgs("p", d, false)).toEqual({ pointId: "p", conv: "dm", owner: "me" });
  });
  it("asks to confirm a deep share once, and locks Share on a cap refusal", () => {
    expect(shareOutcome({ code: "deep", text: "x" }, false)).toEqual({ kind: "confirmDeep" });
    expect(shareOutcome({ code: "deep", text: "x" }, true)).toEqual({
      kind: "error",
      text: "x",
      locked: false,
    });
    expect(shareOutcome({ code: "tooLarge", text: "big" }, false)).toEqual({
      kind: "error",
      text: "big",
      locked: true,
    });
    expect(shareOutcome({ text: "boom" }, false)).toMatchObject({ locked: false });
  });
  it("lists only current members; owner picks keep the unreachable (disabled by the screen)", () => {
    const s = share({ conv: "grp", assignee: "zed", owner: "me-login" });
    expect(assignOptions(targets, s).map((m) => m.login)).toEqual(["gaber", "sara"]);
    expect(ownerOptions(targets, s, "me-login")).toEqual([
      { login: "gaber", reachable: true },
      { login: "sara", reachable: false },
    ]);
  });
});

describe("the task card", () => {
  it("builds from-line, assignee, progress and due", () => {
    const m = taskCardModel(task({ assignee: "me-login", due: "Fri" }), "me-login", "en");
    expect(m.from).toEqual({ stopped: false, label: "from @gaber" });
    expect(m.progress).toEqual({ text: "2/5", fraction: 0.4 });
    expect(m.due).toBe("Due Fri");
    expect(m.assignee).toEqual({ login: "me-login", cantReach: false });
    expect(m.statusLabel).toBe("Doing");
  });
  it("says from you for my own, and a stopped share says so", () => {
    expect(cardFrom({ state: "active", owner: "Me-Login" }, "me-login", "en").label).toBe(
      "from you",
    );
    expect(cardFrom({ state: "unshared", owner: "x" }, "me-login", "en")).toEqual({
      stopped: true,
      label: "Stopped sharing",
    });
  });
  it("names whose turn it is, and the unreachable ones", () => {
    expect(turnLine({ waiting: "me", owner: "gaber" }, "me-login", "en")?.label).toBe(
      "Waiting on you",
    );
    expect(
      turnLine({ waiting: "them", owner: "me-login", assignee: "sara" }, "me-login", "en"),
    ).toEqual({
      who: "them",
      label: "Waiting on @sara",
    });
    expect(turnLine({ waiting: "none", owner: "x" }, "me-login", "en")).toBeUndefined();
    const m = taskCardModel(
      task({ assignee: "sara", unreachable: ["sara", "zed"], pending: 1 }),
      "me-login",
      "en",
    );
    expect(m.assignee?.cantReach).toBe(true);
    expect(m.otherUnreachable).toEqual(["zed"]);
    expect(m.notDelivered).toContain("@sara");
    expect(m.waiting).toBe(true);
  });
});

describe("the Tasks chip", () => {
  const tasks = [
    task({ taskId: "1", waiting: "me" }),
    task({ taskId: "2", waiting: "them" }),
    task({ taskId: "3", status: "done" }),
    task({ taskId: "4", state: "unshared" }),
    task({ taskId: "5" }),
  ];
  it("filters and counts by turn, and Done includes stopped shares", () => {
    expect(taskFilterCount(tasks, "tasks")).toBe(5);
    expect(filterTasks(tasks, "task-me").map((x) => x.taskId)).toEqual(["1"]);
    expect(filterTasks(tasks, "task-them").map((x) => x.taskId)).toEqual(["2"]);
    expect(filterTasks(tasks, "task-done").map((x) => x.taskId)).toEqual(["3", "4"]);
  });
});

describe("failureText", () => {
  it("explains offline, words a refusal and falls back", () => {
    expect(failureText({ reason: "offline" }, "en")).toContain("laptop online");
    expect(failureText({ reason: "refused", text: "todos:unshare: notOwner" }, "en")).toBe(
      "Only the owner can do that.",
    );
    expect(failureText({ reason: "refused" }, "en")).toBe("That did not work.");
    expect(failureText({ reason: "refused", text: "todos:x: odd words" }, "en")).toBe("odd words");
  });
});
