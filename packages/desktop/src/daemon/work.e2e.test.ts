import { execFileSync } from "node:child_process";
import { chmod, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { startNodeRendezvous } from "@jarvis/rendezvous/node";
import { afterEach, describe, expect, it } from "vitest";
import type {
  WorkBody,
  WorkCard,
  WorkOutgoing,
  WorkSnapshot,
  WorkViewingText,
} from "../core/collab-work.js";
import type { TableChannel } from "../dispatch.js";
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

// B3 end to end: working together between two real daemons (scratch HOMEs), a fake GitHub, an
// in-process rendezvous and real WebRTC over loopback. Alice owns the project and its agent (a
// fake: a shell script); Bob messages her agent, proposes edits and watches a share.
// Needs `pnpm build`.

afterEach(runCleanups);

const NAMES = { alice: "Alice", bob: "Bob" };
const KEY = "github.com/test/repo";

/**
 * A stand-in Claude Code agent (vendor anthropic, so Jarvis passes it
 * `--session-id`): logs every input line and, once a contact's message ends,
 * writes the turn and its reply to its transcript the way Claude Code does
 * (`$HOME/.claude/projects/<dir>/<id>.jsonl`) and prints the reply.
 */
async function fakeAgent(home: string): Promise<{ command: string; input: string }> {
  const command = join(home, "fake-agent.sh");
  const input = join(home, "agent-input.log");
  await writeFile(
    command,
    [
      "#!/bin/sh",
      "sid=",
      'while [ $# -gt 0 ]; do case "$1" in --session-id) sid="$2"; shift ;; esac; shift; done',
      'dir="$HOME/.claude/projects/-repo"',
      'mkdir -p "$dir"',
      "stty -echo 2>/dev/null",
      "printf 'fake agent ready\\n'",
      "while IFS= read -r line; do",
      `  printf '%s\\n' "$line" >> ${JSON.stringify(input)}`,
      '  case "$line" in *"[End of message #"*)',
      "    nonce=$(printf '%s' \"$line\" | sed -n 's/.*\\[End of message #\\([0-9a-f]*\\)\\].*/\\1/p')",
      `    printf '{"type":"user","message":{"content":"[End of message #%s]"}}\\n' "$nonce" >> "$dir/$sid.jsonl"`,
      `    printf '{"type":"assistant","message":{"content":[{"type":"text","text":"FAKE-REPLY all good"}]}}\\n' >> "$dir/$sid.jsonl"`,
      "    printf 'FAKE-REPLY all good\\n' ;;",
      "  esac",
      "done",
      "",
    ].join("\n"),
  );
  await chmod(command, 0o755);
  return { command, input };
}

async function scratchRepo(home: string, key = KEY): Promise<string> {
  const repo = join(home, "repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q");
  git("remote", "add", "origin", `https://${key}.git`);
  await writeFile(join(repo, "hello.txt"), "old line\n");
  await mkdir(join(home, "outside"));
  await symlink(join(home, "outside"), join(repo, "link"));
  return repo;
}

const EDIT = [
  "diff --git a/hello.txt b/hello.txt",
  "--- a/hello.txt",
  "+++ b/hello.txt",
  "@@ -1 +1 @@",
  "-old line",
  "+new line from bob",
  "",
].join("\n");

const THROUGH_LINK = [
  "diff --git a/link/evil.txt b/link/evil.txt",
  "new file mode 100644",
  "--- /dev/null",
  "+++ b/link/evil.txt",
  "@@ -0,0 +1 @@",
  "+escaped",
  "",
].join("\n");

const ESCAPING = [
  "diff --git a/../evil.txt b/../evil.txt",
  "--- /dev/null",
  "+++ b/../evil.txt",
  "@@ -0,0 +1 @@",
  "+escaped",
  "",
].join("\n");

describe.skipIf(WINDOWS)("working together B3, daemons over a real rendezvous and WebRTC", () => {
  it("talks to an agent with review, applies a proposed edit, refuses unsafe ones, and shares view-only", async () => {
    const github = await fakeGithub(NAMES);
    addCleanup(() => github.close());
    const rendezvous = await startNodeRendezvous({ host: "127.0.0.1", port: 0, iceServers: [] });
    addCleanup(() => rendezvous.close());

    const homes: Record<string, string> = {};
    const clients: Record<string, Client> = {};
    let agentInput = "";
    let aliceRepo = "";
    for (const login of Object.keys(NAMES)) {
      const home = await scratchHome();
      homes[login] = home;
      // Bob has his own project only: he targets Alice's by what she grants him.
      const repo = await scratchRepo(home, login === "alice" ? KEY : "github.com/bob/own");
      const agent = await fakeAgent(home);
      if (login === "alice") {
        agentInput = agent.input;
        aliceRepo = repo;
      }
      await seedConfig(
        home,
        github.forLogin(login),
        { url: rendezvous.url },
        {
          agents: { fake: `{ command: ${JSON.stringify(agent.command)}, vendor: anthropic }` },
          projects: { repo },
          routing: { repo: "fake" },
        },
      );
      startDaemon(home);
      const c = await client(home);
      addCleanup(() => c.stop());
      clients[login] = c;
    }
    const invoke = <T>(login: string, channel: TableChannel, ...args: unknown[]) =>
      (clients[login] as Client).invoke(channel, args) as Promise<T>;
    const cards = async (): Promise<WorkCard[]> =>
      (await invoke<WorkSnapshot>("alice", "work:cards")).cards;
    const card = (id: string) => async () => (await cards()).find((c) => c.id === id);
    const outgoing = (id: string) => async (): Promise<WorkOutgoing | undefined> =>
      (await invoke<WorkSnapshot>("bob", "work:cards")).outgoing.find((o) => o.id === id);
    const newCard = async (kind: WorkCard["kind"], seen: Set<string>): Promise<WorkCard> => {
      const list = await until(cards, (cs) => cs.some((c) => c.kind === kind && !seen.has(c.id)));
      const found = list.find((c) => c.kind === kind && !seen.has(c.id));
      if (!found) throw new Error(`no new ${kind} card`);
      seen.add(found.id);
      return found;
    };
    const seen = new Set<string>();
    const body = (login: string, id: string) =>
      invoke<WorkBody | undefined>(login, "work:body", { id });

    // 1. Contacts; Alice gives Bob propose-edits on the project key.
    for (const login of Object.keys(NAMES)) await invoke(login, "collab:signIn");
    for (const login of Object.keys(NAMES)) {
      await until(
        () => invoke<{ state: string; rendezvous?: string }>(login, "collab:status"),
        (s) => s.state === "signed-in" && s.rendezvous === "ready",
      );
    }
    const { uri } = await invoke<{ uri: string }>("alice", "collab:createInvite", {});
    expect(await invoke("bob", "collab:acceptInvite", { uri })).toMatchObject({ ok: true });
    await until(
      () => invoke<{ login: string }[]>("alice", "collab:requests"),
      (r) => r.some((x) => x.login === "bob"),
    );
    await invoke("alice", "collab:approve", { login: "bob" });
    await until(
      () => invoke<{ login: string; state: string }[]>("bob", "collab:contacts"),
      (cs) => cs.some((c) => c.login === "alice" && c.state === "active"),
    );
    // Alice grants Bob agent-chat on her project; Bob is told (his picker's source), by name.
    const grantsFromAlice = async () =>
      (await invoke<WorkSnapshot>("bob", "work:cards")).grants?.["alice"];
    await invoke("alice", "collab:setRole", { login: "bob", projectId: KEY, role: "agent-chat" });
    expect(await until(grantsFromAlice, (g) => (g?.length ?? 0) > 0)).toEqual([
      { key: KEY, name: "repo", role: "agent-chat" },
    ]);
    expect(JSON.stringify(await grantsFromAlice())).not.toContain(homes["alice"] as string);

    // A request to a project Alice did not grant him is refused, never dropped silently.
    const denied = await invoke<{ ok: boolean; id: string }>("bob", "work:request", {
      login: "alice",
      project: "github.com/test/not-granted",
      text: "Can I touch this one?",
    });
    expect(denied).toMatchObject({ ok: true });
    expect(await until(outgoing(denied.id), (o) => o?.state === "refused")).toMatchObject({
      state: "refused",
      detail: "no-access",
    });

    // 2. Bob asks Alice's agent. Nothing reaches the agent before Alice approves.
    const sent = await invoke<{ ok: boolean; id: string }>("bob", "work:sendMessage", {
      login: "alice",
      project: KEY,
      text: "What does hello.txt say?",
    });
    expect(sent).toMatchObject({ ok: true });
    const msg = await newCard("agent-msg", seen);
    expect(msg).toMatchObject({ login: "bob", state: "pending" });
    expect(msg).not.toHaveProperty("text");
    expect((await body("alice", msg.id))?.text).toBe("What does hello.txt say?");
    await new Promise((r) => setTimeout(r, 1_000));
    await expect(readFile(agentInput, "utf8")).rejects.toThrow();

    // Approve: the routed (fake) Claude agent starts and, once idle, receives the envelope; its
    // reply, read from its transcript, waits for review.
    expect(await invoke("alice", "work:approve", { id: msg.id })).toMatchObject({ ok: true });
    await until(card(msg.id), (c) => c?.state === "reply-ready", 45_000);
    const reviewed = await body("alice", msg.id);
    expect(reviewed?.reply).toBe("FAKE-REPLY all good");
    expect(reviewed?.replyRev).toBe(1);
    const injected = await readFile(agentInput, "utf8");
    expect(injected).toMatch(/\[partyline relay: message from @bob via Jarvis #[0-9a-f]{16} /);
    expect(injected).toContain("What does hello.txt say?");
    expect((await until(outgoing(sent.id), (o) => o !== undefined))?.state).toBe("sent");
    // Without the reviewed revision the reply is refused as stale; with it, sent.
    expect(await invoke("alice", "work:sendReply", { id: msg.id })).toMatchObject({
      ok: false,
      reason: "stale",
    });
    expect(
      await invoke("alice", "work:sendReply", { id: msg.id, rev: reviewed?.replyRev }),
    ).toMatchObject({ ok: true });
    await until(outgoing(sent.id), (o) => o?.state === "replied");
    expect((await body("bob", sent.id))?.reply).toBe("FAKE-REPLY all good");

    // 2b. @alice-agent in the chat: Bob's message is also a Request; Alice handles it as an
    // agent message; the reviewed reply lands in their chat as the agent's message.
    const chatAsk = await invoke<{
      ok: boolean;
      conv: string;
      id: string;
      request: { ok: boolean; id: string };
    }>("bob", "chat:sendToAgent", {
      to: "alice",
      text: "@alice-agent What does hello.txt say now?",
      agent: "alice",
      project: KEY,
    });
    expect(chatAsk).toMatchObject({ ok: true, request: { ok: true } });
    const fromChat = await newCard("request", seen);
    expect(fromChat).toMatchObject({ login: "bob", inChat: true });
    expect((await body("alice", fromChat.id))?.text).toBe("What does hello.txt say now?");
    expect(await invoke("alice", "work:approve", { id: fromChat.id, as: "agent" })).toMatchObject({
      ok: true,
    });
    await until(card(fromChat.id), (c) => c?.state === "reply-ready", 45_000);
    const chatReview = await body("alice", fromChat.id);
    expect(
      await invoke("alice", "work:sendReply", { id: fromChat.id, rev: chatReview?.replyRev }),
    ).toMatchObject({ ok: true });
    const inChat = await until(
      () =>
        invoke<{ text: string; from: string }[]>("bob", "chat:messages", { conv: chatAsk.conv }),
      (ms) => ms.some((m) => m.text.startsWith(`[Agent reply ${chatAsk.id}]`)),
      30_000,
    );
    expect(inChat.find((m) => m.text.startsWith("[Agent reply"))).toMatchObject({
      from: "alice",
      text: `[Agent reply ${chatAsk.id}]\nFAKE-REPLY all good`,
    });

    // Alice raises Bob to propose-edits: he hears of it at once.
    await invoke("alice", "collab:setRole", {
      login: "bob",
      projectId: KEY,
      role: "propose-edits",
    });
    await until(grantsFromAlice, (g) => g?.[0]?.role === "propose-edits");

    // 3. Bob proposes an edit; Alice applies it. Git applies it to the working tree only.
    const edit = await invoke<{ ok: boolean; id: string }>("bob", "work:proposeEdit", {
      login: "alice",
      project: KEY,
      title: "Update hello",
      diff: EDIT,
    });
    expect(edit).toMatchObject({ ok: true });
    const editCard = await newCard("edit", seen);
    expect(editCard).toMatchObject({ title: "Update hello", paths: ["hello.txt"] });
    expect(await readFile(join(aliceRepo, "hello.txt"), "utf8")).toBe("old line\n");
    expect(await invoke("alice", "work:approve", { id: editCard.id })).toMatchObject({ ok: true });
    await until(card(editCard.id), (c) => c?.state === "applied");
    expect(await readFile(join(aliceRepo, "hello.txt"), "utf8")).toBe("new line from bob\n");
    expect((await until(outgoing(edit.id), (o) => o?.state === "applied"))?.state).toBe("applied");

    // 4. Unsafe diffs: an escaping path is refused before it leaves Bob; one through a symbolic
    // link reaches Alice's card but is refused at apply, and nothing lands outside the repo.
    expect(
      await invoke("bob", "work:proposeEdit", {
        login: "alice",
        project: KEY,
        title: "Escape",
        diff: ESCAPING,
      }),
    ).toEqual({ ok: false, reason: "path" });
    const viaLink = await invoke<{ ok: boolean; id: string }>("bob", "work:proposeEdit", {
      login: "alice",
      project: KEY,
      title: "Through a link",
      diff: THROUGH_LINK,
    });
    expect(viaLink).toMatchObject({ ok: true });
    const linkCard = await newCard("edit", seen);
    expect(await invoke("alice", "work:approve", { id: linkCard.id })).toEqual({
      ok: false,
      reason: "symlink",
    });
    await expect(readFile(join(homes["alice"] as string, "outside", "evil.txt"))).rejects.toThrow();
    const refused = await until(outgoing(viaLink.id), (o) => o?.state === "failed");
    expect(refused?.detail).toBe("refused: symlink");

    // 4b. One request (the Request button): Bob attaches a change; Alice's card offers Apply
    // (his role allows it) and she answers in the chat instead; Bob hears so.
    const asked = await invoke<{ ok: boolean; id: string }>("bob", "work:request", {
      login: "alice",
      project: KEY,
      text: "Can you also bump the line?",
      diff: EDIT.replace("+new line from bob", "+newer line from bob").replace(
        "-old line",
        "-new line from bob",
      ),
    });
    expect(asked).toMatchObject({ ok: true });
    const request = await newCard("request", seen);
    expect(request).toMatchObject({
      login: "bob",
      state: "pending",
      hasDiff: true,
      canApply: true,
    });
    expect((await body("alice", request.id))?.text).toBe("Can you also bump the line?");
    expect(await invoke("alice", "work:approve", { id: request.id, as: "chat" })).toMatchObject({
      ok: true,
    });
    expect((await until(outgoing(asked.id), (o) => o?.state === "in-chat"))?.kind).toBe("request");

    // 5. Alice shares the agent session with Bob, view only; then stops it.
    const sessions = await invoke<{ id: string; project: string | null }[]>(
      "alice",
      "sessions:list",
    );
    const session = sessions.find((s) => s.project === "repo");
    expect(session).toBeDefined();
    expect(
      await invoke("alice", "work:shareStart", { login: "bob", sessionId: session?.id }),
    ).toMatchObject({ ok: true });
    const viewing = await until(
      () => invoke<WorkViewingText[]>("bob", "work:viewing", {}),
      (v) => v.some((x) => x.text.includes("FAKE-REPLY all good")),
    );
    const view = viewing.find((v) => v.login === "alice");
    expect(view).toMatchObject({
      kind: "transcript",
      state: "live",
      title: "repo · agent session",
    });
    const shares = (await invoke<WorkSnapshot>("alice", "work:cards")).shares;
    expect(shares).toHaveLength(1);
    expect(await invoke("alice", "work:shareStop", { id: shares[0]?.id })).toMatchObject({
      ok: true,
    });
    const stopped = await until(
      () => invoke<WorkViewingText[]>("bob", "work:viewing", {}),
      (v) => v.some((x) => x.id === view?.id && x.state === "stopped"),
    );
    expect(stopped.find((x) => x.id === view?.id)?.state).toBe("stopped");
    expect((await invoke<WorkSnapshot>("alice", "work:cards")).shares).toEqual([]);
  }, 300_000);
});
