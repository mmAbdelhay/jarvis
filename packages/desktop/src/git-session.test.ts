import type { Session } from "@jarvis/core";
import { describe, expect, it } from "vitest";
import { gitSession } from "./git-session.js";

const row = (id: string, project: string | null): Session =>
  ({ id, project, projectPath: `/work/${id}` }) as unknown as Session;

describe("gitSession", () => {
  const mine = row("s1", null);
  const own = (id: string) => (id === "s1" ? mine : undefined);
  const scanned = new Map([
    ["s1", row("s1", "other")],
    ["ext-1", row("ext-1", "jarvis")],
    ["ext-2", row("ext-2", null)],
  ]);

  it("prefers Jarvis's own session", () => {
    expect(gitSession("s1", own, scanned)).toBe(mine);
  });
  it("finds an agent running in a terminal inside a configured project", () => {
    expect(gitSession("ext-1", own, scanned)?.projectPath).toBe("/work/ext-1");
  });
  it("refuses one outside every configured project, and an unknown id", () => {
    expect(gitSession("ext-2", own, scanned)).toBeUndefined();
    expect(gitSession("nope", own, scanned)).toBeUndefined();
  });

  it("names a configured project's directory, and nothing else", () => {
    const projects = { jarvis: "/work/jarvis" };
    const found = gitSession("project:jarvis", own, scanned, projects);
    expect(found?.projectPath).toBe("/work/jarvis");
    expect(found?.project).toBe("jarvis");
    expect(gitSession("project:constructor", own, scanned, projects)).toBeUndefined();
    for (const id of [
      "project:other",
      "project:/work/jarvis",
      "project:..",
      "project:",
      "project:__proto__",
    ]) {
      expect(gitSession(id, own, scanned, projects)).toBeUndefined();
    }
    expect(gitSession("project:jarvis", own, scanned)).toBeUndefined();
    expect(gitSession("s1", own, scanned, projects)).toBe(mine);
  });
});
