import { describe, expect, it } from "vitest";
import type { CallHistoryRow } from "./call-store";
import type { CoeditInvitationView } from "./coedit-store";
import type { IncomingRequest } from "./collab-store";
import { editGate, inboxCount, inboxItems, isGitPath, isRefusedEdit } from "./inbox-model";
import type { WorkCard } from "./work-store";

const req = (login: string, receivedAt = 1): IncomingRequest => ({
  login,
  displayLogin: login,
  fp: "fp",
  receivedAt,
});
const card = (id: string, extra: Partial<WorkCard> = {}): WorkCard => ({
  id,
  kind: "edit",
  login: "bob",
  projectName: "shared",
  state: "pending",
  at: 10,
  paths: ["README.md"],
  ...extra,
});
const invite: CoeditInvitationView = {
  sid: "s".repeat(22),
  owner: "alice",
  project: "shared",
  files: 2,
  expiresAt: 20,
};
const call = (
  outcome: CallHistoryRow["outcome"],
  direction: "in" | "out" = "in",
): CallHistoryRow => ({
  call: `${outcome}-${direction}`,
  direction,
  peer: "alice",
  kind: "video",
  outcome,
  startedAt: 1,
  endedAt: 5,
});
const DIFF = "--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-a\n+b\n";

describe("inboxCount", () => {
  it("counts requests, actionable work cards and invitations", () => {
    expect(inboxCount({ requests: [], cards: [], invitations: [] })).toBe(0);
    expect(
      inboxCount({
        requests: [req("sara"), req("zed")],
        cards: [
          card("a"),
          card("b", { kind: "agent-msg", state: "reply-ready" }),
          card("c", { state: "waiting-reply" }),
          card("d", { state: "applied" }),
          card("e", { paths: [".git/config"] }),
        ],
        invitations: [invite],
      }),
    ).toBe(5);
  });
});

describe("refused edits", () => {
  it("spots .git paths anywhere in the tree", () => {
    expect(isGitPath(".git")).toBe(true);
    expect(isGitPath(".git/hooks/pre-commit")).toBe(true);
    expect(isGitPath("sub/.GIT/config")).toBe(true);
    expect(isGitPath("docs/.gitignore")).toBe(false);
    expect(isGitPath("a.git/b")).toBe(false);
  });

  it("treats a laptop git-dir failure as refused", () => {
    expect(isRefusedEdit(card("x", { state: "failed", detail: "refused: git-dir" }))).toBe(true);
    expect(isRefusedEdit(card("x", { state: "failed", detail: "does not apply" }))).toBe(false);
    expect(isRefusedEdit(card("x", { kind: "agent-msg", paths: [".git/x"] }))).toBe(false);
  });
});

describe("editGate", () => {
  it("refuses .git edits outright", () => {
    expect(editGate(card("x", { paths: [".git/config"] }), { diff: DIFF }, true)).toEqual({
      kind: "refused",
    });
  });

  it("waits for the diff and blocks a truncated one", () => {
    expect(editGate(card("x"), undefined, false).kind).toBe("loading");
    const huge = `${DIFF}${"+x\n".repeat(5000)}`;
    expect(editGate(card("x"), { diff: huge }, false).kind).toBe("truncated");
  });

  it("needs the explicit toggle for a sensitive edit, then confirms it", () => {
    const sensitive = card("x", { sensitive: [".env"] });
    expect(editGate(sensitive, { diff: DIFF }, false)).toEqual({ kind: "needs-ack" });
    expect(editGate(sensitive, { diff: DIFF }, true)).toEqual({
      kind: "ready",
      confirmSensitive: true,
    });
    expect(editGate(card("y"), { diff: DIFF }, false)).toEqual({
      kind: "ready",
      confirmSensitive: false,
    });
  });
});

describe("inboxItems", () => {
  it("lists every source newest first; refused edits show, settled cards do not", () => {
    const items = inboxItems({
      requests: [req("sara", 30)],
      cards: [
        card("a", { at: 40 }),
        card("m", { kind: "agent-msg", at: 15 }),
        card("d", { state: "applied", at: 50 }),
        card("g", { state: "failed", detail: "git-dir", at: 12 }),
      ],
      invitations: [invite],
      history: [call("missed"), call("completed"), call("declined"), call("missed", "out")],
    });
    expect(items.map((i) => i.key)).toEqual([
      "w:a",
      "r:sara",
      `i:${"s".repeat(22)}`,
      "w:m",
      "w:g",
      "c:missed-in",
      "c:declined-in",
    ]);
    expect(items.find((i) => i.key === "w:g")).toMatchObject({ kind: "edit", refused: true });
  });
});
