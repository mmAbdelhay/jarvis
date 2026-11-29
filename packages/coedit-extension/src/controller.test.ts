import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { autoOpenRefused, createController, rebaseText } from "./controller.js";
import { fakeVscode } from "./fake-vscode.js";
import { chunkUpdate, fromB64, parseFromDaemon, toB64 } from "./frames.js";

const SID = "S".repeat(22);
const tick = async (n = 6) => {
  for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
};

type Frame = Record<string, unknown> & { t: string };

/** The daemon end: one shared Y.Doc per file, answering `sv` and taking `up`. */
function harness(opts: Parameters<typeof fakeVscode>[0] = {}) {
  const vs = fakeVscode(opts);
  const sent: Frame[] = [];
  const server = new Map<string, Y.Doc>();
  const ctl = createController(vs.api, {
    send: (text) => {
      const f = JSON.parse(text) as Frame;
      sent.push(f);
      const doc = server.get(String(f.doc));
      if (f.t === "sv" && doc) {
        const diff = Y.encodeStateAsUpdate(doc, fromB64(String(f.d)));
        for (const c of chunkUpdate(diff)) deliver({ t: "up", sid: SID, doc: f.doc, ...c });
      }
      if (f.t === "up" && doc) Y.applyUpdate(doc, fromB64(String(f.d)), "editor");
    },
    cursorDelayMs: 0,
  });
  const deliver = (f: object) => queueMicrotask(() => ctl.message(JSON.stringify(f)));
  ctl.connected();
  return {
    vs,
    ctl,
    sent,
    server,
    deliver,
    share(rel: string, text: string): Y.Doc {
      const d = new Y.Doc();
      d.getText("t").insert(0, text);
      server.set(rel, d);
      return d;
    },
    sessions(role: "owner" | "participant", root: string, files: string[], peers = [] as object[]) {
      deliver({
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
    /** Another person edits the shared doc; the daemon relays the update. */
    remote(rel: string, edit: (t: Y.Text) => void): void {
      const doc = server.get(rel);
      if (!doc) throw new Error(rel);
      const other = new Y.Doc();
      Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
      const before = Y.encodeStateVector(doc);
      edit(other.getText("t"));
      Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, before));
      const diff = Y.encodeStateAsUpdate(other, before);
      for (const c of chunkUpdate(diff)) deliver({ t: "up", sid: SID, doc: rel, ...c });
    },
    text: (rel: string) => server.get(rel)?.getText("t").toString(),
  };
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

  it("does not open files of a checkout outside its workspace folders", async () => {
    const h = harness({ files: { "/q/a.ts": "x" }, folders: ["/elsewhere"] });
    h.share("a.ts", "x");
    h.sessions("participant", "/q", ["a.ts"]);
    await tick();
    expect(h.vs.docs).toHaveLength(0);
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

  it("puts back edits typed during a reset round trip instead of overwriting them", async () => {
    const h = harness();
    h.share("a.ts", "hello\n");
    const doc = h.vs.open("/p/a.ts", "hello\n");
    h.sessions("participant", "/p", ["a.ts"]);
    await tick();
    expect(doc.getText()).toBe("hello\n");
    // The daemon rebuilt the doc: an edit sent now is dropped (stale), the reset follows.
    const old = h.server.get("a.ts") as Y.Doc;
    h.server.delete("a.ts");
    h.vs.type(doc, 0, 0, "S");
    await tick();
    h.deliver({ t: "reset", sid: SID, doc: "a.ts" });
    await tick();
    // Typed while the new state is on its way; meanwhile someone else appended "R".
    h.vs.type(doc, 0, 0, "U");
    await tick();
    expect(old.getText("t").toString()).toBe("hello\n");
    const fresh = new Y.Doc();
    fresh.getText("t").insert(0, "hello\nR");
    h.server.set("a.ts", fresh);
    const n = h.sent.length;
    for (const c of chunkUpdate(Y.encodeStateAsUpdate(fresh)))
      h.deliver({ t: "up", sid: SID, doc: "a.ts", ...c });
    await tick(12);
    expect(doc.getText()).toBe("UShello\nR");
    expect(h.text("a.ts")).toBe("UShello\nR");
    expect(h.sent.slice(n).some((f) => f.t === "up")).toBe(true);
  });

  it("rebaseText keeps both sides' changes apart and the local text where they overlap", () => {
    expect(rebaseText("abc", "abc", "abXc")).toBe("abXc");
    expect(rebaseText("abc", "Labc", "abc")).toBe("Labc");
    expect(rebaseText("abcdef", "Labcdef", "abcdefR")).toBe("LabcdefR");
    expect(rebaseText("abcdef", "abcdefL", "Rabcdef")).toBe("RabcdefL");
    expect(rebaseText("abcdef", "aLf", "abRef")).toBe("aLf");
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
