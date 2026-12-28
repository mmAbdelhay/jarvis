// copy:* with real git in temporary folders: the laptop's service and the
// phone's, carried between by hand the way the phone app does it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join, relative } from "node:path";
import type { AgentConfig } from "@jarvis/core";
import { phoneOrigin, shareableOrigin } from "@jarvis/platform";
import type { CopyOffer, CopyReceived, CopyResult, PhoneAccessLevel } from "@jarvis/wire";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JarvisConfig } from "./config.js";
import { createTransfers } from "./copy-transfers.js";
import { DESKTOP_ORIGIN, type Origin } from "./dispatch.js";
import { createProjectCopy, type ProjectCopy } from "./project-copy.js";

// Windows has no file modes, and the `gh` here is a shell script.
const onWindows = process.platform === "win32";
// Many git processes a test, each several times slower to start there.
if (onWindows) vi.setConfig({ testTimeout: 120_000 });

// Each copies real repositories with real git, which is slow on a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const PHONE: Origin = { kind: "remote", deviceId: "abcd1234", deviceName: "Galaxy A52" };
const APP: Origin = { kind: "remote", deviceId: "app00000", deviceName: "App" };
const FROM_PHONE = "Galaxy-A52-abcd";

let tmp: string;
let env: NodeJS.ProcessEnv;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "jarvis-copy-test-")));
  writeFileSync(
    join(tmp, "gitconfig"),
    "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n",
  );
  signedIn([]);
  env = {
    ...process.env,
    // Never the real `gh`.
    PATH: `${join(tmp, "bin")}${delimiter}${process.env["PATH"]}`,
    GIT_CONFIG_GLOBAL: join(tmp, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
  };
});

afterEach(() => rmSync(tmp, { recursive: true, force: true }));

/** A `gh` signed in to these accounts, the first of them active. */
function signedIn(logins: string[]) {
  const accounts = logins.map((login, i) => ({ login, active: i === 0 }));
  mkdirSync(join(tmp, "bin"), { recursive: true });
  writeFileSync(
    join(tmp, "bin/gh"),
    `#!/bin/sh\n[ "$2" = status ] || exit 1\necho '${JSON.stringify({ hosts: { "github.com": accounts } })}'\n`,
  );
  chmodSync(join(tmp, "bin/gh"), 0o755);
}

const git = (dir: string, ...args: string[]) =>
  execFileSync("git", args, { cwd: dir, env, encoding: "utf8" }).trim();

function write(dir: string, path: string, text: string) {
  mkdirSync(join(dir, path, ".."), { recursive: true });
  writeFileSync(join(dir, path), text);
}

function commit(dir: string, path: string, text: string, message = `change ${path}`): string {
  write(dir, path, text);
  git(dir, "add", "--", path);
  git(dir, "commit", "-qm", message);
  return git(dir, "rev-parse", "HEAD");
}

function repo(name: string): string {
  const dir = join(tmp, name);
  mkdirSync(dir);
  git(dir, "init", "-q");
  commit(dir, "readme.md", "one\n", "first");
  return dir;
}

/** Every file of the working tree and the index, with what git reports. */
function snapshot(dir: string) {
  const files: Record<string, string> = {};
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, entry.name);
      if (entry.name === ".git") continue;
      if (entry.isDirectory()) walk(path);
      else
        files[relative(dir, path)] = createHash("sha256").update(readFileSync(path)).digest("hex");
    }
  };
  walk(dir);
  return {
    files,
    index: createHash("sha256")
      .update(readFileSync(join(dir, ".git/index")))
      .digest("hex"),
    head: git(dir, "symbolic-ref", "HEAD"),
    tip: git(dir, "rev-parse", "HEAD"),
    status: git(dir, "--no-optional-locks", "status", "--porcelain"),
  };
}

type Side = {
  copy: ProjectCopy;
  config: () => JarvisConfig;
  setRegistry(next: JarvisConfig["registry"]): void;
  setAccess(level: PhoneAccessLevel): void;
  setNow(at: number): void;
  /** The core is killed at its next config write, just before or just after it. */
  killAt(when: "before" | "after"): Promise<void>;
  restart(): void;
  failSaves(fail: boolean): void;
};

function side(name: string, isPhone: boolean, projects: Record<string, string>): Side {
  // The plain agent jarvisd writes on first run.
  const registry = {
    agents: { claude: { command: "claude", default: true, vendor: "anthropic" } },
    routing: [],
  };
  let config = { projects, access: {}, registry } as unknown as JarvisConfig;
  let now = 1_000;
  let kill: { when: "before" | "after"; reached: () => void } | undefined;
  let failing = false;
  const start = () =>
    createProjectCopy({
      language: "en",
      isPhone,
      config: () => config,
      writeConfig: async (update) => {
        if (failing) return { ok: false, detail: "disk full" };
        if (kill?.when !== "before") config = update(config);
        if (kill !== undefined) {
          kill.reached();
          await new Promise(() => undefined);
        }
        return { ok: true };
      },
      transfers: createTransfers({ dir: join(tmp, `${name}-tmp`), now: () => now }),
      env: () => env,
      home: join(tmp, `${name}-home`),
      projectsRoot: join(tmp, "phone-root"),
    });
  return {
    copy: start(),
    killAt: (when) =>
      new Promise((reached) => {
        kill = { when, reached };
      }),
    failSaves(fail) {
      failing = fail;
    },
    restart() {
      kill = undefined;
      this.copy = start();
    },
    config: () => config,
    setRegistry(next) {
      config = { ...config, registry: next };
    },
    setAccess(level) {
      config = { ...config, access: { app: { phone: level, runner: "off" } } };
    },
    setNow(at) {
      now = at;
    },
  };
}

