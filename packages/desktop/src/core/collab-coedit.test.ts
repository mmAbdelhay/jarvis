import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { COEDIT_MAX_SYNC_BYTES, type Contact, type Role } from "@jarvis/core";
import type { Channel, PeerLink } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { chunkUpdate, createReassembler, fromB64, toB64 } from "./coedit-doc.js";

import {
  type Coedit,
  type CoeditDeps,
  type CoeditFs,
  createCoedit,
  createNodeCoeditFs,
  type EditorPeer,
  nodeCoeditFs,
} from "./collab-coedit.js";

/** vi.waitFor with generous, explicit limits: the default 1 s / 50 ms flakes on a loaded machine. */
const waitFor: typeof vi.waitFor = (fn, opts) =>
  vi.waitFor(fn, { timeout: 4_000, interval: 10, ...(typeof opts === "object" ? opts : {}) });

// Lets a test make Yjs throw once, as a crafted update could.
const yjsFault = vi.hoisted(() => ({ apply: false, encode: false, encodes: 0 }));
vi.mock("yjs", async (load) => {
  const real = await load<typeof import("yjs")>();
  return {
    ...real,
    applyUpdate: (...a: Parameters<typeof real.applyUpdate>) => {
      if (yjsFault.apply) {
        yjsFault.apply = false;
        throw new Error("boom");
      }
      return real.applyUpdate(...a);
    },
    encodeStateAsUpdate: (...a: Parameters<typeof real.encodeStateAsUpdate>) => {
      yjsFault.encodes++;
      if (yjsFault.encode) {
        yjsFault.encode = false;
        throw new Error("boom");
      }
      return real.encodeStateAsUpdate(...a);
    },
  };
});

const KEY = "github.com/test/repo";
const AM = "a".repeat(32);
const BM = "b".repeat(32);
const CM = "c".repeat(32);

const contact = (login: string, mbox: string, roles: Record<string, Role>): Contact => ({
  login,
  displayLogin: login,
  fp: "SHA256:abc",
  mbox,
  state: "active",
  roles,
  addedAt: 1,
});

type Frame = Record<string, unknown> & { t: string };

/** One side of a PeerLink whose far end is driven by the test. */
function rawLink(remote: { login: string; mbox: string }, localMbox = AM) {
  let handler: ((t: string) => void) | undefined;
  const closeCbs: (() => void)[] = [];
  const sent: Frame[] = [];
  const link: PeerLink & { closed: boolean } = {
    closed: false,
    remote: { login: remote.login, fp: "f", mbox: remote.mbox },
    localMbox,
    channel(label): Channel {
      return {
        send(text) {
          if (label === "coedit" && !link.closed) sent.push(JSON.parse(text) as Frame);
        },
        onMessage(cb) {
          if (label === "coedit") handler = cb;
        },
      };
    },
    onClose(cb) {
      closeCbs.push(cb);
    },
    close() {
      link.closed = true;
      for (const c of closeCbs) c();
    },
  };
  return {
    link,
    sent,
    deliver: (f: Frame | string) => handler?.(typeof f === "string" ? f : JSON.stringify(f)),
    of: (t: string) => sent.filter((f) => f.t === t),
  };
}

/** A plain Yjs client standing in for the editor extension. */
function editor(c: Coedit) {
  const got: Frame[] = [];
  let closed = false;
  const peer: EditorPeer = {
    send: (t) => got.push(JSON.parse(t) as Frame),
    close: () => {
      closed = true;
    },
  };
  const h = c.editor(peer);
  const docs = new Map<string, Y.Doc>();
  const seen: Frame[] = [];
  const docFor = (sid: string, doc: string): Y.Doc => {
    const k = `${sid}\0${doc}`;
    let d = docs.get(k);
    if (!d) {
      d = new Y.Doc();
      d.on("update", (u: Uint8Array, origin: unknown) => {
        if (origin === "remote") return;
        for (const ch of chunkUpdate(u)) h.message(JSON.stringify({ t: "up", sid, doc, ...ch }));
      });
      docs.set(k, d);
    }
    return d;
  };
  return {
    got,
    isClosed: () => closed,
    send: (f: Frame) => h.message(JSON.stringify(f)),
    closed: () => h.closed(),
    /** Asks for a doc's state, and applies every `up` the daemon sends from then on. */
    bind(sid: string, doc: string) {
      const d = docFor(sid, doc);
      h.message(JSON.stringify({ t: "sv", sid, doc, d: toB64(Y.encodeStateVector(d)) }));
      return d;
    },
    pump() {
      for (const f of got.splice(0)) {
        if (f.t === "up" && f.part === undefined) {
          const d = docs.get(`${f.sid}\0${f.doc}`);
          if (d) Y.applyUpdate(d, fromB64(f.d as string), "remote");
        }
        seen.push(f);
      }
    },
    seen,
    text: (sid: string, doc: string) => docFor(sid, doc).getText("t").toString(),
  };
}

let root: string;
let ignored: Set<string>;
let contacts: Contact[];
let notes: string[];

function deps(over: Partial<CoeditDeps> = {}): CoeditDeps {
  return {
    store: {
      contacts: () => contacts,
      contact: (login: string) => contacts.find((c) => c.login === login.toLowerCase()),
    },
    self: () => "alice",
    projects: async () => [{ name: "repo", path: root, key: KEY }],
    link: async () => {
      throw new Error("offline");
    },
    isIgnored: async (_root, rel) => ignored.has(rel),
    notify: (b) => notes.push(b),
    push: () => undefined,
    timing: { debounceMs: 20, maxWaitMs: 80, pollMs: 25 },
    ...over,
  };
}

const disk = (rel: string) => readFileSync(join(root, rel), "utf8");

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "coedit-"));
  mkdirSync(join(root, "src"));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, "src/a.ts"), "hello\n");
  writeFileSync(join(root, "src/b.ts"), "bee\n");
  writeFileSync(join(root, ".git/config"), "[core]\n");
  ignored = new Set();
  notes = [];
  contacts = [contact("bob", BM, { [KEY]: "live-edit" }), contact("carol", CM, { [KEY]: "chat" })];
});

let open: Coedit[] = [];
afterEach(async () => {
  for (const c of open) await c.close();
  open = [];
});
const make = (over: Partial<CoeditDeps> = {}) => {
  const c = createCoedit(deps(over));
  open.push(c);
  return c;
};

describe("coedit host: start", () => {
  it("tells its editors the real path of a project reached through a symlink", async () => {
    const link = `${root}-link`;
    symlinkSync(root, link);
    try {
      const c = make({ projects: async () => [{ name: "repo", path: link, key: KEY }] });
      expect((await c.start({ project: "repo", files: ["src/a.ts"] })).ok).toBe(true);
      const e = editor(c);
      const s = (e.got.find((f) => f.t === "sessions")?.sessions as Frame[] | undefined)?.[0];
      expect(s?.root).toBe(realpathSync.native(root));
    } finally {
      rmSync(link);
    }
  });

  it("loads the chosen files and reports the session", async () => {
    const c = make();
    const r = await c.start({ project: "repo", files: ["src/a.ts", "src/b.ts"] });
    expect(r.ok).toBe(true);
    const s = c.status().owned[0];
    expect(s?.projectKey).toBe(KEY);
    expect(s?.files).toEqual(["src/a.ts", "src/b.ts"]);
    expect(s?.participants).toEqual([]);
  });

  it.each([
    ["../outside.ts", "traversal"],
    ["/etc/passwd", "absolute"],
    [".git/config", "git"],
    ["src/missing.ts", "missing"],
  ])("refuses %s (%s)", async (file, why) => {
    const c = make();
    const r = await c.start({ project: "repo", files: [file] });
    expect(r).toMatchObject({ ok: false, reason: "file-refused", file, why });
    expect(c.status().owned).toEqual([]);
  });

  it("refuses ignored, binary, CRLF, oversized and symlinked files", async () => {
    writeFileSync(join(root, "bin.dat"), Buffer.from([1, 0, 2]));
    writeFileSync(join(root, "dos.txt"), "a\r\nb\r\n");
    writeFileSync(join(root, "big.txt"), "x".repeat(1024 * 1024 + 1));
    writeFileSync(join(root, "secret.env"), "K=V\n");
    symlinkSync(join(root, "src/a.ts"), join(root, "link.ts"));
    const outside = mkdtempSync(join(tmpdir(), "coedit-out-"));
    writeFileSync(join(outside, "x.ts"), "x\n");
    symlinkSync(outside, join(root, "via"));
    ignored.add("secret.env");
    const c = make();
    const why = async (f: string) => {
      const r = await c.start({ project: "repo", files: [f] });
      return r.ok ? "ok" : (r as { why?: string }).why;
    };
    expect(await why("bin.dat")).toBe("binary");
    expect(await why("dos.txt")).toBe("crlf");
    expect(await why("big.txt")).toBe("too-large");
    expect(await why("secret.env")).toBe("ignored");
    expect(await why("link.ts")).toBe("not-a-file");
    expect(await why("via/x.ts")).toBe("outside");
  });

  it("needs a known project with a key, and a signed-in owner", async () => {
    expect(await make().start({ project: "nope", files: ["src/a.ts"] })).toMatchObject({
      ok: false,
      reason: "no-project",
    });
    const noKey = make({ projects: async () => [{ name: "repo", path: root }] });
    expect(await noKey.start({ project: "repo", files: ["src/a.ts"] })).toMatchObject({
      ok: false,
      reason: "no-project-key",
    });
    const out = make({ self: () => undefined });
    expect(await out.start({ project: "repo", files: ["src/a.ts"] })).toMatchObject({
      ok: false,
      reason: "signed-out",
    });
  });

  it('"open" shares the files open in the editor under the project, skipping the rest', async () => {
    const c = make();
    const e = editor(c);
    e.send({
      t: "open",
      files: [join(root, "src/a.ts"), "/etc/passwd", join(root, ".git/config")],
    });
    const r = await c.start({ project: "repo", files: "open" });
    expect(r.ok).toBe(true);
    expect(c.status().owned[0]?.files).toEqual(["src/a.ts"]);
  });
});

async function started(over: Partial<CoeditDeps> = {}) {
  const bob = rawLink({ login: "bob", mbox: BM });
  const c = make({ link: async () => bob.link, ...over });
  c.attach(bob.link);
  const r = await c.start({ project: "repo", files: ["src/a.ts", "src/b.ts"] });
  if (!r.ok) throw new Error(`start failed: ${JSON.stringify(r)}`);
  return { c, sid: r.sid, bob };
}

/** Bob's view: a Y.Doc per shared file fed from the owner's `up` frames. */
function participantDocs(sent: Frame[]) {
  const docs = new Map<string, Y.Doc>();
  for (const f of sent) {
    if (f.t !== "up" || f.part !== undefined) continue;
    const doc = f.doc as string;
    if (!docs.has(doc)) docs.set(doc, new Y.Doc());
    Y.applyUpdate(docs.get(doc) as Y.Doc, fromB64(f.d as string));
  }
  return docs;
}

function edit(doc: Y.Doc, fn: (t: Y.Text) => void): string {
  let out = "";
  const h = (u: Uint8Array) => {
    out = toB64(u);
  };
  doc.on("update", h);
  fn(doc.getText("t"));
  doc.off("update", h);
  return out;
}

async function joined() {
  const s = await started();
  expect(await s.c.invite({ sid: s.sid, login: "bob" })).toEqual({ ok: true });
  expect(s.bob.of("invite")[0]).toMatchObject({
    sid: s.sid,
    project: KEY,
    files: ["src/a.ts", "src/b.ts"],
  });
  s.bob.deliver({ t: "join", sid: s.sid });
  await waitFor(() => expect(s.bob.of("joined")).toHaveLength(1));
  return s;
}

describe("coedit host: open", () => {
  it("opens only the session's files, in the owner's project, and reports a failed open", async () => {
    const calls: { project: string; root: string; file: string }[] = [];
    let ok = true;
    const { c, sid } = await started({
      openInEditor: async (input) => {
        calls.push(input);
        return ok;
      },
    });
    expect(await c.open({ sid, file: "src/a.ts" })).toEqual({ ok: true });
    expect(calls).toEqual([{ project: "repo", root, file: "src/a.ts" }]);
    expect(await c.open({ sid, file: "../outside.ts" })).toEqual({ ok: false, reason: "no-file" });
    expect(await c.open({ sid: "nope", file: "src/a.ts" })).toEqual({
      ok: false,
      reason: "no-session",
    });
    ok = false;
    expect(await c.open({ sid, file: "src/b.ts" })).toEqual({ ok: false, reason: "failed" });
    expect(calls).toHaveLength(2);
  });

  it("says there is no editor when none is wired", async () => {
    const { c, sid } = await started();
    expect(await c.open({ sid, file: "src/a.ts" })).toEqual({ ok: false, reason: "no-editor" });
  });
});

