import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Contact } from "@jarvis/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createSqliteCollabStore } from "./store.js";

const contact = (over: Partial<Contact> = {}): Contact => ({
  login: "gaber",
  displayLogin: "GaBer",
  name: "Gaber",
  fp: "SHA256:abc",
  mbox: "0123456789abcdef0123456789abcdef",
  state: "active",
  roles: { p1: "chat" },
  addedAt: 100,
  ...over,
});

describe("collab sqlite store", () => {
  let dir: string;
  let path: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "collab-store-"));
    path = join(dir, "nested", "collab.db");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("upserts and reads back, case-insensitive lookup", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    expect(s.contact("GaBer")).toEqual(contact());
    expect(s.contacts()).toEqual([contact()]);
    s.close();
  });

  it("omits optional name when absent and replaces roles on upsert", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ name: undefined, roles: { p1: "chat", p2: "viewer" } }));
    expect(s.contact("gaber")?.name).toBeUndefined();
    s.upsertContact(contact({ roles: { p3: "live-edit" } }));
    expect(s.contact("gaber")?.roles).toEqual({ p3: "live-edit" });
    s.close();
  });

  it("orders contacts by addedAt", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ login: "b", displayLogin: "B", addedAt: 2, roles: {} }));
    s.upsertContact(contact({ login: "a", displayLogin: "A", addedAt: 1, roles: {} }));
    expect(s.contacts().map((c) => c.login)).toEqual(["a", "b"]);
    s.close();
  });

  it("setRole sets, deletes, and ignores unknown logins", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    s.setRole("GABER", "p2", "agent-chat");
    expect(s.contact("gaber")?.roles).toEqual({ p1: "chat", p2: "agent-chat" });
    s.setRole("gaber", "p1", undefined);
    expect(s.contact("gaber")?.roles).toEqual({ p2: "agent-chat" });
    expect(() => s.setRole("nobody", "p1", "chat")).not.toThrow();
    expect(s.contact("nobody")).toBeUndefined();
    s.close();
  });

  it("removeContact cascades roles", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact());
    s.removeContact("GaBer");
    expect(s.contact("gaber")).toBeUndefined();
    s.close();
    const raw = new DatabaseSync(path);
    expect(raw.prepare("SELECT COUNT(*) AS n FROM roles").get()).toEqual({ n: 0 });
    raw.close();
  });

  it("stores a mixed-case login normalized", () => {
    const s = createSqliteCollabStore(path);
    s.upsertContact(contact({ login: "GaBer" }));
    expect(s.contact("gaber")?.login).toBe("gaber");
    expect(s.contacts()).toHaveLength(1);
    s.close();
  });

  it("round-trips issued invites", () => {
    const s = createSqliteCollabStore(path);
    s.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1 });
    expect(s.issuedInvite("n1")).toEqual({ nonce: "n1", exp: 9, createdAt: 1 });
    s.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1, consumedAt: 5 });
    expect(s.issuedInvite("n1")?.consumedAt).toBe(5);
    expect(s.issuedInvite("zz")).toBeUndefined();
    s.close();
  });

  it("keeps rows across reopen", () => {
    const a = createSqliteCollabStore(path);
    a.upsertContact(contact());
    a.recordIssuedInvite({ nonce: "n1", exp: 9, createdAt: 1 });
    a.close();
    const b = createSqliteCollabStore(path);
    expect(b.contact("gaber")).toEqual(contact());
    expect(b.issuedInvite("n1")?.exp).toBe(9);
    b.close();
  });
});
