import { describe, expect, it } from "vitest";
import { PHONE_PORT, setup } from "./setup.mjs";

/** A daemon and its config file, as far as setup can see them. */
function fake({
  file,
  hasPassword = false,
  running = false,
  bridgeAfter = 0,
}: {
  file?: string;
  hasPassword?: boolean;
  running?: boolean;
  /** Questions the bridge is still starting for: the core then answers as if it had none. */
  bridgeAfter?: number;
} = {}) {
  const state = {
    file,
    up: running,
    stopped: false,
    password: hasPassword ? "old" : undefined,
    saves: 0,
    config: {
      projects: { mine: "/root/mine" },
      remote: { enabled: false, bindAddress: "127.0.0.1", port: 7717, web: { enabled: false } },
    } as Record<string, unknown> & { remote: Record<string, unknown> },
  };
  const client = {
    async invoke(channel: string, args: unknown[]) {
      if (channel.startsWith("remote:") && bridgeAfter-- > 0) {
        return channel === "remote:ownerStatus"
          ? { hasPassword: false }
          : { ok: false, code: "unavailable" };
      }
      if (channel === "settings:read") return structuredClone(state.config);
      if (channel === "settings:save") {
        state.saves++;
        state.config = args[0] as typeof state.config;
        state.file = JSON.stringify({ remote: state.config.remote });
        return { ok: true };
      }
      if (channel === "remote:ownerStatus") return { hasPassword: state.password !== undefined };
      if (channel === "remote:setOwnerPassword") {
        if ((args[1] as string).length < 8) return { ok: false, code: "too-short" };
        state.password = args[1] as string;
        return { ok: true };
      }
      throw new Error(channel);
    },
    close() {},
  };
  const deps = {
    connect: async () => {
      if (!state.up) throw Object.assign(new Error("down"), { code: "ENOENT" });
      return client;
    },
    startDaemon: async () => {
      state.up = true;
      state.file ??= "{}";
      return async () => {
        state.up = false;
        state.stopped = true;
      };
    },
    readConfigText: () => state.file,
    parseYaml: (text: string) => JSON.parse(text),
    randomPassword: () => "generated-password",
    createStarter: () => "/root/projects/phone",
    sleep: async () => undefined,
  };
  return { state, deps };
}

describe("setup", () => {
  it("turns on the phone's bridge on a first start and stops what it started", async () => {
    const { state, deps } = fake();
    const result = await setup({ password: "generate" }, deps);
    expect(result).toEqual({
      created: true,
      configured: true,
      remote: { enabled: true, bindAddress: "127.0.0.1", port: PHONE_PORT },
      password: "set",
      generatedPassword: "generated-password",
    });
    expect(state.config.remote).toMatchObject({
      tailnet: { enabled: false },
      web: { enabled: false },
    });
    expect(state.config.projects).toEqual({ mine: "/root/mine" });
    expect(state.stopped).toBe(true);
    expect(PHONE_PORT).not.toBe(7717);
  });

  it("changes nothing the second time", async () => {
    const { state, deps } = fake({
      file: JSON.stringify({ remote: { enabled: false } }),
      hasPassword: true,
      running: true,
    });
    const result = await setup({ password: "another-password" }, deps);
    expect(result).toMatchObject({ created: false, configured: false, password: "kept" });
    expect(state.saves).toBe(0);
    expect(state.password).toBe("old");
    // It was already running, so it is left running.
    expect(state.stopped).toBe(false);
  });

  it("waits for a bridge that is still starting, and then finds the password it kept", async () => {
    const { state, deps } = fake({
      file: JSON.stringify({ remote: {} }),
      hasPassword: true,
      bridgeAfter: 6,
    });
    const result = await setup({ password: "another-password" }, deps);
    expect(result.password).toBe("kept");
    expect(state.password).toBe("old");
  });

  it("gives up on a bridge that never comes", async () => {
    const { state, deps } = fake({ file: JSON.stringify({ remote: {} }), bridgeAfter: 1e6 });
    await expect(setup({ password: "a-password" }, deps)).rejects.toThrow("unavailable");
    expect(state.stopped).toBe(true);
  });

  it("adds a starter project only when there is none at all", async () => {
    const { state, deps } = fake({ file: JSON.stringify({ remote: {} }) });
    state.config.projects = {};
    expect(await setup({}, deps)).toMatchObject({ configured: false, project: "phone" });
    expect(state.config.projects).toEqual({ phone: "/root/projects/phone" });
    // The user's remote settings are not touched on the way.
    expect(state.config.remote).toMatchObject({ enabled: false, port: 7717 });
    state.config.projects = { other: "/root/projects/other" };
    expect(await setup({}, deps)).not.toHaveProperty("project");
    expect(state.config.projects).toEqual({ other: "/root/projects/other" });
  });

  it("reports a refused password and still stops the daemon", async () => {
    const { state, deps } = fake();
    await expect(setup({ password: "short" }, deps)).rejects.toMatchObject({
      code: "password-refused",
    });
    expect(state.stopped).toBe(true);
    expect(await setup({}, deps)).toMatchObject({ configured: false, password: "missing" });
  });
});
