import { chatPreview } from "@jarvis/core";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterEach, describe, expect, it } from "vitest";
import type { TableChannel } from "../dispatch.js";
import type { TodoSnapshot } from "../todo-service.js";
import {
  addCleanup,
  type Client,
  client,
  fakeGithub,
  runCleanups,
  scratchHome,
  seedConfig,
  startDaemon,
  until,
  WINDOWS,
} from "./collab-e2e-support.js";

// Shared todos end to end: two real daemons (scratch HOMEs), a fake GitHub, an in-process
// rendezvous and real WebRTC over loopback. A point is shared, edited from the mirror, handed
// over and unshared; the chat thread stays readable for a client that knows nothing of tasks.
// Needs `pnpm build` first.

afterEach(runCleanups);

type Status = { state: string; rendezvous?: string };
type Contact = { login: string; state: string };
type Message = {
  id: string;
  from: string;
  text: string;
  thread?: string;
  taskLine?: { quiet: boolean };
};
type Activity = { id: string; kind: string; title: string; body: string; read: boolean };
type TaskView = { root: string; role: string; state: string; title: string };

const NAMES = { alice: "Alice", bob: "Bob" };
const TITLE = "Prepare the demo";
const SUBS = ["Write the script", "Book the room"];
const WAIT = 60_000;

