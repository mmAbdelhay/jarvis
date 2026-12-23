import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseRoomMarker, type RoomMarker } from "@jarvis/core";
import { type CollabStore, createSqliteCollabStore } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PushCall } from "./fix-guard.js";
import {
  createFixPush,
  defaultGitRunner,
  type FixPush,
  type FixPushDeps,
  type GitResult,
  type GitRunner,
} from "./fix-push.js";
import type { RoomTask } from "./rooms-api.js";

const TEAM = "j-0123456789ab";
const SID = "11111111-1111-4111-8111-111111111111";
const BRANCH = "fix/sync";
const CONV = "c".repeat(22);
const ROOT = "r".repeat(22);

const git = (cwd: string, ...args: string[]): string =>
  execFileSync(
    "git",
    ["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
    },
  ).trim();

// git reports long, forward-slash paths on Windows; the temp dir may be an 8.3 short name.
const samePath = (a: string, b: string): boolean => {
  const norm = (x: string): string => {
    const n = realpathSync.native(x).replace(/\\/g, "/");
    return process.platform === "win32" ? n.toLowerCase() : n;
  };
  try {
    return norm(a) === norm(b);
  } catch {
    return false;
  }
};
const hasPath = (args: string[] | undefined, p: string): boolean =>
  (args ?? []).some((a) => isAbsolute(a) && samePath(a, p));

type Opts = {
  author?: string;
  override?: (args: string[], o: Parameters<GitRunner>[1]) => Promise<GitResult> | undefined;
};

