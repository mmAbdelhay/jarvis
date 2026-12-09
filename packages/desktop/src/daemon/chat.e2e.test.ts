import { createHash, randomBytes } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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

// B1 end to end: people chat between three real daemons (scratch HOMEs), a fake GitHub, an
// in-process rendezvous and real WebRTC (werift) over loopback. Needs `pnpm build` first.

afterEach(runCleanups);

type Status = { state: string; login?: string; rendezvous?: string };
type Contact = { login: string; state: string };
type Summary = { id: string; kind: string; members: string[]; unread: number };
type Message = {
  id: string;
  from: string;
  text: string;
  mine: boolean;
  delivered: string[];
  read: string[];
  thread?: string;
  replies?: number;
  reactions: { emoji: string; count: number; mine: boolean }[];
  edited: boolean;
  deleted: boolean;
  pinned: boolean;
};
type Transfer = { xfer: string; direction: string; state: string; path?: string; size: number };

const NAMES = { alice: "Alice", bob: "Bob", carol: "Carol" };
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

describe.skipIf(WINDOWS)("people chat B1, daemons over a real rendezvous and WebRTC", () => {
  it("chats 1:1 with receipts, delivers after an outage, chats in a group, sends a file", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    const daemons: Record<string, ReturnType<typeof startDaemon>> = {};
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      daemons[login] = startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    const status = (login: string) => at(login).invoke("collab:status", []) as Promise<Status>;
    const stateOf = async (login: string, other: string): Promise<string | undefined> =>
      ((await at(login).invoke("collab:contacts", [])) as Contact[]).find((c) => c.login === other)
        ?.state;
    const list = (login: string) => at(login).invoke("chat:list", []) as Promise<Summary[]>;
    const messages = (login: string, conv: string) =>
      at(login).invoke("chat:messages", [{ conv }]) as Promise<Message[]>;
    const files = (login: string) => at(login).invoke("files:list", []) as Promise<Transfer[]>;
    const texts = async (login: string, conv: string): Promise<string[]> =>
      (await messages(login, conv)).map((m) => m.text);

    // Everyone signs in, then everyone becomes everyone's contact.
    for (const login of Object.keys(NAMES)) await at(login).invoke("collab:signIn", []);
    for (const login of Object.keys(NAMES)) {
      const s = await until(
        () => status(login),
        (v) => v.state === "signed-in" && v.rendezvous === "ready",
      );
      expect(s).toMatchObject({ state: "signed-in", rendezvous: "ready" });
    }
    const befriend = async (inviter: string, invitee: string): Promise<void> => {
      const { uri } = (await at(inviter).invoke("collab:createInvite", [{}])) as { uri: string };
      expect(await at(invitee).invoke("collab:acceptInvite", [{ uri }])).toMatchObject({
        ok: true,
      });
      await until(
        async () => (await at(inviter).invoke("collab:requests", [])) as { login: string }[],
        (r) => r.some((x) => x.login === invitee),
      );
      await at(inviter).invoke("collab:approve", [{ login: invitee }]);
      const both = await until(
        async () => [await stateOf(inviter, invitee), await stateOf(invitee, inviter)],
        (s) => s[0] === "active" && s[1] === "active",
      );
      expect(both).toEqual(["active", "active"]);
    };
    await befriend("alice", "bob");
    await befriend("alice", "carol");
    await befriend("bob", "carol");

    // 1. Alice and Bob chat 1:1, with delivered and read receipts.
    const first = (await at("alice").invoke("chat:send", [{ to: "bob", text: "hi bob" }])) as {
      conv: string;
    };
    const dm = first.conv;
    expect(
      await until(
        () => texts("bob", dm),
        (t) => t.includes("hi bob"),
      ),
    ).toEqual(["hi bob"]);
    expect((await list("bob")).find((c) => c.id === dm)?.unread).toBe(1);
    expect(
      (
        await until(
          () => messages("alice", dm),
          (m) => m[0]?.delivered.includes("bob") === true,
        )
      )[0]?.delivered,
    ).toEqual(["bob"]);
    await at("bob").invoke("chat:markRead", [{ conv: dm }]);
    expect((await list("bob")).find((c) => c.id === dm)?.unread).toBe(0);
    expect(
      (
        await until(
          () => messages("alice", dm),
          (m) => m[0]?.read.includes("bob") === true,
        )
      )[0]?.read,
    ).toEqual(["bob"]);
    await at("bob").invoke("chat:send", [{ conv: dm, text: "hey alice" }]);
    expect(
      await until(
        () => texts("alice", dm),
        (t) => t.length === 2,
      ),
    ).toEqual(["hi bob", "hey alice"]);

    // 2. Bob goes offline; Alice's messages wait in her outbox and arrive, in order, when he's back.
    await at("bob").stop();
    await (daemons["bob"] as ReturnType<typeof startDaemon>).stop();
    await until(
      async () =>
        ((await at("alice").invoke("collab:presence", [])) as Record<string, string>)["bob"],
      (p) => p === "offline",
      60_000,
    );
    for (const text of ["while you were out 1", "while you were out 2", "while you were out 3"]) {
      await at("alice").invoke("chat:send", [{ conv: dm, text }]);
    }
    daemons["bob"] = startDaemon(homes["bob"] as string);
    clients["bob"] = await client(homes["bob"] as string);
    addCleanup(() => at("bob").stop());
    expect(
      await until(
        () => texts("bob", dm),
        (t) => t.length === 5,
        90_000,
      ),
    ).toEqual([
      "hi bob",
      "hey alice",
      "while you were out 1",
      "while you were out 2",
      "while you were out 3",
    ]);
    await until(
      () => messages("alice", dm),
      (m) => m.filter((x) => x.mine).every((x) => x.delivered.includes("bob")),
      60_000,
    );

    // 3. A group of three: everyone gets everyone's messages.
    const { conv: group } = (await at("alice").invoke("chat:createGroup", [
      { members: ["bob", "carol"], title: "Team" },
    ])) as { conv: string };
    await until(
      async () => [
        (await list("bob")).some((c) => c.id === group),
        (await list("carol")).some((c) => c.id === group),
      ],
      (s) => s[0] === true && s[1] === true,
      60_000,
    );
    await at("alice").invoke("chat:send", [{ conv: group, text: "hello team" }]);
    await until(
      async () => [await texts("bob", group), await texts("carol", group)],
      (s) => s[0]?.includes("hello team") === true && s[1]?.includes("hello team") === true,
      60_000,
    );
    await at("carol").invoke("chat:send", [{ conv: group, text: "hi from carol" }]);
    for (const login of ["alice", "bob"]) {
      expect(
        await until(
          () => texts(login, group),
          (t) => t.length === 2,
          60_000,
        ),
      ).toEqual(["hello team", "hi from carol"]);
    }
    const g = (await list("carol")).find((c) => c.id === group);
    expect(g).toMatchObject({ kind: "group", members: ["alice", "bob", "carol"] });

    // 4. Alice sends Bob a 2 MiB file; Bob accepts; it lands under his Downloads, hash intact.
    const bytes = randomBytes(2 * 1024 * 1024);
    const source = join(homes["alice"] as string, "design.bin");
    await writeFile(source, bytes);
    const offered = (await at("alice").invoke("files:offer", [{ conv: dm, path: source }])) as {
      xfers: string[];
    };
    expect(offered.xfers).toHaveLength(1);
    const xfer = offered.xfers[0] as string;
    const incoming = await until(
      () => files("bob"),
      (f) => f.some((x) => x.xfer === xfer && x.state === "offered"),
      60_000,
    );
    expect(incoming.find((x) => x.xfer === xfer)).toMatchObject({
      direction: "in",
      size: bytes.length,
    });
    await at("bob").invoke("files:accept", [{ xfer }]);
    const done = await until(
      () => files("bob"),
      (f) => f.some((x) => x.xfer === xfer && (x.state === "done" || x.state === "failed")),
      120_000,
    );
    const saved = done.find((x) => x.xfer === xfer);
    expect(saved?.state).toBe("done");
    expect(saved?.path).toBe(
      join(homes["bob"] as string, "Downloads", "Jarvis", "alice", "design.bin"),
    );
    expect(sha(await readFile(saved?.path as string))).toBe(sha(bytes));
    expect(
      (
        await until(
          () => files("alice"),
          (f) => f.some((x) => x.xfer === xfer && x.state === "done"),
          30_000,
        )
      ).find((x) => x.xfer === xfer)?.state,
    ).toBe("done");

    // 5. Beta 2: reactions, a thread, an edit, a pin and a delete reach the other side; a
    //    group reaction reaches every member.
    const byText = async (login: string, conv: string, text: string) =>
      (await messages(login, conv)).find((m) => m.text === text);
    const target = (await byText("alice", dm, "hey alice")) as Message;
    await at("alice").invoke("chat:react", [{ conv: dm, id: target.id, emoji: "🚀", on: true }]);
    expect(
      (
        await until(
          () => byText("bob", dm, "hey alice"),
          (m) => (m?.reactions.length ?? 0) > 0,
          60_000,
        )
      )?.reactions,
    ).toEqual([{ emoji: "🚀", count: 1, mine: false, by: ["alice"] }]);
    const reply = (await at("alice").invoke("chat:send", [
      { conv: dm, text: "in a thread", thread: target.id },
    ])) as { id: string };
    expect(
      await until(
        () => byText("bob", dm, "in a thread"),
        (m) => m?.thread === target.id,
        60_000,
      ),
    ).toMatchObject({ id: reply.id, thread: target.id });
    expect((await byText("bob", dm, "hey alice"))?.replies).toBe(1);
    await at("bob").invoke("chat:edit", [{ conv: dm, id: target.id, text: "hey alice (edited)" }]);
    await until(
      () => byText("alice", dm, "hey alice (edited)"),
      (m) => m?.edited === true,
      60_000,
    );
    await at("alice").invoke("chat:pin", [{ conv: dm, id: target.id, on: true }]);
    await until(
      () => byText("bob", dm, "hey alice (edited)"),
      (m) => m?.pinned === true,
      60_000,
    );
    // Only the author may edit: Alice editing Bob's message is refused before it leaves.
    await expect(
      at("alice").invoke("chat:edit", [{ conv: dm, id: target.id, text: "mine now" }]),
    ).rejects.toThrow();
    await at("bob").invoke("chat:delete", [{ conv: dm, id: target.id }]);
    await until(
      async () => (await messages("alice", dm)).find((m) => m.id === target.id),
      (m) => m?.deleted === true && m.text === "" && m.pinned === false,
      60_000,
    );
    const hello = (await byText("carol", group, "hello team")) as Message;
    await at("carol").invoke("chat:react", [{ conv: group, id: hello.id, emoji: "👍", on: true }]);
    for (const login of ["alice", "bob"]) {
      await until(
        () => byText(login, group, "hello team"),
        (m) => m?.reactions[0]?.emoji === "👍",
        60_000,
      );
    }
  }, 540_000);
});