describe("coedit host: invite and join", () => {
  it("refuses to invite a contact without live-edit", async () => {
    const { c, sid } = await started();
    expect(await c.invite({ sid, login: "carol" })).toEqual({ ok: false, reason: "no-role" });
    expect(await c.invite({ sid, login: "mallory" })).toEqual({ ok: false, reason: "no-contact" });
  });

  it("flags an invitation with no join after a while, and clears it on join", async () => {
    const timing = { debounceMs: 20, maxWaitMs: 80, pollMs: 25, inviteUnansweredMs: 30 };
    const { c, bob, sid } = await started({ timing });
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    expect(c.status().owned[0]?.participants[0]?.unanswered).toBeUndefined();
    await waitFor(() => expect(c.status().owned[0]?.participants[0]?.unanswered).toBe(true));
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("joined")).toHaveLength(1));
    expect(c.status().owned[0]?.participants).toEqual([
      { login: "bob", state: "joined", color: 1 },
    ]);
  });

  it("sends joined and the full state of every doc", async () => {
    const { c, bob, sid } = await joined();
    expect(bob.of("joined")[0]).toMatchObject({
      color: 1,
      files: ["src/a.ts", "src/b.ts"],
      peers: [
        { login: "alice", color: 0 },
        { login: "bob", color: 1 },
      ],
    });
    const docs = participantDocs(bob.sent);
    expect(docs.get("src/a.ts")?.getText("t").toString()).toBe("hello\n");
    expect(docs.get("src/b.ts")?.getText("t").toString()).toBe("bee\n");
    expect(c.status().owned[0]?.participants).toEqual([
      { login: "bob", state: "joined", color: 1 },
    ]);
    expect(notes.some((n) => n.includes("@bob"))).toBe(true);
    expect(sid).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("denies a join from someone not invited", async () => {
    const { c, sid } = await started();
    const carol = rawLink({ login: "carol", mbox: CM });
    c.attach(carol.link);
    carol.deliver({ t: "join", sid });
    await waitFor(() => expect(carol.of("denied")[0]).toMatchObject({ reason: "not-invited" }));
  });

  it("ignores strangers entirely", async () => {
    const { c, sid } = await started();
    const s = rawLink({ login: "eve", mbox: "e".repeat(32) });
    s.link.remote.stranger = true;
    c.attach(s.link);
    s.deliver({ t: "join", sid });
    await new Promise((r) => setTimeout(r, 20));
    expect(s.sent).toEqual([]);
  });
});

describe("coedit host: edits", () => {
  it("applies a participant's edit, relays it to the owner's editor, and writes the file", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    expect(ed.getText("t").toString()).toBe("hello\n");
    const docs = participantDocs(bob.sent);
    const d = edit(docs.get("src/a.ts") as Y.Doc, (t) => t.insert(5, " world"));
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d });
    e.pump();
    expect(ed.getText("t").toString()).toBe("hello world\n");
    await waitFor(() => expect(disk("src/a.ts")).toBe("hello world\n"));
  });

  it("keeps the file mode on write-back", async () => {
    chmodSync(join(root, "src/a.ts"), 0o640);
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "// ");
    await waitFor(() => expect(disk("src/a.ts")).toBe("// hello\n"));
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") {
      expect(statSync(join(root, "src/a.ts")).mode & 0o777).toBe(0o640);
    }
  });

  it("converges concurrent edits from the owner's editor and a participant, on disk too", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    const before = bob.sent.length;
    // Both edit the same state before seeing each other.
    const bobUp = edit(bobDoc, (t) => t.insert(0, "B"));
    ed.getText("t").insert(5, "A");
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: bobUp });
    e.pump();
    for (const f of bob.sent.slice(before)) {
      if (f.t === "up" && f.doc === "src/a.ts") Y.applyUpdate(bobDoc, fromB64(f.d as string));
    }
    expect(ed.getText("t").toString()).toBe(bobDoc.getText("t").toString());
    expect(ed.getText("t").toString()).toBe("BhelloA\n");
    await waitFor(() => expect(disk("src/a.ts")).toBe("BhelloA\n"));
    expect(disk("src/b.ts")).toBe("bee\n");
  });

  it("drops frames for files that were not shared", async () => {
    const { c, bob, sid } = await joined();
    const other = new Y.Doc();
    const d = edit(other, (t) => t.insert(0, "pwned"));
    bob.deliver({ t: "up", sid, doc: "../../etc/passwd", d });
    bob.deliver({ t: "up", sid, doc: "src/c.ts", d });
    bob.deliver({ t: "sv", sid, doc: ".git/config", d: toB64(Y.encodeStateVector(other)) });
    await new Promise((r) => setTimeout(r, 120));
    expect(c.status().owned[0]?.participants[0]?.state).toBe("joined");
    expect(disk("src/a.ts")).toBe("hello\n");
    expect(disk(".git/config")).toBe("[core]\n");
  });

  it("refuses updates that carry anything but text, or forge someone else's client", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    const map = edit(bobDoc, () => bobDoc.getMap("m").set("k", "v"));
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: map });
    // An update made under the owner's editor's client id.
    const forged = new Y.Doc();
    forged.clientID = ed.clientID;
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(ed));
    const f = edit(forged, (t) => t.insert(0, "X"));
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: f });
    await waitFor(() => expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" }));
    await new Promise((r) => setTimeout(r, 100));
    e.pump();
    expect(ed.getText("t").toString()).toBe("hello\n");
    expect(disk("src/a.ts")).toBe("hello\n");
    expect(c.status().owned[0]?.participants).toEqual([]);
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" });
  });

  it("stamps cursors with the sender and relays them", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    e.bind(sid, "src/a.ts");
    e.pump();
    bob.deliver({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
    e.pump();
    expect(e.seen.find((f) => f.t === "cur")).toMatchObject({ who: "bob", color: 1 });
    // A participant may not claim to be someone else.
    bob.deliver({ t: "cur", sid, doc: "src/a.ts", sel: [], who: "alice", color: 0 });
    e.pump();
    expect(e.seen.filter((f) => f.t === "cur")).toHaveLength(1);
    e.send({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
    expect(bob.of("cur")[0]).toMatchObject({ who: "alice", color: 0 });
  });
});

describe("coedit host: access", () => {
  it("kicks at once when the role is lowered, and drops the participant's updates after", async () => {
    const { c, bob, sid } = await joined();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    contacts = [contact("bob", BM, { [KEY]: "chat" })];
    c.roleChanged("bob", KEY);
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "no-role" });
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "late")) });
    // The kick is the positive signal; the write window (maxWaitMs 80) has then also run.
    await waitFor(() => expect(c.status().owned[0]?.participants).toEqual([]));
    await new Promise((r) => setTimeout(r, 100));
    expect(disk("src/a.ts")).toBe("hello\n");
    expect(c.status().owned[0]?.participants).toEqual([]);
  });

  it("re-checks the role on every frame even without a role-change hook", async () => {
    const { c, bob, sid } = await joined();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    contacts = [contact("bob", BM, { [KEY]: "viewer" })];
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "x")) });
    await waitFor(() => expect(bob.of("kicked")[0]).toMatchObject({ reason: "no-role" }));
    await new Promise((r) => setTimeout(r, 100));
    expect(disk("src/a.ts")).toBe("hello\n");
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "no-role" });
    expect(c.status().owned[0]?.participants).toEqual([]);
  });

  it("kicks a participant who floods frames", async () => {
    const { bob, sid } = await joined();
    for (let i = 0; i < 300; i++) bob.deliver({ t: "cur", sid, doc: "src/a.ts", sel: [] });
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "rate" });
  });

  it("drops frames over the size cap and malformed ones without answering", async () => {
    const { bob, sid } = await joined();
    const n = bob.sent.length;
    bob.deliver("x".repeat(300 * 1024));
    bob.deliver("{not json");
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: "!!!" });
    await new Promise((r) => setTimeout(r, 20));
    expect(bob.sent.length).toBe(n);
  });

  it("a kick removes the participant, who must be invited again", async () => {
    const { c, bob, sid } = await joined();
    expect(await c.kick({ sid, login: "bob" })).toEqual({ ok: true });
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" });
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("denied")[0]).toMatchObject({ reason: "not-invited" }));
  });

  it("a closed link counts as leaving", async () => {
    const { c, bob } = await joined();
    bob.link.close();
    expect(c.status().owned[0]?.participants).toEqual([]);
  });
});

describe("coedit host: disk", () => {
  it("loads an external change into the doc and relays it", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    writeFileSync(join(root, "src/a.ts"), "hello there\n");
    await waitFor(() => {
      e.pump();
      expect(ed.getText("t").toString()).toBe("hello there\n");
    });
    expect(notes.some((n) => /conflict/i.test(n))).toBe(false);
  });

  it("merges an external change with unsaved edits and reports a conflict", async () => {
    const { c, sid } = await started({ timing: { debounceMs: 400, maxWaitMs: 800, pollMs: 25 } });
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    writeFileSync(join(root, "src/a.ts"), "line1\nline2\nline3\n");
    await waitFor(() => {
      e.pump();
      expect(ed.getText("t").toString()).toBe("line1\nline2\nline3\n");
    });
    await new Promise((r) => setTimeout(r, 450));
    ed.getText("t").insert(0, "// ");
    writeFileSync(join(root, "src/a.ts"), "line1\nline2\nLINE3\n");
    await waitFor(() => {
      e.pump();
      expect(ed.getText("t").toString()).toBe("// line1\nline2\nLINE3\n");
    });
    expect(c.status().owned[0]?.conflicts).toEqual(["src/a.ts"]);
    // Pushes leave the machine: they never name the file (the status does).
    expect(notes).toContain(
      "Live session: a shared file was changed on disk during the session; the change was merged",
    );
    expect(notes.some((n) => n.includes("a.ts"))).toBe(false);
    await waitFor(() => expect(disk("src/a.ts")).toBe("// line1\nline2\nLINE3\n"), {
      timeout: 2000,
    });
  });

  it("never recreates a file deleted under the session", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const { unlinkSync, existsSync } = await import("node:fs");
    unlinkSync(join(root, "src/a.ts"));
    await new Promise((r) => setTimeout(r, 80));
    ed.getText("t").insert(0, "x");
    await new Promise((r) => setTimeout(r, 150));
    expect(existsSync(join(root, "src/a.ts"))).toBe(false);
    expect(c.status().owned[0]?.conflicts).toEqual(["src/a.ts"]);
  });
});

describe("coedit host: end", () => {
  it("tells everyone, flushes once, and writes nothing after", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "last ");
    expect(await c.end({ sid })).toEqual({ ok: true });
    expect(disk("src/a.ts")).toBe("last hello\n");
    expect(bob.of("end")).toHaveLength(1);
    e.pump();
    expect(e.seen.some((f) => f.t === "end" && f.sid === sid)).toBe(true);
    ed.getText("t").insert(0, "after ");
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "z")) });
    writeFileSync(join(root, "src/b.ts"), "changed\n");
    await new Promise((r) => setTimeout(r, 150));
    expect(disk("src/a.ts")).toBe("last hello\n");
    expect(disk("src/b.ts")).toBe("changed\n");
    expect(c.status().owned).toEqual([]);
  });
});

/** Two PeerLink ends joined in memory: alice (AM) <-> bob (BM); with `latencyMs`, every frame
 *  arrives that much later (in order). */
function linkPair(latencyMs?: number) {
  const handlers = [new Map<string, (t: string) => void>(), new Map<string, (t: string) => void>()];
  const backlog: [Map<string, string[]>, Map<string, string[]>] = [new Map(), new Map()];
  const closeCbs: [(() => void)[], (() => void)[]] = [[], []];
  let closed = false;
  const mk = (i: 0 | 1, remote: { login: string; mbox: string }, localMbox: string) => {
    const end: PeerLink = {
      remote: { ...remote, fp: "f" },
      localMbox,
      channel(label): Channel {
        return {
          send(text) {
            if (closed) return;
            const arrive = () => {
              const h = handlers[1 - i]?.get(label);
              if (h) h(text);
              else {
                const q = backlog[1 - i] as Map<string, string[]>;
                q.set(label, [...(q.get(label) ?? []), text]);
              }
            };
            if (latencyMs === undefined) queueMicrotask(arrive);
            else setTimeout(arrive, latencyMs);
          },
          onMessage(cb) {
            handlers[i]?.set(label, cb);
            for (const t of backlog[i].get(label) ?? []) cb(t);
            backlog[i].delete(label);
          },
        };
      },
      onClose(cb) {
        closeCbs[i].push(cb);
      },
      close() {
        if (closed) return;
        closed = true;
        for (const c of [...closeCbs[0], ...closeCbs[1]]) c();
      },
    };
    return end;
  };
  return {
    toBob: mk(0, { login: "bob", mbox: BM }, AM),
    toAlice: mk(1, { login: "alice", mbox: AM }, BM),
  };
}

