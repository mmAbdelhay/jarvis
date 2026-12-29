import { describe, expect, it } from "vitest";
import {
  type ProjectRow,
  loadPhoneProjects,
  movable,
  moveTo,
  placeOf,
  recentChats,
  removeCopy,
  syncState,
  unsentWork,
} from "./phone-projects";
import type { RpcResult } from "./rpc-client";
import type { Side } from "./transfer";

const sha = (c: string) => c.repeat(40);
const info = (patch: object = {}) => ({
  ok: true,
  exists: true,
  branches: [{ name: "main", sha: sha("a") }],
  have: [sha("a")],
  unsent: 0,
  ...patch,
});

function cores(answers: Record<string, (args: unknown[]) => unknown>) {
  const calls: string[] = [];
  return {
    calls,
    deps: {
      sleep: async () => {},
      core: async (side: Side) => ({
        async call(channel: string, args: unknown[]): Promise<RpcResult> {
          calls.push(`${side} ${channel}`);
          return { ok: true, value: answers[`${side} ${channel}`]?.(args) };
        },
      }),
    },
  };
}

describe("where a project's two copies stand", () => {
  const read = (patch: object) => info(patch) as never;

  it("tells the five states apart", () => {
    const laptop = read({});
    expect(syncState(laptop, read({ exists: false }))).toBe("none");
    expect(syncState(laptop, read({}))).toBe("same");
    expect(syncState(laptop, read({ have: [sha("b")] }))).toBe("laptop");
    expect(syncState(laptop, read({ unsent: 2 }))).toBe("phone");
    expect(syncState(laptop, read({ unsent: 2, have: [] }))).toBe("both");
  });
});

describe("the list", () => {
  it("never asks the laptop about a Live only project, but says whether a copy is still here", async () => {
    const w = cores({
      "laptop access:list": () => [
        { project: "app", phone: "edit" },
        { project: "secret", phone: "live" },
      ],
      "laptop copy:info": () => info({ uncommitted: 3, ignoredFiles: [".env"] }),
      "phone copy:info": () => info({ unsent: 1 }),
    });
    const rows = await loadPhoneProjects(w.deps);
    expect(rows).toMatchObject([
      { project: "app", level: "edit", state: "phone", unsent: 1, uncommitted: 3 },
      { project: "secret", level: "live", state: undefined, onPhone: true, unsent: 1 },
    ]);
    expect(w.calls.filter((c) => c === "laptop copy:info")).toHaveLength(1);
    expect(unsentWork(rows).map((row) => row.project)).toEqual(["app"]);
  });

  it("still lists the laptop's projects when the phone cannot be asked", async () => {
    const w = cores({
      "laptop access:list": () => [{ project: "app", phone: "read" }],
      "laptop copy:info": () => info(),
      "phone copy:info": () => ({ ok: false, reason: "failed", text: "no" }),
    });
    expect(await loadPhoneProjects(w.deps)).toMatchObject([
      { project: "app", state: undefined, onPhone: false },
    ]);
  });
});

describe("where the work is, and which way it moves", () => {
  const place = (here: boolean, at = 5) => ({ here, device: "x", at });
  const row = (patch: Partial<ProjectRow>): ProjectRow => ({
    project: "app",
    level: "edit",
    state: "same",
    onPhone: true,
    unsent: 0,
    uncommitted: 0,
    ignoredFiles: [],
    githubUser: null,
    canMove: true,
    kept: [],
    ...patch,
  });

  it("believes the side that says it is there, else the later word", () => {
    expect(placeOf(null, null)).toBeUndefined();
    expect(placeOf(place(false), place(true))).toEqual({ side: "phone", since: 5 });
    expect(placeOf(place(true, 1), place(false, 9))).toEqual({ side: "laptop", since: 1 });
    // Cut before the laptop heard that it left.
    expect(placeOf(place(true, 1), place(true, 9))?.side).toBe("phone");
  });

  it("names the other phone when the work is on neither the laptop nor here", () => {
    const there = { here: false, device: "Sara's phone", at: 9 };
    const at = { side: "phone", since: 9, device: "Sara's phone" };
    expect(placeOf(there, null)).toEqual(at);
    expect(placeOf(there, place(false, 3))).toEqual(at);
    const elsewhere = row({ project: "there", at: { ...at, side: "phone" } });
    expect(moveTo(elsewhere)).toBe("phone");
    expect(movable([elsewhere], "phone")).toEqual([]);
    expect(movable([elsewhere], "laptop")).toEqual([]);
  });

  it("goes away from where the work is, and never back for Read only", () => {
    expect(moveTo(row({}))).toBe("phone");
    expect(moveTo(row({ at: { side: "phone", since: 1 } }))).toBe("laptop");
    expect(moveTo(row({ unsent: 2 }))).toBe("laptop");
    expect(moveTo(row({ level: "read", at: { side: "phone", since: 1 } }))).toBe("phone");
  });

  it("takes everything that is not there yet", () => {
    const rows = [
      row({ project: "here", at: { side: "phone", since: 1 } }),
      row({ project: "there", at: { side: "laptop", since: 1 } }),
      row({ project: "new", onPhone: false }),
      row({ project: "live", level: "live", canMove: false }),
      row({ project: "read", level: "read", at: { side: "phone", since: 1 } }),
    ];
    const names = (to: "phone" | "laptop") => movable(rows, to).map((r) => r.project);
    expect(names("phone")).toEqual(["there", "new"]);
    expect(names("laptop")).toEqual(["here"]);
  });

  it("ticks the chats of these days, five at most", () => {
    const chat = (n: number, updatedAt: number) => ({ sessionId: `${n}`, summary: "", updatedAt });
    const now = 10 * 24 * 3_600_000;
    const chats = [1, 2, 3, 4, 5, 6].map((n) => chat(n, now - n));
    expect(recentChats([...chats, chat(9, 0)], now)).toEqual(["1", "2", "3", "4", "5"]);
    expect(recentChats([chat(9, 0)], now)).toEqual([]);
  });
});

describe("removing a copy", () => {
  it("passes on what would be lost, and the typed name", async () => {
    const w = cores({
      "phone copy:remove": ([, confirm]) =>
        confirm === "app"
          ? { ok: true, removed: true }
          : { ok: false, reason: "unsent", text: "2 unsent", unsent: 2, uncommitted: 1 },
    });
    expect(await removeCopy(w.deps, "app")).toEqual({
      removed: false,
      needsName: true,
      text: "2 unsent",
      unsent: 2,
      uncommitted: 1,
    });
    expect(await removeCopy(w.deps, "app", "app")).toEqual({ removed: true });
  });
});
