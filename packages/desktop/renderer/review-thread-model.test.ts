import type { QueuedComment } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { buildThreadModel } from "./review-thread-model.js";

function iss(id: string, at: number): QueuedComment {
  return {
    prKey: "a/b#1",
    state: "history",
    comment: { id, kind: "issue", author: "x", isBot: false, body: "", createdAt: at },
  };
}
function inl(id: string, at: number, path: string, inReplyTo?: string): QueuedComment {
  return {
    prKey: "a/b#1",
    state: "history",
    comment: {
      id,
      kind: "review-inline",
      author: "x",
      isBot: false,
      body: "",
      path,
      line: 3,
      createdAt: at,
      ...(inReplyTo === undefined ? {} : { inReplyTo }),
    },
  };
}

describe("buildThreadModel", () => {
  it("nests replies under their parent and groups inline threads by file", () => {
    const m = buildThreadModel(
      [
        iss("1", 10),
        inl("100", 20, "b.ts"),
        inl("200", 15, "a.ts"),
        inl("101", 30, "b.ts", "100"),
        inl("300", 40, "a.ts", "999"),
      ],
      [{ id: "PRRT_b", resolved: true, outdated: false, path: "b.ts", rootCommentId: "100" }],
    );
    expect(m.conversation.map((n) => n.entry.comment.id)).toEqual(["1"]);
    expect(m.files.map((f) => f.path)).toEqual(["a.ts", "b.ts"]);
    expect(m.files[1]?.threads[0]).toMatchObject({ resolved: true, threadId: "PRRT_b" });
    expect(m.files[1]?.threads[0]?.replies.map((r) => r.comment.id)).toEqual(["101"]);
    expect(m.files[0]?.threads.map((n) => n.entry.comment.id)).toEqual(["200", "300"]); // orphan reply is top-level
  });

  it("sorts replies by time and hangs a reply to a reply on the thread's root", () => {
    const m = buildThreadModel([
      inl("1", 1, "a.ts"),
      inl("3", 30, "a.ts", "1"),
      inl("2", 20, "a.ts", "1"),
      inl("4", 40, "a.ts", "2"),
    ]);
    expect(m.files[0]?.threads[0]?.replies.map((r) => r.comment.id)).toEqual(["2", "3", "4"]);
  });

  it("outdated comes from the thread, or from a missing line when there is no thread info", () => {
    const noLine = inl("1", 1, "a.ts");
    delete noLine.comment.line;
    const bare = buildThreadModel([noLine, inl("2", 2, "a.ts")]);
    expect(bare.files[0]?.threads.map((n) => n.outdated)).toEqual([true, false]);
    const known = buildThreadModel(
      [inl("2", 2, "a.ts")],
      [{ id: "T", resolved: false, outdated: true, path: "a.ts", rootCommentId: "2" }],
    );
    expect(known.files[0]?.threads[0]?.outdated).toBe(true);
  });

  it("puts review bodies in the conversation, by time", () => {
    const body = iss("5", 5);
    body.comment.kind = "review-body";
    const m = buildThreadModel([iss("9", 9), body]);
    expect(m.conversation.map((n) => n.entry.comment.id)).toEqual(["5", "9"]);
  });
});