describe("coedit participant", () => {
  let bobRoot: string;
  let bobContacts: Contact[];
  let bobNotes: string[];
  let clock: number;

  beforeEach(() => {
    bobRoot = mkdtempSync(join(tmpdir(), "coedit-bob-"));
    mkdirSync(join(bobRoot, "src"));
    writeFileSync(join(bobRoot, "src/a.ts"), "stale\n");
    bobContacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    bobNotes = [];
    clock = 1_000_000;
  });

  async function pair(bobOver: Partial<CoeditDeps> = {}) {
    const links = linkPair();
    const alice = make({ link: async () => links.toBob });
    const bob = make({
      store: {
        contacts: () => bobContacts,
        contact: (login: string) => bobContacts.find((c) => c.login === login.toLowerCase()),
      },
      self: () => "bob",
      projects: async () => [{ name: "mine", path: bobRoot, key: KEY }],
      link: async () => links.toAlice,
      notify: (b) => bobNotes.push(b),
      now: () => clock,
      ...bobOver,
    });
    alice.attach(links.toBob);
    bob.attach(links.toAlice);
    const r = await alice.start({ project: "repo", files: ["src/a.ts"] });
    if (!r.ok) throw new Error("start failed");
    expect(await alice.invite({ sid: r.sid, login: "bob" })).toEqual({ ok: true });
    await waitFor(() => expect(bob.status().invitations).toHaveLength(1));
    return { alice, bob, sid: r.sid, links };
  }

  it("shows an invitation and notifies", async () => {
    const { bob, sid } = await pair();
    expect(bob.status().invitations[0]).toMatchObject({
      sid,
      owner: "alice",
      projectKey: KEY,
      files: ["src/a.ts"],
    });
    // The project key comes from the contact and is never pushed (M4).
    expect(bobNotes).toContain("@alice invited you to a live session");
    expect(bobNotes.some((n) => n.includes(KEY))).toBe(false);
  });

  it("joins, mirrors the docs for its editor, and edits land on the owner's disk only", async () => {
    const { alice, bob, sid } = await pair();
    expect(await bob.join({ sid })).toEqual({ ok: true });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    expect(bob.status().invitations).toEqual([]);
    expect(bob.status().joined[0]).toMatchObject({ owner: "alice", color: 1 });
    const be = editor(bob);
    const session = (be.got.find((f) => f.t === "sessions")?.sessions as Frame[] | undefined)?.[0];
    expect(session).toMatchObject({
      sid,
      root: realpathSync.native(bobRoot),
      files: ["src/a.ts"],
      role: "participant",
      me: { login: "bob", color: 1 },
    });
    const bd = be.bind(sid, "src/a.ts");
    be.pump();
    expect(bd.getText("t").toString()).toBe("hello\n");
    const ae = editor(alice);
    const ad = ae.bind(sid, "src/a.ts");
    ae.pump();
    bd.getText("t").insert(0, "bob: ");
    await waitFor(() => {
      ae.pump();
      expect(ad.getText("t").toString()).toBe("bob: hello\n");
    });
    ad.getText("t").insert(ad.getText("t").length, "alice\n");
    await waitFor(() => {
      be.pump();
      expect(bd.getText("t").toString()).toBe("bob: hello\nalice\n");
    });
    await waitFor(() => expect(disk("src/a.ts")).toBe("bob: hello\nalice\n"));
    expect(readFileSync(join(bobRoot, "src/a.ts"), "utf8")).toBe("stale\n");
  });

  it("tells its editor the real path of a checkout reached through a symlink", async () => {
    const link = `${bobRoot}-link`;
    symlinkSync(bobRoot, link);
    try {
      const { bob, sid } = await pair({
        projects: async () => [{ name: "mine", path: link, key: KEY }],
      });
      expect(await bob.join({ sid })).toEqual({ ok: true });
      await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
      const be = editor(bob);
      const s = (be.got.find((f) => f.t === "sessions")?.sessions as Frame[] | undefined)?.[0];
      expect(s?.root).toBe(realpathSync.native(bobRoot));
      expect(s?.root).not.toBe(link);
    } finally {
      rmSync(link);
    }
  });

  it("relays cursors stamped by the owner", async () => {
    const { alice, bob, sid } = await pair();
    await bob.join({ sid });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    const be = editor(bob);
    be.bind(sid, "src/a.ts");
    const ae = editor(alice);
    ae.bind(sid, "src/a.ts");
    ae.pump();
    be.send({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
    await waitFor(() => {
      ae.pump();
      expect(ae.seen.find((f) => f.t === "cur")).toMatchObject({ who: "bob", color: 1 });
    });
    ae.send({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
    await waitFor(() => {
      be.pump();
      expect(be.seen.find((f) => f.t === "cur")).toMatchObject({ who: "alice", color: 0 });
    });
  });

  it("needs a local checkout of the project", async () => {
    const { bob, sid } = await pair({ projects: async () => [] });
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "no-local-project" });
  });

  it("forgets an invitation after ten minutes", async () => {
    const { bob, sid } = await pair();
    clock += 10 * 60_000 + 1;
    expect(bob.status().invitations).toEqual([]);
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "no-invitation" });
  });

  it("reports the owner's denial", async () => {
    const { bob, sid } = await pair();
    contacts = [contact("bob", BM, { [KEY]: "propose-edits" })];
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "no-role" });
    expect(bob.status().joined).toEqual([]);
  });

  it("a kick withdraws the invitation", async () => {
    const { alice, bob, sid } = await pair();
    await alice.kick({ sid, login: "bob" });
    await waitFor(() => expect(bob.status().invitations).toEqual([]));
    // Even with a forged invitation the owner says no.
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "no-invitation" });
  });

  it("stops and tells its editors when kicked or when the session ends", async () => {
    const { alice, bob, sid } = await pair();
    await bob.join({ sid });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    const be = editor(bob);
    be.bind(sid, "src/a.ts");
    await alice.end({ sid });
    await waitFor(() => {
      be.pump();
      expect(be.seen.some((f) => f.t === "end" && f.sid === sid)).toBe(true);
    });
    expect(bob.status().joined).toEqual([]);
    expect(bobNotes.some((n) => /ended/i.test(n))).toBe(true);
  });

  it("is told when its role is withdrawn", async () => {
    const { alice, bob, sid } = await pair();
    await bob.join({ sid });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    contacts = [contact("bob", BM, {})];
    alice.roleChanged("bob");
    await waitFor(() => expect(bob.status().joined).toEqual([]));
    expect(alice.status().owned[0]?.participants).toEqual([]);
  });

  it("opens a shared file in its own editor under the local checkout (UX-6)", async () => {
    const opened: { project: string; root: string; file: string }[] = [];
    const { bob, sid } = await pair({
      openInEditor: async (input) => {
        opened.push(input);
        return true;
      },
    });
    expect(await bob.open({ sid, file: "src/a.ts" })).toEqual({ ok: false, reason: "no-session" });
    await bob.join({ sid });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    expect(bob.status().joined[0]?.me).toBe("bob");
    expect(await bob.open({ sid, file: "src/other.ts" })).toEqual({ ok: false, reason: "no-file" });
    expect(await bob.open({ sid, file: "src/a.ts" })).toEqual({ ok: true });
    expect(opened).toEqual([{ project: "mine", root: bobRoot, file: "src/a.ts" }]);
  });

  it("leaves on request", async () => {
    const { alice, bob, sid } = await pair();
    await bob.join({ sid });
    await waitFor(() => expect(alice.status().owned[0]?.participants).toHaveLength(1));
    expect(await bob.leave({ sid })).toEqual({ ok: true });
    await waitFor(() => expect(alice.status().owned[0]?.participants).toEqual([]));
    expect(bob.status().joined).toEqual([]);
  });

  it("leaves when the owner's Jarvis stops being an active contact", async () => {
    const { bob, sid } = await pair();
    await bob.join({ sid });
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    bobContacts = [{ ...contact("alice", AM, {}), state: "blocked" }];
    bob.roleChanged("alice");
    expect(bob.status().joined).toEqual([]);
  });
});

describe("coedit participant: untrusted invitations", () => {
  it("ignores invites from non-contacts and keeps at most eight, two per contact", async () => {
    const bob = make({ self: () => "bob", projects: async () => [], now: () => 1 });
    const mbox = (i: number) => String.fromCharCode(103 + i).repeat(32);
    contacts = Array.from({ length: 6 }, (_, i) => contact(`p${i}`, mbox(i), { [KEY]: "chat" }));
    const fromEve = rawLink({ login: "eve", mbox: "e".repeat(32) }, BM);
    bob.attach(fromEve.link);
    const sid = (i: number) => `${String(i).padStart(2, "0")}${"x".repeat(20)}`;
    fromEve.deliver({ t: "invite", sid: sid(0), project: KEY, files: ["a.ts"] });
    expect(bob.status().invitations).toEqual([]);
    const from = contacts.map((c) => {
      const l = rawLink({ login: c.login, mbox: c.mbox }, BM);
      bob.attach(l.link);
      return l;
    });
    // One contact cannot fill the list: its two latest are kept.
    for (let i = 0; i < 5; i++) {
      from[0]?.deliver({ t: "invite", sid: sid(i), project: KEY, files: ["a.ts"] });
    }
    expect(bob.status().invitations.map((i) => i.sid)).toEqual([sid(3), sid(4)]);
    for (let i = 1; i < 6; i++) {
      for (let k = 0; k < 2; k++) {
        from[i]?.deliver({ t: "invite", sid: sid(10 * i + k), project: KEY, files: ["a.ts"] });
      }
    }
    expect(bob.status().invitations).toHaveLength(8);
    expect(bob.status().invitations[7]?.sid).toBe(sid(51));
  });

  it("drops frames for a joined session that do not come from its owner", async () => {
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "live-edit" }), contact("carol", CM, {})];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    const fromCarol = rawLink({ login: "carol", mbox: CM }, BM);
    bob.attach(fromAlice.link);
    bob.attach(fromCarol.link);
    const sid = "s".repeat(22);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromCarol.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 2, peers: [] });
    expect(await joining).toEqual({ ok: true });
    expect(bob.status().joined[0]?.color).toBe(2);
    fromCarol.deliver({ t: "end", sid });
    expect(bob.status().joined).toHaveLength(1);
  });

  it("leaves when the owner floods it", async () => {
    let t = 1;
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
      now: () => t,
    });
    contacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    const sid = "s".repeat(22);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    await joining;
    t = 2;
    for (let i = 0; i < 900; i++)
      fromAlice.deliver({ t: "cur", sid, doc: "src/a.ts", sel: [], who: "alice", color: 0 });
    expect(bob.status().joined).toEqual([]);
    expect(fromAlice.of("leave")).toHaveLength(1);
  });
});

describe("coedit host: fix round (I-1..I-5)", () => {
  it("never reads through a parent directory swapped for a symlink after sharing", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const outside = mkdtempSync(join(tmpdir(), "coedit-out-"));
    writeFileSync(join(outside, "a.ts"), "SECRET\n");
    writeFileSync(join(outside, "b.ts"), "SECRET\n");
    renameSync(join(root, "src"), join(root, "src-real"));
    symlinkSync(outside, join(root, "src"));
    await waitFor(() =>
      expect(c.status().owned[0]?.conflicts.sort()).toEqual(["src/a.ts", "src/b.ts"]),
    );
    ed.getText("t").insert(0, "edit ");
    await new Promise((r) => setTimeout(r, 150));
    e.pump();
    const relayed = JSON.stringify([...bob.sent, ...e.seen]);
    expect(relayed).not.toContain(Buffer.from("SECRET").toString("base64").slice(0, 6));
    expect(ed.getText("t").toString()).toBe("edit hello\n");
    for (const d of participantDocs(bob.sent).values()) {
      expect(d.getText("t").toString()).not.toContain("SECRET");
    }
    expect(readFileSync(join(outside, "a.ts"), "utf8")).toBe("SECRET\n");
    expect(readFileSync(join(root, "src-real/a.ts"), "utf8")).toBe("hello\n");
  });

  it("compacts a doc whose insert/delete churn outweighs its text, and editors resync", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const t = ed.getText("t");
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed % n;
    };
    for (let round = 0; round < 60; round++) {
      ed.transact(() => {
        for (let i = 0; i < 200; i++) {
          t.insert(rnd(t.length + 1), "x");
          t.delete(rnd(t.length), 1);
        }
      });
    }
    expect(Y.encodeStateAsUpdate(ed).byteLength).toBeGreaterThan(64 * 1024);
    const text = t.toString();
    await waitFor(() => {
      e.pump();
      expect(e.seen.some((f) => f.t === "reset" && f.doc === "src/a.ts")).toBe(true);
    });
    // A fresh bind gets a small state with the same text.
    const fresh = editor(c);
    fresh.send({ t: "sv", sid, doc: "src/a.ts", d: toB64(new Uint8Array([0])) });
    const ups = fresh.got.filter((f) => f.t === "up");
    const size = ups.reduce((n, f) => n + fromB64(f.d as string).byteLength, 0);
    expect(size).toBeLessThan(16 * 1024);
    const d = new Y.Doc();
    for (const f of ups) Y.applyUpdate(d, fromB64(f.d as string));
    expect(d.getText("t").toString()).toBe(text);
    // Late edits against the retired doc are dropped quietly, not applied.
    t.insert(0, "late");
    await new Promise((r) => setTimeout(r, 60));
    expect(c.status().owned[0]?.problems).toEqual([]);
    await waitFor(() => expect(disk("src/a.ts")).toBe(text));
  });

  it("refuses a participant's update that would take the doc past 4 MiB, and kicks", async () => {
    const { c, bob, sid } = await joined();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    const send = (text: string) => {
      const u = fromB64(edit(bobDoc, (t) => t.insert(0, text)));
      for (const ch of chunkUpdate(u)) bob.deliver({ t: "up", sid, doc: "src/a.ts", ...ch });
    };
    for (let i = 0; i < 3; i++) send(String(i).repeat(1024 * 1024));
    expect(bob.of("kicked")).toEqual([]);
    send("4".repeat(1024 * 1024 + 512 * 1024));
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" });
    expect(c.status().owned[0]?.participants).toEqual([]);
    await waitFor(() => expect(disk("src/a.ts").length).toBeLessThan(4 * 1024 * 1024));
    expect(disk("src/a.ts")).not.toContain("4");
  });

  it("ignores a repeated join: no second state, no second notification", async () => {
    const { bob, sid } = await joined();
    const n = bob.sent.length;
    bob.deliver({ t: "join", sid });
    bob.deliver({ t: "join", sid });
    await new Promise((r) => setTimeout(r, 20));
    expect(bob.sent.length).toBe(n);
    expect(notes.filter((x) => x.includes("@bob joined"))).toHaveLength(1);
  });

  it("answers a state vector at most once a second per person and doc", async () => {
    const { bob, sid } = await joined();
    const n = bob.of("up").length;
    const sv = toB64(Y.encodeStateVector(participantDocs(bob.sent).get("src/a.ts") as Y.Doc));
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: sv });
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: sv });
    bob.deliver({ t: "sv", sid, doc: "src/b.ts", d: sv });
    expect(bob.of("up").length).toBe(n + 2);
    await new Promise((r) => setTimeout(r, 1_050));
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: sv });
    expect(bob.of("up").length).toBe(n + 3);
  });

  it("kicks a participant whose update makes Yjs throw, and restores the doc", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    yjsFault.apply = true;
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "x")) });
    expect(yjsFault.apply).toBe(false);
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" });
    e.pump();
    expect(e.seen.some((f) => f.t === "reset" && f.doc === "src/a.ts")).toBe(true);
    // The owner's editor binds again and keeps working on the restored doc.
    const again = editor(c);
    const d2 = again.bind(sid, "src/a.ts");
    again.pump();
    expect(d2.getText("t").toString()).toBe("hello\n");
    d2.getText("t").insert(0, "ok ");
    await waitFor(() => expect(disk("src/a.ts")).toBe("ok hello\n"));
    expect(ed.getText("t").toString()).toBe("hello\n");
  });

  it("kicks a participant whose state vector makes Yjs throw", async () => {
    const { bob, sid } = await joined();
    yjsFault.encode = true;
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: toB64(new Uint8Array([0])) });
    expect(bob.of("kicked")[0]).toMatchObject({ reason: "kicked" });
  });

  it("releases an editor's client id when it disconnects (no 64-claim exhaustion)", async () => {
    const { c, sid } = await started();
    for (let i = 0; i < 70; i++) {
      const e = editor(c);
      const d = e.bind(sid, "src/a.ts");
      e.pump();
      d.getText("t").insert(0, "x");
      expect(e.got.filter((f) => f.t === "error")).toEqual([]);
      e.closed();
    }
    await waitFor(() => expect(disk("src/a.ts")).toBe(`${"x".repeat(70)}hello\n`));
    expect(c.status().owned[0]?.problems).toEqual([]);
  });

  it("tells the owner's editor and the panel when its edit is refused", async () => {
    const { c, bob, sid } = await joined();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "b")) });
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    // An update under bob's client id is not the owner's to send.
    const forged = new Y.Doc();
    Y.applyUpdate(forged, Y.encodeStateAsUpdate(ed));
    forged.clientID = bobDoc.clientID;
    e.send({ t: "up", sid, doc: "src/a.ts", d: edit(forged, (t) => t.insert(0, "X")) });
    expect(e.got.find((f) => f.t === "error")).toMatchObject({
      sid,
      doc: "src/a.ts",
      reason: "claims",
    });
    expect(c.status().owned[0]?.problems).toEqual([{ file: "src/a.ts", reason: "claims" }]);
    ed.getText("t").insert(0, "fine ");
    expect(c.status().owned[0]?.problems).toEqual([]);
  });

  it("tells the owner's editor when its update makes Yjs throw, and closes it", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    yjsFault.apply = true;
    ed.getText("t").insert(0, "x");
    expect(e.got.find((f) => f.t === "error")).toMatchObject({ reason: "error" });
    expect(e.isClosed()).toBe(true);
    expect(c.status().owned[0]?.problems).toEqual([{ file: "src/a.ts", reason: "error" }]);
  });
});

