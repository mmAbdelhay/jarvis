import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const UNZIP = "/usr/bin/unzip";
const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// Packs the real bundle (scripts/bundle.mjs) into a scratch dir and reads it back the way
// code-server's --install-extension will.
describe.skipIf(!existsSync(UNZIP))("the built jarvis-coedit.vsix", () => {
  let dir: string;
  let vsix: string;
  const read = (name: string) => execFileSync(UNZIP, ["-p", vsix, name]).toString();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "jarvis-vsix-smoke-"));
    execFileSync(process.execPath, [join(root, "scripts", "bundle.mjs"), dir], { stdio: "pipe" });
    vsix = join(dir, "jarvis-coedit.vsix");
  }, 60_000);
  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("is a valid archive with the vsix layout", () => {
    execFileSync(UNZIP, ["-tq", vsix]);
    expect(execFileSync(UNZIP, ["-Z1", vsix]).toString().trim().split("\n")).toEqual([
      "[Content_Types].xml",
      "extension.vsixmanifest",
      "extension/package.json",
      "extension/extension.js",
      "extension/THIRD-PARTY-NOTICES.txt",
    ]);
  });

  it("has a manifest code-server accepts, consistent with the vsixmanifest", () => {
    const pkg = JSON.parse(read("extension/package.json")) as Record<string, unknown>;
    expect(pkg).toMatchObject({
      name: "jarvis-coedit",
      publisher: "jarvis",
      main: "./extension.js",
      activationEvents: ["onStartupFinished"],
      extensionKind: ["workspace"],
      // Restricted Mode (an untrusted folder) must not disable live co-editing.
      capabilities: { untrustedWorkspaces: { supported: true } },
      // code-server defaults to auto save after a delay, which would write a participant's live
      // buffer (the owner's text) over their own file with no one pressing save.
      contributes: {
        configurationDefaults: {
          "files.autoSave": "off",
          "workbench.colorTheme": "Default Dark Modern",
          "workbench.startupEditor": "none",
        },
      },
    });
    expect((pkg.engines as { vscode?: string }).vscode).toMatch(/^\^1\.\d+\.\d+$/);
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+$/);
    const xml = read("extension.vsixmanifest");
    expect(xml).toContain(
      `<Identity Language="en-US" Id="jarvis-coedit" Version="${pkg.version}" Publisher="jarvis" />`,
    );
    expect(xml).toContain('Path="extension/package.json"');
  });

  it("bundles everything but vscode, and needs no network module", () => {
    const js = read("extension/extension.js");
    const required = new Set([...js.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]));
    expect([...required].sort()).toEqual([
      "node:crypto",
      "node:fs",
      "node:fs/promises",
      "node:path",
      "vscode",
    ]);
    expect(js).toContain("activate");
  });
});
