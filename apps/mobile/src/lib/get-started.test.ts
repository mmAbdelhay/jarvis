import { describe, expect, it } from "vitest";
import { openSteps } from "./get-started";

const claude = (signedIn: boolean) => [{ command: "claude", signedIn }];

describe("openSteps", () => {
  it("lists what a fresh phone still needs", () => {
    expect(
      openSteps({ accounts: [], agents: claude(false), projects: [{ name: "phone" }] }),
    ).toEqual(["github", "claude", "project"]);
  });

  it("points at Accounts when several of one kind are missing", () => {
    const agents = [...claude(false), { command: "claude-account-work", signedIn: false }];
    const projects = [{ name: "app" }];
    expect(openSteps({ accounts: [{}], agents, projects })).toEqual(["accounts"]);
    const needed = ["sam", "sam-work"];
    expect(openSteps({ accounts: [], needed, agents: claude(true), projects })).toEqual([
      "accounts",
    ]);
    expect(openSteps({ accounts: [{}], needed: ["sam"], agents: claude(true), projects })).toEqual([
      "github",
    ]);
  });

  it("is empty once everything is done", () => {
    expect(
      openSteps({
        accounts: [{}],
        agents: claude(true),
        projects: [{ name: "phone" }, { name: "app" }],
      }),
    ).toEqual([]);
  });

  it("claims nothing it has not been told", () => {
    expect(openSteps({ accounts: undefined, agents: undefined, projects: undefined })).toEqual([]);
  });
});
