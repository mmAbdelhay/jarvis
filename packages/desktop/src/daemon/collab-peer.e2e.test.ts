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

// C0b end to end: real daemons (scratch HOMEs), a fake GitHub, an in-process
// rendezvous, and real WebRTC (werift) between the daemons over loopback.
// Needs `pnpm build` first.

afterEach(runCleanups);

type Status = { state: string; login?: string; rendezvous?: string };
type Contact = { login: string; state: string };
type Request = { login: string };

const NAMES = { "Alice-Dev": "Alice", bob: "Bob", dave: "Dave", erin: "Erin" };

describe.skipIf(WINDOWS)("collaboration C0b, daemons over a real rendezvous and WebRTC", () => {
  it("handshakes, approves, enforces single use, tracks presence, and handles mutual invites", async () => {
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
    const contacts = (login: string) =>
      at(login).invoke("collab:contacts", []) as Promise<Contact[]>;
    const requests = (login: string) =>
      at(login).invoke("collab:requests", []) as Promise<Request[]>;
    const stateOf = async (login: string, other: string): Promise<string | undefined> =>
      (await contacts(login)).find((c) => c.login === other)?.state;
    // Presence is on demand: asking makes the daemon dial its contacts.
    const presenceOf = async (login: string, other: string): Promise<string | undefined> => {
      const p = (await at(login).invoke("collab:presence", [])) as Record<string, string>;
      return p[other];
    };
    const invite = async (login: string): Promise<string> =>
      ((await at(login).invoke("collab:createInvite", [{}])) as { uri: string }).uri;

    // 1. Everyone signs in and reaches the rendezvous.
    for (const login of Object.keys(NAMES)) {
      await at(login).invoke("collab:signIn", []);
    }
    for (const login of Object.keys(NAMES)) {
      const s = await until(
        () => status(login),
        (v) => v.state === "signed-in" && v.rendezvous === "ready",
      );
      expect(s).toMatchObject({ state: "signed-in", login, rendezvous: "ready" });
    }

    // 2. A invites, B accepts: the request card appears on A.
    const uri = await invite("Alice-Dev");
    expect(await at("bob").invoke("collab:acceptInvite", [{ uri }])).toMatchObject({
      ok: true,
      contact: { login: "alice-dev", state: "pending-outgoing" },
    });
    const cards = await until(
      () => requests("Alice-Dev"),
      (r) => r.some((x) => x.login === "bob"),
    );
    expect(cards.map((c) => c.login)).toContain("bob");

    // 3. A approves: both sides active and online.
    await at("Alice-Dev").invoke("collab:approve", [{ login: "bob" }]);
    await until(
      () => stateOf("bob", "alice-dev"),
      (s) => s === "active",
    );
    expect(await stateOf("Alice-Dev", "bob")).toBe("active");
    expect(await stateOf("bob", "alice-dev")).toBe("active");
    expect(
      await until(
        () => presenceOf("Alice-Dev", "bob"),
        (p) => p === "online",
      ),
    ).toBe("online");
    expect(
      await until(
        () => presenceOf("bob", "alice-dev"),
        (p) => p === "online",
      ),
    ).toBe("online");

    // 3b. Statuses: A goes out of office with a message and an automatic reply; B sees the
    // status and message, never the reply text, and gets the reply once however often it writes.
    type StatusSnap = {
      mine: { chosen: string; shown: string };
      contacts: Record<string, { status: string; message?: { emoji?: string; text: string } }>;
    };
    const statusOf = (login: string) =>
      at(login).invoke("status:get", []) as Promise<StatusSnap>;
    const set = (await at("Alice-Dev").invoke("status:set", [
      {
        status: "ooo",
        message: { emoji: "🌴", text: "Back on Sunday" },
        until: Date.now() + 3 * 86_400_000,
        autoReply: "I'm out until Sunday.",
      },
    ])) as StatusSnap;
    expect(set.mine).toMatchObject({ chosen: "ooo", shown: "ooo" });
    const seen = await until(
      () => statusOf("bob"),
      (v) => v.contacts["alice-dev"]?.status === "ooo",
    );
    expect(seen.contacts["alice-dev"]).toMatchObject({
      status: "ooo",
      message: { emoji: "🌴", text: "Back on Sunday" },
    });
    expect(JSON.stringify(seen)).not.toContain("out until Sunday");
    type Msg = { from: string; text: string; mine: boolean };
    const sent = (await at("bob").invoke("chat:send", [{ to: "alice-dev", text: "hi alice" }])) as {
      conv: string;
    };
    const fromAlice = async (): Promise<Msg[]> =>
      ((await at("bob").invoke("chat:messages", [{ conv: sent.conv }])) as Msg[]).filter(
        (m) => !m.mine,
      );
    const replies = await until(fromAlice, (m) => m.length >= 1);
    expect(replies.map((m) => m.text)).toEqual(["[Automatic reply] I'm out until Sunday."]);
    await at("bob").invoke("chat:send", [{ conv: sent.conv, text: "are you there?" }]);
    await until(
      async () =>
        (await at("Alice-Dev").invoke("chat:messages", [{ conv: sent.conv }])) as Msg[],
      (m) => m.some((x) => x.text === "are you there?"),
    );
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect((await fromAlice()).length).toBe(1);
    // Back: B sees A available again.
    await at("Alice-Dev").invoke("status:set", [{ reset: true }]);
    await until(
      () => statusOf("bob"),
      (v) => v.contacts["alice-dev"]?.status === "available",
    );

    // 4. Single use. D accepts the invite B already used: A drops D's offer
    // before any lookup (a spent invite is not a live nonce), so A shows no
    // card and D's request just stays pending on its side.
    expect(await at("dave").invoke("collab:acceptInvite", [{ uri }])).toMatchObject({
      ok: true,
      contact: { login: "alice-dev" },
    });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect(await stateOf("dave", "alice-dev")).toBe("pending-outgoing");
    expect((await requests("Alice-Dev")).map((r) => r.login)).not.toContain("dave");
    expect(await stateOf("Alice-Dev", "dave")).toBeUndefined();

    // B removes A and accepts the same link again: A already has B as active,
    // so it auto-accepts, with no card.
    await at("bob").invoke("collab:removeContact", [{ login: "alice-dev" }]);
    expect(await stateOf("bob", "alice-dev")).toBeUndefined();
    expect(await at("bob").invoke("collab:acceptInvite", [{ uri }])).toMatchObject({ ok: true });
    expect(
      await until(
        () => stateOf("bob", "alice-dev"),
        (s) => s === "active",
      ),
    ).toBe("active");
    expect(await requests("Alice-Dev")).toEqual([]);
    expect(await stateOf("Alice-Dev", "bob")).toBe("active");

    // 5. Presence follows the process: stop A, B sees it offline; start A, online.
    await at("Alice-Dev").stop();
    await (daemons["Alice-Dev"] as ReturnType<typeof startDaemon>).stop();
    expect(
      await until(
        () => presenceOf("bob", "alice-dev"),
        (p) => p === "offline",
        60_000,
      ),
    ).toBe("offline");
    daemons["Alice-Dev"] = startDaemon(homes["Alice-Dev"] as string);
    clients["Alice-Dev"] = await client(homes["Alice-Dev"] as string);
    addCleanup(() => at("Alice-Dev").stop());
    expect(
      await until(
        () => presenceOf("bob", "alice-dev"),
        (p) => p === "online",
        60_000,
      ),
    ).toBe("online");
    expect(await stateOf("Alice-Dev", "bob")).toBe("active");

    // 6. Mutual: D and E invite each other and each accepts the other's link.
    const dInvite = await invite("dave");
    const eInvite = await invite("erin");
    expect(await at("dave").invoke("collab:acceptInvite", [{ uri: eInvite }])).toMatchObject({
      ok: true,
    });
    expect(await at("erin").invoke("collab:acceptInvite", [{ uri: dInvite }])).toMatchObject({
      ok: true,
    });
    await until(
      async () => [await stateOf("dave", "erin"), await stateOf("erin", "dave")],
      (s) => s[0] === "active" && s[1] === "active",
    );
    expect(await stateOf("dave", "erin")).toBe("active");
    expect(await stateOf("erin", "dave")).toBe("active");
    expect(await requests("dave")).toEqual([]);
    expect(await requests("erin")).toEqual([]);
  }, 240_000);

  it("Connect from GitHub: alice discoverable, bob sees her On Jarvis, connects, alice approves", async () => {
    const people = { "Alice-Dev": "Alice", bob: "Bob", mallory: "Mallory" };
    const github = await fakeGithub(people);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());
    const clients: Record<string, Client> = {};
    for (const login of Object.keys(people)) {
      const home = await scratchHome();
      await seedConfig(home, github.forLogin(login), { url: rendezvous.url });
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const at = (login: string): Client => clients[login] as Client;
    type Disc = { on: boolean; state: string; userCode?: string; gistUrl?: string };
    type Row = { login: string; jarvis: string; following: boolean; contact?: string };
    type People = { state: string; people: Row[] };
    const discovery = (login: string) => at(login).invoke("collab:discovery", []) as Promise<Disc>;
    const peopleOf = (login: string) =>
      at(login).invoke("collab:githubPeople", [{}]) as Promise<People>;
    const requests = (login: string) =>
      at(login).invoke("collab:requests", []) as Promise<{ login: string }[]>;
    const stateOf = async (login: string, other: string) =>
      ((await at(login).invoke("collab:contacts", [])) as Contact[]).find((c) => c.login === other)
        ?.state;

    github.follow("bob", "Alice-Dev");
    github.follow("mallory", "bob");
    for (const login of Object.keys(people)) await at(login).invoke("collab:signIn", []);
    for (const login of Object.keys(people)) {
      await until(
        () => at(login).invoke("collab:status", []) as Promise<Status>,
        (v) => v.state === "signed-in" && v.rendezvous === "ready",
      );
    }
    const SIGN_IN = "read:user write:ssh_signing_key";
    expect(github.scopesAsked("Alice-Dev")).toEqual([SIGN_IN]);

    // 1. Alice turns it on: GitHub's gist permission is asked for now, and only now.
    expect(await discovery("Alice-Dev")).toMatchObject({ on: false, state: "off" });
    expect(await at("Alice-Dev").invoke("collab:setDiscoverable", [{ on: true }])).toMatchObject({
      on: true,
      state: "needs-permission",
    });
    expect(github.scopesAsked("Alice-Dev")).toEqual([SIGN_IN]);
    expect(await at("Alice-Dev").invoke("collab:discoveryAllow", [])).toMatchObject({
      state: "authorizing",
      userCode: "ABCD-1234",
    });
    const published = await until(
      () => discovery("Alice-Dev"),
      (d) => d.state === "published",
    );
    expect(published.gistUrl).toMatch(/^https:\/\/gist\.github\.com\/Alice-Dev\//);
    expect(github.scopesAsked("Alice-Dev")).toEqual([SIGN_IN, `${SIGN_IN} gist`]);
    const [card] = Object.values(github.gistsOf("Alice-Dev"));
    expect(Object.keys(card ?? {})).toEqual(["jarvis-card.json"]);
    // Bob never asked for gists.
    expect(github.scopesAsked("bob")).toEqual([SIGN_IN]);

    // 2. Bob follows Alice: she is "On Jarvis" in his Following.
    await peopleOf("bob");
    const list = await until(
      () => peopleOf("bob"),
      (p) => p.state === "ready" && p.people.some((r) => r.jarvis === "yes"),
    );
    expect(list.people.find((r) => r.login === "Alice-Dev")).toMatchObject({
      jarvis: "yes",
      following: true,
    });

    // 3. Connect, no invite: the request lands in Alice's Inbox; she approves.
    expect(await at("bob").invoke("collab:githubConnect", [{ login: "Alice-Dev" }])).toMatchObject({
      ok: true,
      contact: { login: "alice-dev", state: "pending-outgoing" },
    });
    await until(
      () => requests("Alice-Dev"),
      (r) => r.some((x) => x.login === "bob"),
    );
    await at("Alice-Dev").invoke("collab:approve", [{ login: "bob" }]);
    expect(
      await until(
        () => stateOf("bob", "alice-dev"),
        (s) => s === "active",
      ),
    ).toBe("active");
    expect(await stateOf("Alice-Dev", "bob")).toBe("active");

    // 4. Mallory neither follows Alice nor is followed by her: the card verifies on Mallory's
    // side, but Alice ignores the request.
    expect(
      await at("mallory").invoke("collab:githubConnect", [{ login: "Alice-Dev" }]),
    ).toMatchObject({ ok: true });
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await requests("Alice-Dev")).map((r) => r.login)).not.toContain("mallory");
    expect(await stateOf("Alice-Dev", "mallory")).toBeUndefined();

    // 5. Off: the gist goes.
    expect(await at("Alice-Dev").invoke("collab:setDiscoverable", [{ on: false }])).toMatchObject({
      on: false,
      state: "off",
    });
    expect(github.gistsOf("Alice-Dev")).toEqual({});
  }, 240_000);
});