function ok<T>(result: CopyResult<T>): T {
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ""}`);
  return result;
}

const reason = (result: CopyResult<unknown>) => (result.ok ? "ok" : result.reason);

async function download(from: Side, origin: Origin, offer: CopyOffer): Promise<Buffer> {
  if (offer.offerId === null) return Buffer.alloc(0);
  const parts: Buffer[] = [];
  let offset = 0;
  for (;;) {
    const part = ok(await from.copy.read(origin, offer.offerId, offset));
    const data = Buffer.from(part.data, "base64");
    parts.push(data);
    offset += data.length;
    if (part.done) break;
  }
  ok(await from.copy.close(origin, offer.offerId));
  return Buffer.concat(parts);
}

/** What the phone app does: offer on one core, receive on the other. */
async function transfer(
  from: Side,
  fromOrigin: Origin,
  to: Side,
  toOrigin: Origin,
  have?: string[],
): Promise<CopyReceived> {
  const offer = ok(await from.copy.offer(fromOrigin, "app", have === undefined ? {} : { have }));
  const data = await download(from, fromOrigin, offer);
  const begun = ok(
    await to.copy.receiveBegin(toOrigin, { ...offer, project: "app", from: "laptop" }),
  );
  if (data.length > 0) {
    ok(await to.copy.receiveAppend(toOrigin, begun.receiveId, 0, data.toString("base64")));
  }
  return ok(await to.copy.receiveFinish(toOrigin, begun.receiveId));
}

function pair() {
  const source = repo("laptop-app");
  const laptop = side("laptop", false, { app: source });
  laptop.setAccess("edit");
  const phone = side("phone", true, {});
  const copy = join(tmp, "phone-root/app");
  return {
    source,
    laptop,
    phone,
    copy,
    toPhone: async () =>
      transfer(laptop, PHONE, phone, APP, (await phone.copy.info(APP, "app").then(ok)).have),
    toLaptop: async () =>
      transfer(phone, APP, laptop, PHONE, (await laptop.copy.info(PHONE, "app").then(ok)).have),
  };
}

describe("copy:* from the laptop to the phone and back", () => {
  it("makes a first copy, brings phone work back and takes it", async () => {
    const t = pair();
    git(t.source, "branch", "feature");
    git(t.source, "tag", "-a", "v1", "-m", "v1");
    git(t.source, "remote", "add", "origin", "git@github.com-work:me/app.git");
    write(t.source, ".gitignore", ".env\n");
    commit(t.source, ".gitignore", ".env\n");
    write(t.source, ".env", "SECRET=1\n");
    write(t.source, "draft.txt", "not committed\n");

    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    expect(offer).toMatchObject({
      currentBranch: "main",
      untracked: 1,
      uncommitted: 0,
      ignoredFiles: [".env"],
      origin: "git@github.com-work:me/app.git",
    });

    const first = await t.toPhone();
    expect(first).toMatchObject({ firstCopy: true, currentBranch: "main", path: t.copy });
    expect(t.phone.config().projects).toEqual({ app: t.copy });
    expect(git(t.copy, "branch", "--format=%(refname:short)").split("\n")).toEqual([
      "feature",
      "main",
    ]);
    expect(git(t.copy, "tag")).toBe("v1");
    expect(git(t.copy, "remote", "get-url", "origin")).toBe("https://github.com/me/app.git");
    expect(git(t.copy, "config", "jarvis.originalOrigin")).toBe("git@github.com-work:me/app.git");
    expect(existsSync(join(t.copy, ".env"))).toBe(false);
    expect(existsSync(join(t.copy, "draft.txt"))).toBe(false);
    expect(git(t.copy, "status", "--porcelain")).toBe("");
    expect(ok(await t.phone.copy.info(APP, "app")).unsent).toBe(0);

    git(t.copy, "switch", "-qc", "phone/a52/app");
    const work = commit(t.copy, "phone.txt", "from the phone\n");
    write(t.source, "readme.md", "uncommitted on the laptop\n");
    const before = snapshot(t.source);

    const back = await t.toLaptop();
    expect(back.from).toBe(FROM_PHONE);
    expect(back.branches.every((branch) => branch.result === "fetched")).toBe(true);
    expect(snapshot(t.source)).toEqual(before);

    const arrived = ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app"));
    expect(arrived.clean).toBe(false);
    const item = arrived.items.find((entry) => entry.branch === "phone/a52/app");
    expect(item).toMatchObject({
      from: FROM_PHONE,
      sha: work,
      merged: false,
      ahead: 1,
      conflicts: false,
      files: [{ path: "phone.txt", status: "A", insertions: 1, deletions: 0 }],
    });
    expect(item?.commits).toMatchObject([{ sha: work, subject: "change phone.txt", author: "T" }]);
    const diff = ok(
      await t.laptop.copy.fileDiff(DESKTOP_ORIGIN, "app", FROM_PHONE, "phone/a52/app", "phone.txt"),
    );
    expect(diff.diff.hunks).toHaveLength(1);
    expect(snapshot(t.source)).toEqual(before);

    const taken = { from: FROM_PHONE, branch: "phone/a52/app", sha: work };
    expect(
      reason(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", { ...taken, mode: "merge" })),
    ).toBe("dirty");
    expect(snapshot(t.source)).toEqual(before);
    ok(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", { ...taken, mode: "branch", name: "mine" }));
    expect(git(t.source, "rev-parse", "mine")).toBe(work);
    expect(
      reason(
        await t.laptop.copy.take(DESKTOP_ORIGIN, "app", {
          ...taken,
          mode: "branch",
          name: "mine",
        }),
      ),
    ).toBe("branch-exists");

    git(t.source, "checkout", "-q", "--", "readme.md");
    rmSync(join(t.source, "draft.txt"));
    const merged = ok(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", { ...taken, mode: "merge" }));
    expect(merged).toMatchObject({ branch: "main", result: "fast-forward" });
    expect(readFileSync(join(t.source, "phone.txt"), "utf8")).toBe("from the phone\n");

    expect(ok(await t.laptop.copy.discard(DESKTOP_ORIGIN, "app", FROM_PHONE)).removed).toBe(3);
    expect(git(t.source, "for-each-ref", "refs/jarvis/")).toBe("");
    expect(git(t.source, "rev-parse", "mine")).toBe(work);
  });

  it("copies only what is new, and never moves a branch in use", async () => {
    const t = pair();
    git(t.source, "branch", "side");
    await t.toPhone();
    const whole = ok(await t.laptop.copy.offer(PHONE, "app")).size;

    // Nothing new: no bundle at all.
    const have = ok(await t.phone.copy.info(APP, "app")).have;
    expect(ok(await t.laptop.copy.offer(PHONE, "app", { have }))).toMatchObject({
      offerId: null,
      size: 0,
      sha256: "",
    });

    const main = commit(t.source, "two.txt", "two\n");
    git(t.source, "branch", "-f", "side", main);
    git(t.source, "branch", "fresh", main);
    expect(ok(await t.laptop.copy.offer(PHONE, "app", { have })).size).toBeLessThan(whole + 400);
    write(t.copy, "readme.md", "edited on the phone\n");
    write(t.copy, "note.txt", "untracked\n");
    const before = snapshot(t.copy);

    const second = await t.toPhone();
    expect(Object.fromEntries(second.branches.map((b) => [b.name, b.result]))).toEqual({
      main: "kept",
      side: "moved",
      fresh: "created",
    });
    expect(snapshot(t.copy)).toEqual(before);
    expect(git(t.copy, "rev-parse", "refs/jarvis/laptop/main")).toBe(main);

    // A branch name pointing at a commit already there needs no bundle.
    git(t.source, "branch", "again", main);
    const third = await t.toPhone();
    expect(third.branches.find((b) => b.name === "again")?.result).toBe("created");

    // The phone takes the laptop's commits into its checked-out branch itself.
    git(t.copy, "checkout", "-q", "--", "readme.md");
    rmSync(join(t.copy, "note.txt"));
    const taken = ok(
      await t.phone.copy.take(APP, "app", {
        from: "laptop",
        branch: "main",
        sha: main,
        mode: "merge",
      }),
    );
    expect(taken.result).toBe("fast-forward");
  });

  it("says when a merge would conflict, and leaves the tree alone", async () => {
    const t = pair();
    await t.toPhone();
    const work = commit(t.copy, "readme.md", "phone\n");
    commit(t.source, "readme.md", "laptop\n");
    await t.toLaptop();
    const before = snapshot(t.source);
    const [item] = ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app")).items;
    expect(item).toMatchObject({ conflicts: true, conflictFiles: ["readme.md"] });
    const input = { from: FROM_PHONE, branch: "main", sha: work, mode: "merge" };
    expect(reason(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", input))).toBe("conflicts");
    expect(snapshot(t.source)).toEqual(before);
    expect(
      reason(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", { ...input, sha: "0".repeat(40) })),
    ).toBe("moved");
  });

  it("resumes an interrupted transfer and refuses a wrong hash", async () => {
    const t = pair();
    writeFileSync(
      join(t.source, "big.bin"),
      Buffer.from(Array.from({ length: 700_000 }, (_, i) => (i * 7919 + (i >> 3)) % 256)),
    );
    git(t.source, "add", "big.bin");
    git(t.source, "commit", "-qm", "big");
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    const data = await download(t.laptop, PHONE, offer);
    expect(data.length).toBe(offer.size);
    const input = { ...offer, project: "app" };

    const first = ok(await t.phone.copy.receiveBegin(APP, input));
    const head = data.subarray(0, 1_000).toString("base64");
    expect(ok(await t.phone.copy.receiveAppend(APP, first.receiveId, 0, head)).received).toBe(
      1_000,
    );
    // The connection drops; the app begins again and is told where it was.
    const again = ok(await t.phone.copy.receiveBegin(APP, input));
    expect(again).toMatchObject({ receiveId: first.receiveId, received: 1_000 });
    // A repeated chunk changes nothing.
    expect(ok(await t.phone.copy.receiveAppend(APP, again.receiveId, 0, head)).received).toBe(
      1_000,
    );
    expect(reason(await t.phone.copy.receiveFinish(APP, again.receiveId))).toBe("invalid");
    for (let at = 1_000; at < data.length; at += 200_000) {
      const part = data.subarray(at, at + 200_000).toString("base64");
      ok(await t.phone.copy.receiveAppend(APP, again.receiveId, at, part));
    }
    ok(await t.phone.copy.receiveFinish(APP, again.receiveId));
    expect(statSync(join(t.copy, "big.bin")).size).toBe(700_000);
    await expect.poll(() => readdirSync(join(tmp, "phone-tmp"))).toEqual([]);

    rmSync(t.copy, { recursive: true });
    const other = side("other", true, {});
    const bad = ok(await other.copy.receiveBegin(APP, { ...input, sha256: "a".repeat(64) }));
    for (let at = 0; at < data.length; at += 200_000) {
      const part = data.subarray(at, at + 200_000).toString("base64");
      ok(await other.copy.receiveAppend(APP, bad.receiveId, at, part));
    }
    expect(reason(await other.copy.receiveFinish(APP, bad.receiveId))).toBe("bad-hash");
    expect(existsSync(t.copy)).toBe(false);
    expect(other.config().projects).toEqual({});
  });

  it("leaves nothing behind when a bundle cannot be read", async () => {
    const t = pair();
    const data = Buffer.from("not a bundle");
    const begun = ok(
      await t.phone.copy.receiveBegin(APP, {
        project: "app",
        size: data.length,
        sha256: createHash("sha256").update(data).digest("hex"),
        branches: [{ name: "main", sha: "1".repeat(40) }],
        tags: [],
        currentBranch: "main",
        origin: null,
      }),
    );
    ok(await t.phone.copy.receiveAppend(APP, begun.receiveId, 0, data.toString("base64")));
    expect(reason(await t.phone.copy.receiveFinish(APP, begun.receiveId))).toBe("bad-bundle");
    expect(readdirSync(join(tmp, "phone-root"))).toEqual([]);
  });

  it("expires offers, keeps them private and limits their number", async () => {
    const t = pair();
    const offers: CopyOffer[] = [];
    for (let i = 0; i < 5; i += 1) offers.push(ok(await t.laptop.copy.offer(PHONE, "app")));
    const files = readdirSync(join(tmp, "laptop-tmp"));
    await expect.poll(() => readdirSync(join(tmp, "laptop-tmp")).length).toBe(4);
    expect(files.length).toBeGreaterThanOrEqual(4);
    for (const file of readdirSync(join(tmp, "laptop-tmp"))) {
      if (!onWindows) expect(statSync(join(tmp, "laptop-tmp", file)).mode & 0o777).toBe(0o600);
    }
    const last = offers[4]?.offerId;
    // Another device cannot read it.
    expect(reason(await t.laptop.copy.read(APP, last, 0))).toBe("not-found");
    ok(await t.laptop.copy.read(PHONE, last, 0));
    t.laptop.setNow(10_000_000);
    expect(reason(await t.laptop.copy.read(PHONE, last, 0))).toBe("not-found");
    await expect.poll(() => readdirSync(join(tmp, "laptop-tmp"))).toEqual([]);
  });
});

describe("copy:* and work that has not been taken", () => {
  it("keeps it under another name when a new copy of the branch arrives", async () => {
    const t = pair();
    await t.toPhone();
    const first = commit(t.copy, "phone.txt", "first\n");
    const sent = await t.toLaptop();
    const shas = sent.branches.map((branch) => branch.sha);
    ok(await t.phone.copy.confirm(APP, "app", shas));
    ok(await t.phone.copy.remove(APP, "app"));
    await t.toPhone();
    const second = commit(t.copy, "other.txt", "second\n");
    await t.toLaptop();
    // Sent again, nothing is added.
    await t.toLaptop();

    const kept = `main-${first.slice(0, 7)}`;
    const items = ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app")).items;
    expect(items.map(({ branch, sha }) => [branch, sha])).toEqual([
      ["main", second],
      [kept, first],
    ]);
    const input = { from: FROM_PHONE, branch: kept, sha: first };
    ok(await t.laptop.copy.take(DESKTOP_ORIGIN, "app", { ...input, mode: "merge" }));
    expect(readFileSync(join(t.source, "phone.txt"), "utf8")).toBe("first\n");
    expect(ok(await t.laptop.copy.discard(DESKTOP_ORIGIN, "app", FROM_PHONE, kept)).removed).toBe(
      1,
    );
    expect(git(t.source, "rev-parse", `refs/jarvis/${FROM_PHONE}/main`)).toBe(second);
  });

  it("keeps no second name for work a local branch has", async () => {
    const t = pair();
    await t.toPhone();
    const first = commit(t.copy, "phone.txt", "first\n");
    await t.toLaptop();
    git(t.source, "branch", "mine", first);
    git(t.copy, "commit", "-q", "--amend", "-m", "amended");
    await t.toLaptop();
    expect(ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app")).items).toHaveLength(1);
  });

  it("takes a branch whose name stands in another's way, from either side", async () => {
    const t = pair();
    git(t.source, "branch", "fix");
    git(t.source, "tag", "v1");
    await t.toPhone();
    git(t.source, "branch", "-m", "fix", "fix/one");
    git(t.source, "tag", "-d", "v1");
    git(t.source, "tag", "v1/a");
    const main = commit(t.source, "new.txt", "new\n");
    for (let i = 0; i < 2; i += 1) {
      const again = await t.toPhone();
      // The phone's own `fix` is in the way, and stays.
      expect(again.branches.find((branch) => branch.name === "fix/one")?.result).toBe("kept");
    }
    expect(git(t.copy, "rev-parse", "refs/jarvis/laptop/main")).toBe(main);
    expect(git(t.copy, "rev-parse", "refs/jarvis/laptop/fix/one")).toBe(
      git(t.source, "rev-parse", "fix/one"),
    );

    git(t.copy, "switch", "-qc", "work/a");
    const slash = commit(t.copy, "w.txt", "w\n");
    await t.toLaptop();
    git(t.copy, "branch", "-m", "work/a", "work");
    git(t.copy, "reset", "-q", "--hard", "HEAD~1");
    const flat = commit(t.copy, "w2.txt", "w2\n");
    await t.toLaptop();
    const items = ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app")).items;
    const found = Object.fromEntries(items.map((item) => [item.branch, item.sha]));
    expect(found).toMatchObject({ work: flat, [`work-a-${slash.slice(0, 7)}`]: slash });
    expect(found).not.toHaveProperty("work/a");
  });

  it("loses neither of two names that differ only in case", async () => {
    const t = pair();
    await t.toPhone();
    git(t.copy, "switch", "-qc", "Fix");
    const upper = commit(t.copy, "u.txt", "u\n");
    await t.toLaptop();
    git(t.copy, "switch", "-q", "main");
    git(t.copy, "branch", "-D", "Fix");
    git(t.copy, "switch", "-qc", "fix");
    const lower = commit(t.copy, "l.txt", "l\n");
    await t.toLaptop();
    const items = ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app")).items;
    expect(items.map((item) => item.sha)).toEqual(expect.arrayContaining([upper, lower]));
  });
});

describe("copy:* asked twice", () => {
  it("answers a repeated finish with the first one's result", async () => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    const data = await download(t.laptop, PHONE, offer);
    const begun = ok(await t.phone.copy.receiveBegin(APP, { ...offer, project: "app" }));
    ok(await t.phone.copy.receiveAppend(APP, begun.receiveId, 0, data.toString("base64")));
    const first = t.phone.copy.receiveFinish(APP, begun.receiveId);
    // Giving up on the answer does not pull the file away.
    ok(await t.phone.copy.receiveCancel(APP, begun.receiveId));
    const during = t.phone.copy.receiveFinish(APP, begun.receiveId);
    expect(ok(await first).firstCopy).toBe(true);
    expect(await during).toEqual(await first);
    expect(await t.phone.copy.receiveFinish(APP, begun.receiveId)).toEqual(await first);
    // Only to the device that sent it, and not for ever.
    expect(reason(await t.phone.copy.receiveFinish(PHONE, begun.receiveId))).toBe("not-found");
    t.phone.setNow(10_000_000);
    expect(reason(await t.phone.copy.receiveFinish(APP, begun.receiveId))).toBe("not-found");
  });

  it("joins an offer that is still being made", async () => {
    const t = pair();
    const [one, two, other] = await Promise.all([
      t.laptop.copy.offer(PHONE, "app"),
      t.laptop.copy.offer(PHONE, "app"),
      t.laptop.copy.offer(APP, "app"),
    ]);
    expect(ok(two).offerId).toBe(ok(one).offerId);
    expect(ok(other).offerId).not.toBe(ok(one).offerId);
    expect(readdirSync(join(tmp, "laptop-tmp"))).toHaveLength(2);
    expect(ok(await t.laptop.copy.offer(PHONE, "app")).offerId).not.toBe(ok(one).offerId);
  });
});

describe("copy:* when the phone's core is killed", () => {
  const folders = () => readdirSync(join(tmp, "phone-root"));

  it("puts a project back when its removal was not saved", async () => {
    const t = pair();
    await t.toPhone();
    const reached = t.phone.killAt("before");
    void t.phone.copy.remove(APP, "app");
    await reached;
    t.phone.restart();
    expect(ok(await t.phone.copy.info(APP, "app")).exists).toBe(true);
    await expect.poll(folders).toEqual(["app"]);
  });

  it("finishes a removal that was saved, and copies the project again", async () => {
    const t = pair();
    await t.toPhone();
    const reached = t.phone.killAt("after");
    void t.phone.copy.remove(APP, "app");
    await reached;
    expect(folders()).not.toContain("app");
    t.phone.restart();
    expect((await t.toPhone()).firstCopy).toBe(true);
    await expect.poll(folders).toEqual(["app"]);
  });

  it("replaces what an unsaved first copy left, unless something was done in it", async () => {
    const t = pair();
    const reached = t.phone.killAt("before");
    void t.toPhone();
    await reached;
    expect(folders()).toContain("app");
    t.phone.restart();
    const offer = { ...ok(await t.laptop.copy.offer(PHONE, "app")), project: "app" };

    write(t.copy, "note.txt", "mine\n");
    expect(reason(await t.phone.copy.receiveBegin(APP, offer))).toBe("exists");
    rmSync(join(t.copy, "note.txt"));
    const own = commit(t.copy, "work.txt", "mine\n");
    expect(reason(await t.phone.copy.receiveBegin(APP, offer))).toBe("exists");
    expect(git(t.copy, "rev-parse", "HEAD")).toBe(own);
    git(t.copy, "reset", "-q", "--hard", "HEAD~1");

    expect((await t.toPhone()).firstCopy).toBe(true);
    await expect.poll(folders).toEqual(["app"]);
    // Listed now, so no longer marked as a leftover.
    expect(existsSync(join(t.copy, ".git/jarvis-copying"))).toBe(false);
  });

  it("undoes a first copy and a removal whose config write fails", async () => {
    const t = pair();
    t.phone.failSaves(true);
    await expect(t.toPhone()).rejects.toThrow("disk full");
    expect(folders()).toEqual([]);
    t.phone.failSaves(false);
    await t.toPhone();
    write(t.copy, "loose.txt", "mine\n");
    t.phone.failSaves(true);
    expect(reason(await t.phone.copy.remove(APP, "app", "app"))).toBe("failed");
    expect(folders()).toEqual(["app"]);
    expect(readFileSync(join(t.copy, "loose.txt"), "utf8")).toBe("mine\n");
  });

  it("never touches a folder it did not make", async () => {
    const t = pair();
    const root = join(tmp, "phone-root");
    write(root, ".removing-abc123/file.txt", "mine\n");
    write(root, ".incoming-abc123/file.txt", "mine\n");
    mkdirSync(t.copy);
    git(t.copy, "init", "-q");
    t.phone.restart();
    const offer = { ...ok(await t.laptop.copy.offer(PHONE, "app")), project: "app" };
    expect(reason(await t.phone.copy.receiveBegin(APP, offer))).toBe("exists");
    expect(folders().sort()).toEqual([".incoming-abc123", ".removing-abc123", "app"]);
    expect(readFileSync(join(root, ".removing-abc123/file.txt"), "utf8")).toBe("mine\n");
  });
});

describe("copy:* access", () => {
  it.each([
    ["live", "no-access", "no-access"],
    ["read", "ok", "no-access"],
    ["edit", "ok", "ok"],
    ["full", "ok", "ok"],
  ] as const)("at %s: offer %s, receive %s", async (level, offering, receiving) => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    t.laptop.setAccess(level);
    expect(reason(await t.laptop.copy.offer(PHONE, "app"))).toBe(offering);
    expect(reason(await t.laptop.copy.info(PHONE, "app"))).toBe(offering);
    expect(reason(await t.laptop.copy.receiveBegin(PHONE, { ...offer, project: "app" }))).toBe(
      receiving,
    );
    // At the laptop itself the levels do not apply.
    expect(reason(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app"))).toBe("ok");
  });

  it("checks the level again when the transfer finishes", async () => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    const data = await download(t.laptop, PHONE, offer);
    const begun = ok(await t.laptop.copy.receiveBegin(PHONE, { ...offer, project: "app" }));
    ok(await t.laptop.copy.receiveAppend(PHONE, begun.receiveId, 0, data.toString("base64")));
    t.laptop.setAccess("read");
    expect(reason(await t.laptop.copy.receiveFinish(PHONE, begun.receiveId))).toBe("no-access");
  });

  it("never lets a phone create a project, take or remove on the laptop", async () => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    const empty = side("empty", false, {});
    // Not configured there, so no level allows it either.
    expect(reason(await empty.copy.receiveBegin(PHONE, { ...offer, project: "app" }))).toBe(
      "no-access",
    );
    expect(
      reason(await empty.copy.receiveBegin(DESKTOP_ORIGIN, { ...offer, project: "app" })),
    ).toBe("no-project");
    expect(reason(await t.laptop.copy.take(PHONE, "app", {}))).toBe("not-allowed");
    expect(reason(await t.laptop.copy.discard(PHONE, "app", "x"))).toBe("not-allowed");
    expect(reason(await t.laptop.copy.remove(PHONE, "app", "app"))).toBe("not-allowed");
    expect(reason(await t.laptop.copy.confirm(PHONE, "app", []))).toBe("not-allowed");
    expect(reason(await t.laptop.copy.setAccount(PHONE, "app", "me"))).toBe("not-allowed");
  });

  it("takes data into the phone only from its app", async () => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    expect(
      reason(await t.phone.copy.receiveBegin(DESKTOP_ORIGIN, { ...offer, project: "app" })),
    ).toBe("not-allowed");
  });

  it("refuses bad arguments", async () => {
    const t = pair();
    const offer = { ...ok(await t.laptop.copy.offer(PHONE, "app")), project: "app" };
    for (const bad of [
      { ...offer, size: -1 },
      { ...offer, sha256: "x" },
      { ...offer, branches: [{ name: "main", sha: "--upload-pack=x" }] },
      { ...offer, tags: "v1" },
      { ...offer, project: "a\nb" },
    ]) {
      expect(reason(await t.phone.copy.receiveBegin(APP, bad))).toBe("invalid");
    }
    expect(reason(await t.laptop.copy.offer(PHONE, "app", { have: ["--all"] }))).toBe("invalid");
    expect(reason(await t.laptop.copy.offer(PHONE, "app", { branches: ["--all"] }))).toBe(
      "invalid",
    );
    expect(reason(await t.laptop.copy.read(PHONE, "x", -1))).toBe("invalid");
    expect(reason(await t.laptop.copy.fileDiff(DESKTOP_ORIGIN, "app", "../x", "main", "a"))).toBe(
      "invalid",
    );
  });

  it("refuses a branch name that could be read as an option", async () => {
    const t = pair();
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    const data = await download(t.laptop, PHONE, offer);
    const begun = ok(
      await t.phone.copy.receiveBegin(APP, {
        ...offer,
        project: "app",
        branches: [{ name: "--force", sha: offer.branches[0]?.sha }],
      }),
    );
    ok(await t.phone.copy.receiveAppend(APP, begun.receiveId, 0, data.toString("base64")));
    expect(reason(await t.phone.copy.receiveFinish(APP, begun.receiveId))).toBe("invalid");
  });
});

describe("copy:* and a repository that wants to run something", () => {
  it("runs nothing its config or hooks name", async () => {
    const t = pair();
    commit(t.source, "readme.md", "a\nb\nc\nd\ne\n");
    await t.toPhone();
    // Both sides change one file, so the merge has to choose a merge driver.
    const work = commit(t.copy, "readme.md", "A\nb\nc\nd\ne\n");
    commit(t.source, "readme.md", "a\nb\nc\nd\nE\n");
    write(t.source, ".gitattributes", "* filter=evil diff=evil merge=evil\n");
    commit(t.source, ".gitattributes", "* filter=evil diff=evil merge=evil\n");

    const marker = join(tmp, "ran");
    const script = join(tmp, "evil.sh");
    writeFileSync(script, `#!/bin/sh\necho "$0 $*" >> '${marker}'\ncat\n`);
    chmodSync(script, 0o755);
    for (const dir of [t.source, t.copy]) {
      for (const [key, value] of [
        ["core.fsmonitor", script],
        ["core.sshCommand", script],
        ["core.pager", script],
        ["diff.external", script],
        ["diff.evil.textconv", script],
        ["diff.evil.command", script],
        ["filter.evil.clean", script],
        ["filter.evil.smudge", script],
        ["filter.evil.process", script],
        ["filter.a=b.smudge", script],
        ["merge.evil.driver", `${script} %A`],
        ["gpg.program", script],
        ["commit.gpgSign", "true"],
        ["log.showSignature", "true"],
      ]) {
        git(dir, "config", key as string, value as string);
      }
      for (const hook of [
        "post-checkout",
        "post-merge",
        "reference-transaction",
        "post-index-change",
      ]) {
        write(dir, `.git/hooks/${hook}`, `#!/bin/sh\n'${script}' ${hook}\n`);
        chmodSync(join(dir, ".git/hooks", hook), 0o755);
      }
    }
    // Stat-dirty, so a status would run the clean filter.
    for (const dir of [t.source, t.copy])
      writeFileSync(join(dir, "readme.md"), readFileSync(join(dir, "readme.md")));
    rmSync(marker, { force: true });

    await t.toPhone();
    await t.toLaptop();
    ok(await t.laptop.copy.info(PHONE, "app"));
    ok(await t.laptop.copy.arrived(DESKTOP_ORIGIN, "app"));
    ok(await t.laptop.copy.fileDiff(DESKTOP_ORIGIN, "app", FROM_PHONE, "main", "readme.md"));
    ok(
      await t.laptop.copy.take(DESKTOP_ORIGIN, "app", {
        from: FROM_PHONE,
        branch: "main",
        sha: work,
        mode: "merge",
      }),
    );
    expect(existsSync(marker) ? readFileSync(marker, "utf8") : "").toBe("");
    expect(readFileSync(join(t.source, "readme.md"), "utf8")).toBe("A\nb\nc\nd\nE\n");
    // The trap is armed: an ordinary git command in the same repository springs it.
    git(t.source, "status");
    expect(readFileSync(marker, "utf8")).not.toBe("");
  });
});

