import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Contact, Role } from "@jarvis/core";
import type { Channel, PeerLink } from "@jarvis/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { chunkUpdate, fromB64, toB64 } from "./coedit-doc.js";
import { type Coedit, type CoeditDeps, createCoedit, type EditorPeer } from "./collab-coedit.js";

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
  await vi.waitFor(() => expect(s.bob.of("joined")).toHaveLength(1));
  return s;
}

describe("coedit host: invite and join", () => {
  it("refuses to invite a contact without live-edit", async () => {
    const { c, sid } = await started();
    expect(await c.invite({ sid, login: "carol" })).toEqual({ ok: false, reason: "no-role" });
    expect(await c.invite({ sid, login: "mallory" })).toEqual({ ok: false, reason: "no-contact" });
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
    await vi.waitFor(() => expect(carol.of("denied")[0]).toMatchObject({ reason: "not-invited" }));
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
    await vi.waitFor(() => expect(disk("src/a.ts")).toBe("hello world\n"));
  });

  it("keeps the file mode on write-back", async () => {
    chmodSync(join(root, "src/a.ts"), 0o640);
    const { c, sid } = await started();
    const e = editor(c);
    const ed = e.bind(sid, "src/a.ts");
    e.pump();
    ed.getText("t").insert(0, "// ");
    await vi.waitFor(() => expect(disk("src/a.ts")).toBe("// hello\n"));
    expect(statSync(join(root, "src/a.ts")).mode & 0o777).toBe(0o640);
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
    await vi.waitFor(() => expect(disk("src/a.ts")).toBe("BhelloA\n"));
    expect(disk("src/b.ts")).toBe("bee\n");
  });

  it("drops frames for files that were not shared", async () => {
    const { c, bob, sid } = await joined();
    const other = new Y.Doc();
    const d = edit(other, (t) => t.insert(0, "pwned"));
    bob.deliver({ t: "up", sid, doc: "../../etc/passwd", d });
    bob.deliver({ t: "up", sid, doc: "src/c.ts", d });
    bob.deliver({ t: "sv", sid, doc: ".git/config", d: toB64(Y.encodeStateVector(other)) });
    await new Promise((r) => setTimeout(r, 60));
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
    await new Promise((r) => setTimeout(r, 60));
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
    await new Promise((r) => setTimeout(r, 60));
    expect(disk("src/a.ts")).toBe("hello\n");
    expect(c.status().owned[0]?.participants).toEqual([]);
  });

  it("re-checks the role on every frame even without a role-change hook", async () => {
    const { c, bob, sid } = await joined();
    const bobDoc = participantDocs(bob.sent).get("src/a.ts") as Y.Doc;
    contacts = [contact("bob", BM, { [KEY]: "viewer" })];
    bob.deliver({ t: "up", sid, doc: "src/a.ts", d: edit(bobDoc, (t) => t.insert(0, "x")) });
    await new Promise((r) => setTimeout(r, 60));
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
    await vi.waitFor(() => expect(bob.of("denied")[0]).toMatchObject({ reason: "not-invited" }));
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
    await vi.waitFor(() => {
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
    await vi.waitFor(() => {
      e.pump();
      expect(ed.getText("t").toString()).toBe("line1\nline2\nline3\n");
    });
    await new Promise((r) => setTimeout(r, 450));
    ed.getText("t").insert(0, "// ");
    writeFileSync(join(root, "src/a.ts"), "line1\nline2\nLINE3\n");
    await vi.waitFor(() => {
      e.pump();
      expect(ed.getText("t").toString()).toBe("// line1\nline2\nLINE3\n");
    });
    expect(c.status().owned[0]?.conflicts).toEqual(["src/a.ts"]);
    await vi.waitFor(() => expect(disk("src/a.ts")).toBe("// line1\nline2\nLINE3\n"), {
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