describe("coedit host: fix round (minors)", () => {
  it("re-reads the file mode at each write", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    chmodSync(join(root, "src/a.ts"), 0o600);
    ed.getText("t").insert(0, "m ");
    await waitFor(() => expect(disk("src/a.ts")).toBe("m hello\n"));
    // Windows has no POSIX permission bits.
    if (process.platform !== "win32") {
      expect(statSync(join(root, "src/a.ts")).mode & 0o777).toBe(0o600);
    }
  });

  it("shares one file once even when named twice through a linked directory", async () => {
    symlinkSync(join(root, "src"), join(root, "alias"));
    const c = make();
    const r = await c.start({ project: "repo", files: ["src/a.ts", "alias/a.ts"] });
    expect(r.ok).toBe(true);
    expect(c.status().owned[0]?.files).toEqual(["src/a.ts"]);
  });

  it("drops the seat of a contact whose mailbox changed, relaying nothing to the old one", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    contacts = [contact("bob", "d".repeat(32), { [KEY]: "live-edit" })];
    const n = bob.sent.length;
    ed.getText("t").insert(0, "private ");
    await waitFor(() => expect(c.status().owned[0]?.participants).toEqual([]));
    expect(bob.sent.slice(n).filter((f) => f.t === "up")).toEqual([]);
  });

  it("throttles cursors to 20 a second per person and per editor", async () => {
    const { c, bob, sid } = await joined();
    const e = editor(c);
    e.bind(sid, "src/a.ts");
    e.pump();
    for (let i = 0; i < 60; i++) {
      bob.deliver({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
      e.send({ t: "cur", sid, doc: "src/a.ts", sel: [{ a: "AAAA", h: "AAAA" }] });
    }
    e.pump();
    expect(e.seen.filter((f) => f.t === "cur").length).toBeLessThanOrEqual(21);
    expect(bob.of("cur").length).toBeLessThanOrEqual(21);
    expect(bob.of("kicked")).toEqual([]);
  });
});

describe("coedit participant: fix round", () => {
  const sid = "s".repeat(22);
  const bobAt = (now?: () => number) =>
    make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
      ...(now === undefined ? {} : { now }),
    });

  it("takes invites from an active contact with at least chat on that project (R-B4-5)", async () => {
    const bob = bobAt();
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: "github.com/x/other", files: ["a.ts"] });
    expect(bob.status().invitations).toEqual([]);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["a.ts"] });
    expect(bob.status().invitations).toHaveLength(1);
    expect(notes).toHaveLength(1);
    contacts = [{ ...contact("alice", AM, { [KEY]: "live-edit" }), state: "blocked" }];
    fromAlice.deliver({ t: "invite", sid: "z".repeat(22), project: KEY, files: ["a.ts"] });
    expect(bob.status().invitations).toHaveLength(1);
  });

  it("notifies once per invitation and at most once per contact every 30 s", async () => {
    let t = 1_000;
    const bob = bobAt(() => t);
    contacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    const other = "o".repeat(22);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["a.ts"] });
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["a.ts"] });
    fromAlice.deliver({ t: "invite", sid: other, project: KEY, files: ["a.ts"] });
    expect(notes).toHaveLength(1);
    expect(bob.status().invitations).toHaveLength(2);
    t += 30_000;
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["a.ts"] });
    expect(notes).toHaveLength(1);
    fromAlice.deliver({ t: "invite", sid: other, project: KEY, files: ["a.ts"] });
    expect(notes).toHaveLength(2);
  });

  it("leaves when the owner's joined files differ from the invitation", async () => {
    const bob = bobAt();
    contacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({
      t: "joined",
      sid,
      files: ["src/a.ts", ".vscode/tasks.json"],
      color: 1,
      peers: [],
    });
    expect(await joining).toEqual({ ok: false, reason: "mismatch" });
    expect(fromAlice.of("leave")).toHaveLength(1);
    expect(bob.status().joined).toEqual([]);
  });

  it("takes an owner's full state above the 4 MiB edit cap", async () => {
    const bob = bobAt();
    contacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const owner = new Y.Doc();
    const t = owner.getText("t");
    for (let i = 0; i < 6; i++) t.insert(t.length, String(i).repeat(1024 * 1024));
    const full = Y.encodeStateAsUpdate(owner);
    expect(full.byteLength).toBeGreaterThan(4 * 1024 * 1024);
    for (const ch of chunkUpdate(full)) fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", ...ch });
    expect(bob.status().joined[0]?.ready).toBe(true);
    const be = editor(bob);
    const d = be.bind(sid, "src/a.ts");
    // Chunked to the editor too; reassembled under the same sanity cap.
    const reasm = createReassembler(COEDIT_MAX_SYNC_BYTES);
    let got: Uint8Array | undefined;
    for (const f of be.got.filter((x) => x.t === "up")) {
      const r = reasm.push("a", f as unknown as Parameters<typeof reasm.push>[1]);
      if (r instanceof Uint8Array) got = r;
    }
    expect(got).toBeDefined();
    Y.applyUpdate(d, got as Uint8Array);
    expect(d.getText("t").length).toBe(6 * 1024 * 1024);
  });

  it("swaps its doc when the owner resets it", async () => {
    const bob = bobAt();
    contacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    await joining;
    const v1 = new Y.Doc();
    v1.getText("t").insert(0, "one");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(v1)) });
    const be = editor(bob);
    const d = be.bind(sid, "src/a.ts");
    be.pump();
    expect(d.getText("t").toString()).toBe("one");
    const v2 = new Y.Doc();
    v2.getText("t").insert(0, "two");
    fromAlice.deliver({ t: "reset", sid, doc: "src/a.ts" });
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(v2)) });
    be.pump();
    expect(be.seen.some((f) => f.t === "reset")).toBe(true);
    const fresh = editor(bob);
    const d2 = fresh.bind(sid, "src/a.ts");
    fresh.pump();
    expect(d2.getText("t").toString()).toBe("two");
    // Edits from the old doc's lineage are not forwarded.
    const n = fromAlice.of("up").length;
    d.getText("t").insert(0, "old ");
    expect(fromAlice.of("up").length).toBe(n);
  });
});

