import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Channel,
  type CollabStore,
  createSqliteCollabStore,
  type PeerLink,
} from "@jarvis/platform";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type ChatService, createChatService, directConvId } from "./collab-chat.js";
import {
  createFilesService,
  FILE_CHUNK_BYTES,
  FILE_INBOUND_MAX,
  FILE_MAX_BYTES,
  AUTO_IMAGE_BYTES_PER_HOUR,
  AUTO_IMAGE_MAX_PER_HOUR,
  AUTO_IMAGE_MIN_FREE,
  CLIP_KEEP_MS,
  CLIP_MAX_BYTES,
  MEDIA_RANGE_MAX,
  CLIP_NAME_RE,
  clipName,
  FILE_RATE_MAX,
  type FilesService,
  sanitizeFileName,
} from "./collab-files.js";

// Lets a test make the final hard link (publishing a finished file) fail.
const fsFail = vi.hoisted(() => ({ link: false }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    link: (a: string, b: string) =>
      fsFail.link ? Promise.reject(new Error("EIO: simulated")) : real.link(a, b),
  };
});

type Opts = {
  clipsDir?: () => string;
  freeSpace?: (dir: string) => Promise<number>;
  autoAcceptImages?: () => boolean;
  inactivityMs?: number;
  minDeadlineMs?: number;
};

type Person = {
  login: string;
  mbox: string;
  store: CollabStore;
  chat: ChatService;
  files: FilesService;
  links: Map<string, End>;
  downloads: string;
  notified: string[];
  pushes: number;
  previews: string[];
  announced: { conv: string; name: string; sha256: string; thread?: string }[];
};
type End = PeerLink & {
  closed: boolean;
  /** Frames this end sent, by label (for tampering tests). */
  sent: { label: string; text: string }[];
  /** Rewrites or drops (undefined) an outgoing frame. */
  tamper?: (label: string, text: string) => string | undefined;
  inject(label: string, text: string): void;
};

const dirs: string[] = [];
const tmp = async (p: string): Promise<string> => {
  const d = await mkdtemp(join(tmpdir(), p));
  dirs.push(d);
  return d;
};
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

const settle = async (rounds = 20): Promise<void> => {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
};
const until = async (cond: () => boolean, ms = 5000): Promise<void> => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
};

const clock = { t: 1_700_000_000_000 };

async function person(login: string, opts: Opts = {}): Promise<Person> {
  const store = createSqliteCollabStore(":memory:");
  const p = {
    login,
    mbox: createHash("md5").update(login).digest("hex"),
    store,
    links: new Map<string, End>(),
    downloads: await tmp(`dl-${login}-`),
    notified: [] as string[],
    pushes: 0,
    previews: [] as string[],
    announced: [] as { conv: string; name: string; sha256: string; thread?: string }[],
  } as Person;
  p.chat = createChatService({
    store,
    self: () => login,
    key: async () => {
      throw new Error("unused");
    },
    now: () => clock.t,
    push: () => undefined,
    notify: () => undefined,
    outbox: { enqueue: () => undefined, drop: () => undefined, release: () => undefined },
  });
  p.files = createFilesService({
    store,
    self: () => login,
    now: () => clock.t,
    link: async (c) => {
      const l = [...p.links.values()].find((x) => x.remote.mbox === c.mbox);
      if (!l || l.closed) throw new Error("offline");
      return l;
    },
    downloadsRoot: () => p.downloads,
    push: () => {
      p.pushes++;
    },
    notify: (l, info) => {
      p.notified.push(l);
      if (info) p.previews.push(info.preview);
    },
    announce: (conv, a, thread) =>
      p.announced.push({ conv, ...a, ...(thread === undefined ? {} : { thread }) }),
    ...opts,
  });
  p.chat.setFiles(p.files);
  return p;
}

function connect(a: Person, b: Person): [End, End] {
  const handlers = [new Map<string, (t: string) => void>(), new Map<string, (t: string) => void>()];
  const closeCbs: (() => void)[][] = [[], []];
  const ends: End[] = [];
  const mk = (i: 0 | 1, remote: Person, local: Person): End => {
    const end: End = {
      closed: false,
      sent: [],
      remote: { login: remote.login, fp: "f", mbox: remote.mbox },
      localMbox: local.mbox,
      channel(label): Channel {
        return {
          send(text) {
            if (end.closed) throw new Error("closed");
            const out = end.tamper ? end.tamper(label, text) : text;
            if (out === undefined) return;
            end.sent.push({ label, text: out });
            queueMicrotask(() => handlers[1 - i]?.get(label)?.(out));
          },
          onMessage(cb) {
            handlers[i]?.set(label, cb);
          },
        };
      },
      onClose(cb) {
        closeCbs[i]?.push(cb);
      },
      close() {
        for (const e of ends) {
          if (e.closed) continue;
          e.closed = true;
        }
        for (const cbs of closeCbs) for (const cb of cbs) cb();
      },
      inject(label, text) {
        handlers[i]?.get(label)?.(text);
      },
    };
    return end;
  };
  const ab = mk(0, b, a);
  const ba = mk(1, a, b);
  ends.push(ab, ba);
  a.links.set(b.login, ab);
  b.links.set(a.login, ba);
  for (const [p, l] of [
    [a, ab],
    [b, ba],
  ] as const) {
    p.chat.attach(l);
    p.files.attach(l);
  }
  return [ab, ba];
}