describe.skipIf(WINDOWS)("shared todos, two daemons over a real rendezvous and WebRTC", () => {
  it("shares a point, mirrors edits back, hands over ownership and unshares", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const clients: Record<string, Client> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const call = <T>(login: string, channel: TableChannel, arg?: unknown): Promise<T> =>
      (clients[login] as Client).invoke(channel, arg === undefined ? [] : [arg]) as Promise<T>;
    const call2 = <T>(login: string, channel: TableChannel, ...args: unknown[]): Promise<T> =>
      (clients[login] as Client).invoke(channel, args) as Promise<T>;
    const snapshot = (login: string) => call<TodoSnapshot>(login, "todos:snapshot");
    const activity = async (login: string): Promise<Activity[]> =>
      (await call<{ entries: Activity[] }>(login, "collab:activity", { limit: 200 })).entries;
    const taskLines = async (login: string): Promise<Activity[]> =>
      (await activity(login)).filter((x) => x.kind === "task");
    // The point with this title, in this daemon's own snapshot, and its sub-tasks.
    const pointOf = async (login: string, title: string) => {
      const snap = await snapshot(login);
      const point = snap.points.find((p) => p.title === title && p.parentId === undefined);
      const subs = point ? snap.points.filter((p) => p.parentId === point.id) : [];
      return { snap, point, subs, share: point ? snap.shares[point.id] : undefined };
    };

    // What the chat list shows for the conversation (quiet task lines are never the preview).
    const previewOf = async (login: string, conv: string): Promise<string | undefined> =>
      (await call<{ id: string; last?: { text: string } }[]>(login, "chat:list")).find(
        (c) => c.id === conv,
      )?.last?.text;

    // Sign in and become contacts.
    for (const login of Object.keys(NAMES)) await call(login, "collab:signIn");
    for (const login of Object.keys(NAMES)) {
      const s = await until(
        () => call<Status>(login, "collab:status"),
        (v) => v.state === "signed-in" && v.rendezvous === "ready",
      );
      expect(s).toMatchObject({ state: "signed-in", rendezvous: "ready" });
    }
    const { uri } = await call<{ uri: string }>("alice", "collab:createInvite", {});
    expect(await call("bob", "collab:acceptInvite", { uri })).toMatchObject({ ok: true });
    await until(
      async () => (await call<{ login: string }[]>("alice", "collab:requests")).map((r) => r.login),
      (r) => r.includes("bob"),
    );
    await call("alice", "collab:approve", { login: "bob" });
    const stateOf = async (login: string, other: string) =>
      (await call<Contact[]>(login, "collab:contacts")).find((c) => c.login === other)?.state;
    await until(
      async () => [await stateOf("alice", "bob"), await stateOf("bob", "alice")],
      (s) => s[0] === "active" && s[1] === "active",
    );
    const { conv } = await call<{ conv: string }>("alice", "chat:send", {
      to: "bob",
      text: "hello",
    });
    await until(
      async () =>
        (await call<Message[]>("bob", "chat:messages", { conv, limit: 50 })).some(
          (m) => m.text === "hello",
        ),
      (seen) => seen,
      WAIT,
    );

    // 1. Alice makes a point with two sub-tasks and shares it with Bob, assigned to him.
    const list = await call<{ id: string }>("alice", "todos:createList", "Demo");
    const top = await call<{ id: string }>("alice", "todos:addPoint", {
      listId: list.id,
      title: TITLE,
    });
    for (const title of SUBS) {
      await call("alice", "todos:addPoint", { listId: list.id, parentId: top.id, title });
    }
    const shared = await call<{ taskId: string; root: string }>("alice", "todos:share", {
      pointId: top.id,
      conv,
      assignee: "bob",
      owner: "me",
    });
    expect(shared.taskId).toBeTruthy();
    const previewAfterShare = await previewOf("alice", conv);

    // 2. Bob's snapshot gets a mirror of it, sub-tasks included.
    const arrived = await until(
      () => pointOf("bob", TITLE),
      (v) => v.point !== undefined && v.subs.length === SUBS.length,
      WAIT,
    );
    expect(arrived.point?.title).toBe(TITLE);
    expect(arrived.subs.map((s) => s.title).sort()).toEqual([...SUBS].sort());
    expect(arrived.share).toMatchObject({
      role: "mirror",
      state: "active",
      owner: "alice",
      assignee: "bob",
      pending: 0,
    });
    const bobPoint = arrived.point as NonNullable<typeof arrived.point>;
    const bobSub = arrived.subs.find((s) => s.title === SUBS[0]) as (typeof arrived.subs)[number];

    // 2b. Activity on Bob, before he answers (sending in a thread reads it): the "assigned" line is the one loud (unread) line; every other task
    // line (the share itself, the sub-task and status echoes) is logged already read.
    const bobLines = await until(
      () => taskLines("bob"),
      (l) => l.length > 0,
      WAIT,
    );
    expect(bobLines.filter((l) => !l.read)).toHaveLength(1);
    // The one loud line is the share naming him as the assignee.
    expect(bobLines.find((l) => !l.read)?.body).toContain("for @bob");

    // 3. Bob sets it to doing and ticks a sub-task; Alice's copy follows and Bob's pending drains.
    await call2("bob", "todos:updatePoint", bobPoint.id, { status: "doing" });
    await call2("bob", "todos:updatePoint", bobSub.id, { status: "done" });
    const followed = await until(
      () => pointOf("alice", TITLE),
      (v) =>
        v.point?.status === "doing" && v.subs.find((s) => s.title === SUBS[0])?.status === "done",
      WAIT,
    );
    expect(followed.point?.status).toBe("doing");
    expect(followed.subs.find((s) => s.title === SUBS[0])?.status).toBe("done");
    expect(followed.subs.find((s) => s.title === SUBS[1])?.status).not.toBe("done");
    const drained = await until(
      () => pointOf("bob", TITLE),
      (v) => v.share?.pending === 0 && v.point?.status === "doing",
      WAIT,
    );
    expect(drained.share?.pending).toBe(0);
    expect(drained.point?.status).toBe("doing");

    // Alice (owner) only sees quiet echoes of Bob's edits: logged, never unread, and never the
    // chat-list preview. Poll until both of his edits are logged, then confirm the state holds.
    const aliceLines = await until(
      () => taskLines("alice"),
      (l) => l.length >= 2,
      WAIT,
    );
    expect(aliceLines.length).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 4; i++) {
      expect((await taskLines("alice")).filter((l) => !l.read)).toHaveLength(0);
      expect(await previewOf("alice", conv)).toBe(previewAfterShare);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    // 4. The loud rule: Bob marks the point done, and Alice gets exactly one unread line for it.
    await call2("bob", "todos:updatePoint", bobPoint.id, { status: "done" });
    const loud = await until(
      async () => (await taskLines("alice")).filter((l) => !l.read),
      (l) => l.length > 0,
      WAIT,
    );
    expect(loud).toHaveLength(1);
    expect(loud[0]?.body).toContain(TITLE);
    expect(loud[0]?.body.toLowerCase()).toContain("done");
    expect((await pointOf("alice", TITLE)).point?.status).toBe("done");
    // The loud line is a normal message, so it is the new preview.
    expect(await previewOf("alice", conv)).not.toBe(previewAfterShare);

    // 5. Alice hands the point to Bob: he owns it, she mirrors it.
    await call("alice", "todos:makeOwner", { pointId: top.id, login: "bob" });
    const swapped = await until(
      async () => [(await pointOf("bob", TITLE)).share, (await pointOf("alice", TITLE)).share],
      (s) => s[0]?.role === "owner" && s[1]?.role === "mirror",
      WAIT,
    );
    expect(swapped[0]).toMatchObject({ role: "owner", owner: "bob", state: "active" });
    expect(swapped[1]).toMatchObject({ role: "mirror", owner: "bob", state: "active" });
    // Becoming the owner is a loud line for Bob; the earlier one was read when he answered in the
    // thread. Wait for the line itself: the role flips just before it is written.
    const bobUnread = await until(
      async () => (await taskLines("bob")).filter((l) => !l.read),
      (l) => l.length > 0,
      WAIT,
    );
    expect(bobUnread).toHaveLength(1);

    // 6. Bob, the owner now, unshares it; Alice's mirror ends as unshared.
    await call("bob", "todos:unshare", { pointId: bobPoint.id });
    const ended = await until(
      async () => (await pointOf("alice", TITLE)).share,
      (s) => s?.state === "unshared",
      WAIT,
    );
    expect(ended).toMatchObject({ role: "mirror", state: "unshared" });
    expect((await pointOf("bob", TITLE)).share?.state).toBe("unshared");

    // 7. An old peer ignores the task markers: each message in the thread opens with a readable
    // line, and what its chat list shows for it is exactly that line.
    const thread = await until(
      () => call<Message[]>("alice", "chat:messages", { conv, thread: shared.root, limit: 200 }),
      (m) => m.length >= 4,
      WAIT,
    );
    expect(thread.length).toBeGreaterThanOrEqual(4);
    // chat:messages hands a client that ignores `task` only each message's readable first line
    // (markers are cut by the product), flagged by `taskLine` so it is known to be a task message:
    // every reply is one, the quiet echoes and the loud lines alike, and each previews as its text.
    const replies = thread.filter((m) => m.thread !== undefined);
    expect(replies.length).toBeGreaterThanOrEqual(4);
    expect(replies.every((m) => m.taskLine !== undefined)).toBe(true);
    expect(replies.some((m) => m.taskLine?.quiet === true)).toBe(true);
    expect(replies.some((m) => m.taskLine?.quiet === false)).toBe(true);
    for (const m of thread) {
      expect(m.text).not.toBe("");
      expect(m.text).not.toContain("\n");
      expect(m.text).not.toContain("jarvis-task");
      expect(chatPreview(m.text)).toBe(m.text);
    }
    // A marker-only reply (a status op from the mirror) reads as its line too.
    expect(thread.some((m) => m.from === "bob" && m.text.includes("doing"))).toBe(true);
    // The task shows in the Tasks view of both ends.
    const views = await call<TaskView[]>("alice", "chat:taskThreads", {});
    expect(views.find((v) => v.root === shared.root)).toMatchObject({
      role: "mirror",
      state: "unshared",
    });

    // 8. Sharing it again after Stop sharing, owner "me": Bob (the owner of the stopped point)
    // shares it with Alice, who still holds the stopped copy under the same sub-task ids. A new
    // active mirror appears for her, sub-tasks included, and the stopped copy stays as it was.
    const activeOf = async (login: string) => {
      const snap = await snapshot(login);
      const point = snap.points.find(
        (p) =>
          p.title === TITLE && p.parentId === undefined && snap.shares[p.id]?.state === "active",
      );
      const subs = point ? snap.points.filter((p) => p.parentId === point.id) : [];
      return { snap, point, subs, share: point ? snap.shares[point.id] : undefined };
    };
    const second = await call<{ taskId: string; root: string }>("bob", "todos:share", {
      pointId: bobPoint.id,
      conv,
      assignee: "alice",
      owner: "me",
    });
    expect(second.root).not.toBe(shared.root);
    const again = await until(
      () => activeOf("alice"),
      (v) => v.point !== undefined && v.subs.length === SUBS.length,
      WAIT,
    );
    expect(again.share).toMatchObject({ role: "mirror", owner: "bob", assignee: "alice" });
    expect(again.subs.map((x) => x.title).sort()).toEqual([...SUBS].sort());
    const stopped = (await snapshot("alice")).points.filter(
      (p) => p.title === TITLE && p.parentId === undefined,
    );
    expect(stopped).toHaveLength(2);

    // 9. Stop again, then share with owner "assignee": Alice becomes the owner of a new copy.
    await call("bob", "todos:unshare", { pointId: bobPoint.id });
    await until(
      async () => (await activeOf("alice")).point,
      (p) => p === undefined,
      WAIT,
    );
    await call("bob", "todos:share", {
      pointId: bobPoint.id,
      conv,
      assignee: "alice",
      owner: "assignee",
    });
    const handed = await until(
      () => activeOf("alice"),
      (v) => v.point !== undefined && v.subs.length === SUBS.length,
      WAIT,
    );
    expect(handed.share).toMatchObject({ role: "owner", owner: "alice", assignee: "alice" });
    expect(handed.subs.map((x) => x.title).sort()).toEqual([...SUBS].sort());
    expect((await activeOf("bob")).share).toMatchObject({ role: "mirror", owner: "alice" });
  }, 600_000);
});
