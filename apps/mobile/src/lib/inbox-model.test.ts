import { describe, expect, it } from "vitest";
import type { CallHistoryRow } from "./call-store";
import type { CoeditInvitationView } from "./coedit-store";
import type { IncomingRequest } from "./collab-store";
import {
  callKey,
  editGate,
  inboxCount,
  inboxItems,
  isGitPath,
  isRefusedEdit,
  missedKey,
} from "./inbox-model";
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
    expect(inboxCount({ requests: [], cards: [], invitations: [] }, 0)).toBe(0);
    expect(
      inboxCount(
        {
          requests: [req("sara"), req("zed")],
          cards: [
            card("a"),
            card("b", { kind: "agent-msg", state: "reply-ready" }),
            card("c", { state: "waiting-reply" }),
            card("d", { state: "applied" }),
            card("e", { paths: [".git/config"] }),
          ],
          invitations: [invite],
        },
        0,
      ),
    ).toBe(5);
  });

  it("ignores invitations that have expired", () => {
    const sources = { requests: [], cards: [], invitations: [invite] };
    expect(inboxCount(sources, 19)).toBe(1);
    expect(inboxCount(sources, 20)).toBe(0);
    expect(inboxItems({ ...sources, history: [] }, 20)).toEqual([]);
  });
});

describe("refused edits", () => {
  it("spots .git paths anywhere in the tree", () => {
    expect(isGitPath(".git")).toBe(true);
    expect(isGitPath(".git/hooks/pre-commit")).toBe(true);
    expect(isGitPath("sub/.GIT/config")).toBe(true);
    expect(isGitPath("docs/.gitignore")).toBe(false);
    expect(isGitPath("a.git/b")).toBe(false);
    // The server also ignores trailing dots and spaces on a segment.
    expect(isGitPath(".git./config")).toBe(true);
  });

  it("treats a laptop git-dir failure as refused", () => {
    expect(isRefusedEdit(card("x", { state: "failed", detail: "refused: git-dir" }))).toBe(true);
    expect(isRefusedEdit(card("x", { state: "failed", detail: "does not apply" }))).toBe(false);
    expect(isRefusedEdit(card("x", { kind: "agent-msg", paths: [".git/x"] }))).toBe(false);
  });
});

describe("editGate", () => {
  it("refuses .git edits outright", () => {
    expect(editGate(card("x", { paths: [".git/config"] }), { diff: DIFF })).toEqual({
      kind: "refused",
    });
  });

  it("waits for the diff and blocks a truncated one", () => {
    expect(editGate(card("x"), undefined).kind).toBe("loading");
    const huge = `${DIFF}${"+x\n".repeat(5000)}`;
    expect(editGate(card("x"), { diff: huge }).kind).toBe("truncated");
  });

  it("never offers Apply for a sensitive edit: the laptop applies it", () => {
    const sensitive = card("x", { sensitive: [".env"] });
    expect(editGate(sensitive, { diff: DIFF })).toEqual({ kind: "laptop-only" });
    expect(editGate(sensitive, undefined)).toEqual({ kind: "laptop-only" });
    expect(editGate(card("y"), { diff: DIFF })).toEqual({ kind: "ready" });
  });
});

describe("inboxItems", () => {
  it("lists every source newest first; refused edits show, settled cards do not", () => {
    const items = inboxItems(
      {
        requests: [req("sara", 30)],
        cards: [
          card("a", { at: 40 }),
          card("m", { kind: "agent-msg", at: 15 }),
          card("d", { state: "applied", at: 50 }),
          card("g", { state: "failed", detail: "git-dir", at: 12 }),
        ],
        invitations: [invite],
        history: [call("missed"), call("completed"), call("declined"), call("missed", "out")],
      },
      0,
    );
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

describe("missed calls in the Inbox", () => {
  it("leaves out dismissed ones (key caller:call, shared with the laptop)", () => {
    const history = [call("missed"), call("no-answer")];
    expect(callKey(history[0] as CallHistoryRow)).toBe("alice:missed-in");
    const items = inboxItems(
      { requests: [], cards: [], invitations: [], history, dismissed: ["alice:missed-in"] },
      0,
    );
    expect(items.map((i) => i.key)).toEqual(["c:no-answer-in"]);
  });
  it("picks the header's plural form", () => {
    expect([1, 2, 5, 11].map(missedKey)).toEqual([
      "inbox.missed1",
      "inbox.missed2",
      "inbox.missedN",
      "inbox.missedMany",
    ]);
  });
});