function befriend(...people: Person[]): void {
  for (const p of people) {
    for (const q of people) {
      if (p === q) continue;
      p.store.upsertContact({
        login: q.login,
        displayLogin: q.login.toUpperCase(),
        fp: "f",
        mbox: q.mbox,
        state: "active",
        roles: {},
        addedAt: 1,
      });
    }
    const others = people.filter((q) => q !== p);
    for (const q of others) {
      const id = directConvId(p.login, q.login);
      if (!p.store.conversation(id)) {
        p.store.putConversation({
          id,
          kind: "direct",
          members: [p.login, q.login].sort(),
          creator: "",
          createdAt: 1,
          readSeq: 0,
        });
      }
    }
  }
}

async function pair(opts: Opts = {}) {
  const a = await person("alice");
  const b = await person("bob", opts);
  befriend(a, b);
  const [ab, ba] = connect(a, b);
  return { a, b, ab, ba, conv: directConvId("alice", "bob") };
}

async function fileOf(bytes: Buffer, name = "report.pdf"): Promise<string> {
  const path = join(await tmp("src-"), name);
  await writeFile(path, bytes);
  return path;
}
const sha = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

describe("collab-files: offer, accept, stream, verify", () => {
  it("sends a multi-chunk file that lands, hash-checked, in Downloads/Jarvis/<login>/", async () => {
    const { a, b, conv } = await pair();
    const bytes = randomBytes(FILE_CHUNK_BYTES * 40 + 123);
    const { xfers } = await a.files.offer({ conv, path: await fileOf(bytes) });
    expect(xfers).toHaveLength(1);
    await settle();
    const [offer] = b.files.list();
    expect(offer).toMatchObject({
      direction: "in",
      state: "offered",
      name: "report.pdf",
      size: bytes.length,
    });
    expect(b.notified).toEqual(["ALICE"]);
    // Nothing is written before the user accepts.
    expect(await readdir(b.downloads)).toEqual([]);

    await b.files.accept({ xfer: xfers[0] as string });
    await until(() => b.files.list()[0]?.state === "done");
    await until(() => a.files.list()[0]?.state === "done");
    const saved = b.files.list()[0]?.path as string;
    expect(saved).toBe(join(b.downloads, "alice", "report.pdf"));
    expect(sha(await readFile(saved))).toBe(sha(bytes));
    expect(await readdir(join(b.downloads, "alice"))).toEqual(["report.pdf"]);
  });

  it("never overwrites: a second file of the same name gets a numbered one", async () => {
    const { a, b, conv } = await pair();
    for (const text of ["one", "two"]) {
      const { xfers } = await a.files.offer({
        conv,
        path: await fileOf(Buffer.from(text), "n.txt"),
      });
      await settle();
      await b.files.accept({ xfer: xfers[0] as string });
      await until(() => b.files.list().every((t) => t.state === "done"));
    }
    expect((await readdir(join(b.downloads, "alice"))).sort()).toEqual(["n (1).txt", "n.txt"]);
    expect(await readFile(join(b.downloads, "alice", "n (1).txt"), "utf8")).toBe("two");
  });

  it("an empty file arrives too", async () => {
    const { a, b, conv } = await pair();
    const { xfers } = await a.files.offer({ conv, path: await fileOf(Buffer.alloc(0), "empty") });
    await settle();
    await b.files.accept({ xfer: xfers[0] as string });
    await until(() => b.files.list()[0]?.state === "done");
    expect(await readFile(join(b.downloads, "alice", "empty"))).toHaveLength(0);
  });
});