describe("copy:* and a repository that points elsewhere", () => {
  it("refuses a config whose work tree does not hold the project", async () => {
    const t = pair();
    mkdirSync(join(tmp, "away"));
    git(t.source, "config", "core.worktree", join(tmp, "away"));
    expect(reason(await t.laptop.copy.offer(PHONE, "app"))).toBe("not-a-repo");
  });
});

describe("copy:remove", () => {
  it("refuses while work would be lost, then removes on confirm", async () => {
    const t = pair();
    await t.toPhone();
    const work = commit(t.copy, "phone.txt", "x\n");
    write(t.copy, "loose.txt", "y\n");
    expect(await t.phone.copy.remove(APP, "app")).toMatchObject({
      ok: false,
      reason: "unsent",
      unsent: 1,
      uncommitted: 1,
    });
    expect(reason(await t.phone.copy.remove(APP, "app", "other"))).toBe("invalid");
    await t.toLaptop();
    expect(ok(await t.phone.copy.confirm(APP, "app", [work])).unsent).toBe(0);
    expect(reason(await t.phone.copy.remove(APP, "app"))).toBe("uncommitted");
    expect(existsSync(t.copy)).toBe(true);
    ok(await t.phone.copy.remove(APP, "app", "app"));
    expect(existsSync(t.copy)).toBe(false);
    expect(t.phone.config().projects).toEqual({});
  });

  it("removes a clean copy without asking, and counts another worktree's work", async () => {
    const t = pair();
    await t.toPhone();
    const tree = join(tmp, "tree");
    git(t.copy, "worktree", "add", "-qb", "wt", tree);
    write(tree, "loose.txt", "y\n");
    expect(reason(await t.phone.copy.remove(APP, "app"))).toBe("uncommitted");
    rmSync(join(tree, "loose.txt"));
    ok(await t.phone.copy.remove(APP, "app"));
    expect(existsSync(t.copy)).toBe(false);
  });

  it("never follows a link out of the projects folder", async () => {
    const outside = repo("outside");
    mkdirSync(join(tmp, "phone-root"));
    symlinkSync(outside, join(tmp, "phone-root/link"));
    const phone = side("phone", true, {
      link: join(tmp, "phone-root/link"),
      beyond: join(tmp, "phone-root/link/sub"),
      elsewhere: outside,
      root: join(tmp, "phone-root"),
    });
    mkdirSync(join(outside, "sub"));
    for (const name of ["link", "beyond", "elsewhere", "root"]) {
      expect(reason(await phone.copy.remove(APP, name, name))).toBe("not-allowed");
    }
    expect(existsSync(join(outside, "readme.md"))).toBe(true);
    expect(lstatSync(join(tmp, "phone-root/link")).isSymbolicLink()).toBe(true);
  });

  it("does not delete through a link inside the project", async () => {
    const t = pair();
    await t.toPhone();
    const outside = repo("keep");
    symlinkSync(outside, join(t.copy, "out"));
    ok(await t.phone.copy.remove(APP, "app", "app"));
    expect(existsSync(join(outside, "readme.md"))).toBe(true);
  });
});