describe("coedit host: fix round 2", () => {
  /** A churn of single-character inserts and deletes at scattered places: history, no growth. */
  function churn(doc: Y.Doc, seed: number, n = 60): void {
    const t = doc.getText("t");
    let s = seed;
    const rnd = (m: number) => {
      s = (s * 1103515245 + 12345) % 2 ** 31;
      return s % m;
    };
    doc.transact(() => {
      for (let i = 0; i < n; i++) {
        t.insert(rnd(t.length + 1), "x");
        t.delete(rnd(t.length), 1);
      }
    });
  }

  /** The owner's editor as the extension drives it: one connection, a fresh Yjs client per
   *  binding (a reset makes it bind again). */
  function rawEditor(c: Coedit) {
    const got: Frame[] = [];
    const h = c.editor({ send: (t) => got.push(JSON.parse(t) as Frame), close: () => undefined });
    return {
      got,
      bind(sid: string, doc: string): Y.Doc {
        const d = new Y.Doc();
        const n = got.length;
        h.message(JSON.stringify({ t: "sv", sid, doc, d: toB64(Y.encodeStateVector(d)) }));
        for (const f of got.slice(n)) {
          if (f.t === "up" && f.part === undefined) Y.applyUpdate(d, fromB64(f.d as string), "r");
        }
        d.on("update", (u: Uint8Array, origin: unknown) => {
          if (origin === "r") return;
          for (const ch of chunkUpdate(u)) h.message(JSON.stringify({ t: "up", sid, doc, ...ch }));
        });
        return d;
      },
    };
  }

  it("survives 200 compactions: claims of retired ids are released, nobody is kicked", async () => {
    writeFileSync(join(root, "src/a.ts"), `${"line of text\n".repeat(8)}`);
    let t = 1_000_000;
    const { c, bob, sid } = await started({
      now: () => t,
      compaction: { minBytes: 0 },
      timing: { debounceMs: 5, maxWaitMs: 20, pollMs: 2 },
    });
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    bob.deliver({ t: "join", sid });
    // Bob's mirror of a.ts, swapped (under a fresh client id) whenever the owner resets it.
    let bobDoc = new Y.Doc();
    let seen = 0;
    const follow = () => {
      for (const f of bob.sent.slice(seen)) {
        if (f.doc !== "src/a.ts") continue;
        if (f.t === "reset") bobDoc = new Y.Doc();
        if (f.t === "up" && f.part === undefined) Y.applyUpdate(bobDoc, fromB64(f.d as string));
      }
      seen = bob.sent.length;
    };
    const e = rawEditor(c);
    let resets = 0;
    for (let round = 0; round < 200; round++) {
      follow();
      const mine = e.bind(sid, "src/a.ts");
      churn(mine, round + 1);
      // One transaction: the update carries bob's (fresh, after each reset) client id whole.
      const u = edit(bobDoc, (x) =>
        bobDoc.transact(() => {
          x.insert(0, "b");
          x.delete(0, 1);
        }),
      );
      expect(Y.decodeUpdate(fromB64(u)).structs.map((st) => st.id.client)).toContain(
        bobDoc.clientID,
      );
      bob.deliver({ t: "up", sid, doc: "src/a.ts", d: u });
      t += 31_000;
      await waitFor(() => expect(e.got.filter((f) => f.t === "reset").length).toBe(resets + 1), {
        timeout: 2_000,
        interval: 2,
      });
      resets += 1;
    }
    expect(e.got.filter((f) => f.t === "error")).toEqual([]);
    expect(bob.of("kicked")).toEqual([]);
    expect(c.status().owned[0]?.participants.map((p) => p.login)).toEqual(["bob"]);
    follow();
    const last = e.bind(sid, "src/a.ts");
    last.getText("t").insert(0, "END ");
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (x) => x.insert(0, "B")) });
    await waitFor(() => {
      expect(disk("src/a.ts")).toContain("END ");
      expect(disk("src/a.ts")).toContain("B");
    });
    expect(c.status().owned[0]?.problems).toEqual([]);
    expect(bob.of("kicked")).toEqual([]);
  }, 30_000);

  it("compacts a doc at most once every 30 s", async () => {
    let t = 1_000_000;
    const { c, sid } = await started({ now: () => t, compaction: { minBytes: 0 } });
    const e = rawEditor(c);
    churn(e.bind(sid, "src/a.ts"), 1);
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1));
    churn(e.bind(sid, "src/a.ts"), 2);
    await new Promise((r) => setTimeout(r, 150));
    expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1);
    t += 30_000;
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(2));
  });

  it("after Yjs throws, rebuilds from the current text (not an older state) and says so", async () => {
    const { c, sid } = await started({
      timing: { debounceMs: 20, maxWaitMs: 80, pollMs: 60_000 },
    });
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "ok ");
    yjsFault.apply = true;
    ed.getText("t").insert(0, "x");
    expect(c.status().owned[0]?.problems).toEqual([{ file: "src/a.ts", reason: "error" }]);
    const again = editor(c);
    const d2 = again.bind(sid, "src/a.ts");
    again.pump();
    expect(d2.getText("t").toString()).toBe("ok hello\n");
    await waitFor(() => expect(disk("src/a.ts")).toBe("ok hello\n"));
  });

  it("lets a participant's resync state vector past the 1/s limit once every 5 s", async () => {
    const { bob, sid } = await joined();
    const n = bob.of("up").length;
    const sv = toB64(Y.encodeStateVector(participantDocs(bob.sent).get("src/a.ts") as Y.Doc));
    const empty = toB64(new Uint8Array([0]));
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: sv });
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: sv });
    expect(bob.of("up").length).toBe(n + 1);
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: empty });
    expect(bob.of("up").length).toBe(n + 2);
    // Answered like a rebuild for bob alone: a reset in front, so his daemon knows the state.
    expect(bob.sent.map((f) => f.t).slice(-2)).toEqual(["reset", "up"]);
    const full = new Y.Doc();
    Y.applyUpdate(full, fromB64(bob.of("up").at(-1)?.d as string));
    expect(full.getText("t").toString()).toBe("hello\n");
    bob.deliver({ t: "sv", sid, doc: "src/a.ts", d: empty });
    expect(bob.of("up").length).toBe(n + 2);
  });

  it("never reads or writes a shared file whose identity changed after the check", async () => {
    let lie = false;
    const lying: CoeditFs = {
      ...nodeCoeditFs,
      async lstat(p) {
        const st = await nodeCoeditFs.lstat(p);
        if (!lie || !p.endsWith("a.ts")) return st;
        return Object.assign(Object.create(Object.getPrototypeOf(st)), st, { ino: st.ino + 1 });
      },
    };
    const { c, bob, sid } = await joined().then(async (s) => {
      await s.c.end({ sid: s.sid });
      return started({ fs: lying });
    });
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    lie = true;
    ed.getText("t").insert(0, "x");
    await new Promise((r) => setTimeout(r, 200));
    expect(disk("src/a.ts")).toBe("hello\n");
    writeFileSync(join(root, "src/a.ts"), "SECRET\n");
    await new Promise((r) => setTimeout(r, 120));
    e.pump();
    expect(JSON.stringify([...bob.sent, ...e.seen])).not.toContain(
      Buffer.from("SECRET").toString("base64").slice(0, 6),
    );
    expect(ed.getText("t").toString()).toBe("xhello\n");
    lie = false;
    // Once the identity checks out again, the write is retried (after merging the disk).
    await waitFor(() => expect(c.status().owned[0]?.conflicts).toEqual(["src/a.ts"]));
  });

  it("node fs: opens without following a final link and checks dev/ino", async () => {
    const f = realpathSync.native(join(root, "src/a.ts"));
    const st = statSync(f);
    const id = { dev: st.dev, ino: st.ino };
    expect(new TextDecoder().decode(await nodeCoeditFs.readFile(f, id))).toBe("hello\n");
    await expect(nodeCoeditFs.readFile(f, { ...id, ino: id.ino + 1 })).rejects.toMatchObject({
      code: "ECHANGED",
    });
    symlinkSync(f, join(root, "link.ts"));
    // Refused either way. Windows has no O_NOFOLLOW, so the open follows the
    // link and the dev/ino check is what catches it there.
    await expect(nodeCoeditFs.readFile(join(root, "link.ts"), id)).rejects.toMatchObject({
      code: process.platform === "win32" ? "ECHANGED" : "ELOOP",
    });
    await expect(
      nodeCoeditFs.writeAtomic(f, "no\n", 0o644, { ...id, ino: id.ino + 1 }),
    ).rejects.toMatchObject({ code: "ECHANGED" });
    await nodeCoeditFs.writeAtomic(f, "yes\n", 0o644, id);
    expect(disk("src/a.ts")).toBe("yes\n");
  });

  // Windows refuses to rename a directory that holds an open file (EPERM), so the swap this
  // guards against cannot happen there.
  it.skipIf(process.platform === "win32")(
    "P1a: a parent directory swapped for a link right after the open is caught",
    async () => {
      // The fd is the checked file, but the path now resolves outside: nothing is read or written.
      const real = realpathSync.native(root);
      const f = join(real, "src/a.ts");
      const st = statSync(f);
      const id = { dev: st.dev, ino: st.ino };
      const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "coedit-out-")));
      mkdirSync(join(outside, "src"));
      writeFileSync(join(outside, "src/a.ts"), "SECRET\n");
      let swap = true;
      const racy = createNodeCoeditFs(async () => {
        if (!swap) return;
        swap = false;
        renameSync(join(real, "src"), join(real, "src-moved"));
        symlinkSync(join(outside, "src"), join(real, "src"));
      });
      await expect(racy.readFile(f, id)).rejects.toMatchObject({ code: "ECHANGED" });
      // Same race on the write path: the outside file is untouched.
      rmSync(join(real, "src"));
      renameSync(join(real, "src-moved"), join(real, "src"));
      swap = true;
      await expect(racy.writeAtomic(f, "pwned\n", 0o644, id)).rejects.toMatchObject({
        code: "ECHANGED",
      });
      expect(readFileSync(join(outside, "src/a.ts"), "utf8")).toBe("SECRET\n");
      // A file swapped in place (new inode at the same path) after the open is caught too.
      rmSync(join(real, "src"));
      renameSync(join(real, "src-moved"), join(real, "src"));
      const st2 = statSync(f);
      const racy2 = createNodeCoeditFs(async (p) => {
        renameSync(p, `${p}.old`);
        writeFileSync(p, "other\n");
      });
      await expect(racy2.readFile(f, { dev: st2.dev, ino: st2.ino })).rejects.toMatchObject({
        code: "ECHANGED",
      });
    },
  );
});

describe("coedit participant: fix round 2", () => {
  it("a reset clears only that doc's partial upload from the owner", async () => {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    const files = ["src/a.ts", "src/b.ts"];
    fromAlice.deliver({ t: "invite", sid, project: KEY, files });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files, color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const a = new Y.Doc();
    a.getText("t").insert(0, "a");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    const b = new Y.Doc();
    b.getText("t").insert(0, "b".repeat(300 * 1024));
    const chunks = chunkUpdate(Y.encodeStateAsUpdate(b));
    expect(chunks.length).toBeGreaterThan(1);
    for (const ch of chunks.slice(0, -1))
      fromAlice.deliver({ t: "up", sid, doc: "src/b.ts", ...ch });
    fromAlice.deliver({ t: "reset", sid, doc: "src/a.ts" });
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    expect(bob.status().joined[0]?.ready).toBe(false);
    fromAlice.deliver({ t: "up", sid, doc: "src/b.ts", ...(chunks.at(-1) as object) });
    expect(bob.status().joined[0]?.ready).toBe(true);
  });
});

describe("coedit: fix round 3", () => {
  const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
  const churnIn = (d: Y.Doc) =>
    d.transact(() => {
      const t = d.getText("t");
      for (let i = 0; i < 40; i++) {
        t.insert(0, "x");
        t.delete(0, 1);
      }
    });

  it("answers every editor update in order: ok when taken, not ok when stale", async () => {
    const { c, sid } = await started({ compaction: { minBytes: 0 } });
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "a");
    ed.getText("t").insert(0, "b");
    const acks = () => e.got.filter((f) => f.t === "ack");
    expect(acks()).toEqual([
      { t: "ack", sid, doc: "src/a.ts", rev: expect.any(Number), ok: true, g: 0 },
      { t: "ack", sid, doc: "src/a.ts", rev: expect.any(Number), ok: true, g: 0 },
    ]);
    expect((acks()[1]?.rev as number) > (acks()[0]?.rev as number)).toBe(true);
    // A compaction retires this binding's client id: its next update is answered "stale",
    // with its text read back in the replaced doc (kept if the binding is gone by then).
    churnIn(ed);
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1));
    const n = acks().length;
    ed.getText("t").insert(0, "late");
    expect(acks().slice(n)).toEqual([
      {
        t: "ack",
        sid,
        doc: "src/a.ts",
        rev: expect.any(Number),
        ok: false,
        g: 0,
        before: "bahello\n",
        after: "latebahello\n",
      },
    ]);
    const again = editor(c);
    const d2 = again.bind(sid, "src/a.ts");
    again.pump();
    expect(d2.getText("t").toString()).toBe("bahello\n");
  });

  it("a reset carries the sha256 of the text the doc was rebuilt from, to editors and people", async () => {
    const { c, bob, sid } = await started({ compaction: { minBytes: 0 } });
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("joined")).toHaveLength(1));
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "hi ");
    churnIn(ed);
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1));
    const h = sha256("hi hello\n");
    expect(e.got.find((f) => f.t === "reset")).toEqual({ t: "reset", sid, doc: "src/a.ts", h });
    expect(bob.of("reset")).toEqual([{ t: "reset", sid, doc: "src/a.ts", h }]);
  });

  it("participant: forwards the owner's reset hash to its editors and answers their updates", async () => {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    const files = ["src/a.ts"];
    fromAlice.deliver({ t: "invite", sid, project: KEY, files });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files, color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const a = new Y.Doc();
    a.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    const e = editor(bob);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "x");
    // Taken only once the owner says so (R-B4-7).
    expect(e.got.filter((f) => f.t === "ack")).toEqual([]);
    const up = fromAlice.of("up").at(-1) as Frame;
    expect(up).toMatchObject({ q: 1, e: 0 });
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 1, ok: true });
    expect(e.got.filter((f) => f.t === "ack")).toEqual([
      { t: "ack", sid, doc: "src/a.ts", rev: expect.any(Number), ok: true, g: 0 },
    ]);
    const h = sha256("xhello\n");
    fromAlice.deliver({ t: "reset", sid, doc: "src/a.ts", h });
    expect(e.got.filter((f) => f.t === "reset")).toEqual([{ t: "reset", sid, doc: "src/a.ts", h }]);
    // The old binding's client id is retired here too: its update is answered "stale".
    ed.getText("t").insert(0, "y");
    expect(e.got.filter((f) => f.t === "ack").at(-1)).toMatchObject({ ok: false });
  });

  it("join re-checks the inviter at accept time (still active, still at least chat)", async () => {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    expect(bob.status().invitations).toHaveLength(1);
    contacts = [contact("alice", AM, {})];
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "not-invited" });
    expect(fromAlice.of("join")).toEqual([]);
    expect(bob.status().invitations).toEqual([]);
    const sid2 = "t".repeat(22);
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    fromAlice.deliver({ t: "invite", sid: sid2, project: KEY, files: ["src/a.ts"] });
    contacts = [{ ...contact("alice", AM, { [KEY]: "chat" }), state: "blocked" }];
    expect(await bob.join({ sid: sid2 })).toEqual({ ok: false, reason: "not-invited" });
    expect(fromAlice.of("join")).toEqual([]);
  });

  it("deletes the claims of retired client ids: another doc may then use the id", async () => {
    const { c, bob, sid } = await started({ compaction: { minBytes: 0 } });
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("joined")).toHaveLength(1));
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const owners = ed.clientID;
    churnIn(ed);
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1));
    // Bob happens to use that (now unclaimed) id on b.ts: taken, nobody is kicked.
    const bDoc = participantDocs(bob.sent).get("src/b.ts") as Y.Doc;
    bDoc.clientID = owners;
    bob.deliver({ t: "up", sid, doc: "src/b.ts", d: edit(bDoc, (x) => x.insert(0, "B")) });
    expect(bob.of("kicked")).toEqual([]);
    await waitFor(() => expect(disk("src/b.ts")).toBe("Bbee\n"));
  });

  it("rebuilds after a Yjs error at most once per doc every 10 s; failing sooner ends the session", async () => {
    let t = 1_000_000;
    const { c, sid } = await started({ now: () => t });
    const throwOnce = () => {
      const e = editor(c);
      const ed = e.bind(sid, "src/a.ts");
      e.pump();
      yjsFault.apply = true;
      ed.getText("t").insert(0, "x");
    };
    throwOnce();
    expect(c.status().owned[0]?.problems).toEqual([{ file: "src/a.ts", reason: "error" }]);
    t += 11_000;
    throwOnce();
    expect(c.status().owned).toHaveLength(1);
    t += 5_000;
    throwOnce();
    await waitFor(() => expect(c.status().owned).toEqual([]));
    expect(notes.some((n) => n.includes("kept failing"))).toBe(true);
  });

  it("does not encode the full state at every poll while a compaction waits", async () => {
    const t = 1_000_000;
    const { c, sid } = await started({ now: () => t, compaction: { minBytes: 0 } });
    const e = editor(c);
    churnIn(e.bind(sid, "src/a.ts"));
    await waitFor(() => expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1));
    const e2 = editor(c);
    const d2 = e2.bind(sid, "src/a.ts");
    e2.pump();
    churnIn(d2);
    await new Promise((r) => setTimeout(r, 80));
    const n = yjsFault.encodes;
    await new Promise((r) => setTimeout(r, 200));
    expect(yjsFault.encodes).toBe(n);
    expect(e.got.filter((f) => f.t === "reset")).toHaveLength(1);
  });
});

