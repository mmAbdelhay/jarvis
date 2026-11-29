import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { guardInstalled, installGuard, quoteShellArg, uninstallGuard } from "./guard-install.js";

let configDir: string;
let guardSourceDir: string;
const nodeCommand = ["/opt/my node/bin/node"];

// biome-ignore lint/suspicious/noExplicitAny: test helper reads arbitrary JSON
async function settings(): Promise<any> {
  return JSON.parse(await readFile(join(configDir, "settings.json"), "utf8"));
}

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "jarvis-guard-"));
  configDir = join(root, "cfg");
  guardSourceDir = join(root, "src");
  await mkdir(guardSourceDir, { recursive: true });
  await writeFile(join(guardSourceDir, "room-guard.mjs"), "// guard");
  await writeFile(join(guardSourceDir, "weights.json"), '{"a":1}');
  await writeFile(join(guardSourceDir, "weights.default.json"), '{"a":0}');
});

const opts = () => ({ configDir, guardSourceDir, nodeCommand });

describe("installGuard", () => {
  it("installs files and three hooks on a fresh dir", async () => {
    expect(await guardInstalled(configDir)).toBe(false);
    expect(await installGuard(opts())).toEqual({ changed: true });
    const s = await settings();
    expect(s.hooks.PreToolUse[0].matcher).toBe("*");
    expect(s.hooks.PostToolUse[0].matcher).toBe("^mcp__.+__.+$");
    expect(s.hooks.UserPromptSubmit).toHaveLength(1);
    const hook = s.hooks.PreToolUse[0].hooks[0];
    expect(hook.type).toBe("command");
    expect(hook.timeout).toBe(10);
    expect(hook.command).toContain("'/opt/my node/bin/node'");
    expect(hook.command).toContain("/partyline/room-guard.mjs");
    expect(await readFile(join(configDir, "partyline", "room-guard.mjs"), "utf8")).toBe("// guard");
    expect(await readFile(join(configDir, "partyline", "weights.default.json"), "utf8")).toBe(
      '{"a":0}',
    );
    expect(await guardInstalled(configDir)).toBe(true);
    if (process.platform !== "win32") {
      expect((await stat(join(configDir, "settings.json"))).mode & 0o777).toBe(0o600);
    }
  });

  it("preserves other settings and hooks, backs up once, is idempotent", async () => {
    await mkdir(configDir, { recursive: true });
    const original = {
      theme: "dark",
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
      },
    };
    await writeFile(join(configDir, "settings.json"), JSON.stringify(original));
    await installGuard(opts());
    const first = await settings();
    expect(first.theme).toBe("dark");
    expect(first.hooks.PreToolUse).toHaveLength(2);
    expect(first.hooks.PreToolUse[0].hooks[0].command).toBe("echo hi");
    const backup = join(configDir, "settings.json.bak-jarvis");
    expect(JSON.parse(await readFile(backup, "utf8"))).toEqual(original);

    expect(await installGuard(opts())).toEqual({ changed: false });
    expect(await settings()).toEqual(first);
    expect(JSON.parse(await readFile(backup, "utf8"))).toEqual(original);
  });

  it("keeps a tuned weights.json", async () => {
    await mkdir(join(configDir, "partyline"), { recursive: true });
    await writeFile(join(configDir, "partyline", "weights.json"), "tuned");
    await installGuard(opts());
    expect(await readFile(join(configDir, "partyline", "weights.json"), "utf8")).toBe("tuned");
  });

  it("throws on invalid settings.json and writes nothing", async () => {
    await mkdir(configDir, { recursive: true });
    await writeFile(join(configDir, "settings.json"), "{ nope");
    await expect(installGuard(opts())).rejects.toThrow(/settings\.json/);
    expect(await readFile(join(configDir, "settings.json"), "utf8")).toBe("{ nope");
    await expect(stat(join(configDir, "partyline"))).rejects.toThrow();
    await expect(stat(join(configDir, "settings.json.bak-jarvis"))).rejects.toThrow();
  });
});

describe("uninstallGuard", () => {
  it("removes only our entries and keeps files", async () => {
    await mkdir(configDir, { recursive: true });
    await writeFile(
      join(configDir, "settings.json"),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
        },
      }),
    );
    await installGuard(opts());
    expect(await uninstallGuard(configDir)).toEqual({ changed: true });
    const s = await settings();
    expect(s.hooks).toEqual({
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "echo hi" }] }],
    });
    expect(await guardInstalled(configDir)).toBe(false);
    expect(await readFile(join(configDir, "partyline", "room-guard.mjs"), "utf8")).toBe("// guard");
    expect(await uninstallGuard(configDir)).toEqual({ changed: false });
  });

  it("drops empty hooks and optionally removes files", async () => {
    await installGuard(opts());
    await uninstallGuard(configDir, { removeFiles: true });
    expect((await settings()).hooks).toBeUndefined();
    await expect(stat(join(configDir, "partyline", "room-guard.mjs"))).rejects.toThrow();
  });
});

describe("quoteShellArg", () => {
  it("leaves safe args bare", () => {
    expect(quoteShellArg("/usr/bin/node", "linux")).toBe("/usr/bin/node");
    expect(quoteShellArg("ELECTRON_RUN_AS_NODE=1", "linux")).toBe("ELECTRON_RUN_AS_NODE=1");
  });
  it("single-quotes on posix, escaping quotes", () => {
    expect(quoteShellArg("/a b/it's", "darwin")).toBe(`'/a b/it'\\''s'`);
  });
  it("double-quotes Windows paths", () => {
    expect(quoteShellArg("C:\\Program Files\\node.exe", "win32")).toBe(
      '"C:\\Program Files\\node.exe"',
    );
    expect(quoteShellArg("C:\\Users\\a\\room-guard.mjs", "win32")).toBe(
      '"C:\\Users\\a\\room-guard.mjs"',
    );
  });
});