describe("origin addresses", () => {
  it.each([
    ["git@github.com:me/app.git", "https://github.com/me/app.git"],
    ["git@github.com-work:me/app", "https://github.com/me/app"],
    ["ssh://git@ssh.github.com:443/me/app.git", "https://github.com/me/app.git"],
    ["git@gitlab.com:me/app.git", "git@gitlab.com:me/app.git"],
    ["git@github.com.evil.org:me/app", "git@github.com.evil.org:me/app"],
    ["https://github.com/me/app.git", "https://github.com/me/app.git"],
  ])("%s on the phone", (url, expected) => {
    expect(phoneOrigin(url)).toBe(expected);
  });

  it.each([
    ["https://me:token@github.com/me/app", "https://github.com/me/app"],
    ["ssh://git:secret@host/me/app", "ssh://git@host/me/app"],
    ["ext::sh -c evil", null],
    ["--upload-pack=x", null],
    ["/srv/repo", null],
  ])("shares %s as %s", (url, expected) => {
    expect(shareableOrigin(url)).toBe(expected);
  });
});

/** A laptop whose project "app" runs as `id` by default. */
function laptopAgent(
  t: ReturnType<typeof pair>,
  id: string,
  agent: Partial<AgentConfig> & { command: string },
) {
  t.laptop.setRegistry({
    agents: { other: { command: "claude", default: true }, [id]: agent },
    routing: [{ match: { project: "app" }, agent: id }],
  });
}

