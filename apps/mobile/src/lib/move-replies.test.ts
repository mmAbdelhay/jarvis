import { describe, expect, it } from "vitest";
import { readPreview } from "./move-replies";
import { recentChats } from "./phone-projects";

describe("what will move", () => {
  it("keeps a chat's time, which comes with fractions, so a recent one is ticked", () => {
    const shown = readPreview({
      ok: true,
      exists: true,
      branch: "main",
      files: [],
      left: [],
      ignoredFiles: [],
      chats: [{ sessionId: "a", summary: "fix", updatedAt: 1_798_317_756_378.131 }],
      agent: "idle",
      elsewhere: 0,
    });
    const chats = shown.ok ? shown.chats : [];
    expect(chats[0]?.updatedAt).toBe(1_798_317_756_378);
    expect(recentChats(chats, 1_798_317_800_000)).toEqual(["a"]);
  });
});
