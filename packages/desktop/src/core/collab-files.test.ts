import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type Channel,
  type CollabStore,
  createSqliteCollabStore,
  type PeerLink,
} from "@jarvis/platform";
import { afterEach, describe, expect, it } from "vitest";
import { type ChatService, createChatService, directConvId } from "./collab-chat.js";
import {
  createFilesService,
  FILE_CHUNK_BYTES,
  FILE_MAX_BYTES,
  type FilesService,
  sanitizeFileName,
} from "./collab-files.js";

type Person = {
  login: string;
  mbox: string;
  store: CollabStore;
  chat: ChatService;
  files: FilesService;
  links: Map<string, End>;
  downloads: string;
  notified: string[];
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

async function person(login: string): Promise<Person> {
  const store = createSqliteCollabStore(":memory:");
  const p = {
    login,
    mbox: createHash("md5").update(login).digest("hex"),
    store,
    links: new Map<string, End>(),
    downloads: await tmp(`dl-${login}-`),
    notified: [] as string[],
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
    outbox: { enqueue: () => undefined, drop: () => undefined },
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
    push: () => undefined,
    notify: (l) => p.notified.push(l),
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
          readAt: 0,
        });
      }
    }
  }
}

async function pair() {
  const a = await person("alice");
  const b = await person("bob");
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
      readAt: 0,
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