describe("coedit: fix round 4", () => {
  /** An update that depends on an earlier one from the same client, which is never sent. */
  function gapped(base: Uint8Array): string {
    const other = new Y.Doc();
    Y.applyUpdate(other, base);
    other.getText("t").insert(0, "a");
    return edit(other, (t) => t.insert(1, "b"));
  }

  it("answers an editor update with missing history as not taken, without a problem", async () => {
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    e.send({ t: "up", sid, doc: "src/a.ts", d: gapped(Y.encodeStateAsUpdate(ed)) });
    expect(e.got.filter((f) => f.t === "ack")).toEqual([
      {
        t: "ack",
        sid,
        doc: "src/a.ts",
        rev: expect.any(Number),
        ok: false,
        g: 0,
        before: "",
        after: "b",
      },
    ]);
    expect(e.got.filter((f) => f.t === "error")).toEqual([]);
    expect(c.status().owned[0]?.problems).toEqual([]);
  });

  it("does not kick a participant for an update with missing history", async () => {
    const { c, bob, sid } = await joined();
    const base = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: gapped(Y.encodeStateAsUpdate(base)) });
    expect(bob.of("kicked")).toEqual([]);
    expect(c.status().owned[0]?.participants.map((p) => p.login)).toEqual(["bob"]);
  });

  it("participant: answers its editor's update with missing history as not taken", async () => {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const a = new Y.Doc();
    a.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    const e = editor(bob);
    e.bind(sid, "src/a.ts");
    e.pump();
    e.send({ t: "up", sid, doc: "src/a.ts", d: gapped(Y.encodeStateAsUpdate(a)) });
    expect(e.got.filter((f) => f.t === "ack")).toEqual([
      {
        t: "ack",
        sid,
        doc: "src/a.ts",
        rev: expect.any(Number),
        ok: false,
        g: 0,
        before: "",
        after: "b",
      },
    ]);
  });

  it("join refuses when the inviter's mailbox now belongs to another login", async () => {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    expect(bob.status().invitations).toHaveLength(1);
    contacts = [contact("mallory", AM, { [KEY]: "live-edit" })];
    expect(await bob.join({ sid })).toEqual({ ok: false, reason: "not-invited" });
    expect(fromAlice.of("join")).toEqual([]);
  });
});

describe("coedit: fix round 5 (R-B4-7, owner acks)", () => {
  it("owner: answers every numbered update; one made before the latest reset is stale", async () => {
    const { c, bob, sid } = await started({ compaction: { minBytes: 0 } });
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("joined")).toHaveLength(1));
    const doc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    const up = (d: string, q?: number, e?: number) =>
      bob.deliver({ t: "up", sid, doc: "src/a.ts", d, ...(q === undefined ? {} : { q, e }) });
    up(
      edit(doc, (x) => x.insert(0, "1")),
      1,
      0,
    );
    expect(bob.of("ack")).toEqual([{ t: "ack", sid, doc: "src/a.ts", q: 1, ok: true }]);
    // Unnumbered updates (an older participant) are still taken, unanswered.
    up(edit(doc, (x) => x.insert(0, "2")));
    expect(bob.of("ack")).toHaveLength(1);
    await waitFor(() => expect(disk("src/a.ts")).toBe("21hello\n"));
    // A compaction resets the doc for bob (count 1).
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.transact(() => {
      for (let i = 0; i < 40; i++) {
        ed.getText("t").insert(0, "x");
        ed.getText("t").delete(0, 1);
      }
    });
    await waitFor(() => expect(bob.of("reset")).toHaveLength(1));
    const now = new Y.Doc();
    for (const f of bob.sent.slice(bob.sent.findIndex((x) => x.t === "reset") + 1)) {
      if (f.t === "up" && f.doc === "src/a.ts") Y.applyUpdate(now, fromB64(f.d as string));
    }
    // Made on the new doc, but stamped as made before the reset: dropped, answered, no kick.
    const late = new Y.Doc();
    Y.applyUpdate(late, Y.encodeStateAsUpdate(now));
    up(
      edit(late, (x) => x.insert(0, "L")),
      2,
      0,
    );
    expect(bob.of("ack").at(-1)).toEqual({ t: "ack", sid, doc: "src/a.ts", q: 2, ok: false });
    expect(bob.of("kicked")).toEqual([]);
    up(
      edit(now, (x) => x.insert(0, "N")),
      3,
      1,
    );
    expect(bob.of("ack").at(-1)).toEqual({ t: "ack", sid, doc: "src/a.ts", q: 3, ok: true });
    await waitFor(() => expect(disk("src/a.ts")).toBe("N21hello\n"));
  });

  async function bobJoined() {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: ["src/a.ts"] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: ["src/a.ts"], color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const a = new Y.Doc();
    a.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    const e = editor(bob);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    const acks = () => e.got.filter((f) => f.t === "ack").map((f) => f.ok);
    return { sid, bob, fromAlice, e, ed, acks };
  }

  it("participant: answers its editor in order, with the owner's verdict", async () => {
    const { sid, fromAlice, ed, acks } = await bobJoined();
    ed.getText("t").insert(0, "a");
    ed.getText("t").insert(0, "b");
    expect(fromAlice.of("up").map((f) => [f.q, f.e])).toEqual([
      [1, 0],
      [2, 0],
    ]);
    expect(acks()).toEqual([]);
    // The second is answered first: it waits behind the first.
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 2, ok: true });
    expect(acks()).toEqual([]);
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 1, ok: false });
    expect(acks()).toEqual([false, true]);
    // Unknown or repeated answers are ignored.
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 1, ok: true });
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 99, ok: true });
    expect(acks()).toEqual([false, true]);
  });

  it("participant: an owner's reset answers the waiting updates 'not taken' before the reset", async () => {
    const { sid, bob, fromAlice, e, ed } = await bobJoined();
    ed.getText("t").insert(0, "a");
    fromAlice.deliver({ t: "reset", sid, doc: "src/a.ts", h: "0".repeat(64) });
    const order = e.got.filter((f) => f.t === "ack" || f.t === "reset").map((f) => [f.t, f.ok]);
    expect(order).toEqual([
      ["ack", false],
      ["reset", undefined],
    ]);
    // Its late answer from the owner changes nothing; the next update carries the new count.
    fromAlice.deliver({ t: "ack", sid, doc: "src/a.ts", q: 1, ok: true });
    expect(e.got.filter((f) => f.t === "ack")).toHaveLength(1);
    const a = new Y.Doc();
    a.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: "src/a.ts", d: toB64(Y.encodeStateAsUpdate(a)) });
    const e2 = editor(bob);
    const d2 = e2.bind(sid, "src/a.ts");
    e2.pump();
    d2.getText("t").insert(0, "z");
    expect(fromAlice.of("up").at(-1)).toMatchObject({ q: 2, e: 1 });
  });

  it("participant: a lost link answers the waiting updates 'not taken' before the end", async () => {
    const { fromAlice, e, ed } = await bobJoined();
    ed.getText("t").insert(0, "a");
    fromAlice.link.close();
    const order = e.got.filter((f) => f.t === "ack" || f.t === "end").map((f) => [f.t, f.ok]);
    expect(order).toEqual([
      ["ack", false],
      ["end", undefined],
    ]);
  });
});