describe("collab-files: decline and limits", () => {
  it("a declined offer writes nothing and tells the sender", async () => {
    const { a, b, conv } = await pair();
    const { xfers } = await a.files.offer({ conv, path: await fileOf(Buffer.from("x")) });
    await settle();
    await b.files.decline({ xfer: xfers[0] as string });
    await settle();
    expect(a.files.list()[0]?.state).toBe("declined");
    expect(b.files.list()[0]?.state).toBe("declined");
    expect(await readdir(b.downloads)).toEqual([]);
    await expect(b.files.accept({ xfer: xfers[0] as string })).rejects.toThrow(/offer/);
  });

  it("refuses files over 25 MiB on both sides", async () => {
    const { a, b, ab, conv } = await pair();
    const big = join(await tmp("big-"), "big.bin");
    await writeFile(big, Buffer.alloc(FILE_MAX_BYTES + 1));
    await expect(a.files.offer({ conv, path: big })).rejects.toThrow(/25 MiB/);
    const xfer = "B".repeat(22);
    ab.channel("chat").send(
      JSON.stringify({
        t: "file-offer",
        xfer,
        conv,
        name: "x",
        size: FILE_MAX_BYTES + 1,
        sha256: "0".repeat(64),
      }),
    );
    await settle();
    expect(b.files.list()).toEqual([]);
    expect(ab.sent.length).toBe(1);
    // b answered with a decline (a has no such transfer, so it is ignored there).
    expect(b.links.get("alice")?.sent.map((f) => JSON.parse(f.text).t)).toEqual(["file-decline"]);
  });

  it("caps unfinished transfers at 2 per contact; a third offer is declined", async () => {
    const { a, b, ab, conv } = await pair();
    const offer = (i: number) =>
      ab.channel("chat").send(
        JSON.stringify({
          t: "file-offer",
          xfer: String(i).repeat(22),
          conv,
          name: `f${i}`,
          size: 1,
          sha256: "0".repeat(64),
        }),
      );
    offer(1);
    offer(2);
    offer(3);
    await settle();
    expect(b.files.list().map((t) => t.xfer[0])).toEqual(["1", "2"]);
    void a;
  });

  it("sanitizes hostile names", () => {
    expect(sanitizeFileName("../../.ssh/authorized_keys")).toBe("_.._.ssh_authorized_keys");
    expect(sanitizeFileName("..")).toBe("file");
    expect(sanitizeFileName(".bashrc")).toBe("bashrc");
    expect(sanitizeFileName("a\\b:c\u0000d\u202ee")).toBe("a_b_cde");
    expect(sanitizeFileName(`${"x".repeat(300)}.pdf`)).toBe(`${"x".repeat(196)}.pdf`);
  });

  it("strips invisible and bidi characters and trailing dots and spaces", () => {
    const hidden = "\u200b\u200c\u200d\u200e\u200f\u061c\u2060\ufeff\u2066\u2069\u202a";
    expect(sanitizeFileName(`in${hidden}voice.pdf. . `)).toBe("invoice.pdf");
    expect(sanitizeFileName("\u202egpj.exe")).toBe("gpj.exe");
  });

  it("caps names at 200 UTF-8 bytes, cut between code points, extension kept", () => {
    const enc = (s: string) => Buffer.byteLength(s, "utf8");
    const whole = (s: string) => expect(Buffer.from(s, "utf8").toString("utf8")).toBe(s);
    const arabic = `${"تقرير".repeat(40)}.pdf`; // 200 characters, 404 bytes
    const a = sanitizeFileName(arabic);
    expect(enc(a)).toBeLessThanOrEqual(200);
    expect(a.endsWith(".pdf")).toBe(true);
    expect(a.startsWith("تقرير")).toBe(true);
    whole(a);
    const cjk = "报告".repeat(100); // 200 characters, 600 bytes, no extension
    const c = sanitizeFileName(cjk);
    expect(enc(c)).toBeLessThanOrEqual(200);
    expect(c).toBe("报告".repeat(33));
    const emoji = "😀".repeat(200); // astral: never split a surrogate pair
    const e = sanitizeFileName(emoji);
    expect(e).toBe("😀".repeat(50));
  });

  it("an offered ../../.ssh/authorized_keys lands inside the contact's folder", async () => {
    const { b, ab, conv } = await pair();
    const bytes = Buffer.from("ssh-ed25519 AAAA evil");
    const xfer = "C".repeat(22);
    ab.channel("chat").send(
      JSON.stringify({
        t: "file-offer",
        xfer,
        conv,
        name: "../../.ssh/authorized_keys",
        size: bytes.length,
        sha256: sha(bytes),
      }),
    );
    await settle();
    await b.files.accept({ xfer });
    ab.channel("file").send(JSON.stringify({ x: xfer, n: 0, d: bytes.toString("base64") }));
    ab.channel("file").send(JSON.stringify({ x: xfer, done: true }));
    await until(() => b.files.list()[0]?.state === "done");
    expect(b.files.list()[0]?.path).toBe(join(b.downloads, "alice", "_.._.ssh_authorized_keys"));
  });
});

describe("collab-files: a lying sender", () => {
  const start = async (bytes: Buffer, announced: { size: number; sha256: string }) => {
    const p = await pair();
    const xfer = "D".repeat(22);
    p.ab
      .channel("chat")
      .send(JSON.stringify({ t: "file-offer", xfer, conv: p.conv, name: "x.bin", ...announced }));
    await settle();
    await p.b.files.accept({ xfer });
    const chunks = Math.ceil(bytes.length / FILE_CHUNK_BYTES);
    for (let n = 0; n < chunks; n++) {
      const d = bytes.subarray(n * FILE_CHUNK_BYTES, (n + 1) * FILE_CHUNK_BYTES).toString("base64");
      p.ab.channel("file").send(JSON.stringify({ x: xfer, n, d }));
    }
    p.ab.channel("file").send(JSON.stringify({ x: xfer, done: true }));
    // Real file I/O: wait for the outcome, not a fixed number of turns.
    await until(() => ["failed", "done"].includes(p.b.files.list()[0]?.state ?? ""));
    await settle();
    return { ...p, xfer };
  };

  it("more bytes than announced: the file is deleted and the transfer fails", async () => {
    const bytes = randomBytes(FILE_CHUNK_BYTES * 2);
    const { b } = await start(bytes, { size: FILE_CHUNK_BYTES, sha256: sha(bytes) });
    expect(b.files.list()[0]).toMatchObject({ state: "failed", error: "larger than announced" });
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
  });

  it("a hash mismatch: the file is deleted and the transfer fails", async () => {
    const bytes = randomBytes(1000);
    const { b, ba } = await start(bytes, { size: 1000, sha256: sha(randomBytes(1000)) });
    expect(b.files.list()[0]).toMatchObject({ state: "failed", error: "checksum mismatch" });
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
    // The sender is told.
    expect(ba.sent.some((f) => f.label === "file" && JSON.parse(f.text).abort === true)).toBe(true);
  });

  it("fewer bytes than announced fails at done", async () => {
    const bytes = randomBytes(10);
    const { b } = await start(bytes, { size: 11, sha256: sha(bytes) });
    expect(b.files.list()[0]).toMatchObject({ state: "failed", error: "smaller than announced" });
  });

  it("data for a transfer nobody accepted is ignored, and writes nothing", async () => {
    const { b, ab, conv } = await pair();
    const xfer = "E".repeat(22);
    ab.channel("chat").send(
      JSON.stringify({
        t: "file-offer",
        xfer,
        conv,
        name: "x",
        size: 3,
        sha256: sha(Buffer.from("abc")),
      }),
    );
    await settle();
    ab.channel("file").send(
      JSON.stringify({ x: xfer, n: 0, d: Buffer.from("abc").toString("base64") }),
    );
    ab.channel("file").send(JSON.stringify({ x: xfer, done: true }));
    await settle();
    expect(b.files.list()[0]?.state).toBe("offered");
    expect(existsSync(join(b.downloads, "alice"))).toBe(false);
  });

  it("a dropped link fails the transfer and removes the part file", async () => {
    const { a, b, ab, conv } = await pair();
    // Hold every data frame back so the transfer stays in flight.
    ab.tamper = (label, text) => (label === "file" ? undefined : text);
    const { xfers } = await a.files.offer({
      conv,
      path: await fileOf(randomBytes(FILE_CHUNK_BYTES * 3)),
    });
    await settle();
    await b.files.accept({ xfer: xfers[0] as string });
    await settle();
    ab.close();
    await until(
      () => b.files.list()[0]?.state === "failed" && a.files.list()[0]?.state === "failed",
    );
    expect(b.files.list()[0]).toMatchObject({ state: "failed", error: "connection lost" });
    expect(a.files.list()[0]).toMatchObject({ state: "failed" });
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
  });
});

