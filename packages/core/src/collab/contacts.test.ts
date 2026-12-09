import { describe, expect, it } from "vitest";
import { normalizeLogin, roleFor, transition } from "./contacts.js";
import type { Contact } from "./types.js";

describe("transition", () => {
  const cases: [Parameters<typeof transition>[0], Parameters<typeof transition>[1], string][] = [
    [undefined, "accept-invite", "pending-outgoing"],
    [undefined, "receive-request", "pending-incoming"],
    ["pending-incoming", "approve", "active"],
    ["pending-outgoing", "approve", "active"],
    ["pending-incoming", "decline", "removed"],
    ["pending-outgoing", "decline", "removed"],
    [undefined, "block", "blocked"],
    ["pending-incoming", "block", "blocked"],
    ["pending-outgoing", "block", "blocked"],
    ["active", "block", "blocked"],
    ["blocked", "block", "blocked"],
    ["blocked", "unblock", "removed"],
    ["pending-outgoing", "receive-request", "active"],
    ["pending-incoming", "accept-invite", "active"],
    ["active", "accept-invite", "invalid"],
    ["blocked", "receive-request", "blocked"],
    ["active", "remove", "removed"],
    ["pending-outgoing", "remove", "removed"],
    ["blocked", "remove", "removed"],
    [undefined, "remove", "invalid"],
    [undefined, "approve", "invalid"],
    ["active", "unblock", "invalid"],
  ];
  for (const [from, event, to] of cases) {
    it(`${from ?? "undefined"} + ${event} gives ${to}`, () => {
      expect(transition(from, event)).toBe(to);
    });
  }
});

describe("normalizeLogin", () => {
  it("lowercases", () => {
    expect(normalizeLogin("GaBer")).toBe("gaber");
  });
});

describe("roleFor", () => {
  const contact: Contact = {
    login: "gaber",
    displayLogin: "GaBer",
    fp: "SHA256:x",
    mbox: "0".repeat(32),
    state: "active",
    roles: { p1: "chat" },
    addedAt: 1,
  };
  it("returns the role for a known project", () => {
    expect(roleFor(contact, "p1")).toBe("chat");
  });
  it("returns undefined for an unknown project", () => {
    expect(roleFor(contact, "nope")).toBeUndefined();
  });
  it("does not leak prototype keys", () => {
    expect(roleFor(contact, "toString")).toBeUndefined();
  });
});
