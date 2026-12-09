import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { autoOpenRefused, createController, rebaseText } from "./controller.js";
import { type FakeDoc, fakeVscode } from "./fake-vscode.js";
import { chunkUpdate, fromB64, parseFromDaemon, toB64 } from "./frames.js";

const SID = "S".repeat(22);
const tick = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

type Frame = Record<string, unknown> & { t: string };

const sha256 = (t: string) => createHash("sha256").update(t, "utf8").digest("hex");
const clientsOf = (u: Uint8Array) => new Set(Y.decodeUpdate(u).structs.map((x) => x.id.client));

/** The daemon end: one shared Y.Doc per file, answering `sv`, taking `up` and acknowledging it
 *  (or answering stale for an update made against a doc it has since rebuilt), relaying it to
 *  the other editors, like collab-coedit. Each editor's `hold()` delays everything sent to it, in
 *  order (latency). */
function daemon() {
  const server = new Map<string, Y.Doc>();
  const retired = new Map<string, Set<number>>();
  const revs = new Map<string, number>();
  /** `epochs` marks a participant's daemon (a person seated with the owner): it gets every
   *  update and, at a rebuild, the reset with the new full state right behind it. */
  type Conn = { subs: Set<string>; deliver(f: object): void; epochs?: Map<string, number> };
  const conns: Conn[] = [];
  const relay = (rel: string, u: Uint8Array, except?: Conn) => {
    for (const c of conns) {
      if (c === except || !c.subs.has(rel)) continue;
      for (const ch of chunkUpdate(u)) c.deliver({ t: "up", sid: SID, doc: rel, ...ch });
    }
  };
  function connect(opts: Parameters<typeof fakeVscode>[0] = {}) {
    const vs = fakeVscode(opts);
    const sent: Frame[] = [];
    let held: object[] | undefined;
    const conn: Conn = {
      /** Files this editor asked for with `sv` since the last rebuild (the daemon's `subs`). */
      subs: new Set<string>(),
      deliver(f) {
        if (held !== undefined) held.push(f);
        else queueMicrotask(() => ctl.message(JSON.stringify(f)));
      },
    };
    conns.push(conn);
    const ctl = createController(vs.api, {
      send: (text) => {
        const f = JSON.parse(text) as Frame;
        sent.push(f);
        const rel = String(f.doc);
        const doc = server.get(rel);
        if (f.t === "sv" && doc) {
          conn.subs.add(rel);
          conn.deliver({ t: "state", sid: SID, doc: rel, g: f.g });
          const diff = Y.encodeStateAsUpdate(doc, fromB64(String(f.d)));
          for (const c of chunkUpdate(diff)) conn.deliver({ t: "up", sid: SID, doc: f.doc, ...c });
        }
        if (f.t === "up" && doc) {
          const u = fromB64(String(f.d));
          let stale = [...clientsOf(u)].some((id) => retired.get(rel)?.has(id));
          if (!stale) {
            // Like the daemon: what integrates is kept and relayed; an update missing history
            // (made against a doc since rebuilt) leaves the rest pending, dropped, answered stale.
            const before = Y.encodeStateVector(doc);
            Y.applyUpdate(doc, u, "editor");
            if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) {
              doc.store.pendingStructs = null;
              doc.store.pendingDs = null;
              stale = true;
            }
            const took = Y.encodeStateAsUpdate(doc, before);
            if (!stale || !Buffer.from(Y.encodeStateVector(doc)).equals(Buffer.from(before))) {
              revs.set(rel, (revs.get(rel) ?? 0) + 1);
              relay(rel, took, conn);
            }
          }
          conn.deliver({
            t: "ack",
            sid: SID,
            doc: rel,
            rev: revs.get(rel) ?? 0,
            ok: !stale,
            g: f.g,
          });
        }
      },
      cursorDelayMs: 0,
      unsyncedEveryMs: 0,
      storageDir: "/storage",
    });
    ctl.connected();
    return {
      vs,
      ctl,
      sent,
      deliver: (f: object) => conn.deliver(f),
      hold(): () => void {
        held ??= [];
        return () => {
          const queued = held ?? [];
          held = undefined;
          for (const f of queued) conn.deliver(f);
        };
      },
      sessions(
        role: "owner" | "participant",
        root: string,
        files: string[],
        peers = [] as object[],
      ) {
        conn.deliver({
          t: "sessions",
          sessions: [
            {
              sid: SID,
              root,
              files,
              role,
              me: { login: "me", color: role === "owner" ? 0 : 1 },
              peers,
            },
          ],
        });
      },
    };
  }
  /** Takes an update at the owner (as collab-coedit's applyFrom): stale when it carries a
   *  retired client id or needs history the doc lacks; what integrates is relayed. */
  function ownerTake(rel: string, u: Uint8Array, from: Conn): boolean {
    const doc = server.get(rel);
    if (!doc) return false;
    let stale = [...clientsOf(u)].some((id) => retired.get(rel)?.has(id));
    if (stale) return false;
    const before = Y.encodeStateVector(doc);
    Y.applyUpdate(doc, u, "editor");
    if (doc.store.pendingStructs !== null || doc.store.pendingDs !== null) {
      doc.store.pendingStructs = null;
      doc.store.pendingDs = null;
      stale = true;
    }
    const took = Y.encodeStateAsUpdate(doc, before);
    if (!stale || !Buffer.from(Y.encodeStateVector(doc)).equals(Buffer.from(before))) {
      revs.set(rel, (revs.get(rel) ?? 0) + 1);
      relay(rel, took, from);
    }
    return !stale;
  }

  /** A participant's editor on the participant's own daemon, linked to the owner (two hops,
   *  R-B4-7): the participant daemon keeps a mirror per file, forwards its editor's updates
   *  numbered and stamped with the resets it has seen, and answers its editor only once the
   *  owner answered (an owner reset or a lost link answers "not taken"). Both link directions
   *  are FIFO queues the test delivers at will (latency). */
  function connectHop(opts: Parameters<typeof fakeVscode>[0] = {}) {
    const vs = fakeVscode(opts);
    const sent: Frame[] = [];
    let held: object[] | undefined;
    const toEditor = (f: object) => {
      if (held !== undefined) held.push(f);
      else queueMicrotask(() => ctl.message(JSON.stringify(f)));
    };
    type Pending = { rel: string; ok: boolean; waits: Set<number>; g: number };
    const uplink: { rel: string; u: Uint8Array; q: number; e: number }[] = [];
    const downlink: object[] = [];
    const mirrors = new Map<string, Y.Doc>();
    const mRetired = new Map<string, Set<number>>();
    const epochs = new Map<string, number>();
    const waits = new Map<number, Pending>();
    const queues = new Map<string, Pending[]>();
    const editorSubs = new Set<string>();
    const mrevs = new Map<string, number>();
    let seq = 0;
    const person: Conn = {
      subs: new Set(server.keys()),
      deliver: (f) => downlink.push(f),
      epochs: new Map(),
    };
    conns.push(person);
    const mirror = (rel: string): Y.Doc => {
      let m = mirrors.get(rel);
      if (m) return m;
      const fresh = new Y.Doc();
      fresh.on("update", (u: Uint8Array, origin: unknown) => {
        mrevs.set(rel, (mrevs.get(rel) ?? 0) + 1);
        if (origin === "editor") {
          uplink.push({ rel, u, q: ++seq, e: epochs.get(rel) ?? 0 });
          return;
        }
        if (editorSubs.has(rel))
          for (const ch of chunkUpdate(u)) toEditor({ t: "up", sid: SID, doc: rel, ...ch });
      });
      mirrors.set(rel, fresh);
      m = fresh;
      return m;
    };
    const flush = (rel: string) => {
      const q = queues.get(rel) ?? [];
      while (q.length > 0 && (q[0] as Pending).waits.size === 0) {
        const a = q.shift() as Pending;
        toEditor({ t: "ack", sid: SID, doc: rel, rev: mrevs.get(rel) ?? 0, ok: a.ok, g: a.g });
      }
    };
    const settle = (rel: string) => {
      for (const [q, a] of waits) {
        if (a.rel !== rel) continue;
        a.ok = false;
        a.waits.clear();
        waits.delete(q);
      }
      flush(rel);
    };
    for (const [rel, doc] of server)
      for (const ch of chunkUpdate(Y.encodeStateAsUpdate(doc)))
        person.deliver({ t: "up", sid: SID, doc: rel, ...ch });
    const ctl = createController(vs.api, {
      send: (text) => {
        const f = JSON.parse(text) as Frame;
        sent.push(f);
        const rel = String(f.doc);
        if (!server.has(rel)) return;
        const m = mirror(rel);
        if (f.t === "sv") {
          editorSubs.add(rel);
          toEditor({ t: "state", sid: SID, doc: rel, g: f.g });
          const diff = Y.encodeStateAsUpdate(m, fromB64(String(f.d)));
          for (const c of chunkUpdate(diff)) toEditor({ t: "up", sid: SID, doc: rel, ...c });
        }
        if (f.t === "up") {
          const u = fromB64(String(f.d));
          const a: Pending = { rel, ok: true, waits: new Set(), g: f.g as number };
          const q = queues.get(rel) ?? [];
          queues.set(rel, q);
          q.push(a);
          if ([...clientsOf(u)].some((id) => mRetired.get(rel)?.has(id))) a.ok = false;
          else {
            const before = seq;
            Y.applyUpdate(m, u, "editor");
            if (m.store.pendingStructs !== null || m.store.pendingDs !== null) {
              m.store.pendingStructs = null;
              m.store.pendingDs = null;
              a.ok = false;
            }
            for (let n = before + 1; n <= seq; n++) {
              a.waits.add(n);
              waits.set(n, a);
            }
          }
          flush(rel);
        }
      },
      cursorDelayMs: 0,
      unsyncedEveryMs: 0,
      storageDir: "/storage",
    });
    ctl.connected();
    /** Delivers up to `n` frames each way (all when undefined). */
    function link(n?: number): void {
      for (let i = 0; i < (n ?? uplink.length); i++) {
        const x = uplink.shift();
        if (!x) break;
        const ok = x.e === (person.epochs?.get(x.rel) ?? 0) && ownerTake(x.rel, x.u, person);
        downlink.push({ t: "ack", sid: SID, doc: x.rel, q: x.q, ok });
      }
      for (let i = 0; i < (n ?? downlink.length); i++) {
        const f = downlink.shift() as Frame | undefined;
        if (!f) break;
        const rel = String(f.doc);
        if (f.t === "up") Y.applyUpdate(mirror(rel), fromB64(String(f.d)), "owner");
        else if (f.t === "ack") {
          const a = waits.get(f.q as number);
          if (!a) continue;
          waits.delete(f.q as number);
          a.waits.delete(f.q as number);
          a.ok &&= f.ok as boolean;
          flush(rel);
        } else if (f.t === "reset") {
          epochs.set(rel, (epochs.get(rel) ?? 0) + 1);
          settle(rel);
          const old = mirror(rel);
          const ids = mRetired.get(rel) ?? new Set<number>();
          for (const id of clientsOf(Y.encodeStateAsUpdate(old))) ids.add(id);
          mRetired.set(rel, ids);
          mirrors.delete(rel);
          old.destroy();
          if (editorSubs.delete(rel)) toEditor({ t: "reset", sid: SID, doc: rel, h: f.h });
        }
      }
    }
    return {
      vs,
      ctl,
      sent,
      link,
      busy: () => uplink.length + downlink.length > 0,
      hold(): () => void {
        held ??= [];
        return () => {
          const queued = held ?? [];
          held = undefined;
          for (const f of queued) toEditor(f);
        };
      },
      sessions(root: string, files: string[]) {
        toEditor({
          t: "sessions",
          sessions: [
            {
              sid: SID,
              root,
              files,
              role: "participant",
              me: { login: "me", color: 1 },
              peers: [],
            },
          ],
        });
      },
    };
  }
  return {
    server,
    connect,
    connectHop,
    /** The daemon rebuilds `rel` from its text (or `text`), retiring the old client ids; the
     *  editors that asked for it are told (`reset`). */
    rebuild(rel: string, opts: { text?: string; hash?: string | null } = {}): void {
      const old = server.get(rel);
      if (!old) throw new Error(rel);
      const ids = retired.get(rel) ?? new Set<number>();
      for (const id of clientsOf(Y.encodeStateAsUpdate(old))) ids.add(id);
      retired.set(rel, ids);
      const text = opts.text ?? old.getText("t").toString();
      const fresh = new Y.Doc();
      fresh.getText("t").insert(0, text);
      server.set(rel, fresh);
      const h = opts.hash === undefined ? sha256(text) : opts.hash;
      for (const c of conns) {
        if (c.epochs !== undefined) {
          c.epochs.set(rel, (c.epochs.get(rel) ?? 0) + 1);
          c.deliver({ t: "reset", sid: SID, doc: rel, h });
          for (const ch of chunkUpdate(Y.encodeStateAsUpdate(fresh)))
            c.deliver({ t: "up", sid: SID, doc: rel, ...ch });
          continue;
        }
        if (!c.subs.delete(rel)) continue;
        c.deliver(
          h === null ? { t: "reset", sid: SID, doc: rel } : { t: "reset", sid: SID, doc: rel, h },
        );
      }
    },
    share(rel: string, text: string): Y.Doc {
      const d = new Y.Doc();
      d.getText("t").insert(0, text);
      server.set(rel, d);
      return d;
    },
    /** Another person edits the shared doc; the daemon relays the update. */
    remote(rel: string, edit: (t: Y.Text) => void): void {
      const doc = server.get(rel);
      if (!doc) throw new Error(rel);
      const other = new Y.Doc();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      const before = Y.encodeStateVector(doc);
      edit(other.getText("t"));
      const diff = Y.encodeStateAsUpdate(other, before);
      Y.applyUpdate(doc, diff);
      relay(rel, diff);
    },
    text: (rel: string) => server.get(rel)?.getText("t").toString(),
  };
}