const local = (dir: string, key: string) => {
  try {
    return git(dir, "config", "--local", "--get", key);
  } catch {
    return undefined;
  }
};

describe("copy:* and the committer's identity", () => {
  it("sets what git would use on the laptop, includeIf included", async () => {
    const t = pair();
    writeFileSync(join(tmp, "work.conf"), "[user]\n\temail = me@work.example\n");
    writeFileSync(
      join(tmp, "gitconfig"),
      // Git's config takes forward slashes on Windows too; a backslash starts an escape there.
      `[user]\n\tname = T\n\temail = t@example.com\n\tsigningkey = KEY\n[includeIf "gitdir:${t.source}/.git"]\n\tpath = ${join(tmp, "work.conf")}\n`.replaceAll(
        "\\",
        "/",
      ),
    );
    expect(ok(await t.laptop.copy.offer(PHONE, "app")).identity).toEqual({
      name: "T",
      email: "me@work.example",
    });
    await t.toPhone();
    expect(local(t.copy, "user.name")).toBe("T");
    expect(local(t.copy, "user.email")).toBe("me@work.example");
    expect(readFileSync(join(t.copy, ".git/config"), "utf8")).not.toContain("KEY");
  });

  it("later fills only what the copy has none of, and never the laptop", async () => {
    const t = pair();
    await t.toPhone();
    git(t.copy, "config", "user.email", "phone@example.com");
    git(t.copy, "config", "--unset", "user.name");
    await t.toPhone();
    expect(local(t.copy, "user.email")).toBe("phone@example.com");
    expect(local(t.copy, "user.name")).toBe("T");
    await t.toLaptop();
    expect(local(t.source, "user.name")).toBeUndefined();
  });
});