describe("collab-files: restart", () => {
  it("marks transfers in progress at startup as failed", async () => {
    const store = createSqliteCollabStore(":memory:");
    store.putConversation({
      id: "F".repeat(22),
      kind: "direct",
      members: ["a", "b"],
      creator: "",
      createdAt: 1,
      readSeq: 0,
    });
    store.putTransfer({
      xfer: "G".repeat(22),
      conv: "F".repeat(22),
      peer: "b",
      direction: "in",
      name: "x",
      size: 1,
      sha256: "0".repeat(64),
      state: "streaming",
      received: 0,
      createdAt: 1,
      updatedAt: 1,
    });
    const files = createFilesService({
      store,
      self: () => "a",
      now: () => 2,
      link: async () => {
        throw new Error("x");
      },
      downloadsRoot: () => "/nonexistent",
      push: () => undefined,
      notify: () => undefined,
    });
    expect(files.list()[0]).toMatchObject({ state: "failed", error: "interrupted" });
  });
});

describe("collab-files: review fixes", () => {
  const offerFrom = (ab: End, conv: string, xfer: string, bytes: Buffer, name = "x.bin") =>
    ab.channel("chat").send(
      JSON.stringify({
        t: "file-offer",
        xfer,
        conv,
        name,
        size: bytes.length,
        sha256: sha(bytes),
      }),
    );

  it("a failure to publish the finished file fails cleanly: no part file, sender told", async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (e: unknown) => unhandled.push(e);
    process.on("unhandledRejection", onUnhandled);
    try {
      const { a, b, conv } = await pair();
      const { xfers } = await a.files.offer({ conv, path: await fileOf(Buffer.from("hello")) });
      await settle();
      fsFail.link = true;
      await b.files.accept({ xfer: xfers[0] as string });
      await until(() => b.files.list()[0]?.state === "failed");
      await until(() => a.files.list()[0]?.state === "failed");
      expect(b.files.list()[0]).toMatchObject({ error: "could not save the file" });
      expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
      fsFail.link = false;
      // The slot is free again: a new file arrives.
      const again = await a.files.offer({ conv, path: await fileOf(Buffer.from("again")) });
      await settle();
      await b.files.accept({ xfer: again.xfers[0] as string });
      await until(() => b.files.list().some((t) => t.state === "done"));
      await settle();
      expect(unhandled).toEqual([]);
    } finally {
      fsFail.link = false;
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("a download that goes quiet times out and is cleaned up", async () => {
    const { b, ab, ba, conv } = await pair({ inactivityMs: 50 });
    const xfer = "F".repeat(22);
    offerFrom(ab, conv, xfer, Buffer.from("abcdef"));
    await settle();
    await b.files.accept({ xfer });
    ab.channel("file").send(
      JSON.stringify({ x: xfer, n: 0, d: Buffer.from("abc").toString("base64") }),
    );
    await until(() => b.files.list()[0]?.state === "failed");
    expect(b.files.list()[0]).toMatchObject({ error: "timed out" });
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
    expect(ba.sent.some((f) => f.label === "file" && JSON.parse(f.text).abort === true)).toBe(true);
  });

  it("caps downloads at 4 at once and 100 MiB in flight, across contacts", async () => {
    const b = await person("bob");
    const others = await Promise.all(["c1", "c2", "c3"].map((l) => person(l)));
    befriend(b, ...others);
    const ends = others.map((o) => connect(o, b)[0]);
    const offer = (i: number, xfer: string, size: number) =>
      ends[i]?.channel("chat").send(
        JSON.stringify({
          t: "file-offer",
          xfer,
          conv: directConvId(others[i]?.login as string, "bob"),
          name: "x",
          size,
          sha256: "0".repeat(64),
        }),
      );
    for (let i = 0; i < FILE_INBOUND_MAX + 1; i++) offer(i % 3, `${i}`.repeat(22), 10);
    await settle();
    const ids = b.files.list().map((t) => t.xfer);
    for (const xfer of ids.slice(0, FILE_INBOUND_MAX)) await b.files.accept({ xfer });
    await expect(b.files.accept({ xfer: ids[FILE_INBOUND_MAX] as string })).rejects.toThrow(
      /Too many/,
    );
  });

  it("refuses to accept when the disk lacks room", async () => {
    const { b, ab, conv } = await pair({ freeSpace: async () => 5 });
    offerFrom(ab, conv, "G".repeat(22), Buffer.from("too big for the disk"));
    await settle();
    await expect(b.files.accept({ xfer: "G".repeat(22) })).rejects.toThrow(/disk space/);
    expect(b.files.list()[0]?.state).toBe("offered");
  });

  it("refuses a contact folder that is a symlink", async () => {
    const { b, ab, conv } = await pair();
    const elsewhere = await tmp("elsewhere-");
    await mkdir(b.downloads, { recursive: true });
    await symlink(elsewhere, join(b.downloads, "alice"));
    offerFrom(ab, conv, "H".repeat(22), Buffer.from("x"));
    await settle();
    await expect(b.files.accept({ xfer: "H".repeat(22) })).rejects.toThrow(/plain folder/);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it("pushes download progress at most once a second", async () => {
    const { a, b, conv } = await pair();
    const { xfers } = await a.files.offer({
      conv,
      path: await fileOf(randomBytes(FILE_CHUNK_BYTES * 200)),
    });
    await settle();
    const before = b.pushes;
    await b.files.accept({ xfer: xfers[0] as string });
    await until(() => b.files.list()[0]?.state === "done");
    // The clock is frozen: accepted, one progress push, done.
    expect(b.pushes - before).toBeLessThanOrEqual(3);
  });

  it("rate-limits stray file frames per contact (a download's own frames are exempt)", async () => {
    const { b, ab, conv } = await pair();
    const frames = Array.from({ length: FILE_RATE_MAX + 50 }, () =>
      JSON.stringify({ x: "Z".repeat(22), abort: true }),
    );
    const parse = vi.spyOn(JSON, "parse");
    try {
      for (const f of frames) ab.channel("file").send(f);
      await settle();
      expect(parse.mock.calls.filter(([t]) => frames.includes(t as string))).toHaveLength(
        FILE_RATE_MAX,
      );
    } finally {
      parse.mockRestore();
    }
    // Frames past the limit are dropped before parsing; a real download still works.
    const bytes = randomBytes(FILE_CHUNK_BYTES * 3);
    const xfer = "J".repeat(22);
    offerFrom(ab, conv, xfer, bytes);
    await settle();
    await b.files.accept({ xfer });
    for (let n = 0; n < 3; n++) {
      const d = bytes.subarray(n * FILE_CHUNK_BYTES, (n + 1) * FILE_CHUNK_BYTES).toString("base64");
      ab.channel("file").send(JSON.stringify({ x: xfer, n, d }));
    }
    ab.channel("file").send(JSON.stringify({ x: xfer, done: true }));
    await until(() => b.files.list()[0]?.state === "done");
  });

  it("while downloading, every frame but the download's own in-order ones counts", async () => {
    const { b, ab, conv } = await pair();
    const bytes = randomBytes(FILE_CHUNK_BYTES * 2);
    const xfer = "K".repeat(22);
    offerFrom(ab, conv, xfer, bytes);
    await settle();
    await b.files.accept({ xfer });
    const chunk = (n: number) =>
      JSON.stringify({
        x: xfer,
        n,
        d: bytes.subarray(n * FILE_CHUNK_BYTES, (n + 1) * FILE_CHUNK_BYTES).toString("base64"),
      });
    ab.channel("file").send(chunk(0));
    // Malformed frames count, even mid-download.
    for (let i = 0; i < FILE_RATE_MAX; i++) {
      ab.channel("file").send(i % 2 === 0 ? "not json" : JSON.stringify({ y: 1 }));
    }
    // Over the limit: an out-of-order frame (which would fail the download) is dropped …
    ab.channel("file").send(chunk(5));
    await settle();
    expect(b.files.list()[0]?.state).not.toBe("failed");
    // … while the download's own next chunk and done still go through.
    ab.channel("file").send(chunk(1));
    ab.channel("file").send(JSON.stringify({ x: xfer, done: true }));
    await until(() => b.files.list()[0]?.state === "done");
  });

  it("a download that drips too slowly fails at its deadline", async () => {
    const { b, ab, conv } = await pair({ inactivityMs: 10_000, minDeadlineMs: 100 });
    const bytes = randomBytes(40);
    const xfer = "L".repeat(22);
    offerFrom(ab, conv, xfer, bytes);
    await settle();
    await b.files.accept({ xfer });
    for (let n = 0; n < bytes.length && b.files.list()[0]?.state !== "failed"; n++) {
      ab.channel("file").send(
        JSON.stringify({ x: xfer, n, d: bytes.subarray(n, n + 1).toString("base64") }),
      );
      await new Promise((r) => setTimeout(r, 10));
    }
    await until(() => b.files.list()[0]?.state === "failed");
    expect(b.files.list()[0]).toMatchObject({ error: "too slow" });
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
  });
});

describe("collab-files: recorded clips (beta 2)", () => {
  const webm = (n: number): Buffer =>
    Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), randomBytes(n)]);

  it("names clips so the chat shows a player", () => {
    const name = clipName("voice", new Date(2026, 11, 3, 14, 5, 9));
    expect(name).toBe("voice-message-20261203-140509.webm");
    expect(CLIP_NAME_RE.test(name)).toBe(true);
    expect(CLIP_NAME_RE.test(clipName("video", new Date()))).toBe(true);
    expect(CLIP_NAME_RE.test("voice-message-1.webm.exe")).toBe(false);
  });

  it("writes a clip to its own 0600 file, offers it, and plays it on both sides once it arrived", async () => {
    const clips = await tmp("clips-");
    const a = await person("alice", { clipsDir: () => clips });
    const b = await person("bob");
    befriend(a, b);
    connect(a, b);
    const conv = directConvId("alice", "bob");
    const bytes = webm(2000);
    const { xfers } = await a.files.offerClip({
      conv,
      kind: "voice",
      data: bytes.toString("base64"),
    });
    const out = a.files.list()[0];
    expect(out?.name).toMatch(CLIP_NAME_RE);
    // Announced as a message (reactions, threads), notified as a voice message.
    expect(a.announced).toEqual([{ conv, name: out?.name, sha256: out?.sha256 }]);
    expect(await a.files.media({ xfer: xfers[0] as string })).toEqual({
      mime: "audio/webm",
      data: bytes.toString("base64"),
      size: bytes.byteLength,
    });
    await settle();
    const incoming = b.files.list()[0];
    expect(b.previews).toEqual(["🎤 Voice message"]);
    // Not before it was accepted and verified.
    expect(await b.files.media({ xfer: incoming?.xfer as string })).toBeUndefined();
    await b.files.accept({ xfer: incoming?.xfer as string });
    await until(() => b.files.list()[0]?.state === "done");
    expect((await b.files.media({ xfer: incoming?.xfer as string }))?.data).toBe(
      bytes.toString("base64"),
    );
  });

  it("refuses what is not a WebM clip, or too large, and plays no other file", async () => {
    const clips = await tmp("clips-");
    const a = await person("alice", { clipsDir: () => clips });
    const b = await person("bob");
    befriend(a, b);
    connect(a, b);
    const conv = directConvId("alice", "bob");
    const offer = (data: string) => a.files.offerClip({ conv, kind: "video", data });
    await expect(offer(Buffer.from("<html>").toString("base64"))).rejects.toThrow();
    await expect(offer("not base64!")).rejects.toThrow();
    await expect(offer(webm(CLIP_MAX_BYTES).toString("base64"))).rejects.toThrow();
    await expect(
      a.files.offerClip({ conv, kind: "exe" as "video", data: webm(10).toString("base64") }),
    ).rejects.toThrow();
    // A plain file that happens to be WebM is not a clip.
    const { xfers } = await a.files.offer({ conv, path: await fileOf(webm(10), "movie.webm") });
    expect(await a.files.media({ xfer: xfers[0] as string })).toBeUndefined();
    expect(await a.files.media({ xfer: "nope" })).toBeUndefined();
    // Without a clips folder, nothing is written.
    await expect(
      b.files.offerClip({ conv, kind: "voice", data: webm(10).toString("base64") }),
    ).rejects.toThrow();
  });

  const pair = async () => {
    const clips = await tmp("clips-");
    const a = await person("alice", { clipsDir: () => clips });
    const b = await person("bob");
    befriend(a, b);
    connect(a, b);
    return { a, conv: directConvId("alice", "bob") };
  };

  it("a phone's voice note (M4A or WebM) is named like a clip and plays", async () => {
    const { a, conv } = await pair();
    const m4a = Buffer.concat([
      Buffer.from([0, 0, 0, 0x20]),
      Buffer.from("ftypM4A "),
      randomBytes(3000),
    ]);
    const note = await a.files.offerBytes({ conv, name: "whatever.exe", bytes: m4a, voice: true });
    const row = a.files.list().find((t) => t.xfer === note.xfers[0]);
    expect(row?.name).toMatch(/^voice-message-\d{8}-\d{6}\.m4a$/);
    expect(row?.name).toMatch(CLIP_NAME_RE);
    expect((await a.files.media({ xfer: note.xfers[0] as string }))?.mime).toBe("audio/mp4");
    const w = await a.files.offerBytes({ conv, name: "x", bytes: webm(50), voice: true });
    expect(a.files.list().find((t) => t.xfer === w.xfers[0])?.name).toMatch(/\.webm$/);
    await expect(
      a.files.offerBytes({
        conv,
        name: "x",
        bytes: Buffer.from("MZ not audio at all"),
        voice: true,
      }),
    ).rejects.toThrow();
  });

  it("a phone's image is shown (header checked), a mislabelled one or a file is not", async () => {
    const { a, conv } = await pair();
    const gif = Buffer.concat([
      Buffer.from("GIF89a"),
      Buffer.from([10, 0, 10, 0]),
      randomBytes(500),
    ]);
    const img = await a.files.offerBytes({ conv, name: "cat.gif", bytes: gif });
    expect(img.xfers).toHaveLength(1);
    expect((await a.files.media({ xfer: img.xfers[0] as string }))?.mime).toBe("image/gif");
    const fake = await a.files.offerBytes({
      conv,
      name: "evil.png",
      bytes: Buffer.from("<svg onload=x>padding padding"),
    });
    expect(fake.xfers).toHaveLength(1);
    expect(await a.files.media({ xfer: fake.xfers[0] as string })).toBeUndefined();
  });

  it("pasted bytes announced with a thread land in that thread; without one, in the feed", async () => {
    const { a, conv } = await pair();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47]), randomBytes(200)]);
    await a.files.offerBytes({ conv, name: "pasted.png", bytes: png });
    await a.files.offerBytes({ conv, name: "pasted2.png", bytes: png, thread: "m1" });
    expect(a.announced.map((x) => x.thread)).toEqual([undefined, "m1"]);
  });

  it("a phone's file keeps a safe name and stays a file; over 25 MiB is refused", async () => {
    const { a, conv } = await pair();
    const doc = await a.files.offerBytes({
      conv,
      name: "../../etc/notes.txt",
      bytes: Buffer.from("hello there"),
    });
    expect(doc.xfers).toHaveLength(1);
    const row = a.files.list().find((t) => t.xfer === doc.xfers[0]);
    expect(row?.name).not.toMatch(/[\\/]/);
    expect(row?.name).toMatch(/notes\.txt$/);
    expect(await a.files.media({ xfer: doc.xfers[0] as string })).toBeUndefined();
    await expect(
      a.files.offerBytes({ conv, name: "big.bin", bytes: Buffer.alloc(FILE_MAX_BYTES + 1) }),
    ).rejects.toThrow();
    await expect(
      a.files.offerBytes({ conv: `d${"x".repeat(21)}`, name: "a", bytes: Buffer.from("x") }),
    ).rejects.toThrow();
  });

  it("reads media in ranges, so a phone's reply stays inside one bridge frame", async () => {
    const clips = await tmp("clips-");
    const a = await person("alice", { clipsDir: () => clips });
    const b = await person("bob");
    befriend(a, b);
    connect(a, b);
    const conv = directConvId("alice", "bob");
    const gif = Buffer.concat([
      Buffer.from("GIF89a"),
      Buffer.from([10, 0, 10, 0]),
      randomBytes(1_199_996),
    ]);
    const { xfers } = await a.files.offerBytes({ conv, name: "big.gif", bytes: gif });
    const first = await a.files.media({ xfer: xfers[0] as string, offset: 0, length: 10_000_000 });
    expect(first?.size).toBe(gif.byteLength);
    expect(Buffer.from(first?.data ?? "", "base64").byteLength).toBe(MEDIA_RANGE_MAX);
    const rest = await a.files.media({
      xfer: xfers[0] as string,
      offset: MEDIA_RANGE_MAX,
      length: 1000,
    });
    expect(rest?.data).toBe(
      gif.subarray(MEDIA_RANGE_MAX, MEDIA_RANGE_MAX + 1000).toString("base64"),
    );
  });

  it("deletes recorded clips older than 7 days, and nothing else", async () => {
    const clips = await tmp("clips-");
    const a = await person("alice", { clipsDir: () => clips });
    for (const name of ["old", "new"]) {
      await mkdir(join(clips, name));
      await writeFile(join(clips, name, "voice-message-20261203-140000.webm"), "x");
    }
    await writeFile(join(clips, "stray.txt"), "x");
    const old = (clock.t - CLIP_KEEP_MS - 60_000) / 1000;
    await utimes(join(clips, "old"), old, old);
    const now = clock.t / 1000;
    await utimes(join(clips, "new"), now, now);
    expect(await a.files.pruneClips()).toBe(1);
    expect((await readdir(clips)).sort()).toEqual(["new", "stray.txt"]);
  });
});