/** One editor on its own daemon. */
function harness(opts: Parameters<typeof fakeVscode>[0] = {}) {
  const d = daemon();
  const e = d.connect(opts);
  return { ...d, ...e };
}

describe("controller (owner)", () => {
  it("binds an open file, asks for state, and sends the user's typing", async () => {
    const h = harness();
    h.share("a.ts", "hello\n");
    const doc = h.vs.open("/p/a.ts", "hello\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    expect(h.sent.find((f) => f.t === "sv")).toMatchObject({ sid: SID, doc: "a.ts" });
    h.vs.type(doc, 5, 5, " world");
    await tick();
    expect(h.text("a.ts")).toBe("hello world\n");
    expect(doc.getText()).toBe("hello world\n");
  });

  it("applies a multi-cursor edit exactly", async () => {
    const h = harness();
    h.share("a.ts", "aaa\nbbb\nccc\n");
    const doc = h.vs.open("/p/a.ts", "aaa\nbbb\nccc\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.vs.multi(doc, [
      { start: 0, end: 0, text: "1" },
      { start: 8, end: 9, text: "C" },
    ]);
    await tick();
    expect(h.text("a.ts")).toBe("1aaa\nbbb\nCcc\n");
  });

  it("puts two distant remote edits into the editor as two ranges", async () => {
    const h = harness();
    const body = `${"x".repeat(50)}\n${"y".repeat(50)}\n`;
    h.share("a.ts", body);
    const doc = h.vs.open("/p/a.ts", body);
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.remote("a.ts", (t) => {
      t.doc?.transact(() => {
        t.insert(80, "B");
        t.insert(2, "A");
      });
    });
    await tick();
    expect(doc.getText()).toBe(h.text("a.ts"));
    expect(h.vs.applied.at(-1)).toHaveLength(2);
  });

  it("converges when the user types while a remote edit is being applied", async () => {
    const h = harness();
    h.share("a.ts", "0123456789\n");
    const doc = h.vs.open("/p/a.ts", "0123456789\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    const release = h.vs.hold();
    h.remote("a.ts", (t) => t.insert(8, "R"));
    await tick();
    h.vs.type(doc, 1, 1, "U");
    release();
    await tick(12);
    expect(doc.getText()).toBe("0U1234567R89\n");
    expect(h.text("a.ts")).toBe("0U1234567R89\n");
  });

  it("shares an unsaved buffer that differs from the file instead of overwriting it", async () => {
    const h = harness();
    h.share("a.ts", "on disk\n");
    const doc = h.vs.open("/p/a.ts", "unsaved\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    expect(doc.getText()).toBe("unsaved\n");
    expect(h.text("a.ts")).toBe("unsaved\n");
  });

  it("applies a chunked remote update", async () => {
    const h = harness();
    h.share("a.ts", "");
    const doc = h.vs.open("/p/a.ts", "");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    const big = "z".repeat(300 * 1024);
    h.remote("a.ts", (t) => t.insert(0, big));
    await tick();
    expect(doc.getText()).toBe(big);
  });

  it("binds a shared file opened later, and rebinds after a close", async () => {
    const h = harness();
    h.share("a.ts", "x\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(0);
    const doc = h.vs.open("/p/a.ts", "x\n");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(1);
    h.vs.close(doc);
    h.vs.type(doc, 0, 0, "gone");
    await tick();
    expect(h.text("a.ts")).toBe("x\n");
    const again = h.vs.open("/p/a.ts", "x\n");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(2);
    h.vs.type(again, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yx\n");
  });

  it("ignores files outside the session and stops on end", async () => {
    const h = harness();
    h.share("a.ts", "x\n");
    const doc = h.vs.open("/p/a.ts", "x\n");
    h.vs.open("/p/b.ts", "b\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    expect(h.sent.filter((f) => f.t === "sv").map((f) => f.doc)).toEqual(["a.ts"]);
    h.deliver({ t: "end", sid: SID });
    await tick();
    const before = h.sent.length;
    h.vs.type(doc, 0, 0, "after");
    await tick();
    expect(h.sent.length).toBe(before);
    expect(h.text("a.ts")).toBe("x\n");
  });
});

describe("controller (participant)", () => {
  it("opens the shared files in its own checkout and takes the shared text", async () => {
    const h = harness({ files: { "/q/a.ts": "my old copy\n" }, folders: ["/q"] });
    h.share("a.ts", "shared text\n");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick(10);
    const doc = h.vs.docs.find((d) => d.uri.fsPath === "/q/a.ts");
    expect(doc?.getText()).toBe("shared text\n");
    expect(h.vs.editors.map((e) => e.document.uri.fsPath)).toEqual(["/q/a.ts"]);
    expect(h.text("a.ts")).toBe("shared text\n");
  });

  it("keeps aside what was typed before the first state, which replaces the buffer", async () => {
    const h = harness({ folders: ["/q"] });
    h.share("a.ts", "shared text\n");
    const doc = h.vs.open("/q/a.ts", "my old copy\n");
    // The session arrives; the answer to the file's `sv` is held.
    const first = h.hold();
    h.sessions("participant", "/q", ["a.ts"]);
    first();
    const gate = h.hold();
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(1);
    h.vs.type(doc, 0, 0, "typed ");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("shared text\n");
    expect(h.text("a.ts")).toBe("shared text\n");
    expect(untitled(h).flatMap((u) => snapshots(u.getText()))).toEqual(["typed my old copy\n"]);
  });

  it("keeps nothing aside when nothing was typed before the first state", async () => {
    const h = harness({ folders: ["/q"] });
    h.share("a.ts", "shared text\n");
    const doc = h.vs.open("/q/a.ts", "my old copy\n");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick(12);
    expect(doc.getText()).toBe("shared text\n");
    expect(untitled(h)).toHaveLength(0);
  });

  it("does not open files of a checkout outside its workspace folders", async () => {
    const h = harness({ files: { "/q/a.ts": "x" }, folders: ["/elsewhere"] });
    h.share("a.ts", "x");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick();
    expect(h.vs.docs).toHaveLength(0);
  });
});

describe("controller (symlinked root)", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  /** A real project dir and a symlink to it (like macOS's /tmp -> /private/tmp). */
  function symlinkedProject(): { real: string; link: string } {
    const base = realpathSync(mkdtempSync(join(tmpdir(), "coedit-link-")));
    made.push(base);
    const real = join(base, "real", "proj");
    mkdirSync(real, { recursive: true });
    writeFileSync(join(real, "a.ts"), "x\n");
    const link = join(base, "link");
    symlinkSync(join(base, "real"), link);
    return { real, link: join(link, "proj") };
  }

  it("binds the owner's file opened by its real path when the root goes through a symlink", async () => {
    const { real, link } = symlinkedProject();
    const h = harness();
    h.share("a.ts", "x\n");
    h.sessions("owner", link, ["a.ts"]);
    await tick();
    const doc = h.vs.open(join(real, "a.ts"), "x\n");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(1);
    h.vs.type(doc, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yx\n");
  });

  it("binds a participant's file already open by its real path, and through the link", async () => {
    const { real, link } = symlinkedProject();
    const h = harness({ folders: [real] });
    h.share("a.ts", "shared\n");
    const doc = h.vs.open(join(real, "a.ts"), "my copy\n");
    h.sessions("participant", link, ["a.ts"]);
    await tick(12);
    expect(doc.getText()).toBe("shared\n");
    h.vs.type(doc, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yshared\n");
    // The same file under its link path is not bound a second time.
    h.vs.open(join(link, "a.ts"), "shared\n");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(1);
  });

  // The live first-edit bug: code-server rooted at the project's configured (linked) path has the
  // file open under the link; the daemon names the session by its real path. Auto-open opened a
  // second copy under the real path, which bind() refused (that real path is bound already),
  // and showed it: everything typed into it was dropped, with no error and nothing kept aside.
  it("auto-open shows the copy already open through the link: the first edit is shared", async () => {
    const { real, link } = symlinkedProject();
    const h = harness({ files: { [join(real, "a.ts")]: "x\n" }, folders: [link] });
    h.share("a.ts", "shared\n");
    const restored = h.vs.open(join(link, "a.ts"), "x\n");
    h.sessions("participant", real, ["a.ts"]);
    await tick(12);
    expect(h.vs.docs.filter((d) => d.uri.scheme === "file")).toEqual([restored]);
    const shown = h.vs.editors[0]?.document as FakeDoc;
    expect(shown).toBe(restored);
    expect(shown.getText()).toBe("shared\n");
    h.vs.type(shown, shown.getText().length, shown.getText().length, "Bob typed this.\n");
    await tick();
    expect(h.text("a.ts")).toBe("shared\nBob typed this.\n");
  });

  it("an edit in a second, unbound copy of a live file is kept aside and the user told", async () => {
    const { real, link } = symlinkedProject();
    const h = harness({ files: { [join(real, "a.ts")]: "x\n" }, folders: [link] });
    h.share("a.ts", "shared\n");
    h.sessions("participant", real, ["a.ts"]);
    await tick(12);
    // The live copy is the real path; the user then opens the file again through the link.
    const copy = h.vs.open(join(link, "a.ts"), "x\n");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(1);
    h.vs.type(copy, 2, 2, "lost?\n");
    await tick(12);
    expect(h.text("a.ts")).toBe("shared\n");
    expect(untitled(h).flatMap((u) => snapshots(u.getText()))).toEqual(["x\nlost?\n"]);
    expect(h.vs.messages.some((m) => m.level === "warning" && m.text.includes("a.ts"))).toBe(true);
  });

  it("when the live copy closes, another copy still open becomes the live one", async () => {
    const { real, link } = symlinkedProject();
    const h = harness({ files: { [join(real, "a.ts")]: "x\n" }, folders: [link] });
    h.share("a.ts", "shared\n");
    h.sessions("participant", real, ["a.ts"]);
    await tick(12);
    const live = h.vs.docs.find((d) => d.uri.fsPath === join(real, "a.ts")) as FakeDoc;
    const copy = h.vs.open(join(link, "a.ts"), "x\n");
    await tick();
    h.vs.close(live);
    await tick(12);
    expect(h.sent.filter((f) => f.t === "sv")).toHaveLength(2);
    expect(copy.getText()).toBe("shared\n");
    h.vs.type(copy, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yshared\n");
    expect(untitled(h)).toHaveLength(0);
  });

  it("auto-opens a participant's files when the workspace folder is the real path", async () => {
    const { real, link } = symlinkedProject();
    const h = harness({ files: { [join(link, "a.ts")]: "old\n" }, folders: [real] });
    h.share("a.ts", "shared\n");
    h.sessions("participant", link, ["a.ts"]);
    await tick(12);
    expect(h.vs.docs.map((d) => d.getText())).toEqual(["shared\n"]);
  });
});

describe("controller (cursors)", () => {
  it("sends its selection as relative positions in the shared text", async () => {
    const h = harness();
    const shared = h.share("a.ts", "abcdef\n");
    const doc = h.vs.open("/p/a.ts", "abcdef\n");
    const ed = h.vs.show(doc);
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.vs.select(ed, 2, 4);
    await tick();
    const cur = h.sent.filter((f) => f.t === "cur").at(-1) as unknown as {
      sel: { a: string; h: string }[];
    };
    expect(cur).toMatchObject({ sid: SID, doc: "a.ts" });
    expect(cur).not.toHaveProperty("who");
    const sel = cur.sel[0];
    if (!sel) throw new Error("no selection");
    const at = (b64: string) =>
      Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromB64(b64)), shared)
        ?.index;
    expect([at(sel.a), at(sel.h)]).toEqual([2, 4]);
  });

  it("shows another person's cursor labelled with their login, and clears it", async () => {
    const h = harness();
    const shared = h.share("a.ts", "abcdef\n");
    const doc = h.vs.open("/p/a.ts", "abcdef\n");
    const ed = h.vs.show(doc);
    h.sessions("owner", "/p", ["a.ts"], [{ login: "bob", color: 2 }]);
    await tick();
    const rel = (i: number) =>
      toB64(
        Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(shared.getText("t"), i)),
      );
    h.deliver({
      t: "cur",
      sid: SID,
      doc: "a.ts",
      sel: [{ a: rel(1), h: rel(3) }],
      who: "bob",
      color: 2,
    });
    await tick();
    const all = [...ed.decorations.values()].flat();
    const label = all.find((d) => d.renderOptions?.after?.contentText === "@bob");
    expect(label?.range.start).toEqual({ line: 0, character: 3 });
    expect(all.some((d) => d.range.start.character === 1 && d.range.end.character === 3)).toBe(
      true,
    );
    h.deliver({ t: "cur", sid: SID, doc: "a.ts", sel: [], who: "bob", color: 2 });
    await tick();
    expect([...ed.decorations.values()].flat()).toEqual([]);
  });

  it("ignores an unstamped cursor from the daemon", async () => {
    const h = harness();
    const shared = h.share("a.ts", "abc");
    const doc = h.vs.open("/p/a.ts", "abc");
    const ed = h.vs.show(doc);
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    const r = toB64(
      Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(shared.getText("t"), 1)),
    );
    h.deliver({ t: "cur", sid: SID, doc: "a.ts", sel: [{ a: r, h: r }] });
    await tick();
    expect([...ed.decorations.values()].flat()).toEqual([]);
  });
});

describe("controller (connection)", () => {
  it("reports open files on connect and unbinds everything on disconnect", async () => {
    const h = harness();
    h.share("a.ts", "x\n");
    const doc = h.vs.open("/p/a.ts", "x\n");
    h.vs.open("/p/b.ts", "b\n");
    h.ctl.connected();
    await tick();
    expect(h.sent.filter((f) => f.t === "open").at(-1)).toEqual({
      t: "open",
      files: ["/p/a.ts", "/p/b.ts"],
    });
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.ctl.disconnected();
    const before = h.sent.length;
    h.vs.type(doc, 0, 0, "q");
    await tick();
    expect(h.sent.length).toBe(before);
  });
});

describe("parseFromDaemon", () => {
  const ok = {
    t: "sessions",
    sessions: [
      {
        sid: SID,
        root: "/p",
        files: ["a.ts"],
        role: "owner",
        me: { login: "me", color: 0 },
        peers: [],
      },
    ],
  };
  it("accepts a well-formed sessions frame", () => {
    expect(parseFromDaemon(JSON.stringify(ok))).toEqual(ok);
  });
  it.each([
    ["a bad sid", { sid: "x" }],
    ["a climbing file", { files: ["../etc/passwd"] }],
    ["an unknown role", { role: "admin" }],
    ["a bad colour", { me: { login: "me", color: 9 } }],
    ["a NUL in the root", { root: "/p\0" }],
  ])("refuses %s", (_, patch) => {
    const bad = { ...ok, sessions: [{ ...ok.sessions[0], ...patch }] };
    expect(parseFromDaemon(JSON.stringify(bad))).toBeUndefined();
  });
  it("refuses non-JSON and unknown frames", () => {
    expect(parseFromDaemon("{")).toBeUndefined();
    expect(parseFromDaemon(JSON.stringify({ t: "invite", sid: SID }))).toBeUndefined();
  });
});

const clientsIn = (sent: Frame[], doc?: string): Set<number> => {
  const out = new Set<number>();
  for (const f of sent) {
    if (f.t !== "up" || (doc !== undefined && f.doc !== doc)) continue;
    for (const s of Y.decodeUpdate(fromB64(String(f.d))).structs) out.add(s.id.client);
  }
  return out;
};

describe("controller (fix round)", () => {
  it("authors every binding of one connection under one client id, also after a rebind", async () => {
    const h = harness();
    h.share("a.ts", "a\n");
    h.share("b.ts", "b\n");
    const a = h.vs.open("/p/a.ts", "a\n");
    const b = h.vs.open("/p/b.ts", "b\n");
    h.sessions("owner", "/p", ["a.ts", "b.ts"]);
    await tick();
    h.vs.type(a, 0, 0, "1");
    h.vs.type(b, 0, 0, "2");
    await tick();
    h.vs.close(a);
    const again = h.vs.open("/p/a.ts", h.text("a.ts") ?? "");
    await tick();
    h.vs.type(again, 0, 0, "3");
    await tick();
    expect(h.text("a.ts")).toBe("31a\n");
    expect(h.text("b.ts")).toBe("2b\n");
    expect(clientsIn(h.sent).size).toBe(1);
  });

  it("binds again under a fresh client id when the daemon resets a doc", async () => {
    const h = harness();
    h.share("a.ts", "hello\n");
    const doc = h.vs.open("/p/a.ts", "hello\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.vs.type(doc, 0, 0, "x");
    await tick();
    const before = clientsIn(h.sent);
    // The daemon compacted: a new doc with the same text.
    const fresh = new Y.Doc();
    fresh.getText("t").insert(0, h.text("a.ts") ?? "");
    h.server.set("a.ts", fresh);
    const n = h.sent.length;
    h.deliver({ t: "reset", sid: SID, doc: "a.ts" });
    await tick();
    expect(h.sent.slice(n).find((f) => f.t === "sv")).toMatchObject({ doc: "a.ts" });
    h.vs.type(doc, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yxhello\n");
    const after = clientsIn(h.sent.slice(n));
    expect(after.size).toBe(1);
    expect([...after].some((id) => before.has(id))).toBe(false);
  });

  it("rebaseText merges only disjoint changes; touching or overlapping ones get no guess", () => {
    expect(rebaseText("abc", "abc", "abXc")).toBe("abXc");
    expect(rebaseText("abc", "Labc", "abc")).toBe("Labc");
    expect(rebaseText("abcdef", "Labcdef", "abcdefR")).toBe("LabcdefR");
    expect(rebaseText("abcdef", "abcdefL", "Rabcdef")).toBe("RabcdefL");
    expect(rebaseText("abcdef", "aLf", "abRef")).toBeUndefined();
    // Inserts at the same place, and changes that only touch, are not merged.
    expect(rebaseText("hello", "Uhello", "Thello")).toBeUndefined();
    expect(rebaseText("abcdef", "abXdef", "abcYef")).toBeUndefined();
    expect(rebaseText("abcdef", "aXcdef", "abcdYf")).toBe("aXcdYf");
  });

  it("shows the daemon's refusal and stops sharing that file", async () => {
    const h = harness();
    h.share("a.ts", "hello\n");
    const doc = h.vs.open("/p/a.ts", "hello\n");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    h.deliver({ t: "error", sid: SID, doc: "a.ts", reason: "claims" });
    await tick();
    expect(h.vs.messages[0]).toMatchObject({ level: "error" });
    expect(h.vs.messages[0]?.text).toContain("a.ts");
    const n = h.sent.filter((f) => f.t === "up").length;
    h.vs.type(doc, 0, 0, "x");
    await tick();
    expect(h.sent.filter((f) => f.t === "up").length).toBe(n);
  });

  it("does not open editor, CI or manifest files by itself as a participant", async () => {
    const files = ["a.ts", ".vscode/tasks.json", ".github/workflows/ci.yml", "package.json"];
    const h = harness({
      files: Object.fromEntries(files.map((f) => [`/q/${f}`, "x\n"])),
      folders: ["/q"],
    });
    for (const f of files) h.share(f, "x\n");
    h.sessions("participant", "/q", files);
    await tick(10);
    expect(h.vs.docs.map((d) => d.uri.fsPath)).toEqual(["/q/a.ts"]);
    expect(autoOpenRefused("sub/settings.json")).toBe(true);
    expect(autoOpenRefused("src/github.ts")).toBe(false);
  });

  it("puts a participant's own file back after a save they did not confirm", async () => {
    const h = harness({ files: { "/q/a.ts": "mine\n" }, folders: ["/q"] });
    h.vs.disk.set("/q/a.ts", new TextEncoder().encode("mine\n"));
    h.share("a.ts", "shared\n");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick(10);
    const doc = h.vs.docs[0];
    if (doc === undefined) throw new Error("not opened");
    expect(doc.getText()).toBe("shared\n");
    h.vs.answers.push(undefined);
    await h.vs.save(doc);
    await tick();
    expect(h.vs.messages.map((m) => m.level)).toEqual(["warning", "info"]);
    expect(new TextDecoder().decode(h.vs.disk.get("/q/a.ts"))).toBe("mine\n");
    const n = h.sent.filter((f) => f.t === "up").length;
    h.vs.type(doc, 0, 0, "z");
    await tick();
    expect(h.sent.filter((f) => f.t === "up").length).toBe(n);
  });

  it("keeps a confirmed save and asks only once per binding; owners are never asked", async () => {
    const h = harness({ files: { "/q/a.ts": "mine\n" }, folders: ["/q"] });
    h.vs.disk.set("/q/a.ts", new TextEncoder().encode("mine\n"));
    h.share("a.ts", "shared\n");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick(10);
    const doc = h.vs.docs[0];
    if (doc === undefined) throw new Error("not opened");
    h.vs.answers.push("Keep it on my disk");
    await h.vs.save(doc);
    await tick();
    await h.vs.save(doc, 2);
    await tick();
    expect(h.vs.messages.map((m) => m.level)).toEqual(["warning"]);
    expect(new TextDecoder().decode(h.vs.disk.get("/q/a.ts"))).toBe("shared\n");
    h.vs.type(doc, 0, 0, "z");
    await tick();
    expect(h.text("a.ts")).toBe("zshared\n");

    const o = harness();
    o.share("b.ts", "b\n");
    const ob = o.vs.open("/p/b.ts", "b\n");
    o.sessions("owner", "/p", ["b.ts"]);
    await tick();
    await o.vs.save(ob);
    expect(o.vs.messages).toEqual([]);
  });
});

describe("controller (auto save)", () => {
  it("warns a participant once per session when auto save is on, and turns it off on request", async () => {
    const h = harness({
      files: { "/q/a.ts": "mine\n", "/q/b.ts": "b\n" },
      folders: ["/q"],
      autoSave: "afterDelay",
    });
    h.share("a.ts", "shared\n");
    h.share("b.ts", "b\n");
    h.vs.answers.push("Turn off auto save");
    h.sessions("participant", "/q", ["a.ts", "b.ts"], [{ login: "alice", color: 0 }]);
    await tick(10);
    const warnings = h.vs.messages.filter((m) => m.level === "warning");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.text).toContain("@alice");
    expect(warnings[0]?.text).toContain("Auto save is on");
    expect(h.vs.configUpdates).toEqual([{ key: "files.autoSave", value: "off", global: true }]);
  });

  it("does not warn when auto save is off, nor an owner whose auto save is on", async () => {
    const p = harness({ files: { "/q/a.ts": "mine\n" }, folders: ["/q"] });
    p.share("a.ts", "shared\n");
    p.sessions("participant", "/q", ["a.ts"]);
    await tick(10);
    expect(p.vs.messages).toEqual([]);

    const o = harness({ autoSave: "afterDelay" });
    o.share("b.ts", "b\n");
    o.vs.open("/p/b.ts", "b\n");
    o.sessions("owner", "/p", ["b.ts"]);
    await tick();
    expect(o.vs.messages).toEqual([]);
    expect(o.vs.configUpdates).toEqual([]);
  });
});

describe("parseFromDaemon (fix round)", () => {
  it("accepts reset and strict error frames only", () => {
    const reset = { t: "reset", sid: SID, doc: "a.ts" };
    expect(parseFromDaemon(JSON.stringify(reset))).toEqual(reset);
    const err = { t: "error", sid: SID, doc: "a.ts", reason: "too-large" };
    expect(parseFromDaemon(JSON.stringify(err))).toEqual(err);
    for (const bad of [
      { ...err, reason: "<b>x</b>" },
      { ...err, doc: "../x" },
      { ...err, extra: 1 },
      { t: "error", sid: SID, doc: "a.ts" },
    ]) {
      expect(parseFromDaemon(JSON.stringify(bad))).toBeUndefined();
    }
  });
});

/** Starts an owner binding of a.ts on `text` and waits for it to sync. */
async function ownerOn(text: string) {
  const h = harness();
  h.share("a.ts", text);
  const doc = h.vs.open("/p/a.ts", text);
  h.sessions("owner", "/p", ["a.ts"]);
  await tick();
  return { h, doc };
}

const untitled = (h: { vs: ReturnType<typeof fakeVscode> }) =>
  h.vs.docs.filter((d) => d.uri.scheme === "untitled");

const HEADER = /^----- Your text of .+, not shared \(.+\) -----\n/m;
/** The user's texts kept aside in an "unsynced changes" editor or file, oldest first. */
function snapshots(all: string): string[] {
  const parts = all.split(HEADER).slice(1);
  // A separating newline is added only when a snapshot did not end with one.
  return parts.map((p, i) => (i < parts.length - 1 && p.endsWith("\n") ? p.slice(0, -1) : p));
}

describe("controller (reset re-apply, fix round 3)", () => {
  it("D1: an accepted edit and one typed in the reset window are each applied once", async () => {
    const { h, doc } = await ownerOn("hello");
    h.vs.type(doc, 0, 0, "T");
    await tick();
    expect(h.text("a.ts")).toBe("Thello");
    const release = h.hold();
    h.rebuild("a.ts");
    release();
    await tick(1);
    const gate = h.hold();
    await tick();
    // The reset is in; the new state is on its way while the user types.
    h.vs.type(doc, 1, 1, "U");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("TUhello");
    expect(h.text("a.ts")).toBe("TUhello");
    expect(untitled(h)).toHaveLength(0);
  });

  it("D2: a run of typing then a mid edit in the window is not duplicated", async () => {
    const { h, doc } = await ownerOn("hello world");
    for (const [i, c] of [..."TAIL"].entries()) h.vs.type(doc, 11 + i, 11 + i, c);
    await tick();
    expect(h.text("a.ts")).toBe("hello worldTAIL");
    const gate = h.hold();
    h.rebuild("a.ts");
    // Typed before the reset arrives: sent against the old doc and answered stale.
    h.vs.type(doc, 5, 5, "X");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("helloX worldTAIL");
    expect(h.text("a.ts")).toBe("helloX worldTAIL");
  });

  it("L1: a stale edit is kept when an old-doc update arrives just before the reset", async () => {
    const { h, doc } = await ownerOn("hello");
    const gate = h.hold();
    // At the daemon: someone appends R to the old doc, then the doc is rebuilt (with R).
    h.remote("a.ts", (t) => t.insert(5, "R"));
    h.rebuild("a.ts");
    // Meanwhile the user types; the daemon answers it stale.
    h.vs.type(doc, 0, 0, "S");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("ShelloR");
    expect(h.text("a.ts")).toBe("ShelloR");
  });

  it("R1: overlapping remote edits in the window keep the shared text and the user's aside", async () => {
    const { h, doc } = await ownerOn("hello world");
    const gate = h.hold();
    h.rebuild("a.ts");
    h.vs.type(doc, 2, 2, "x");
    // Someone edits the new doc where the user typed, before this editor has it.
    h.remote("a.ts", (t) => {
      t.delete(0, 5);
      t.insert(0, "HELLO");
    });
    gate();
    await tick(12);
    expect(doc.getText()).toBe("HELLO world");
    expect(h.text("a.ts")).toBe("HELLO world");
    const kept = untitled(h);
    expect(kept).toHaveLength(1);
    expect(snapshots(kept[0]?.getText() ?? "")).toEqual(["hexllo world"]);
    expect(kept[0]?.uri.fsPath).toBe("Your unsynced changes (a.ts)");
    expect(h.vs.messages.some((m) => m.level === "warning" && /unsynced/.test(m.text))).toBe(true);
  });

  it("merges remote edits in the window when they are apart from the user's", async () => {
    const { h, doc } = await ownerOn("hello world");
    const gate = h.hold();
    h.rebuild("a.ts");
    h.vs.type(doc, 0, 0, "x");
    h.remote("a.ts", (t) => t.insert(11, "!"));
    gate();
    await tick(12);
    expect(doc.getText()).toBe("xhello world!");
    expect(h.text("a.ts")).toBe("xhello world!");
    expect(untitled(h)).toHaveLength(0);
  });

  it("R1: without a matching hash nothing is merged, even far apart", async () => {
    const { h, doc } = await ownerOn("hello world");
    const gate = h.hold();
    h.rebuild("a.ts", { text: "hello world!", hash: sha256("something else") });
    h.vs.type(doc, 0, 0, "x");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("hello world!");
    expect(h.text("a.ts")).toBe("hello world!");
    expect(snapshots(untitled(h)[0]?.getText() ?? "")).toEqual(["xhello world"]);
  });

  it("keeps the buffer as one local edit when the hash is unknown but nothing changed", async () => {
    const { h, doc } = await ownerOn("hello");
    const gate = h.hold();
    h.rebuild("a.ts", { hash: null });
    h.vs.type(doc, 5, 5, "!");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("hello!");
    expect(h.text("a.ts")).toBe("hello!");
    expect(untitled(h)).toHaveLength(0);
  });
});

/** Starts the R1 situation: the user's edit overlaps a remote one made in the reset window, so
 *  the shared text wins and the user's text is kept aside. Returns before the frames land. */
async function r1(gateEdits = false) {
  const { h, doc } = await ownerOn("hello world");
  const gate = h.hold();
  h.rebuild("a.ts");
  h.vs.type(doc, 2, 2, "x");
  h.remote("a.ts", (t) => {
    t.delete(0, 5);
    t.insert(0, "HELLO");
  });
  const edits = gateEdits ? h.vs.hold() : undefined;
  gate();
  return { h, doc, edits };
}

const warnings = (h: { vs: ReturnType<typeof fakeVscode> }) =>
  h.vs.messages.filter((m) => m.level === "warning" && /unsynced|saved in/.test(m.text));

const files = (h: { vs: ReturnType<typeof fakeVscode> }) =>
  [...h.vs.disk].filter(([p]) => p.startsWith("/storage/unsynced-"));

describe("controller (unsynced changes, fix round 4)", () => {
  it("typing while the shared text is applied keeps every snapshot in one editor", async () => {
    const { h, doc, edits } = await r1(true);
    await tick(12);
    // The shared text's apply and the first snapshot's append both wait; the user types on.
    h.vs.type(doc, doc.getText().length, doc.getText().length, "<A>");
    edits?.();
    await tick(6);
    const again = h.vs.hold();
    await tick(6);
    h.vs.type(doc, doc.getText().length, doc.getText().length, "<B>");
    again();
    await tick(30);
    expect(doc.getText()).toBe(h.text("a.ts"));
    const kept = untitled(h);
    expect(kept).toHaveLength(1);
    expect(warnings(h)).toHaveLength(1);
    const snaps = snapshots(kept[0]?.getText() ?? "");
    expect(snaps.length).toBeGreaterThanOrEqual(2);
    expect(snaps[0]).toBe("hexllo world");
    for (const tok of ["<A>", "<B>"]) {
      expect(h.text("a.ts")?.includes(tok) || snaps.some((x) => x.includes(tok)), tok).toBe(true);
    }
  });

  it("retries an append the unsynced editor refused, against its current version", async () => {
    let refused = 0;
    const { h } = await r1();
    h.vs.refuseEdits((d) => d.uri.scheme === "untitled" && refused++ < 2);
    await tick(30);
    expect(refused).toBe(3);
    expect(snapshots(untitled(h)[0]?.getText() ?? "")).toEqual(["hexllo world"]);
    expect(files(h)).toEqual([]);
  });

  it("writes the text to a file in its storage when the editor keeps refusing, and says where", async () => {
    const { h } = await r1();
    h.vs.refuseEdits((d) => d.uri.scheme === "untitled");
    await tick(30);
    const saved = files(h);
    expect(saved).toHaveLength(1);
    const [path, bytes] = saved[0] as [string, Uint8Array];
    expect(path).toMatch(/^\/storage\/unsynced-a\.ts-\d+\.txt$/);
    expect(snapshots(new TextDecoder().decode(bytes))).toEqual(["hexllo world"]);
    // The warning names the file by its native path (backslashes on Windows),
    // while the fake workspace reports it in URI form: match on the file name.
    const fileName = path.slice(path.lastIndexOf("/") + 1);
    expect(h.vs.messages.some((m) => m.level === "warning" && m.text.includes(fileName))).toBe(
      true,
    );
  });

  it("appends later snapshots to the same editor, even one the user typed in", async () => {
    const { h, doc } = await r1();
    await tick(30);
    const [kept] = untitled(h);
    h.vs.type(kept as FakeDoc, 0, 0, "note\n");
    // A second overlapping round.
    const gate = h.hold();
    h.rebuild("a.ts");
    h.vs.type(doc, 1, 1, "y");
    h.remote("a.ts", (t) => t.insert(1, "Z"));
    gate();
    await tick(30);
    expect(untitled(h)).toHaveLength(1);
    expect(kept?.getText().startsWith("note\n")).toBe(true);
    expect(snapshots(kept?.getText() ?? "")).toEqual(["hexllo world", "HyELLO world"]);
  });
});

describe("controller (surrogate pairs, fix round 5)", () => {
  it("an emoji changed in the reset window is shared whole: buffer equals the shared text", async () => {
    const { h, doc } = await ownerOn("a😀b 👩‍💻 🇪🇬");
    const frames = h.hold();
    h.rebuild("a.ts");
    h.vs.type(doc, 1, 3, "😁");
    h.vs.type(doc, doc.getText().indexOf("💻"), doc.getText().indexOf("💻") + 2, "🔬");
    frames();
    await tick(20);
    expect(doc.getText()).toBe("a😁b 👩‍🔬 🇪🇬");
    expect(h.text("a.ts")).toBe("a😁b 👩‍🔬 🇪🇬");
    expect(h.text("a.ts")?.includes("\ufffd")).toBe(false);
  });
});

describe("controller (reset races, fix round 4)", () => {
  it("a reset waits for the edit in flight: once it lands, its text is not taken as the user's", async () => {
    const { h, doc } = await ownerOn("hello");
    const edits = h.vs.hold();
    h.remote("a.ts", (t) => t.insert(0, "R"));
    await tick(4);
    // Arrives while that edit is in flight, so the new doc's text differs from what it shows.
    h.remote("a.ts", (t) => t.insert(6, "S"));
    h.rebuild("a.ts");
    await tick(4);
    const frames = h.hold();
    edits();
    await tick(4);
    h.vs.type(doc, 0, 0, "!");
    frames();
    await tick(20);
    expect(doc.getText()).toBe("!RhelloS");
    expect(h.text("a.ts")).toBe("!RhelloS");
    expect(untitled(h)).toHaveLength(0);
  });

  it("re-applied text is shared as fine edits: a concurrent remote insert stays where it was made", async () => {
    const { h, doc } = await ownerOn("abcdef");
    const frames = h.hold();
    h.rebuild("a.ts");
    h.vs.type(doc, 1, 1, "X");
    h.vs.type(doc, 5, 5, "Y");
    frames();
    const state = h.hold();
    await tick(4);
    // The new state is on its way; someone inserts between c and d, so this editor re-applies
    // its edits around their insert without having seen it.
    h.remote("a.ts", (t) => t.insert(3, "Z"));
    state();
    await tick(20);
    expect(h.text("a.ts")).toBe("aXbcZdYef");
    expect(doc.getText()).toBe("aXbcZdYef");
  });
});

/** Fuzz tokens: three code points no other token or the base text uses, so a diff can match
 *  a token's text only with itself, and a split or a second copy shows. */
const TOKEN_BASE = 0x4e00;
const tokenOf = (n: number): string =>
  String.fromCharCode(TOKEN_BASE + 3 * n, TOKEN_BASE + 3 * n + 1, TOKEN_BASE + 3 * n + 2);
const tokenPart = (ch: string | undefined): number => {
  const c = ch === undefined ? -1 : ch.charCodeAt(0) - TOKEN_BASE;
  return c >= 0 && c < 3 * 100_000 ? c % 3 : -1;
};

/** Positions of `text` outside every token. */
function boundaries(text: string): number[] {
  const out: number[] = [];
  for (let i = 0; i <= text.length; i++) {
    const part = tokenPart(text[i - 1]);
    if (part !== 0 && part !== 1) out.push(i);
  }
  return out;
}

/** `hop`: the first editor is a participant's, two hops from the owner (R-B4-7). */
type FuzzCase = { editors: number; remote: boolean; doubleReset: boolean; hop?: boolean };

async function fuzzRound(cfg: FuzzCase, rnd: (n: number) => number): Promise<void> {
  const fast = async (n: number) => {
    for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
  };
  const d = daemon();
  d.share("a.ts", "0123456789");
  const hops: ReturnType<typeof d.connectHop>[] = [];
  const eds = Array.from({ length: cfg.editors }, (_, i) => {
    const e =
      cfg.hop && i === 0
        ? (() => {
            const p = d.connectHop();
            hops.push(p);
            return { ...p, sessions: () => p.sessions("/p", ["a.ts"]) };
          })()
        : d.connect();
    const doc = e.vs.open("/p/a.ts", "0123456789");
    e.sessions("owner", "/p", ["a.ts"]);
    if (cfg.hop && i === 0) for (const p of hops) p.link();
    return {
      ...e,
      doc,
      frames: undefined as (() => void) | undefined,
      edits: undefined as (() => void) | undefined,
    };
  });
  await fast(12);
  const local: string[] = [];
  const all: string[] = [];
  const deleted = new Set<string>();
  let token = 0;
  const pick = <T>(xs: T[]): T => xs[rnd(xs.length)] as T;
  for (let step = 0; step < 30; step++) {
    const e = pick(eds);
    const op = rnd(cfg.hop ? 15 : 13);
    if (op < 4) {
      const at = pick(boundaries(e.doc.getText()));
      const tok = tokenOf(token++);
      local.push(tok);
      all.push(tok);
      e.vs.type(e.doc, at, at, tok);
    } else if (op < 6 && cfg.remote) {
      const tok = tokenOf(token++);
      all.push(tok);
      d.remote("a.ts", (t) => t.insert(pick(boundaries(t.toString())), tok));
    } else if (op === 6) {
      const text = e.doc.getText();
      const toks = [...text]
        .filter((ch) => tokenPart(ch) === 0)
        .map((ch) => tokenOf((ch.charCodeAt(0) - TOKEN_BASE) / 3));
      if (toks.length > 0 && rnd(2) === 0) {
        const tok = pick(toks);
        const at = text.indexOf(tok);
        deleted.add(tok);
        e.vs.type(e.doc, at, at + tok.length, "");
      } else {
        const digits = boundaries(text).filter((i) => /[0-9]/.test(text[i] ?? ""));
        if (digits.length > 0) {
          const at = pick(digits);
          e.vs.type(e.doc, at, at + 1, "");
        }
      }
    } else if (op === 7) {
      d.rebuild("a.ts");
      if (cfg.doubleReset && rnd(2) === 0) {
        await fast(rnd(3));
        d.rebuild("a.ts");
      }
    } else if (op === 8) {
      if (e.frames === undefined) e.frames = e.hold();
      else {
        e.frames();
        e.frames = undefined;
      }
    } else if (op === 9) {
      if (e.edits === undefined) e.edits = e.vs.hold();
      else {
        e.edits();
        e.edits = undefined;
      }
    } else if (op === 10) {
      const kept = untitled(e)[0];
      if (kept !== undefined) e.vs.type(kept, 0, 0, "z\n");
    } else if (op === 11) {
      e.vs.refuseEdits(rnd(3) === 0 ? (x) => x.uri.scheme === "untitled" : undefined);
    } else if (op >= 13) {
      for (const p of hops) p.link(rnd(3));
    } else {
      await fast(rnd(6));
    }
  }
  for (const e of eds) {
    e.frames?.();
    e.edits?.();
    e.vs.refuseEdits(undefined);
  }
  await fast(120);
  for (let i = 0; i < 50 && hops.some((p) => p.busy()); i++) {
    for (const p of hops) p.link();
    await fast(40);
  }
  const shared = d.text("a.ts") ?? "";
  const kept: string[] = [];
  for (const e of eds) {
    expect(e.doc.getText()).toBe(shared);
    for (const u of untitled(e)) kept.push(...snapshots(u.getText()));
    for (const [, bytes] of files(e)) kept.push(...snapshots(new TextDecoder().decode(bytes)));
  }
  const count = (text: string, tok: string) => text.split(tok).length - 1;
  for (const tok of all) {
    expect(count(shared, tok), `${tok} twice in ${shared}`).toBeLessThanOrEqual(1);
    for (const k of kept)
      expect(count(k, tok), `${tok} twice in a snapshot`).toBeLessThanOrEqual(1);
  }
  for (const tok of local) {
    if (deleted.has(tok)) continue;
    const found = shared.includes(tok) || kept.some((k) => k.includes(tok));
    expect(found, `${tok} lost: shared ${shared}, kept ${JSON.stringify(kept)}`).toBe(true);
  }
}

describe("controller (binding generations, fix round 6)", () => {
  const send = (h: { ctl: { message(t: string): void } }, f: object) =>
    h.ctl.message(JSON.stringify({ sid: SID, doc: "a.ts", ...f }));

  it("numbers each binding of a file and ends it with its own number", async () => {
    const { h, doc } = await ownerOn("x\n");
    h.vs.type(doc, 0, 0, "a");
    h.vs.close(doc);
    const again = h.vs.open("/p/a.ts", "ax\n");
    await tick();
    h.vs.type(again, 0, 0, "b");
    await tick();
    expect(h.sent.filter((f) => f.t === "sv").map((f) => f.g)).toEqual([1, 2]);
    expect(h.sent.filter((f) => f.t === "up").map((f) => f.g)).toEqual([1, 2]);
    expect(h.sent.filter((f) => f.t === "unbind")).toEqual([
      { t: "unbind", sid: SID, doc: "a.ts", g: 1 },
    ]);
    expect(h.text("a.ts")).toBe("bax\n");
  });

  it("ignores an answer for an earlier binding: it is not taken as this binding's", async () => {
    const { h, doc } = await ownerOn("hello");
    h.vs.close(doc);
    const again = h.vs.open("/p/a.ts", "hello");
    await tick();
    h.vs.type(again, 0, 0, "y");
    await tick();
    expect(h.text("a.ts")).toBe("yhello");
    const gate = h.hold();
    // An old binding's late "taken" arrives first, then the rebuild; the new key is stale.
    h.deliver({ t: "ack", sid: SID, doc: "a.ts", rev: 9, ok: true, g: 1 });
    h.rebuild("a.ts");
    h.vs.type(again, 0, 0, "S");
    gate();
    await tick(12);
    expect(again.getText()).toBe("Syhello");
    expect(h.text("a.ts")).toBe("Syhello");
    expect(untitled(h)).toHaveLength(0);
  });

  it("without a binding, lost text goes to the unsynced changes editor", async () => {
    const { h, doc } = await ownerOn("hello");
    h.vs.close(doc);
    await tick();
    send(h, { t: "lost", g: 1, before: "hello", after: "hello there" });
    await tick();
    const kept = untitled(h);
    expect(kept).toHaveLength(1);
    expect(snapshots(kept[0]?.getText() ?? "")).toEqual(["hello there"]);
  });

  it("lost text the bound state holds is taken out at the reset and put back once", async () => {
    const { h, doc } = await ownerOn("hello");
    // The daemon's doc held another binding's Z; the owner dropped it and rebuilt without it.
    h.remote("a.ts", (t) => t.insert(4, "Z"));
    await tick();
    expect(doc.getText()).toBe("hellZo");
    const gate = h.hold();
    h.deliver({ t: "lost", sid: SID, doc: "a.ts", g: 0, before: "hello", after: "hellZo" });
    h.rebuild("a.ts", { text: "hello" });
    // The user types in the window too: with Z taken out, the rebuilt text is what it knew.
    h.vs.type(doc, 6, 6, "!");
    gate();
    await tick(12);
    expect(doc.getText()).toBe("hellZo!");
    expect(h.text("a.ts")).toBe("hellZo!");
    expect(untitled(h)).toHaveLength(0);
  });

  it("lost text arriving before the first state is put into it", async () => {
    const h = harness();
    h.share("a.ts", "hello");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    const gate = h.hold();
    const doc = h.vs.open("/p/a.ts", "hello");
    send(h, { t: "lost", g: 0, before: "hello", after: "Qhello" });
    gate();
    await tick(12);
    expect(doc.getText()).toBe("Qhello");
    expect(h.text("a.ts")).toBe("Qhello");
    expect(untitled(h)).toHaveLength(0);
  });

  it("lost text that no longer fits goes aside, never merged by guess", async () => {
    const h = harness();
    h.share("a.ts", "hello");
    h.sessions("owner", "/p", ["a.ts"]);
    await tick();
    const gate = h.hold();
    const doc = h.vs.open("/p/a.ts", "hello");
    send(h, { t: "lost", g: 0, before: "bye", after: "bye now" });
    gate();
    await tick(12);
    expect(doc.getText()).toBe("hello");
    expect(snapshots(untitled(h)[0]?.getText() ?? "")).toEqual(["bye now"]);
  });

  it("busy: sending pauses with one status, no snapshot; the text goes again once answered", async () => {
    const { h, doc } = await ownerOn("hello");
    const gate = h.hold();
    h.vs.type(doc, 5, 5, "!");
    h.vs.type(doc, 6, 6, "?");
    // The daemon took "!" (its answer waits on the owner) and refused "?".
    const ups = () => h.sent.filter((f) => f.t === "up");
    expect(ups().map((f) => f.g)).toEqual([1, 1]);
    send(h, { t: "busy", g: 1 });
    await tick();
    for (const c of "abcdefghij") h.vs.type(doc, doc.getText().length, doc.getText().length, c);
    await tick();
    // Paused: nothing more sent, one status, no warning, nothing aside, the buffer keeps it all.
    expect(ups()).toHaveLength(2);
    expect(h.vs.status).toEqual([expect.stringMatching(/^Waiting for /)]);
    expect(h.vs.messages).toEqual([]);
    expect(untitled(h)).toHaveLength(0);
    expect(doc.getText()).toBe("hello!?abcdefghij");
    // "!" is answered: "?" and what was typed since go again, under a new binding generation.
    gate();
    await tick(12);
    expect(h.sent.filter((f) => f.t === "sv").map((f) => f.g)).toEqual([1, 2]);
    expect(
      ups()
        .slice(2)
        .every((f) => f.g === 2),
    ).toBe(true);
    expect(h.text("a.ts")).toBe("hello!?abcdefghij");
    expect(doc.getText()).toBe("hello!?abcdefghij");
    expect(untitled(h)).toHaveLength(0);
    expect(h.vs.statusVisible()).toBe(false);
    // A busy for an earlier generation is ignored.
    send(h, { t: "busy", g: 1 });
    h.vs.type(doc, 0, 0, ">");
    await tick(12);
    expect(h.text("a.ts")).toBe(">hello!?abcdefghij");
  });

  it("Window 1: a stale answer landing after the file closed keeps its text", async () => {
    const { h, doc } = await ownerOn("hello");
    h.vs.type(doc, 5, 5, "!");
    h.vs.close(doc);
    await tick();
    // The daemon answered "not taken" just before the close reached it: the answer carries it.
    send(h, { t: "ack", rev: 3, ok: false, g: 1, before: "hello", after: "hello!" });
    await tick();
    expect(snapshots(untitled(h)[0]?.getText() ?? "")).toEqual(["hello!"]);
  });

  it("Window 1: with the file open again, the dropped key is put back exactly", async () => {
    const { h, doc } = await ownerOn("hello");
    const gate = h.hold();
    h.vs.close(doc);
    const again = h.vs.open("/p/a.ts", "hello");
    send(h, { t: "ack", rev: 3, ok: false, g: 1, before: "hello", after: "hello!" });
    gate();
    await tick(12);
    expect(again.getText()).toBe("hello!");
    expect(h.text("a.ts")).toBe("hello!");
    expect(untitled(h)).toHaveLength(0);
  });

  it("Window 2: closing a rebound file before its first state keeps the carried text", async () => {
    const { h, doc } = await ownerOn("hello");
    const gate = h.hold();
    h.vs.type(doc, 5, 5, "!");
    // A reset before "!" is answered: the rebind carries "!" in its rebase, and the file
    // closes before the new binding's first state is in.
    send(h, { t: "reset" });
    expect(h.sent.filter((f) => f.t === "sv").map((f) => f.g)).toEqual([1, 2]);
    h.vs.close(doc);
    gate();
    await tick(12);
    expect(untitled(h).flatMap((u) => snapshots(u.getText()))).toEqual(["hello!"]);
  });

  it("a late answer for a binding the rebind carried is not put back twice", async () => {
    const { h, doc } = await ownerOn("hello");
    h.vs.type(doc, 5, 5, "!");
    await tick();
    h.rebuild("a.ts");
    await tick(12);
    // g1 was carried by its rebind: its late stale answer and lost report change nothing.
    send(h, { t: "ack", rev: 3, ok: false, g: 1, before: "hello", after: "hello!" });
    send(h, { t: "lost", g: 1, before: "hello", after: "hello!" });
    await tick(12);
    h.rebuild("a.ts");
    await tick(12);
    expect(doc.getText()).toBe("hello!");
    expect(h.text("a.ts")).toBe("hello!");
    expect(untitled(h)).toHaveLength(0);
  });
});

describe("controller (fuzz, fix round 4)", () => {
  const cases: [string, FuzzCase, number][] = [
    ["owner alone", { editors: 1, remote: false, doubleReset: false }, 11],
    ["with remote edits", { editors: 1, remote: true, doubleReset: false }, 23],
    ["two editors", { editors: 2, remote: true, doubleReset: false }, 37],
    ["reset during reset", { editors: 1, remote: true, doubleReset: true }, 41],
    ["participant two hops away", { editors: 2, remote: true, doubleReset: true, hop: true }, 53],
  ];
  it.each(cases)(
    "%s: 600 rounds converge, nothing duplicated, no local text lost",
    async (_name, cfg, start) => {
      let seed = start;
      const rnd = (n: number) => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return Math.floor((seed / 2147483648) * n);
      };
      for (let round = 0; round < 600; round++) {
        const at = seed;
        try {
          await fuzzRound(cfg, rnd);
        } catch (e) {
          throw new Error(`round ${round} (seed ${at}): ${(e as Error).message}`);
        }
      }
    },
    240_000,
  );
});
