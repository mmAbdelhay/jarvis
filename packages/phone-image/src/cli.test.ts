import { describe, expect, it } from "vitest";
import { main, parseArgs, readPassword } from "./cli.mjs";
import { ensurePnpmCopy, phoneEnv } from "./env.mjs";

const files = (over: Record<string, unknown> = {}) => {
  const removed: string[] = [];
  return {
    removed,
    env: undefined as string | undefined,
    home: "/root",
    realPath: (p: string) => p,
    fileMode: () => 0o100600,
    readFile: () => "from-file\nrest\n",
    rm: (p: string) => removed.push(p),
    ...over,
  };
};

describe("arguments", () => {
  it("accepts each command and refuses anything else", () => {
    expect(parseArgs(["setup"])).toEqual({ command: "setup" });
    expect(parseArgs(["setup", "--password-file", "/root/p"])).toEqual({
      command: "setup",
      password: "password-file",
      file: "/root/p",
    });
    expect(parseArgs(["pair", "This phone"])).toEqual({ command: "pair", name: "This phone" });
    expect(parseArgs(["secrets-wipe", "laptop-1"])).toEqual({
      command: "secrets-wipe",
      source: "laptop-1",
    });
    expect(() => parseArgs(["secrets-wipe"])).toThrow();
    expect(parseArgs(["service", "start", "redis"])).toMatchObject({ name: "redis" });
    expect(parseArgs(["project", "add", "a", "/root/a"])).toMatchObject({ path: "/root/a" });
    expect(parseArgs(["project", "clone", "a/b"])).toEqual({
      command: "project",
      action: "clone",
      repo: "a/b",
    });
    expect(parseArgs(["project", "clone", "a/b", "c"])).toMatchObject({ name: "c" });
    expect(parseArgs(["project", "clone", "--account", "me", "a/b"])).toMatchObject({
      account: "me",
      repo: "a/b",
    });
    expect(() => parseArgs(["project", "clone", "--account", "me"])).toThrow(/jarvis-phone/);
    for (const bad of [[], ["pair"], ["setup", "--password", "x"], ["service", "start"], ["x"]]) {
      expect(() => parseArgs(bad)).toThrow(/jarvis-phone setup/);
    }
  });

  it("answers with one JSON line, errors included", async () => {
    const lines: string[] = [];
    const out = (line: string) => lines.push(line);
    expect(await main(["packs"], { packs: async () => ({ applied: [] }) }, out)).toBe(0);
    const failing = async () => {
      throw Object.assign(new Error("no"), { code: "not-running" });
    };
    expect(await main(["pair", "x"], { pair: failing }, out)).toBe(1);
    expect(await main(["nope"], {}, out)).toBe(2);
    expect(lines.map((l) => JSON.parse(l))).toEqual([
      { ok: true, applied: [] },
      { ok: false, error: "not-running", message: "no" },
      expect.objectContaining({ ok: false, error: "usage" }),
    ]);
  });
});

describe("the password", () => {
  it("comes from the environment, or a file that is then deleted", () => {
    expect(readPassword({}, files({ env: "from-env" }))).toBe("from-env");
    expect(readPassword({}, files())).toBeUndefined();
    const deps = files();
    expect(readPassword({ password: "password-file", file: "/root/p" }, deps)).toBe("from-file");
    expect(deps.removed).toEqual(["/root/p"]);
    expect(readPassword({ password: "generate-password" }, files())).toBe("generate");
  });

  it("refuses a readable or outside file without deleting it", () => {
    const args = { password: "password-file", file: "/root/p" };
    const open = files({ fileMode: () => 0o100644 });
    expect(() => readPassword(args, open)).toThrow(/0600/);
    const outside = files({ realPath: () => "/tmp/p" });
    expect(() => readPassword(args, outside)).toThrow(/under \/root/);
    expect([...open.removed, ...outside.removed]).toEqual([]);
  });
});

describe("the environment", () => {
  it("sends every user install under /root", () => {
    const env = phoneEnv({ HOME: "/root", PATH: "/usr/bin" });
    expect(env.SHELL).toBe("/bin/bash");
    expect(env.JARVIS_PHONE).toBe("1");
    expect(env.NPM_CONFIG_PREFIX).toBe("/root/.npm-global");
    expect(env.PATH.split(":")).toContain("/root/go/bin");
    expect(phoneEnv(env).PATH).toBe(env.PATH);
  });
});

describe("pnpm's rc", () => {
  it("gets the copy setting once and keeps the user's", () => {
    expect(ensurePnpmCopy()).toBe("package-import-method=copy\n");
    expect(ensurePnpmCopy("a=1")).toBe("a=1\npackage-import-method=copy\n");
    expect(ensurePnpmCopy("package-import-method=hardlink\n")).toBeUndefined();
  });
});