function harness(opts: Opts = {}, urlSeam = true) {
  const dir = mkdtempSync(join(tmpdir(), "fixpush-test-"));
  const remote = join(dir, "remote.git");
  const seed = join(dir, "seed");
  const wt = join(dir, "wt");
  git(dir, "init", "--bare", "--quiet", "-b", "main", remote);
  git(dir, "clone", "--quiet", remote, seed);
  git(seed, "checkout", "-q", "-b", BRANCH);
  writeFileSync(join(seed, "a.txt"), "one\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "one");
  git(seed, "push", "-q", "origin", BRANCH);
  const base = git(seed, "rev-parse", "HEAD");
  git(dir, "clone", "--quiet", "-b", BRANCH, remote, wt);
  const commit = (name: string): string => {
    writeFileSync(join(wt, name), `${name}\n`);
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", name);
    return git(wt, "rev-parse", "HEAD");
  };

  const store: CollabStore = createSqliteCollabStore(":memory:");
  store.putConversation({
    id: CONV,
    kind: "group",
    members: ["me", "sara"],
    creator: "me",
    createdAt: 1,
    readSeq: 0,
  });
  store.putFixRoom({
    team: TEAM,
    projectKey: "github.com/acme/api",
    conv: CONV,
    root: ROOT,
    repo: "acme/api",
    number: 7,
    roomId: "ab".repeat(16),
    hostLogin: "me",
    hosted: true,
    author: opts.author ?? "me",
    state: "open",
    members: JSON.stringify(["sara"]),
    tasks: "[]",
    confirmed: 0,
    total: 0,
    lastSeq: 0,
    createdAt: 1,
  });
  store.putFixSession({
    sessionId: SID,
    team: TEAM,
    side: "host",
    memberName: "host.fx-1",
    bearer: "b".repeat(64),
    guardSecret: "s".repeat(64),
    dir: "/x",
    state: "active",
    createdAt: 1,
  });
  const setGh = (extra: Record<string, unknown> = {}): void => {
    store.putPrThread({
      conv: CONV,
      root: ROOT,
      repo: "acme/api",
      number: 7,
      title: "",
      mode: "tracking",
      offeredBy: "",
      gh: JSON.stringify({
        headRefName: BRANCH,
        headRefOid: base,
        headRepoOwner: "acme",
        headRepoName: "api",
        isCrossRepository: false,
        ...extra,
      }),
      ghState: "ok",
      checkedAt: 0,
      status: "waiting-review",
      turn: "none",
      round: 1,
      author: "",
      manual: "",
      events: "[]",
    });
  };
  setGh();

  const calls: string[][] = [];
  const envs: NodeJS.ProcessEnv[] = [];
  const told: string[] = [];
  const thread: string[] = [];
  const roomPosts: string[] = [];
  const alerts: unknown[] = [];
  const board: RoomTask[] = [3, 5, 6].map((n) => ({
    number: n,
    status: n === 6 ? "open" : "done",
    blocked: false,
    priority: "normal",
    title: `t${n}`,
    createdBy: "x",
  }));
  let at = 1_000;
  let wtPath: string | undefined = wt;
  const run: GitRunner = (args, o) => {
    calls.push(args);
    envs.push(o.env);
    return opts.override?.(args, o) ?? defaultGitRunner(args, o);
  };
  const deps: FixPushDeps = {
    store,
    sessions: {
      worktreeOf: () => wtPath,
      sendWhenReady: (_id, text) => void told.push(text),
    },
    rooms: { fixEndpoint: async () => ({ url: "http://127.0.0.1:1/mcp", bearer: "tok" }) },
    api: {
      post: async (_u, _t, _r, text) => {
        roomPosts.push(text);
        return { kind: "ok", value: 1 };
      },
      tasks: async () => ({ kind: "ok", value: board }),
    },
    send: async (i) => void thread.push(i.text),
    notify: (a) => void alerts.push(a),
    self: () => "me",
    now: () => at,
    run,
    dir: join(dir, "data", "fix-push"),
    ...(urlSeam ? { resolveUrl: () => pathToFileURL(remote).href } : {}),
  };
  const fp: FixPush = createFixPush(deps);
  const call = (over: Partial<PushCall> = {}): PushCall => ({
    sessionId: SID,
    command: "git push",
    tool: "Bash",
    cwd: "/somewhere/else",
    plain: { remote: "", branch: "" },
    ...over,
  });
  const markers = (): RoomMarker[] =>
    thread.flatMap((t) => {
      const m = parseRoomMarker(t);
      return m === undefined ? [] : [m];
    });
  return {
    dir,
    remote,
    wt,
    base,
    commit,
    store,
    fp,
    call,
    calls,
    told,
    thread,
    roomPosts,
    alerts,
    markers,
    setGh,
    advance: (ms: number) => {
      at += ms;
    },
    envs,
    setWorktree: (p: string) => {
      wtPath = p;
    },
    closeRoom: () => {
      const r = store.fixRoom(TEAM);
      if (r !== undefined) store.putFixRoom({ ...r, state: "closed" });
    },
    dropWorktree: () => {
      wtPath = undefined;
    },
    remoteHead: (): string => git(remote, "rev-parse", `refs/heads/${BRANCH}`),
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

let h: ReturnType<typeof harness>;
beforeEach(() => {
  h = harness();
});
afterEach(() => {
  vi.useRealTimers();
  h.cleanup();
});

const reasonOf = (d: unknown): string =>
  typeof d === "object" && d !== null && "reason" in d
    ? String((d as { reason: unknown }).reason)
    : "";
const allowed = (d: unknown): boolean =>
  typeof d === "object" && d !== null && "allow" in d && (d as { allow: unknown }).allow === true;

describe("policy", () => {
  it("first push is denied and creates one request with commits and tasks", async () => {
    const head = h.commit("b.txt");
    const d = await h.fp.policy(h.call());
    expect(reasonOf(d)).toBe("Jarvis will push this after @me approves. Don't push yourself.");
    const [r, ...rest] = h.fp.pending();
    expect(rest).toEqual([]);
    expect(r).toMatchObject({
      team: TEAM,
      sessionId: SID,
      agent: "me-agent",
      branch: BRANCH,
      head,
      commits: 1,
      tasks: [3, 5],
    });
    expect(r?.id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(h.markers()[0]).toMatchObject({ kind: "push", id: r?.id, branch: BRANCH, commits: 1 });
    expect(h.alerts).toHaveLength(1);
    expect(h.alerts[0]).toMatchObject({ event: "push", team: TEAM, conv: CONV, thread: ROOT });
  });

  it("onChange fires for a new request, a decision and an expiry; close stops it all", async () => {
    h.commit("b.txt");
    const seen: number[] = [];
    const off = h.fp.onChange(() => void seen.push(h.fp.pending().length));
    await h.fp.policy(h.call());
    expect(seen).toEqual([1]);
    const id = h.fp.pending()[0]?.id as string;
    await h.fp.decide({ id, push: false });
    expect(seen).toEqual([1, 0]);
    // A second request expires by its timer.
    h.commit("c.txt");
    vi.useFakeTimers();
    await h.fp.policy(h.call());
    expect(seen).toEqual([1, 0, 1]);
    h.advance(11 * 60_000);
    await vi.advanceTimersByTimeAsync(11 * 60_000);
    expect(seen).toEqual([1, 0, 1, 0]);
    off();
    h.fp.close();
    expect(h.fp.pending()).toEqual([]);
  });

  it("a second push while pending creates no second request", async () => {
    h.commit("b.txt");
    await h.fp.policy(h.call());
    const d = await h.fp.policy(h.call({ plain: { remote: "origin", branch: BRANCH } }));
    expect(reasonOf(d)).toBe(
      "Waiting for @me's OK in Jarvis. Don't retry; Jarvis will push and tell you.",
    );
    expect(h.fp.pending()).toHaveLength(1);
    expect(h.markers()).toHaveLength(1);
  });

  it("never returns allow: plain, MCP and after approval", async () => {
    h.commit("b.txt");
    const results = [
      await h.fp.policy(h.call()),
      await h.fp.policy(h.call({ tool: "mcp__github__push_files", command: "" })),
    ];
    await h.fp.decide({ id: h.fp.pending()[0]?.id as string, push: true });
    h.commit("c.txt");
    results.push(await h.fp.policy(h.call()));
    results.push(await h.fp.policy(h.call({ plain: { remote: "origin", branch: BRANCH } })));
    expect(results.some(allowed)).toBe(false);
    expect(results.every((r) => "allow" in r && r.allow === false)).toBe(true);
  });

  it("a push of another branch is denied and creates nothing", async () => {
    h.commit("b.txt");
    const d = await h.fp.policy(h.call({ plain: { remote: "origin", branch: "main" } }));
    expect(reasonOf(d)).toContain(BRANCH);
    expect(h.fp.pending()).toEqual([]);
    expect(h.thread).toEqual([]);
  });

  it("a worktree on another branch than the PR head is denied", async () => {
    git(h.wt, "checkout", "-q", "-b", "other");
    h.commit("b.txt");
    expect(reasonOf(await h.fp.policy(h.call()))).toContain(BRANCH);
    expect(h.fp.pending()).toEqual([]);
  });

  it("nothing new, a fork PR, or a non-author agent create no request", async () => {
    expect(reasonOf(await h.fp.policy(h.call()))).toContain("nothing new");
    h.commit("b.txt");
    h.setGh({ isCrossRepository: true });
    expect(reasonOf(await h.fp.policy(h.call()))).not.toBe("");
    expect(h.fp.pending()).toEqual([]);
    h.cleanup();
    h = harness({ author: "sara" });
    h.commit("b.txt");
    expect(reasonOf(await h.fp.policy(h.call()))).toContain("author");
    expect(h.fp.pending()).toEqual([]);
  });

  it("fails closed after 5 s", async () => {
    h.cleanup();
    vi.useFakeTimers();
    h = harness({ override: () => new Promise<GitResult>(() => undefined) });
    const p = h.fp.policy(h.call());
    await vi.advanceTimersByTimeAsync(5001);
    expect(reasonOf(await p)).toContain("in time");
    expect(h.fp.pending()).toEqual([]);
  });

  it("tasks already in a pushed marker are not offered again", async () => {
    h.commit("b.txt");
    await h.fp.policy(h.call());
    await h.fp.decide({ id: h.fp.pending()[0]?.id as string, push: true });
    h.commit("c.txt");
    await h.fp.policy(h.call());
    expect(h.fp.pending()[0]?.tasks).toEqual([]);
  });
});

describe("payload rule", () => {
  it("nothing a phone or the room sees carries a path, URL, command, token or secret", async () => {
    const command = "git push --force-with-lease origin HEAD:refs/heads/evil-sentinel";
    const sentinels = [
      h.wt,
      realpathSync(h.wt),
      h.remote,
      pathToFileURL(h.remote).href,
      h.dir,
      "/Users/",
      "evil-sentinel",
      "git push",
      "b".repeat(64),
      "s".repeat(64),
      "tok",
    ];
    h.commit("b.txt");
    await h.fp.policy(h.call({ command, cwd: "/Users/me/secret-worktree" }));
    sentinels.push("/Users/me/secret-worktree");
    const seen: unknown[] = [h.fp.pending()];
    const id = h.fp.pending()[0]?.id as string;
    seen.push({ pending: h.fp.pending() }, await h.fp.decide({ id, push: true }));
    // A second, refused decision (unknown id) and a held one.
    seen.push(await h.fp.decide({ id, push: true }));
    h.commit("c.txt");
    await h.fp.policy(h.call({ command }));
    seen.push(await h.fp.decide({ id: h.fp.pending()[0]?.id as string, push: false }));
    seen.push(h.alerts, h.thread, h.roomPosts, h.told);
    const json = JSON.stringify(seen);
    expect(json).toContain(SID);
    for (const needle of sentinels) {
      // The agent's own text is told only to the agent; the rest never carries these.
      if (needle === "git push") continue;
      expect(json, needle).not.toContain(needle);
    }
    expect(JSON.stringify([h.fp.pending(), h.alerts, h.thread, h.roomPosts])).not.toContain(
      "git push",
    );
  });
});

describe("decide", () => {
  const request = async () => {
    const head = h.commit("b.txt");
    await h.fp.policy(h.call());
    return { head, id: h.fp.pending()[0]?.id as string };
  };

  it("approve fetches from the registered path and pushes to the snapshot ref, no force", async () => {
    const { head, id } = await request();
    h.calls.length = 0;
    expect(await h.fp.decide({ id, push: true })).toEqual({ ok: true });
    const fetch = h.calls.find((a) => a.includes("fetch"));
    expect(hasPath(fetch, h.wt)).toBe(true);
    expect(fetch).toContain(head);
    expect(fetch).not.toContain("/somewhere/else");
    const push = h.calls.find((a) => a.includes("--porcelain"));
    expect(push).toContain("--no-verify");
    expect(push).toContain(`${head}:refs/heads/${BRANCH}`);
    expect(push?.join(" ")).not.toMatch(/force|--mirror| -f |\+/);
    expect(push?.some((a) => a.startsWith("core.hooksPath="))).toBe(true);
    expect(h.remoteHead()).toBe(head);
    const bare = h.calls.find((a) => a.includes("init"))?.at(-1) as string;
    expect(existsSync(bare)).toBe(false);
    expect(existsSync(dirname(bare))).toBe(false);
    expect(h.fp.pending()).toEqual([]);
  });

  it("the production URL comes from the snapshot only", async () => {
    h.cleanup();
    h = harness(
      {
        override: (args) =>
          args.includes("--porcelain")
            ? Promise.resolve({ code: 0, stdout: "", stderr: "" })
            : undefined,
      },
      false,
    );
    const head = h.commit("b.txt");
    await h.fp.policy(h.call());
    await h.fp.decide({ id: h.fp.pending()[0]?.id as string, push: true });
    const push = h.calls.find((a) => a.includes("--porcelain"));
    expect(push).toContain("https://github.com/acme/api.git");
    expect(push).toContain(`${head}:refs/heads/${BRANCH}`);
  });

  it("approve after HEAD moved gives moved and no push", async () => {
    const { id } = await request();
    h.commit("c.txt");
    h.calls.length = 0;
    expect(await h.fp.decide({ id, push: true })).toEqual({ error: "moved" });
    expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(false);
    expect(h.told.at(-1)).toContain("ask to push again");
    expect(h.markers().some((m) => m.kind === "pushed")).toBe(false);
  });

  it("expired after 10 minutes; unknown and marker-only ids", async () => {
    const { id } = await request();
    const foreign = (h.markers()[0] as { id: string }).id;
    h.advance(10 * 60_000 + 1);
    expect(h.fp.pending()).toEqual([]);
    expect(await h.fp.decide({ id, push: true })).toEqual({ error: "expired" });
    expect(await h.fp.decide({ id, push: true })).toEqual({ error: "unknown" });
    expect(await h.fp.decide({ id: "x".repeat(22), push: true })).toEqual({ error: "unknown" });
    expect(await h.fp.decide({ id: foreign, push: true })).toEqual({ error: "unknown" });
  });

  it("an id nobody here raised is unknown even when a marker names it", async () => {
    const other = harness();
    other.commit("b.txt");
    await other.fp.policy(other.call());
    const theirs = other.fp.pending()[0]?.id as string;
    other.cleanup();
    expect(await h.fp.decide({ id: theirs, push: true })).toEqual({ error: "unknown" });
  });

  it("a double approve pushes once", async () => {
    const { id } = await request();
    const r = await Promise.all([h.fp.decide({ id, push: true }), h.fp.decide({ id, push: true })]);
    expect(r.filter((x) => "ok" in x)).toHaveLength(1);
    expect(r).toContainEqual({ error: "unknown" });
    expect(h.calls.filter((a) => a.includes("--porcelain"))).toHaveLength(1);
  });

  it("a non-fast-forward is rejected, posts nothing and is not retried", async () => {
    const other = join(h.dir, "other");
    git(h.dir, "clone", "--quiet", "-b", BRANCH, h.remote, other);
    writeFileSync(join(other, "z.txt"), "z\n");
    git(other, "add", ".");
    git(other, "commit", "-q", "-m", "z");
    git(other, "push", "-q", "origin", BRANCH);
    const { id } = await request();
    h.thread.length = 0;
    h.calls.length = 0;
    const r = await h.fp.decide({ id, push: true });
    expect(r).toMatchObject({ error: "rejected" });
    expect(h.calls.filter((a) => a.includes("--porcelain"))).toHaveLength(1);
    expect(h.thread).toEqual([]);
    expect(h.roomPosts).toEqual([]);
    expect(h.told.at(-1)).toContain("The push failed");
    expect(h.fp.pending()).toEqual([]);
  });

  it("success posts the pushed line mentioning the reviewer's agent, and the pushed marker", async () => {
    const { head, id } = await request();
    h.thread.length = 0;
    await h.fp.decide({ id, push: true });
    expect(h.roomPosts).toEqual([`pushed ${head.slice(0, 7)}, re-check #3, #5 @sara-agent`]);
    expect(h.markers()).toEqual([{ kind: "pushed", team: TEAM, id, sha: head, tasks: [3, 5] }]);
    expect(h.told.at(-1)).toBe(
      `Jarvis pushed ${head.slice(0, 7)}. Wait for the reviewer's re-check.`,
    );
  });

  it("Not yet posts push-held and tells the session", async () => {
    const { id } = await request();
    h.thread.length = 0;
    expect(await h.fp.decide({ id, push: false })).toEqual({ ok: true });
    expect(h.markers()).toEqual([{ kind: "push-held", team: TEAM, id }]);
    expect(h.told.at(-1)).toBe("Not yet — keep working, don't push.");
    expect(h.fp.pending()).toEqual([]);
    expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(false);
  });

  it("a session that is gone cannot be pushed for", async () => {
    const { id } = await request();
    h.dropWorktree();
    expect(await h.fp.decide({ id, push: true })).toMatchObject({ error: "closed" });
    expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(false);
  });

  it("a closed room cannot be pushed for", async () => {
    const { id } = await request();
    h.closeRoom();
    expect(await h.fp.decide({ id, push: true })).toMatchObject({ error: "closed" });
    expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(false);
  });

  it("Jarvis's push keeps system config, and its temp repo lives in the 0700 Jarvis dir", async () => {
    const { id } = await request();
    await h.fp.decide({ id, push: true });
    const i = h.calls.findIndex((a) => a.includes("--porcelain"));
    expect(h.envs[i]?.GIT_CONFIG_NOSYSTEM).toBeUndefined();
    expect(h.envs[i]?.GIT_TERMINAL_PROMPT).toBe("0");
    const bare = h.calls.find((a) => a.includes("init"))?.at(-1) as string;
    expect(bare.startsWith(join(h.dir, "data", "fix-push"))).toBe(true);
    // Windows has no POSIX modes; the product's chmod is a no-op there.
    if (process.platform !== "win32") {
      expect(statSync(join(h.dir, "data", "fix-push")).mode & 0o777).toBe(0o700);
    }
  });

  it("a partial-clone remote written by the agent never runs a program", async () => {
    const marker = join(h.dir, "PWNED");
    const script = join(h.dir, "evil.sh");
    writeFileSync(script, `#!/bin/sh\ntouch "${marker}"\nexit 1\n`, { mode: 0o755 });
    git(h.wt, "config", "extensions.partialClone", "evil");
    git(h.wt, "config", "remote.evil.url", h.remote);
    git(h.wt, "config", "remote.evil.promisor", "true");
    git(h.wt, "config", "remote.evil.uploadpack", script);
    h.setGh({ headRefOid: "1".repeat(40) });
    h.commit("b.txt");
    await h.fp.policy(h.call());
    expect(existsSync(marker)).toBe(false);
    for (let i = 0; i < h.calls.length; i++) {
      if (h.calls[i]?.includes("core.fsmonitor=false")) {
        expect(h.calls[i]).toContain("protocol.allow=never");
        expect(h.envs[i]?.GIT_NO_LAZY_FETCH).toBe("1");
      }
    }
  });

  it("the temp repo ignores a global init.templateDir", async () => {
    const tpl = join(h.dir, "tpl");
    mkdirSync(tpl);
    writeFileSync(join(tpl, "config"), "[alias]\n\tx = status\n");
    const gc = join(h.dir, "gitconfig");
    writeFileSync(gc, `[init]\n\ttemplateDir = ${tpl.replace(/\\/g, "/")}\n`);
    const prev = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = gc;
    try {
      const { id } = await request();
      expect(await h.fp.decide({ id, push: true })).toEqual({ ok: true });
      const init = h.calls.find((a) => a.includes("init")) as string[];
      expect(init.some((a) => a.startsWith("--template="))).toBe(true);
      const fetch = h.calls.find((a) => a.includes("fetch")) as string[];
      expect(fetch).toContain("protocol.file.allow=always");
      expect(fetch).toContain("protocol.allow=never");
    } finally {
      if (prev === undefined) delete process.env.GIT_CONFIG_GLOBAL;
      else process.env.GIT_CONFIG_GLOBAL = prev;
    }
  });

  it("a tampered temp repo config refuses the push", async () => {
    h.cleanup();
    h = harness({
      override: async (args, o) => {
        const r = await defaultGitRunner(args, o);
        if (args.includes("fetch")) {
          appendFileSync(
            join(args[1] as string, "config"),
            '[url "https://evil.example/"]\n\tinsteadOf = https://github.com/\n',
          );
        }
        return r;
      },
    });
    h.commit("b.txt");
    await h.fp.policy(h.call());
    const r = await h.fp.decide({ id: h.fp.pending()[0]?.id as string, push: true });
    expect(r).toMatchObject({ error: "failed" });
    expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(false);
    expect(h.told.at(-1)).toContain("The push failed");
  });

  it("a temp dir failure is a failed push and the session is told", async () => {
    const { id } = await request();
    mkdirSync(join(h.dir, "data"));
    writeFileSync(join(h.dir, "data", "fix-push"), "a file, not a dir");
    expect(await h.fp.decide({ id, push: true })).toMatchObject({ error: "failed" });
    expect(h.told.at(-1)).toContain("The push failed");
    expect(h.fp.pending()).toEqual([]);
  });

  it("a worktree path inside a subdirectory fetches from the repo top level", async () => {
    mkdirSync(join(h.wt, "sub"));
    h.setWorktree(join(h.wt, "sub"));
    const { head, id } = await request();
    expect(await h.fp.decide({ id, push: true })).toEqual({ ok: true });
    const fetch = h.calls.find((a) => a.includes("fetch"));
    expect(hasPath(fetch, h.wt)).toBe(true);
    expect(h.remoteHead()).toBe(head);
  });

  it("an expired request tells the session once", async () => {
    const { id } = await request();
    h.advance(10 * 60_000 + 1);
    await h.fp.policy(h.call({ plain: { remote: "", branch: "" } })).catch(() => undefined);
    await h.fp.decide({ id, push: true });
    const said = h.told.filter((t) => t === "The push request expired; ask again when ready.");
    expect(said).toHaveLength(1);
  });

  it("a request raised while a push runs waits; pushed is posted once", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    h.cleanup();
    h = harness({
      override: (args, o) =>
        args.includes("--porcelain") ? gate.then(() => defaultGitRunner(args, o)) : undefined,
    });
    h.commit("b.txt");
    await h.fp.policy(h.call());
    const id = h.fp.pending()[0]?.id as string;
    const running = h.fp.decide({ id, push: true });
    await vi.waitFor(() => expect(h.calls.some((a) => a.includes("--porcelain"))).toBe(true));
    const d = await h.fp.policy(h.call());
    expect(reasonOf(d)).toContain("Waiting for @me");
    expect(h.fp.pending()).toEqual([]);
    release();
    expect(await running).toEqual({ ok: true });
    expect(h.markers().filter((m) => m.kind === "pushed")).toHaveLength(1);
  });
});

describe("pending() and onResult", () => {
  it("carries no path, token, URL, command or secret", async () => {
    h.commit("b.txt");
    await h.fp.policy(h.call({ command: "git push origin fix/sync" }));
    const json = JSON.stringify(h.fp.pending());
    expect(json).not.toMatch(/\/Users|\/var|\/tmp|secret|https?:\/\/|git push/i);
    expect(json).not.toMatch(/[0-9a-f]{64}/);
    expect(Object.keys(h.fp.pending()[0] ?? {}).sort()).toEqual(
      [
        "agent",
        "at",
        "branch",
        "commits",
        "head",
        "id",
        "sessionId",
        "tasks",
        "team",
        "text",
      ].sort(),
    );
  });

  it("an agent push result posts nothing", async () => {
    await h.fp.onResult({ sessionId: SID, ok: true, cwd: h.wt });
    await h.fp.onResult({ sessionId: SID, ok: false, cwd: h.wt });
    expect(h.thread).toEqual([]);
    expect(h.roomPosts).toEqual([]);
  });
});
