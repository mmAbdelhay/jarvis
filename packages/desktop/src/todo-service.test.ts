import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTodoStore } from "@jarvis/platform";
import type { Session } from "@jarvis/core";
import { createTodoService, openTodoService, type TodoService } from "./todo-service.js";

// Each test opens a fresh sqlite file; on the Windows runner that can pass 5 s.
vi.setConfig({ testTimeout: 30_000 });

const NOW = new Date(2026, 11, 9, 10, 0, 0);

let dir: string;
let sessions: Session[];
let svc: TodoService;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todo-service-"));
  sessions = [];
  svc = createTodoService({
    store: createTodoStore(join(dir, "todos.db")),
    sessions: () => sessions,
    now: () => NOW,
  });
  svc.ensureProjectLists(["jarvis", "other"]);
});

afterEach(() => {
  svc.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const listNamed = (project: string) => svc.snapshot().lists.find((l) => l.project === project)!;

describe("quickAdd", () => {
  it("files by #project, case-insensitively, and reads priority", () => {
    const p = svc.quickAdd("Ship it #JARVIS !p1");
    expect(p.listId).toBe(listNamed("jarvis").id);
    expect(p.priority).toBe(1);
    expect(p.title).toBe("Ship it");
  });

  it("uses the given list, else the first project list", () => {
    expect(svc.quickAdd("a", listNamed("other").id).listId).toBe(listNamed("other").id);
    expect(svc.quickAdd("b").listId).toBe(
      svc.snapshot().lists.find((l) => l.kind === "project")!.id,
    );
  });

  it("keeps an unknown #word in the title", () => {
    const p = svc.quickAdd("Fix #nowhere thing !p3");
    expect(p.title).toBe("Fix #nowhere thing");
    expect(p.priority).toBe(3);
  });
});

describe("quickAdd with several #words", () => {
  it("files by the first #word that names a project, keeping the others in the title", () => {
    const a = svc.quickAdd("Fix #123 #jarvis");
    expect(a.listId).toBe(listNamed("jarvis").id);
    expect(a.title).toBe("Fix #123");
    const b = svc.quickAdd("#jarvis #payments do it");
    expect(b.listId).toBe(listNamed("jarvis").id);
    expect(b.title).toBe("#payments do it");
  });

  it("never files into an archived list: its #word stays in the title", () => {
    svc.ensureProjectLists(["jarvis"]);
    const p = svc.quickAdd("Fix #other");
    expect(p.title).toBe("Fix #other");
    expect(p.listId).toBe(listNamed("jarvis").id);
  });

  it("keeps every #word when none names a project", () => {
    expect(svc.quickAdd("x #a #b").title).toBe("x #a #b");
  });

  it("matches a #word with trailing punctuation and keeps the punctuation", () => {
    const a = svc.quickAdd("Fix #jarvis, now");
    expect(a.listId).toBe(listNamed("jarvis").id);
    expect(a.title).toBe("Fix, now");
    const b = svc.quickAdd("see #jarvis.", listNamed("other").id);
    expect(b.listId).toBe(listNamed("jarvis").id);
    expect(b.title).toBe("see.");
  });

  it("drops the punctuation after a leading #word with it", () => {
    const p = svc.quickAdd("#jarvis, fix");
    expect(p.listId).toBe(listNamed("jarvis").id);
    expect(p.title).toBe("fix");
  });

  it("keeps the spacing inside the title as typed", () => {
    const p = svc.quickAdd("a  b #jarvis");
    expect(p.title).toBe("a  b");
    expect(svc.quickAdd("a  b #jarvis  c   d !p1").title).toBe("a  b  c   d");
  });
});

describe("onChanged", () => {
  it("fires once per mutation and not for reads", () => {
    const cb = vi.fn();
    svc.onChanged(cb);
    const p = svc.quickAdd("one");
    svc.snapshot();
    svc.detail(p.id);
    expect(cb).toHaveBeenCalledTimes(1);
    svc.updatePoint(p.id, { status: "doing" });
    svc.addComment(p.id, "me", "hi");
    expect(cb).toHaveBeenCalledTimes(3);
  });

  it("tells listeners about project lists only when they changed", () => {
    const cb = vi.fn();
    svc.onChanged(cb);
    svc.ensureProjectLists(["jarvis", "other"]);
    expect(cb).not.toHaveBeenCalled();
    svc.ensureProjectLists(["jarvis"]);
    expect(cb).toHaveBeenCalledTimes(1);
    svc.ensureProjectLists(["jarvis", "other", "third"]);
    expect(cb).toHaveBeenCalledTimes(2);
  });

  it("unsubscribes", () => {
    const cb = vi.fn();
    const off = svc.onChanged(cb);
    off();
    svc.quickAdd("one");
    expect(cb).not.toHaveBeenCalled();
  });
});

describe("detail", () => {
  it("reports a link to an unknown session as missing and a known one with its state", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "gone", agentId: "claude" });
    svc.link({ pointId: p.id, sessionId: "live", agentId: "claude" });
    sessions = [
      { id: "live", project: "jarvis", state: "running", summary: "doing it" } as Session,
    ];
    const d = svc.detail(p.id)!;
    const byId = Object.fromEntries(d.sessions.map((s) => [s.sessionId, s]));
    expect(byId.gone?.state).toBe("missing");
    expect(byId.live).toMatchObject({ state: "running", summary: "doing it", project: "jarvis" });
  });

  it("does not call an external or history-only session missing", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "ext-42", agentId: "claude" });
    svc.link({ pointId: p.id, sessionId: "past", agentId: "claude" });
    sessions = [
      { id: "ext-42", project: null, state: "running", summary: "", origin: "external" } as Session,
      { id: "past", project: "jarvis", state: "done", summary: "old" } as Session,
    ];
    const byId = Object.fromEntries(svc.detail(p.id)!.sessions.map((s) => [s.sessionId, s.state]));
    expect(byId).toEqual({ "ext-42": "running", past: "done" });
  });

  it("lets the live session win over a history row with the same id", () => {
    const p = svc.quickAdd("task");
    svc.link({ pointId: p.id, sessionId: "s1", agentId: "claude" });
    sessions = [
      { id: "s1", project: "jarvis", state: "running", summary: "live" } as Session,
      { id: "s1", project: "jarvis", state: "done", summary: "history" } as Session,
    ];
    expect(svc.detail(p.id)!.sessions[0]).toMatchObject({ state: "running", summary: "live" });
  });

  it("returns children and comments, and undefined for an unknown id", () => {
    const p = svc.quickAdd("parent");
    const child = svc.addPoint({ listId: p.listId, parentId: p.id, title: "child" });
    svc.addComment(p.id, "me", "note");
    const d = svc.detail(p.id)!;
    expect(d.children.map((c) => c.id)).toEqual([child.id]);
    expect(d.comments).toHaveLength(1);
    expect(svc.detail("nope")).toBeUndefined();
  });
});