describe("collab-files: images from contacts arrive without Accept", () => {
  const png = (): Buffer =>
    Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(1016, 1),
    ]);

  it("accepts a small image from a contact when the toggle is on", async () => {
    const { a, b, conv } = await pair({ autoAcceptImages: () => true });
    const bytes = png();
    await a.files.offer({ conv, path: await fileOf(bytes, "a.png") });
    await until(() => b.files.list()[0]?.state === "done");
    expect(sha(await readFile(b.files.list()[0]?.path as string))).toBe(sha(bytes));
  });

  it("leaves it offered when the toggle is off or absent", async () => {
    for (const opts of [{ autoAcceptImages: () => false }, {}]) {
      const { a, b, conv } = await pair(opts);
      await a.files.offer({ conv, path: await fileOf(png(), "a.png") });
      await settle();
      expect(b.files.list()[0]?.state).toBe("offered");
    }
  });

  it("leaves other files, SVG and big images offered", async () => {
    for (const [name, bytes] of [
      ["a.pdf", Buffer.from("%PDF-1.4 x")],
      ["a.svg", Buffer.from("<svg/>")],
      ["big.png", Buffer.alloc(9 * 1024 * 1024, 1)],
    ] as const) {
      const { a, b, conv } = await pair({ autoAcceptImages: () => true });
      await a.files.offer({ conv, path: await fileOf(bytes, name) });
      await until(() => b.files.list().length === 1);
      await settle();
      expect(b.files.list()[0]?.state).toBe("offered");
    }
  });

  it("an accept that throws leaves the offer for a manual Accept", async () => {
    const free = vi.fn(async () => 0);
    const { a, b, conv } = await pair({ autoAcceptImages: () => true, freeSpace: free });
    const unhandled = vi.fn();
    process.on("unhandledRejection", unhandled);
    try {
      await a.files.offer({ conv, path: await fileOf(png(), "a.png") });
      await until(() => free.mock.calls.length > 0);
      await settle();
      expect(b.files.list()[0]?.state).toBe("offered");
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off("unhandledRejection", unhandled);
    }
  });

  const pngHeader = (w: number, h: number): Buffer => {
    const b = Buffer.alloc(1024, 1);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b);
    b.write("IHDR", 12, "latin1");
    b.writeUInt32BE(w, 16);
    b.writeUInt32BE(h, 20);
    return b;
  };

  it("budget: the 21st image within an hour stays offered, and an hour later it is accepted", async () => {
    const { a, b, conv } = await pair({ autoAcceptImages: () => true });
    const t0 = clock.t;
    try {
      for (let i = 0; i < AUTO_IMAGE_MAX_PER_HOUR; i++) {
        await a.files.offer({
          conv,
          path: await fileOf(Buffer.concat([png(), Buffer.from([i])]), `i${i}.png`),
        });
        await until(() => b.files.list().filter((t) => t.state === "done").length === i + 1);
      }
      await a.files.offer({
        conv,
        path: await fileOf(Buffer.concat([png(), Buffer.from("x")]), "late.png"),
      });
      await until(() => b.files.list().length === AUTO_IMAGE_MAX_PER_HOUR + 1);
      await settle();
      expect(b.files.list().find((t) => t.name === "late.png")?.state).toBe("offered");
      clock.t = t0 + 3_600_001;
      await a.files.offer({
        conv,
        path: await fileOf(Buffer.concat([png(), Buffer.from("yy")]), "later.png"),
      });
      await until(() => b.files.list().find((t) => t.name === "later.png")?.state === "done");
    } finally {
      clock.t = t0;
    }
  }, 30_000);

  it("budget: more than 64 MiB of images in an hour stays offered", async () => {
    expect(AUTO_IMAGE_BYTES_PER_HOUR).toBe(64 * 1024 * 1024);
    const { a, b, conv } = await pair({ autoAcceptImages: () => true });
    // 8 images of 8 MiB fill the budget; the ninth stays offered.
    const big = (i: number): Buffer => {
      const x = Buffer.alloc(8 * 1024 * 1024, i);
      png().copy(x);
      return x;
    };
    for (let i = 0; i < 8; i++) {
      await a.files.offer({ conv, path: await fileOf(big(i), `b${i}.png`) });
      await until(() => b.files.list().filter((t) => t.state === "done").length === i + 1, 20_000);
    }
    await a.files.offer({ conv, path: await fileOf(big(9), "b9.png") });
    await until(() => b.files.list().length === 9, 20_000);
    await settle();
    expect(b.files.list().find((t) => t.name === "b9.png")?.state).toBe("offered");
  }, 60_000);

  it("low disk: free space after the file under 1 GiB stays offered", async () => {
    expect(AUTO_IMAGE_MIN_FREE).toBe(1024 * 1024 * 1024);
    const { a, b, conv } = await pair({
      autoAcceptImages: () => true,
      freeSpace: async () => AUTO_IMAGE_MIN_FREE + 100,
    });
    await a.files.offer({ conv, path: await fileOf(png(), "a.png") });
    await until(() => b.files.list().length === 1);
    await settle();
    expect(b.files.list()[0]?.state).toBe("offered");
  });

  it("an auto-accepted file that is not an image is deleted and marked failed", async () => {
    const { a, b, conv } = await pair({ autoAcceptImages: () => true });
    await a.files.offer({ conv, path: await fileOf(Buffer.alloc(1024, 7), "fake.png") });
    await until(() => b.files.list()[0]?.state === "failed");
    expect(b.files.list()[0]?.error).toBe("not an image");
    expect(await readdir(join(b.downloads, "alice"))).toEqual([]);
  });

  it("a manual Accept on an auto-accepted image resolves quietly", async () => {
    const { a, b, conv } = await pair({ autoAcceptImages: () => true });
    await a.files.offer({ conv, path: await fileOf(png(), "a.png") });
    await until(() => b.files.list().length === 1);
    const xfer = b.files.list()[0]?.xfer as string;
    await expect(b.files.accept({ xfer })).resolves.toBeUndefined();
    await until(() => b.files.list()[0]?.state === "done");
    await expect(b.files.accept({ xfer })).resolves.toBeUndefined();
  });

  it("media: an image with huge or unknown dimensions is not shown", async () => {
    for (const [name, bytes, shown] of [
      ["huge.png", pngHeader(30000, 30000), false],
      ["wide.png", pngHeader(20000, 10), false],
      ["u.png", png(), false],
      ["ok.png", pngHeader(800, 600), true],
    ] as const) {
      const clips = await tmp("clips-");
      const a = await person("alice", { clipsDir: () => clips });
      const b = await person("bob");
      befriend(a, b);
      connect(a, b);
      const conv = directConvId("alice", "bob");
      const sent = await a.files.offerBytes({ conv, name, bytes });
      const got = await a.files.media({ xfer: sent.xfers[0] as string });
      expect(got?.mime).toBe(shown ? "image/png" : undefined);
    }
  });
});
