import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { TableChannel } from "../dispatch.js";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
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

// The "chat round" end to end: two real daemons (scratch HOMEs), a fake GitHub, an in-process
// rendezvous and real WebRTC over loopback. Thread typing and unread, PR review threads, the
// Activity log, a missed call and a chunked file. Needs `pnpm build` first.

afterEach(runCleanups);

type Status = { state: string; rendezvous?: string };
type Contact = { login: string; state: string };
type Message = { id: string; from: string; text: string; thread?: string };
type Summary = { id: string; unread: number; threadUnread: number };
type Pr = { status?: string; turn?: string; round?: number; github?: string; mode: string };
type Thread = { conv: string; root: string; unread: number; pr?: Pr };
type Activity = {
  id: string;
  kind: string;
  title: string;
  body: string;
  conv?: string;
  thread?: string;
  login?: string;
  read: boolean;
};
type Transfer = { xfer: string; direction: string; state: string; path?: string; size: number };
type Typing = { conv: string; from: string; thread?: string };

const NAMES = { alice: "Alice", bob: "Bob" };
const MIB = 1024 * 1024;
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

describe.skipIf(WINDOWS)("chat round, two daemons over a real rendezvous and WebRTC", () => {
  it("types and counts unread in threads, runs a PR review thread, logs Activity and a missed call, sends a chunked file", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      // No `gh` is on the daemons' PATH story here: PR polling has to fail quietly.
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    const typings: Typing[] = [];
    at("alice").onPush((channel, payload) => {
      if (channel === "chat:typingUpdate") typings.push(payload as Typing);
    });
    const call = <T>(login: string, channel: TableChannel, arg?: unknown): Promise<T> =>
      at(login).invoke(channel, arg === undefined ? [] : [arg]) as Promise<T>;
    const messages = (login: string, conv: string) =>
      call<Message[]>(login, "chat:messages", { conv, limit: 200 });
    const threadsOf = (login: string, conv: string) =>
      call<Thread[]>(login, "chat:threads", { conv });
    const summary = async (login: string, conv: string): Promise<Summary> =>
      (await call<Summary[]>(login, "chat:list")).find((c) => c.id === conv) as Summary;
    const activity = async (login: string): Promise<Activity[]> =>
      (await call<{ entries: Activity[] }>(login, "collab:activity", { limit: 200 })).entries;
    const prOf = async (login: string, root: string): Promise<Pr | undefined> =>
      (await call<Thread[]>(login, "chat:prThreads", {})).find((t) => t.root === root)?.pr;

    const quiet = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 10_500));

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

    const { conv, id: first } = await call<{ conv: string; id: string }>("alice", "chat:send", {
      to: "bob",
      text: "root of a thread",
    });
    const hasText = (login: string, text: string) =>
      until(
        async () => (await messages(login, conv)).find((m) => m.text === text),
        (m) => m !== undefined,
        60_000,
      );
    await hasText("bob", "root of a thread");

    // 1. Thread typing: Alice sees Bob type in the thread, and it is not the main chat.
    await call("bob", "chat:typing", { conv, thread: first });
    await until(
      async () => typings.length,
      (n) => n > 0,
      30_000,
    );
    expect(typings).toEqual([{ conv, from: "bob", thread: first }]);
    expect(typings.some((t) => t.thread === undefined)).toBe(false);
    // The main chat is its own typing line.
    await call("bob", "chat:typing", { conv });
    await until(
      async () => typings.length,
      (n) => n > 1,
      30_000,
    );
    expect(typings[1]).toEqual({ conv, from: "bob" });

    // 2. Thread unread: a reply in Alice's thread is a thread unread, not a main one.
    await call("bob", "chat:send", { conv, text: "a reply", thread: first });
    const unreadThread = await until(
      () => threadsOf("alice", conv),
      (t) => t.find((x) => x.root === first)?.unread === 1,
      60_000,
    );
    expect(unreadThread.find((x) => x.root === first)?.unread).toBe(1);
    const sum = await summary("alice", conv);
    expect(sum.threadUnread).toBe(1);
    expect(sum.unread - sum.threadUnread).toBe(0);
    await call("alice", "chat:markRead", { conv, scope: "main" });
    expect((await threadsOf("alice", conv)).find((x) => x.root === first)?.unread).toBe(1);
    expect((await summary("alice", conv)).threadUnread).toBe(1);
    await call("alice", "chat:markThreadRead", { conv, root: first });
    expect((await threadsOf("alice", conv)).find((x) => x.root === first)?.unread).toBe(0);
    expect((await summary("alice", conv)).unread).toBe(0);

    // 3. A PR review thread, Alice the author, Bob the reviewer.
    const { id: pr } = await call<{ id: string }>("alice", "chat:send", {
      conv,
      text: "https://github.com/acme/app/pull/7",
    });
    await call("alice", "chat:prTrack", { conv, root: pr, on: true });
    // Bob sees the announcement as an offer; he joins the review.
    const offered = await until(
      async () =>
        (
          await call<(Message & { pr?: { mode: string } })[]>("bob", "chat:messages", {
            conv,
            limit: 200,
          })
        ).find((m) => m.id === pr)?.pr?.mode,
      (mode) => mode === "offered" || mode === "tracking",
      60_000,
    );
    expect(["offered", "tracking"]).toContain(offered);
    await call("bob", "chat:prTrack", { conv, root: pr, on: true });
    await call("bob", "chat:prSetState", { conv, root: pr, state: "changes-requested" });
    const asked = await until(
      () => prOf("alice", pr),
      (p) => p?.status === "changes-requested",
      60_000,
    );
    expect(asked).toMatchObject({
      mode: "tracking",
      status: "changes-requested",
      turn: "me",
      round: 1,
    });
    // With no `gh` the GitHub poll cannot succeed; it must not break anything.
    expect(asked?.github === "ok").toBe(false);
    await call("alice", "chat:prSetState", { conv, root: pr, state: "fixed" });
    expect(await prOf("alice", pr)).toMatchObject({ status: "re-review", turn: "them", round: 2 });
    await call("bob", "chat:prSetState", { conv, root: pr, state: "approved" });
    expect(
      await until(
        () => prOf("alice", pr),
        (p) => p?.status === "approved",
        60_000,
      ),
    ).toMatchObject({ status: "approved", turn: "me", round: 2 });
    await call("bob", "chat:prSetState", { conv, root: pr, state: "merged" });
    expect(
      await until(
        () => prOf("alice", pr),
        (p) => p?.status === "merged",
        60_000,
      ),
    ).toMatchObject({ status: "merged", turn: "none" });
    // Still alive and answering after the failed polls.
    expect((await call<Status>("alice", "collab:status")).state).toBe("signed-in");

    // 4. Activity: a line for a thread reply and one for the PR turn, read by thread.
    const lines = await until(
      () => activity("alice"),
      (a) =>
        a.some((x) => x.kind === "thread" && x.thread === first) && a.some((x) => x.kind === "pr"),
      30_000,
    );
    expect(lines.some((x) => x.kind === "thread" && x.thread === first)).toBe(true);
    const prLine = lines.find((x) => x.kind === "pr" && x.thread === pr);
    expect(prLine).toBeDefined();
    expect(prLine?.title).toContain("acme/app");
    // A fresh reply is an unread line; reading that thread reads it. A contact's messages
    // notify (and log) at most every 10 s.
    await quiet();
    await call("bob", "chat:send", { conv, text: "second reply", thread: first });
    const unreadLines = await until(
      async () =>
        (await activity("alice")).filter(
          (x) => x.kind === "thread" && x.thread === first && !x.read,
        ).length,
      (n) => n >= 1,
      60_000,
    );
    expect(unreadLines).toBeGreaterThanOrEqual(1);
    await call("alice", "collab:activityRead", { conv, thread: first });
    expect(
      (await activity("alice")).filter((x) => x.kind === "thread" && x.thread === first),
    ).toSatisfy((l: Activity[]) => l.length > 0 && l.every((x) => x.read));
    // With previews off no body reaches the log, and the ones already there are emptied.
    expect(JSON.stringify(await activity("alice"))).toContain("second reply");
    await call("alice", "chat:setPrefs", { previews: false });
    await quiet();
    await call("bob", "chat:send", { conv, text: "secret words", thread: first });
    expect(
      await until(
        async () =>
          (await activity("alice")).filter(
            (x) => x.kind === "thread" && x.thread === first && !x.read,
          ).length,
        (n) => n >= 1,
        60_000,
      ),
    ).toBeGreaterThanOrEqual(1);
    const everything = await activity("alice");
    for (const x of everything.filter((e) =>
      ["message", "mention", "thread", "pr"].includes(e.kind),
    )) {
      expect(x.body).toBe("");
    }
    expect(JSON.stringify(everything)).not.toContain("secret words");

    // 5. A missed call: Bob rings and hangs up before Alice answers.
    const rang = await call<{ ok: boolean; call?: string }>("bob", "call:start", {
      logins: ["alice"],
      kind: "audio",
    });
    expect(rang).toMatchObject({ ok: true });
    const callId = rang.call as string;
    await until(
      async () =>
        (await call<{ calls: { call: string }[] }>("alice", "call:status")).calls.some(
          (c) => c.call === callId,
        ),
      (v) => v,
      30_000,
    );
    expect(await call("bob", "call:hangup", { call: callId })).toEqual({ ok: true });
    const missed = await until(
      async () => (await activity("alice")).find((x) => x.kind === "call"),
      (x) => x !== undefined,
      30_000,
    );
    expect(missed).toMatchObject({ login: "bob", read: false });
    expect(missed?.title).toContain("Missed");
    await call("alice", "inbox:dismissCall", { key: `bob:${callId}` });
    expect((await activity("alice")).find((x) => x.kind === "call")?.read).toBe(true);

    // 6. A 20 MiB file goes in chunks through files:offerData.
    const bytes = randomBytes(20 * MIB);
    const CHUNK = 9 * MIB;
    const total = Math.ceil(bytes.length / CHUNK);
    const partId = "e2e-chunked-1";
    let xfers: string[] = [];
    for (let index = 0; index < total; index++) {
      const slice = bytes.subarray(index * CHUNK, (index + 1) * CHUNK);
      const done = await call<{ xfers: string[] }>("alice", "files:offerData", {
        conv,
        name: "big.bin",
        data: slice.toString("base64"),
        part: { id: partId, index, last: index === total - 1 },
      });
      if (index === total - 1) xfers = done.xfers;
    }
    expect(xfers).toHaveLength(1);
    const xfer = xfers[0] as string;
    const files = (login: string) => call<Transfer[]>(login, "files:list");
    const incoming = await until(
      () => files("bob"),
      (f) => f.some((x) => x.xfer === xfer && x.state === "offered"),
      60_000,
    );
    expect(incoming.find((x) => x.xfer === xfer)).toMatchObject({
      direction: "in",
      size: bytes.length,
    });
    await call("bob", "files:accept", { xfer });
    const finished = await until(
      () => files("bob"),
      (f) => f.some((x) => x.xfer === xfer && (x.state === "done" || x.state === "failed")),
      240_000,
    );
    const saved = finished.find((x) => x.xfer === xfer);
    expect(saved?.state).toBe("done");
    expect(saved?.path).toBe(
      join(homes["bob"] as string, "Downloads", "Jarvis", "alice", "big.bin"),
    );
    expect(sha(await readFile(saved?.path as string))).toBe(sha(bytes));
  }, 480_000);
});
