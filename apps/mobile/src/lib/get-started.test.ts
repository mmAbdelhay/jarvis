import { describe, expect, it } from "vitest";
import { openSteps } from "./get-started";

const claude = (signedIn: boolean) => [{ command: "claude", signedIn }];

describe("openSteps", () => {
  it("lists what a fresh phone still needs", () => {
    expect(
      openSteps({ accounts: [], agents: claude(false), projects: [{ name: "phone" }] }),
    ).toEqual(["github", "claude", "project"]);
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