describe("snapshot", () => {
  it("keeps archived lists out of the rail but their points in today", () => {
    const other = listNamed("other");
    const p = svc.addPoint({ listId: other.id, title: "due today", due: "2026-12-09" });
    svc.ensureProjectLists(["jarvis"]);
    const snap = svc.snapshot();
    expect(snap.lists.map((l) => l.id)).not.toContain(other.id);
    expect(snap.archivedLists.map((l) => l.id)).toEqual([other.id]);
    expect(snap.today.today.map((x) => x.id)).toContain(p.id);
    expect(snap.counts).toEqual({ openToday: 1, overdue: 0 });
  });

  it("lists upcoming top-level open points soonest first", () => {
    const l = listNamed("jarvis").id;
    const later = svc.addPoint({ listId: l, title: "later", due: "2026-12-20" });
    const soon = svc.addPoint({ listId: l, title: "soon", due: "2026-12-10" });
    svc.addPoint({ listId: l, title: "none" });
    const done = svc.addPoint({ listId: l, title: "done", due: "2026-12-11" });
    svc.updatePoint(done.id, { status: "done" });
    expect(svc.snapshot().upcoming.map((p) => p.id)).toEqual([soon.id, later.id]);
  });
});

describe("tags", () => {
  it("quickAdd reads +tags and leaves them out of the title", () => {
    const p = svc.quickAdd("Fix login +Auth +mobile !p1");
    expect(p.title).toBe("Fix login");
    expect(p.tags).toEqual(["auth", "mobile"]);
    expect(svc.quickAdd("C++ parser").title).toBe("C++ parser");
  });

  it("a sub-task added with +ios gets the tag, and nothing else is parsed", () => {
    const l = listNamed("jarvis").id;
    const parent = svc.addPoint({ listId: l, title: "Parent" });
    const sub = svc.addPoint({
      listId: l,
      parentId: parent.id,
      title: "Sign build +iOS #jarvis !p1 due fri",
    });
    expect(sub.tags).toEqual(["ios"]);
    expect(sub.title).toBe("Sign build #jarvis !p1 due fri");
    expect(sub.priority).toBe(2);
  });

  it("a point created without a parent keeps its title literal", () => {
    const p = svc.addPoint({ listId: listNamed("jarvis").id, title: "Fix +auth thing" });
    expect(p.title).toBe("Fix +auth thing");
    expect(p.tags).toEqual([]);
  });

  it("a sub-task title that is only a tag is refused", () => {
    const l = listNamed("jarvis").id;
    const parent = svc.addPoint({ listId: l, title: "Parent" });
    expect(() => svc.addPoint({ listId: l, parentId: parent.id, title: "+ios" })).toThrow(
      /title is required/,
    );
  });

  it("updatePoint validates and replaces the tags", () => {
    const p = svc.addPoint({ listId: listNamed("jarvis").id, title: "x", tags: ["a"] });
    expect(svc.updatePoint(p.id, { tags: ["B", "c"] }).tags).toEqual(["b", "c"]);
    expect(() => svc.updatePoint(p.id, { tags: ["bad tag"] })).toThrow(/invalid tag/);
  });

  it("the snapshot counts open points in open lists only, by count then name", () => {
    const j = listNamed("jarvis").id;
    const o = listNamed("other").id;
    const a = svc.addPoint({ listId: j, title: "a", tags: ["web", "api"] });
    svc.addPoint({ listId: j, parentId: a.id, title: "sub +web" });
    const done = svc.addPoint({ listId: j, title: "d", tags: ["api", "old"] });
    svc.updatePoint(done.id, { status: "done" });
    svc.addPoint({ listId: o, title: "archived", tags: ["api", "gone"] });
    svc.ensureProjectLists(["jarvis"]);
    expect(svc.snapshot().tags).toEqual([
      { tag: "web", count: 2 },
      { tag: "api", count: 1 },
    ]);
  });
});

