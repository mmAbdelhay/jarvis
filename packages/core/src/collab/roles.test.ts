import { describe, expect, it } from "vitest";
import { ROLES, decide } from "./roles.js";
import type { CollabAction, Decision, Role } from "./types.js";

// Columns: undefined, viewer, chat, agent-chat, propose-edits, live-edit.
const MATRIX: Record<CollabAction, Decision[]> = {
  "view-shared": ["deny", "allow", "allow", "allow", "allow", "allow"],
  chat: ["deny", "deny", "allow", "allow", "allow", "allow"],
  call: ["deny", "deny", "allow", "allow", "allow", "allow"],
  "message-agent": ["deny", "deny", "deny", "ask", "ask", "allow"],
  "join-room": ["deny", "deny", "deny", "allow", "allow", "allow"],
  "propose-edit": ["deny", "deny", "deny", "deny", "allow", "allow"],
  "apply-edit": ["deny", "deny", "deny", "deny", "ask", "ask"],
  "live-edit": ["deny", "deny", "deny", "deny", "deny", "allow"],
};

describe("decide", () => {
  it("lists roles in ascending order", () => {
    expect(ROLES).toEqual(["viewer", "chat", "agent-chat", "propose-edits", "live-edit"]);
  });

  for (const [action, row] of Object.entries(MATRIX) as [CollabAction, Decision[]][]) {
    const roles: (Role | undefined)[] = [undefined, ...ROLES];
    roles.forEach((role, i) => {
      it(`${action} for ${role ?? "no role"} is ${row[i]}`, () => {
        expect(decide(role, action)).toBe(row[i]);
      });
    });
  }
});

describe("decide fail-closed", () => {
  it("denies an unknown action at runtime", () => {
    expect(decide("live-edit", "bogus" as unknown as CollabAction)).toBe("deny");
  });
});