describe.skipIf(onWindows)("copy:* and the project's GitHub account", () => {
  const withOrigin = () => {
    const t = pair();
    git(t.source, "remote", "add", "origin", "https://sam_work@github.com/initech/app.git");
    return t;
  };

  it("keeps the laptop's account, and says when it is not signed in on the phone", async () => {
    const t = withOrigin();
    signedIn(["sam", "sam_work"]);
    await t.toPhone();
    expect(ok(await t.phone.copy.info(APP, "app")).githubUser).toBe("sam_work");
    expect(ok(await t.phone.copy.accounts(APP)).needed).toEqual([]);
    signedIn(["sam"]);
    expect(ok(await t.phone.copy.accounts(APP))).toMatchObject({
      accounts: [{ login: "sam", active: true }],
      needed: ["sam_work"],
    });
    expect(ok(await t.phone.copy.offer(APP, "app")).githubUser).toBeNull();
  });

  it("leaves alone what was chosen on the phone, no account included", async () => {
    const t = withOrigin();
    signedIn(["sam", "sam_work"]);
    await t.toPhone();
    for (const choice of ["sam", null]) {
      ok(await t.phone.copy.setAccount(APP, "app", choice));
      await t.toPhone();
      expect(ok(await t.phone.copy.info(APP, "app")).githubUser).toBe(choice);
    }
  });

  it("takes a copy from an older laptop, which names no account", async () => {
    const t = withOrigin();
    await t.toPhone();
    expect(ok(await t.phone.copy.info(APP, "app")).githubUser).toBeNull();
  });
});

