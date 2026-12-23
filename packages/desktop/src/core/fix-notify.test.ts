import { describe, expect, it } from "vitest";
import { fixRoomAlertParts, fixRoomUpdate } from "./fix-notify.js";
import type { FixRoomAlert } from "./fix-rooms.js";

const alert = {
  event: "push",
  conv: "c".repeat(22),
  thread: "r".repeat(22),
  team: "j-0123456789ab",
  text: "@sara's agent has 2 commits for fix/x",
  // Fields a service object might carry must never be copied.
  token: "tok-SECRET",
  path: "/Users/me/wt",
  url: "http://127.0.0.1:9/mcp",
  command: "git push --force",
} as FixRoomAlert;

describe("fix-room notifications", () => {
  it.each([[{ previews: true, projectNames: true }], [{ previews: false, projectNames: false }]])(
    "the laptop alert, phone push and activity entry carry only the fixed fields (%o)",
    (opts) => {
      const parts = fixRoomAlertParts(alert, opts);
      const json = JSON.stringify(parts);
      for (const n of ["tok-SECRET", "/Users/", "http", "git push"]) expect(json).not.toContain(n);
      expect(parts.alert).toMatchObject({
        kind: "fix-room",
        conv: alert.conv,
        thread: alert.thread,
      });
      expect(Object.keys(parts.alert).sort()).toEqual(
        ["body", "conv", "kind", "team", "thread", "title"].sort(),
      );
      if (!opts.previews) expect(parts.alert.body).toBe("Fix room update");
      if (!opts.projectNames) expect(parts.pushBody).toBe("Fix room update");
    },
  );

  it("the update carries a connect outcome as a code, never raw text", () => {
    expect(fixRoomUpdate([])).toEqual({ pending: [] });
    expect(fixRoomUpdate([], { sessionId: "s", error: "kill-timeout" })).toEqual({
      pending: [],
      connect: { sessionId: "s", error: "kill-timeout" },
    });
    const odd = fixRoomUpdate([], { sessionId: "s", error: "/Users/me/wt: failed" });
    expect(JSON.stringify(odd)).not.toContain("/Users/");
    expect(fixRoomUpdate([], { sessionId: "s" })).toEqual({
      pending: [],
      connect: { sessionId: "s" },
    });
  });
});