describe("openTodoService", () => {
  it("opens a good database and syncs the project lists", () => {
    const opened = openTodoService({
      dbPath: join(dir, "good.db"),
      projects: ["jarvis"],
      sessions: () => [],
    });
    expect(opened.snapshot().unavailable).toBeUndefined();
    expect(opened.snapshot().lists.map((l) => l.project)).toEqual(["jarvis"]);
    opened.dispose();
  });

  it("falls back to an unavailable service for a corrupt file instead of throwing", () => {
    const bad = join(dir, "bad.db");
    writeFileSync(bad, Buffer.from("this is not a sqlite database ".repeat(200)));
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    let opened: TodoService | undefined;
    expect(() => {
      opened = openTodoService({ dbPath: bad, projects: ["jarvis"], sessions: () => [] });
    }).not.toThrow();
    expect(error).toHaveBeenCalled();
    error.mockRestore();
    const snap = opened?.snapshot();
    expect(snap).toMatchObject({ unavailable: true, lists: [], points: [] });
    expect(snap?.reason).toBeTruthy();
    expect(opened?.detail("x")).toBeUndefined();
    expect(opened?.pointsForSession("s")).toEqual([]);
    expect(() => opened?.quickAdd("x")).toThrow(/todos unavailable/);
    expect(() => opened?.updatePoint("x", { title: "y" })).toThrow(/todos unavailable/);
    expect(() => opened?.ensureProjectLists(["a"])).not.toThrow();
    opened?.dispose();
  });
});