describe("coedit: fix round 5 (two daemons, latency, real editor)", () => {
  type Ctl = { message(t: string): void; connected(): void; dispose?(): void };
  type Fake = {
    api: { workspace: { onDidChangeTextDocument(l: (e: { document: unknown }) => void): unknown } };
    docs: { uri: { scheme: string; fsPath: string }; getText(): string }[];
    disk: Map<string, Uint8Array>;
    open(path: string, text: string): { getText(): string };
    close(doc: unknown): void;
    type(doc: unknown, start: number, end: number, text: string): void;
  };
  const ext = "../../../coedit-extension/src/";
  const load = async () => {
    const ctl = (await import(/* @vite-ignore */ `${ext}controller.ts`)) as {
      createController(api: unknown, deps: object): Ctl;
    };
    const fake = (await import(/* @vite-ignore */ `${ext}fake-vscode.ts`)) as {
      fakeVscode(): Fake;
    };
    return { createController: ctl.createController, fakeVscode: fake.fakeVscode };
  };
  const TOKEN = 0x4e00;
  const tokenOf = (n: number) =>
    String.fromCharCode(TOKEN + 3 * n, TOKEN + 3 * n + 1, TOKEN + 3 * n + 2);
  /** Offsets of `text` not inside a token. */
  const boundaries = (text: string) => {
    const out: number[] = [];
    for (let i = 0; i <= text.length; i++) {
      const c = i === 0 ? -1 : text.charCodeAt(i - 1) - TOKEN;
      if (c < 0 || c % 3 === 2) out.push(i);
    }
    return out;
  };
  const HEADER = /^----- Your text of .+, not shared \(.+\) -----\n/m;
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  /** `reopen`: every third round Bob closes the file and opens it again, typing 20 ms later
   *  (every other time at once, before the file's first state), while his earlier keys may
   *  still wait on Alice (fix round 6). */
  /** `jitter`: the daemon's frames reach the editor 0-8 ms later (random, in order), standing
   *  in for the out-of-process extension host (fix round 7). */
  async function run(latencyMs: number, seed: number, reopen = false, jitter = false) {
    const { createController, fakeVscode } = await load();
    let rs = seed;
    const rnd = (n: number) => {
      rs = (rs * 1103515245 + 12345) % 2147483648;
      return Math.floor((rs / 2147483648) * n);
    };
    const aRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "coedit-a5-")));
    const bRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "coedit-b5-")));
    for (const r of [aRoot, bRoot]) {
      mkdirSync(join(r, "src"));
      writeFileSync(join(r, "src/a.ts"), "hello world\n");
    }
    let t = 1_000_000;
    const links = linkPair(latencyMs);
    const aliceContacts = [contact("bob", BM, { [KEY]: "live-edit" })];
    const bobContacts = [contact("alice", AM, { [KEY]: "live-edit" })];
    const store = (cs: Contact[]) => ({
      contacts: () => cs,
      contact: (login: string) => cs.find((x) => x.login === login.toLowerCase()),
    });
    const alice = createCoedit(
      deps({
        store: store(aliceContacts),
        projects: async () => [{ name: "repo", path: aRoot, key: KEY }],
        link: async () => links.toBob,
        now: () => t,
        compaction: { minBytes: 0 },
        timing: { debounceMs: 5, maxWaitMs: 20, pollMs: 2 },
      }),
    );
    const bob = createCoedit(
      deps({
        store: store(bobContacts),
        self: () => "bob",
        projects: async () => [{ name: "mine", path: bRoot, key: KEY }],
        link: async () => links.toAlice,
      }),
    );
    try {
      alice.attach(links.toBob);
      bob.attach(links.toAlice);
      const r = await alice.start({ project: "repo", files: ["src/a.ts"] });
      if (!r.ok) throw new Error("start failed");
      const sid = r.sid;
      expect(await alice.invite({ sid, login: "bob" })).toEqual({ ok: true });
      await waitFor(() => expect(bob.status().invitations).toHaveLength(1));
      expect(await bob.join({ sid })).toEqual({ ok: true });
      await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));

      // Bob's editor: the real extension controller on a fake VS Code.
      const vs = fakeVscode();
      let ctl: Ctl | undefined;
      let js = seed ^ 0x5a5a;
      // Jitter keeps the order (a socket): one queue, drained by one timer at a time.
      const line: { at: number; text: string }[] = [];
      let pumping = false;
      const pump = () => {
        const head = line[0];
        if (head === undefined) {
          pumping = false;
          return;
        }
        pumping = true;
        setTimeout(
          () => {
            while (line.length > 0 && (line[0] as { at: number }).at <= Date.now())
              ctl?.message((line.shift() as { text: string }).text);
            pump();
          },
          Math.max(0, head.at - Date.now()),
        );
      };
      const toEditor = (text: string) => {
        if (!jitter) {
          queueMicrotask(() => ctl?.message(text));
          return;
        }
        js = (js * 1103515245 + 12345) % 2147483648;
        const last = line.at(-1)?.at ?? 0;
        line.push({ at: Math.max(last, Date.now() + Math.floor((js / 2147483648) * 9)), text });
        if (!pumping) pump();
      };
      const h = bob.editor({ send: toEditor, close: () => undefined });
      ctl = createController(vs.api, {
        send: (text: string) => h.message(text),
        cursorDelayMs: 0,
        storageDir: "/storage",
        // Batched as in production, on a short interval so the check sees every batch written.
        unsyncedEveryMs: 50,
      });
      ctl.connected();
      // Bound once the shared text replaced what the buffer held.
      let buf = vs.open(join(bRoot, "src/a.ts"), "local\n");
      await waitFor(() => expect(buf.getText()).toBe("hello world\n"));
      // The shared text is never empty here, so the buffer must never blank mid-session.
      let blanked = 0;
      vs.api.workspace.onDidChangeTextDocument((e) => {
        if (e.document === buf && buf.getText() === "") blanked++;
      });

      // The owner's editor: churns (no visible change) to make the doc worth compacting.
      const got: Frame[] = [];
      const ah = alice.editor({
        send: (text) => got.push(JSON.parse(text) as Frame),
        close: () => undefined,
      });
      const churn = () => {
        const d = new Y.Doc();
        const n = got.length;
        ah.message(
          JSON.stringify({ t: "sv", sid, doc: "src/a.ts", d: toB64(Y.encodeStateVector(d)) }),
        );
        for (const f of got.slice(n)) {
          if (f.t === "up" && f.part === undefined) Y.applyUpdate(d, fromB64(f.d as string), "r");
        }
        d.on("update", (u: Uint8Array, origin: unknown) => {
          if (origin === "r") return;
          for (const ch of chunkUpdate(u))
            ah.message(JSON.stringify({ t: "up", sid, doc: "src/a.ts", ...ch }));
        });
        const x = d.getText("t");
        d.transact(() => {
          for (let i = 0; i < 60 + x.length; i++) {
            const at = rnd(x.length + 1);
            x.insert(at, "x");
            x.delete(at, 1);
          }
        });
        d.destroy();
      };
      const resets = () => got.filter((f) => f.t === "reset").length;

      const typed: string[] = [];
      let reopened = 0;
      for (let round = 0; round < 100; round++) {
        const start = Date.now();
        const typeSome = (n: number) => {
          for (let k = 0; k < n; k++) {
            const tok = tokenOf(typed.length);
            typed.push(tok);
            const at = boundaries(buf.getText());
            const i = at[rnd(at.length)] as number;
            vs.type(buf, i, i, tok);
          }
        };
        // ~5 keys a second: a token, sometimes two, typed into Bob's buffer.
        typeSome(1 + rnd(2));
        if (reopen && round % 3 === 2) {
          // Closed and opened again while those keys are still on the link.
          vs.close(buf);
          buf = vs.open(join(bRoot, "src/a.ts"), "hello world\n");
          reopened++;
          await sleep(round % 2 === 0 ? 20 : 0);
          typeSome(1);
        }
        // The compaction lands while the key, or its answer, is still on the link.
        await sleep(rnd(2 * latencyMs + 10));
        const before = resets();
        t += 31_000;
        churn();
        await waitFor(() => expect(resets()).toBe(before + 1), { timeout: 3_000, interval: 2 });
        const left = 200 - (Date.now() - start);
        if (left > 0) await sleep(left);
      }
      // Settle: everything delivered, Bob's buffer equal to the shared text.
      const shared = () => {
        const d = new Y.Doc();
        const n = got.length;
        ah.message(
          JSON.stringify({ t: "sv", sid, doc: "src/a.ts", d: toB64(Y.encodeStateVector(d)) }),
        );
        for (const f of got.slice(n))
          if (f.t === "up" && f.part === undefined) Y.applyUpdate(d, fromB64(f.d as string));
        return d.getText("t").toString();
      };
      await waitFor(() => expect(buf.getText()).toBe(shared()), {
        timeout: 5_000,
        interval: 20,
      });
      await sleep(150);
      const text = shared();
      const kept: string[] = [];
      for (const d of vs.docs) if (d.uri.scheme === "untitled") kept.push(d.getText());
      for (const [p, bytes] of vs.disk)
        if (p.startsWith("/storage/unsynced-")) kept.push(new TextDecoder().decode(bytes));
      const count = (s: string, tok: string) => s.split(tok).length - 1;
      const lost = typed.filter((tok) => !text.includes(tok) && !kept.some((k) => k.includes(tok)));
      expect(lost, `lost at ${latencyMs} ms`).toEqual([]);
      for (const tok of typed) expect(count(text, tok), `${tok} twice`).toBeLessThanOrEqual(1);
      for (const k of kept)
        for (const part of k.split(HEADER).slice(1))
          for (const tok of typed) expect(count(part, tok)).toBeLessThanOrEqual(1);
      expect(resets()).toBeGreaterThanOrEqual(100);
      expect(alice.status().owned[0]?.participants.map((p) => p.login)).toEqual(["bob"]);
      if (reopen) expect(reopened).toBeGreaterThanOrEqual(33);
      expect(blanked, "the buffer blanked").toBe(0);
      const shared95 = typed.filter((tok) => text.includes(tok)).length;
      // Without closing the file nearly every key is shared, not merely kept aside.
      if (!reopen) expect(shared95 / typed.length).toBeGreaterThanOrEqual(0.95);
      return { typed: typed.length, kept: kept.length };
    } finally {
      await alice.close();
      await bob.close();
      rmSync(aRoot, { recursive: true, force: true });
      rmSync(bRoot, { recursive: true, force: true });
    }
  }

  it.concurrent.each<[number, number, boolean]>([
    [30, 7, false],
    [80, 11, false],
    [150, 13, false],
    [30, 7, true],
    [80, 11, true],
    [150, 13, true],
  ])(
    "100 compactions while the participant types, %i ms link latency (seed %i, jitter %s): no keystroke lost",
    async (latencyMs, seed, jitter) => {
      await run(latencyMs, seed, false, jitter);
    },
    120_000,
  );

  // The reviewer's close/reopen probe: keys still waiting on Alice when Bob closes the file are
  // answered to the binding that sent them (by generation), and what Alice drops of them comes
  // back as text (`lost`) to the new binding or an unsynced changes editor.
  it.concurrent.each<[number, number, boolean]>([
    [30, 5005, false],
    [80, 6006, false],
    [150, 7007, false],
    [80, 8008, false],
    [150, 9009, false],
    [30, 5005, true],
    [150, 7007, true],
    ...[6006, 8008, 9009].flatMap((seed) =>
      [80, 150].map((ms): [number, number, boolean] => [ms, seed, true]),
    ),
  ])(
    "close/reopen while keys are in flight, %i ms latency (seed %i, jitter %s): none lost, none twice",
    async (latencyMs, seed, jitter) => {
      await run(latencyMs, seed, true, jitter);
    },
    120_000,
  );
});

