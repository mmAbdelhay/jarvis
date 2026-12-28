import { describe, expect, it } from "vitest";
import { cloneCommand, terminalProject, typeInTerminal } from "./phone-terminal";
import type { RpcResult } from "./rpc-client";

function core(projects: unknown) {
  const calls: [string, unknown[]][] = [];
  return {
    calls,
    async call(channel: string, args: unknown[]): Promise<RpcResult> {
      calls.push([channel, args]);
      if (channel === "projects:list") return { ok: true, value: projects };
      return { ok: true, value: { ok: true, value: "tab-1" } };
    },
  };
}

describe("a terminal on this phone", () => {
  it("uses the starter project, else the first one", async () => {
    expect(await terminalProject(core([{ name: "app" }, { name: "phone" }]))).toBe("phone");
    expect(await terminalProject(core([{ name: "app" }]))).toBe("app");
    expect(await terminalProject(core([]))).toBeUndefined();
  });

  it("types the command and leaves enter to the owner", async () => {
    const c = core([{ name: "phone" }]);
    expect(await typeInTerminal(c, "gh auth login")).toEqual({ ok: true, tabId: "tab-1" });
    expect(c.calls.slice(1)).toEqual([
      ["terminal:open", ["phone"]],
      ["terminal:input", ["tab-1", "gh auth login"]],
    ]);
  });
});

describe("a command that could not be typed", () => {
  it("is a failure, not an empty terminal", async () => {
    const c = core([{ name: "phone" }]);
    const cut = {
      call: async (channel: string, args: unknown[]): Promise<RpcResult> =>
        channel === "terminal:input"
          ? { ok: false, error: { kind: "offline" } }
          : c.call(channel, args),
    };
    expect(await typeInTerminal(cut, "gh auth login")).toMatchObject({ ok: false });
  });
});

describe("the clone command", () => {
  it("names the account, chosen or active, so this clone alone uses it", () => {
    expect(cloneCommand("me/app", "", "work-me")).toBe(
      "jarvis-phone project clone --account work-me me/app",
    );
    // The active one is passed too: which one is active can change later.
    expect(cloneCommand("me/app", "site", "Me")).toBe(
      "jarvis-phone project clone --account Me me/app site",
    );
  });

  it("takes a company-managed account, as its name and as an owner", () => {
    expect(cloneCommand("sam_acme/app", "", "sam_acme")).toBe(
      "jarvis-phone project clone --account sam_acme sam_acme/app",
    );
  });

  it("names none when none is known", () => {
    expect(cloneCommand("me/app", "", undefined)).toBe("jarvis-phone project clone me/app");
  });

  it("refuses a login the shell could read as more", () => {
    for (const login of ["", "-x", "a b", "me;id", "$(id)", "a".repeat(40)]) {
      expect(cloneCommand("me/app", "", login)).toBeUndefined();
    }
  });

  it("takes a repository and a name that cannot carry anything else", () => {
    expect(cloneCommand("me/app", "")).toBe("jarvis-phone project clone me/app");
    expect(cloneCommand(" me/my.app ", "site")).toBe("jarvis-phone project clone me/my.app site");
    expect(cloneCommand("https://github.com/me/app", "")).toBe(
      "jarvis-phone project clone https://github.com/me/app",
    );
    for (const repo of ["me", "me/app; rm -rf /", "me/app name", "-x/app", "me/$(id)"]) {
      expect(cloneCommand(repo, "")).toBeUndefined();
    }
    for (const name of ["a b", "-x", "a;b", ".."])
      expect(cloneCommand("me/app", name)).toBeUndefined();
  });
});