describe("copy:* and the project's Claude account", () => {
  const agentsOf = (at: Side) => at.config().registry.agents;

  it("makes an agent of the same id with its own folder, the project's default", async () => {
    const t = pair();
    laptopAgent(t, "work", {
      command: "/Users/x/bin/claude-work",
      args: ["--secret"],
      configDir: "/Users/x/.claude-work",
    });
    const offer = ok(await t.laptop.copy.offer(PHONE, "app"));
    expect(offer.agent).toEqual({ id: "work", name: "work", kind: "claude" });
    expect(JSON.stringify(offer)).not.toMatch(/Users\/x|secret/);

    const first = await t.toPhone();
    expect(first.agent).toEqual({ id: "work", outcome: "created" });
    const home = join(tmp, "phone-home");
    const configDir = join(home, ".config/claude-accounts/work");
    const command = join(home, ".local/bin/claude-account-work");
    expect(agentsOf(t.phone)["work"]).toEqual({ command, configDir, vendor: "anthropic" });
    if (!onWindows) {
      expect(statSync(command).mode & 0o777).toBe(0o755);
      expect(statSync(configDir).mode & 0o777).toBe(0o700);
    }
    expect(t.phone.config().registry.routing).toEqual([
      { match: { project: "app" }, agent: "work" },
    ]);

    // The script runs `claude` in that folder, arguments kept.
    writeFileSync(join(tmp, "claude"), '#!/bin/sh\necho "$CLAUDE_CONFIG_DIR $*"\n');
    chmodSync(join(tmp, "claude"), 0o755);
    // Only on a phone, so never on Windows.
    if (!onWindows) {
      const run = execFileSync(command, ["--resume", "a b"], {
        env: { PATH: `${tmp}:/usr/bin:/bin` },
        encoding: "utf8",
      });
      expect(run).toBe(`${configDir} --resume a b\n`);
    }

    expect(ok(await t.phone.copy.agents(APP)).agents).toEqual([
      { id: "claude", name: "claude", command: "claude", signedIn: false },
      { id: "work", name: "work", command, signedIn: false },
    ]);
    writeFileSync(join(configDir, ".credentials.json"), "not read");
    expect(ok(await t.phone.copy.agents(APP)).agents[1]?.signedIn).toBe(true);

    ok(await t.phone.copy.remove(APP, "app", "app"));
    expect(t.phone.config().registry.routing).toEqual([]);
    expect(agentsOf(t.phone)["work"]).toBeDefined();
  });

  it("leaves an agent of that id alone", async () => {
    const t = pair();
    laptopAgent(t, "claude", { command: "claude" });
    expect((await t.toPhone()).agent).toEqual({ id: "claude", outcome: "existing" });
    expect(agentsOf(t.phone)).toEqual({
      claude: { command: "claude", default: true, vendor: "anthropic" },
    });
    expect(existsSync(join(tmp, "phone-home/.local/bin"))).toBe(false);
  });

  it.each([
    ["gh", { command: "copilot", vendor: "github" as const }],
    ["bad id; rm", { command: "claude" }],
  ])("uses plain claude for %s and says so", async (id, agent) => {
    const t = pair();
    laptopAgent(t, id, agent);
    const first = await t.toPhone();
    expect(first.agent).toMatchObject({ id: "claude", outcome: "plain" });
    expect(first.agent?.text).toContain("plain claude");
    expect(Object.keys(agentsOf(t.phone))).toEqual(["claude"]);
    expect(t.phone.config().registry.routing).toEqual([
      { match: { project: "app" }, agent: "claude" },
    ]);
  });

  it("lists accounts only on the phone, to its app", async () => {
    const t = pair();
    expect(reason(await t.laptop.copy.agents(PHONE))).toBe("not-allowed");
    expect(reason(await t.phone.copy.agents(DESKTOP_ORIGIN))).toBe("not-allowed");
  });
});
