import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { partylineBundlePath } from "./partyline-bundle.js";

describe("partylineBundlePath", () => {
  it("is resources/partyline-host/index.mjs when packaged", () => {
    expect(
      partylineBundlePath({ packaged: true, resourcesPath: "/App/Resources", devRoot: "/repo" }),
    ).toBe(join("/App/Resources", "partyline-host", "index.mjs"));
  });

  it("is the workspace package's dist in development", () => {
    expect(partylineBundlePath({ packaged: false, resourcesPath: "", devRoot: "/repo" })).toBe(
      join("/repo", "packages", "partyline-host", "dist", "index.mjs"),
    );
  });
});