describe("coedit: fix round 6 (binding generations, lost text)", () => {
  const DOC = "src/a.ts";
  async function bobJoined(over: Partial<CoeditDeps> = {}) {
    const sid = "s".repeat(22);
    const bob = make({
      self: () => "bob",
      projects: async () => [{ name: "m", path: root, key: KEY }],
      ...over,
    });
    contacts = [contact("alice", AM, { [KEY]: "chat" })];
    const fromAlice = rawLink({ login: "alice", mbox: AM }, BM);
    bob.attach(fromAlice.link);
    fromAlice.deliver({ t: "invite", sid, project: KEY, files: [DOC] });
    const joining = bob.join({ sid });
    await waitFor(() => expect(fromAlice.of("join")).toHaveLength(1));
    fromAlice.deliver({ t: "joined", sid, files: [DOC], color: 1, peers: [] });
    expect(await joining).toEqual({ ok: true });
    const a = new Y.Doc();
    a.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: DOC, d: toB64(Y.encodeStateAsUpdate(a)) });
    return { sid, bob, fromAlice, a };
  }
  /** An editor speaking raw frames with binding generations. */
  function raw(c: Coedit, sid: string) {
    const e = editor(c);
    const clone = (base: Y.Doc) => {
      const d = new Y.Doc();
      Y.applyUpdate(d, Y.encodeStateAsUpdate(base));
      return d;
    };
    return {
      ...e,
      clone,
      sv: (g: number) => e.send({ t: "sv", sid, doc: DOC, g, d: toB64(new Uint8Array([0])) }),
      up: (g: number, d: string) => e.send({ t: "up", sid, doc: DOC, g, d }),
      unbind: (g: number) => e.send({ t: "unbind", sid, doc: DOC, g }),
      of: (t: string) => e.got.filter((f) => f.t === t),
    };
  }

  it("answers carry the binding's generation; other generations are dropped", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    expect(e.of("up")).toHaveLength(1);
    const d = e.clone(a);
    e.up(
      1,
      edit(d, (t) => t.insert(0, "x")),
    );
    expect(fromAlice.of("up")).toHaveLength(1);
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 1, ok: true });
    expect(e.of("ack")).toEqual([
      { t: "ack", sid, doc: DOC, rev: expect.any(Number), ok: true, g: 1 },
    ]);
    // Not this binding's generation: neither taken nor answered.
    e.up(
      2,
      edit(d, (t) => t.insert(0, "y")),
    );
    expect(fromAlice.of("up")).toHaveLength(1);
    // A generation is never reused: a second `sv` with it is ignored.
    e.sv(1);
    expect(e.of("up")).toHaveLength(1);
    e.unbind(1);
    e.up(
      1,
      edit(d, (t) => t.insert(0, "z")),
    );
    expect(fromAlice.of("up")).toHaveLength(1);
    expect(e.of("ack")).toHaveLength(1);
  });

  it("an update the owner drops after its binding ended comes back as text, before the reset", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    e.up(
      1,
      edit(e.clone(a), (t) => t.insert(0, "x")),
    );
    e.unbind(1);
    e.sv(2);
    fromAlice.deliver({ t: "reset", sid, doc: DOC, h: "0".repeat(64) });
    const order = e.got.filter((f) => ["ack", "lost", "reset"].includes(f.t));
    expect(order).toEqual([
      { t: "lost", sid, doc: DOC, g: 1, before: "hello\n", after: "xhello\n" },
      { t: "reset", sid, doc: DOC, h: "0".repeat(64) },
    ]);
    expect(bob.status().joined[0]?.problems).toEqual([]);
  });

  describe("an editor several rebuilds behind", () => {
    /** The owner rebuilds the doc `n` times, and none of it has reached the editor yet. */
    async function behind(n: number) {
      const w = await bobJoined();
      const e = raw(w.bob, w.sid);
      e.sv(1);
      const old = e.clone(w.a);
      for (let i = 0; i < n; i++) {
        const next = new Y.Doc();
        next.getText("t").insert(0, `hello ${i}\n`);
        w.fromAlice.deliver({ t: "reset", sid: w.sid, doc: DOC, h: "0".repeat(64) });
        w.fromAlice.deliver({
          t: "up",
          sid: w.sid,
          doc: DOC,
          d: toB64(Y.encodeStateAsUpdate(next)),
        });
      }
      return { ...w, e, old };
    }
    const texts = (e: { of(t: string): Record<string, unknown>[] }) =>
      e.of("ack").map(({ ok, before, after }) => ({ ok, before, after }));

    it("gets the text of its late keys back, each on top of the one before", async () => {
      const { e, old, fromAlice } = await behind(3);
      e.up(
        1,
        edit(old, (t) => t.insert(0, "x")),
      );
      e.up(
        1,
        edit(old, (t) => t.insert(1, "y")),
      );
      expect(texts(e)).toEqual([
        { ok: false, before: "hello\n", after: "xhello\n" },
        { ok: false, before: "xhello\n", after: "xyhello\n" },
      ]);
      expect(fromAlice.of("up")).toHaveLength(0);
    });

    it("gets what it typed back even when the doc it typed into is no longer kept", async () => {
      const { e, old } = await behind(12);
      e.up(
        1,
        edit(old, (t) => t.insert(2, "typed")),
      );
      expect(texts(e)).toEqual([{ ok: false, before: "", after: "typed" }]);
    });
  });

  it("one the owner takes after its binding ended is not sent back", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    e.up(
      1,
      edit(e.clone(a), (t) => t.insert(0, "x")),
    );
    e.unbind(1);
    e.sv(2);
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 1, ok: true });
    fromAlice.deliver({ t: "reset", sid, doc: DOC, h: "0".repeat(64) });
    expect(e.of("lost")).toEqual([]);
    expect(e.of("ack")).toEqual([]);
  });

  it("with its editor gone, lost text goes to another editor of the doc", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e1 = raw(bob, sid);
    const e2 = raw(bob, sid);
    e1.sv(1);
    e2.sv(4);
    const d = e1.clone(a);
    e1.up(
      1,
      edit(d, (t) => t.insert(6, "!")),
    );
    e1.up(
      1,
      edit(d, (t) => t.insert(0, ">")),
    );
    e1.closed();
    fromAlice.deliver({ t: "reset", sid, doc: DOC });
    expect(e2.of("lost")).toEqual([
      { t: "lost", sid, doc: DOC, g: 0, before: "hello\n", after: "hello\n!" },
      { t: "lost", sid, doc: DOC, g: 0, before: "hello\n!", after: ">hello\n!" },
    ]);
  });

  it("with no editor at all, it is held as a problem and given to the next binding first", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e1 = raw(bob, sid);
    e1.sv(1);
    e1.up(
      1,
      edit(e1.clone(a), (t) => t.insert(0, "x")),
    );
    e1.closed();
    fromAlice.deliver({ t: "reset", sid, doc: DOC });
    expect(bob.status().joined[0]?.problems).toEqual([{ file: DOC, reason: "unsynced" }]);
    const b = new Y.Doc();
    b.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: DOC, d: toB64(Y.encodeStateAsUpdate(b)) });
    const e2 = raw(bob, sid);
    e2.sv(1);
    expect(e2.got.map((f) => f.t).filter((t) => t !== "sessions")).toEqual(["lost", "state", "up"]);
    expect(e2.of("lost")[0]).toMatchObject({ g: 0, before: "hello\n", after: "xhello\n" });
    expect(bob.status().joined[0]?.problems).toEqual([]);
  });

  it("held text still undelivered when the session ends is reported", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e1 = raw(bob, sid);
    e1.sv(1);
    e1.up(
      1,
      edit(e1.clone(a), (t) => t.insert(0, "x")),
    );
    e1.closed();
    fromAlice.deliver({ t: "end", sid });
    expect(notes).toContain("Some edits in @alice's live session were not taken");
  });

  it("queue cap: past it the editor is told to wait and nothing is taken or dropped", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined({ inFlightCap: 2 });
    const e = raw(bob, sid);
    e.sv(1);
    const d = e.clone(a);
    e.up(
      1,
      edit(d, (t) => t.insert(0, "1")),
    );
    e.up(
      1,
      edit(d, (t) => t.insert(0, "2")),
    );
    e.up(
      1,
      edit(d, (t) => t.insert(0, "3")),
    );
    expect(fromAlice.of("up")).toHaveLength(2);
    expect(e.of("busy")).toEqual([{ t: "busy", sid, doc: DOC, g: 1 }]);
    expect(bob.status().joined[0]?.problems).toEqual([{ file: DOC, reason: "waiting" }]);
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 1, ok: true });
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 2, ok: true });
    expect(e.of("ack").map((f) => f.ok)).toEqual([true, true]);
    expect(bob.status().joined[0]?.problems).toEqual([]);
  });

  it("queue cap: once busy, a binding's later updates are refused too, until it binds again", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined({ inFlightCap: 2 });
    const e = raw(bob, sid);
    e.sv(1);
    const d = e.clone(a);
    const ups = [..."1234"].map((c) => edit(d, (t) => t.insert(0, c)));
    for (const u of ups.slice(0, 3)) e.up(1, u);
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 1, ok: true });
    // Room again, but "4" must not land after the refused "3": it is refused as well.
    e.up(1, ups[3] as string);
    expect(fromAlice.of("up")).toHaveLength(2);
    expect(e.of("busy")).toHaveLength(2);
    // The editor binds again (after every earlier answer) and sends them again: taken.
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 2, ok: true });
    e.sv(2);
    for (const u of ups.slice(2)) e.up(2, u);
    expect(fromAlice.of("up")).toHaveLength(4);
    expect(e.of("busy")).toHaveLength(2);
  });

  it("I1: after the owner's reset an editor binding again waits for the owner's state", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    fromAlice.deliver({ t: "reset", sid, doc: DOC, h: "0".repeat(64) });
    expect(e.of("reset")).toHaveLength(1);
    const n = e.got.length;
    e.sv(2);
    // Nothing yet: the doc is empty until the owner's state is in (the buffer would blank).
    expect(e.got.length).toBe(n);
    // An edit made meanwhile is not taken, and its answer carries its text.
    e.up(
      2,
      edit(e.clone(a), (t) => t.insert(0, "x")),
    );
    expect(fromAlice.of("up")).toHaveLength(0);
    expect(e.of("ack")).toEqual([
      {
        t: "ack",
        sid,
        doc: DOC,
        rev: expect.any(Number),
        ok: false,
        g: 2,
        before: "hello\n",
        after: "xhello\n",
      },
    ]);
    const b = new Y.Doc();
    b.getText("t").insert(0, "hello\n");
    fromAlice.deliver({ t: "up", sid, doc: DOC, d: toB64(Y.encodeStateAsUpdate(b)) });
    expect(e.got.slice(n + 1).map((f) => f.t)).toEqual(["state", "up"]);
    expect(e.of("state").at(-1)).toEqual({ t: "state", sid, doc: DOC, g: 2 });
    const got = new Y.Doc();
    Y.applyUpdate(got, fromB64(e.got.at(-1)?.d as string));
    expect(got.getText("t").toString()).toBe("hello\n");
  });

  it("I1: a resync asks the owner again, backing off, and opens only on its reset and state", async () => {
    const { sid, bob, fromAlice, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    e.up(
      1,
      edit(e.clone(a), (t) => t.insert(0, "x")),
    );
    // The owner drops it with no reset: bob's copy differs and starts over from the owner's.
    fromAlice.deliver({ t: "ack", sid, doc: DOC, q: 1, ok: false });
    expect(fromAlice.of("sv")).toHaveLength(1);
    e.sv(2);
    const n = e.got.length;
    // A live edit of the owner (not its state) does not let the editor bind.
    const live = new Y.Doc();
    Y.applyUpdate(live, Y.encodeStateAsUpdate(a));
    fromAlice.deliver({ t: "up", sid, doc: DOC, d: edit(live, (t) => t.insert(6, "!")) });
    expect(e.got.length).toBe(n);
    // The owner may ignore a repeated ask: it goes again after 250 ms, then 500 ms.
    await waitFor(() => expect(fromAlice.of("sv")).toHaveLength(3), { timeout: 2_000 });
    fromAlice.deliver({ t: "reset", sid, doc: DOC, h: "0".repeat(64) });
    fromAlice.deliver({ t: "up", sid, doc: DOC, d: toB64(Y.encodeStateAsUpdate(live)) });
    expect(e.got.slice(n).map((f) => f.t)).toEqual(["state", "up"]);
    const got = new Y.Doc();
    Y.applyUpdate(got, fromB64(e.got.at(-1)?.d as string));
    expect(got.getText("t").toString()).toBe("hello\n!");
    await new Promise((r) => setTimeout(r, 1_200));
    expect(fromAlice.of("sv")).toHaveLength(3);
  });

  it("I1: without the owner's state in 10 s the session is left with a note", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const { sid, bob, fromAlice } = await bobJoined();
      fromAlice.deliver({ t: "reset", sid, doc: DOC });
      vi.advanceTimersByTime(10_001);
      expect(fromAlice.of("leave")).toHaveLength(1);
      expect(bob.status().joined).toEqual([]);
      expect(notes.some((n) => /stopped sending a shared file/.test(n))).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("PROBE-4c/5: a silent owner past the cap: 30 keys stay in the buffer, at most one snapshot", async () => {
    const { bob } = await bobJoined({ inFlightCap: 4 });
    const ext = "../../../coedit-extension/src/";
    const { createController } = (await import(/* @vite-ignore */ `${ext}controller.ts`)) as {
      createController(api: unknown, deps: object): { message(t: string): void; connected(): void };
    };
    const { fakeVscode } = (await import(/* @vite-ignore */ `${ext}fake-vscode.ts`)) as {
      fakeVscode(): {
        api: unknown;
        docs: { uri: { scheme: string } }[];
        disk: Map<string, Uint8Array>;
        status: string[];
        messages: unknown[];
        open(path: string, text: string): { getText(): string };
        type(doc: unknown, start: number, end: number, text: string): void;
      };
    };
    const vs = fakeVscode();
    let ctl: { message(t: string): void; connected(): void } | undefined;
    const h = bob.editor({
      send: (text) => queueMicrotask(() => ctl?.message(text)),
      close: () => undefined,
    });
    ctl = createController(vs.api, {
      send: (text: string) => h.message(text),
      cursorDelayMs: 0,
      storageDir: "/storage",
    });
    ctl.connected();
    const buf = vs.open(join(root, DOC), "hello\n");
    await waitFor(() => expect(bob.status().joined[0]?.ready).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    for (let i = 0; i < 30; i++) {
      vs.type(buf, 0, 0, String.fromCharCode(0x61 + (i % 26)));
      await new Promise((r) => setTimeout(r, 2));
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(buf.getText()).toBe(`${"dcbazyxwvutsrqponmlkjihgfedcba"}hello\n`);
    const snapshots =
      vs.docs.filter((d) => d.uri.scheme === "untitled").length +
      [...vs.disk.keys()].filter((p) => p.startsWith("/storage/unsynced-")).length;
    expect(snapshots).toBeLessThanOrEqual(1);
    expect(vs.status).toEqual([expect.stringMatching(/^Waiting for /)]);
    expect(vs.messages).toEqual([]);
    expect(bob.status().joined[0]?.problems).toEqual([{ file: DOC, reason: "waiting" }]);
  });

  it("a local update that breaks the doc is answered 'not taken' before the resync", async () => {
    const { sid, bob, a } = await bobJoined();
    const e = raw(bob, sid);
    e.sv(1);
    const u = edit(e.clone(a), (t) => t.insert(0, "x"));
    yjsFault.apply = true;
    e.up(1, u);
    const order = e.got.filter((f) => f.t === "ack" || f.t === "reset").map((f) => [f.t, f.ok]);
    expect(order).toEqual([
      ["ack", false],
      ["reset", undefined],
    ]);
    expect(e.isClosed()).toBe(true);
  });

  it("owner: garbage stamped with an old reset count is refused (kicked), not answered stale", async () => {
    const { c, bob, sid } = await started();
    expect(await c.invite({ sid, login: "bob" })).toEqual({ ok: true });
    bob.deliver({ t: "join", sid });
    await waitFor(() => expect(bob.of("joined")).toHaveLength(1));
    const junk = toB64(new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]));
    bob.deliver({ t: "up", sid, doc: DOC, d: junk, q: 1, e: 7 });
    expect(bob.of("kicked")).toHaveLength(1);
    expect(bob.of("ack")).toEqual([]);
  });
});

describe("coedit: a participant's first edit (live run, symlinked checkout)", () => {
  // Bob's code-server is rooted at his project's configured path, which goes through a symlink,
  // and has README.md open under it; his daemon names the session by the real path. Joining
  // auto-opened the file again by its real path: a second document the extension could not bind,
  // shown to Bob. His first line went nowhere, with no notice, and stayed only in his buffer.
  it("reaches the owner's doc and disk, and nothing is set aside", async () => {
    const ext = "../../../coedit-extension/src/";
    const { createController } = (await import(/* @vite-ignore */ `${ext}controller.ts`)) as {
      createController(api: unknown, deps: object): { message(t: string): void; connected(): void };
    };
    const { fakeVscode } = (await import(/* @vite-ignore */ `${ext}fake-vscode.ts`)) as {
      fakeVscode(o: object): {
        api: unknown;
        docs: { uri: { scheme: string; fsPath: string }; getText(): string }[];
        editors: { document: { getText(): string } }[];
        open(path: string, text: string): { getText(): string };
        type(doc: unknown, start: number, end: number, text: string): void;
      };
    };
    const TEXT = "# Repo\n\nSome text.\n";
    const aRoot = realpathSync.native(mkdtempSync(join(tmpdir(), "coedit-a1-")));
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "coedit-b1-")));
    const bReal = join(base, "real", "repo");
    mkdirSync(bReal, { recursive: true });
    symlinkSync(join(base, "real"), join(base, "link"));
    const bLink = join(base, "link", "repo");
    writeFileSync(join(aRoot, "README.md"), TEXT);
    writeFileSync(join(bReal, "README.md"), TEXT);
    const links = linkPair(5);
    const store = (cs: Contact[]) => ({
      contacts: () => cs,
      contact: (login: string) => cs.find((x) => x.login === login.toLowerCase()),
    });
    const alice = make({
      store: store([contact("bob", BM, { [KEY]: "live-edit" })]),
      projects: async () => [{ name: "repo", path: aRoot, key: KEY }],
      link: async () => links.toBob,
    });
    const bob = make({
      store: store([contact("alice", AM, { [KEY]: "live-edit" })]),
      self: () => "bob",
      // The configured path goes through the link, as code-server's workspace folder does.
      projects: async () => [{ name: "mine", path: bLink, key: KEY }],
      link: async () => links.toAlice,
    });
    try {
      alice.attach(links.toBob);
      bob.attach(links.toAlice);
      // Bob's editor was just launched, with README.md open under the linked path.
      const vs = fakeVscode({ files: { [join(bReal, "README.md")]: TEXT }, folders: [bLink] });
      const restored = vs.open(join(bLink, "README.md"), TEXT);
      let ctl: { message(t: string): void; connected(): void } | undefined;
      const h = bob.editor({
        send: (t) => queueMicrotask(() => ctl?.message(t)),
        close: () => undefined,
      });
      ctl = createController(vs.api, {
        send: (t: string) => h.message(t),
        cursorDelayMs: 0,
        storageDir: "/storage",
        unsyncedEveryMs: 0,
      });
      ctl.connected();
      const r = await alice.start({ project: "repo", files: ["README.md"] });
      if (!r.ok) throw new Error("start failed");
      expect(await alice.invite({ sid: r.sid, login: "bob" })).toEqual({ ok: true });
      await waitFor(() => expect(bob.status().invitations).toHaveLength(1));
      expect(await bob.join({ sid: r.sid })).toEqual({ ok: true });
      await waitFor(() => expect(vs.editors).toHaveLength(1));
      // Bob types a line at the end of what he sees, keystroke by keystroke.
      const shown = vs.editors[0]?.document as { getText(): string };
      await waitFor(() => expect(shown.getText()).toBe(TEXT));
      const line = "Bob typed this live from his own laptop.\n";
      for (const ch of line) {
        const at = shown.getText().length;
        vs.type(shown, at, at, ch);
      }
      await waitFor(() => expect(disk2(aRoot)).toBe(TEXT + line));
      // What he sees is the bound copy; nothing opened the file a second time.
      expect(shown).toBe(restored);
      expect(vs.docs.filter((d) => d.uri.scheme === "file")).toHaveLength(1);
      expect(vs.docs.filter((d) => d.uri.scheme === "untitled")).toEqual([]);
    } finally {
      rmSync(aRoot, { recursive: true, force: true });
      rmSync(base, { recursive: true, force: true });
    }
  });
});

const disk2 = (dir: string) => readFileSync(join(dir, "README.md"), "utf8");
