import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { coeditExtensionPath, partylineBundlePath } from "./partyline-bundle.js";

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

describe("coeditExtensionPath", () => {
  it("is resources/coedit-extension when packaged, the package's dist in development", () => {
    expect(
      coeditExtensionPath({ packaged: true, resourcesPath: "/App/Resources", devRoot: "/repo" }),
    ).toBe(join("/App/Resources", "coedit-extension", "jarvis-coedit.vsix"));
    expect(coeditExtensionPath({ packaged: false, resourcesPath: "", devRoot: "/repo" })).toBe(
      join("/repo", "packages", "coedit-extension", "dist", "jarvis-coedit.vsix"),
    );
  });
});
