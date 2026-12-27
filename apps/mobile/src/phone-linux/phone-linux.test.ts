import { describe, expect, it, test, vi } from "vitest";
import {
  type NativePhoneLinux,
  createPhoneLinux,
  parsePacks,
  parseRunResult,
  parseState,
} from "./phone-linux";

function fakeNative(supported = true) {
  const remove = vi.fn();
  return {
    remove_: remove,
    native: {
      isSupported: vi.fn(() => supported),
      state: vi.fn(() => ({ status: "stopped", version: "1" })),
      install: vi.fn(async () => {}),
      installPack: vi.fn(async () => {}),
      packs: vi.fn(() => ({ go: "installed", php: "broken" })),
      cancelInstall: vi.fn(),
      start: vi.fn(async () => {}),
      stop: vi.fn(async () => {}),
      run: vi.fn(async () => ({ exitCode: 0, output: "ok", truncated: false, timedOut: false })),
      remove: vi.fn(async () => {}),
      addListener: vi.fn((_event: "onStateChange", listener: (state: unknown) => void) => {
        listener({ status: "running", version: "1" });
        return { remove };
      }),
    } satisfies NativePhoneLinux,
  };
}

describe("parseState", () => {
  test("keeps each of the plan's states", () => {
    expect(parseState({ status: "not-installed" })).toEqual({ status: "not-installed" });
    for (const status of ["stopped", "starting", "running"]) {
      expect(parseState({ status, version: "2" })).toEqual({ status, version: "2" });
    }
    expect(parseState({ status: "failed", code: "killed", reason: "why" })).toEqual({
      status: "failed",
      code: "killed",
      reason: "why",
      version: null,
    });
  });

  test("says when it was the person who stopped it", () => {
    expect(parseState({ status: "stopped", version: "2", byPerson: true })).toEqual({
      status: "stopped",
      version: "2",
      byPerson: true,
    });
    expect(parseState({ status: "running", version: "2", byPerson: true })).toEqual({
      status: "running",
      version: "2",
    });
  });

  test("turns an unknown total into null", () => {
    expect(parseState({ status: "installing", phase: "unpack", done: 0, total: -1 })).toEqual({
      status: "installing",
      phase: "unpack",
      done: 0,
      total: null,
      version: null,
    });
  });

  test("never reads nonsense as a healthy state", () => {
    expect(parseState(null).status).toBe("failed");
    expect(parseState({ status: "great" }).status).toBe("failed");
  });
});

test("parseRunResult treats a missing exit code as failure", () => {
  expect(parseRunResult({}).exitCode).toBe(-1);
});

describe("createPhoneLinux", () => {
  test.each([
    ["no module", null],
    ["another processor", fakeNative(false).native],
  ])("%s: unsupported, and safe to call", async (_name, native) => {
    const linux = createPhoneLinux(native);
    expect(linux.supported).toBe(false);
    expect(linux.state()).toEqual({ status: "unsupported" });
    linux.subscribe(() => {})();
    linux.cancelInstall();
    await linux.stop();
    await linux.remove({ userData: true });
    for (const call of [
      linux.install({ source: "/a", sha256: "x", version: "1" }),
      linux.start("node"),
      linux.run("true", 1000),
    ]) {
      await expect(call).rejects.toMatchObject({ code: "ERR_PHONE_LINUX_UNSUPPORTED" });
    }
  });

  test("keeps the user's work unless asked to delete it", async () => {
    const { native } = fakeNative();
    const linux = createPhoneLinux(native);
    await linux.remove();
    await linux.remove({ userData: true });
    expect(native.remove.mock.calls).toEqual([[false], [true]]);
  });

  test("passes calls on and parses what comes back", async () => {
    const { native, remove_ } = fakeNative();
    const linux = createPhoneLinux(native);
    const seen: string[] = [];
    linux.subscribe((state) => seen.push(state.status))();
    expect(seen).toEqual(["running"]);
    expect(remove_).toHaveBeenCalled();
    await linux.install({ source: "/a", sha256: "b", version: "1" });
    expect(native.install).toHaveBeenCalledWith("/a", "b", "1", 0);
    await linux.start("node");
    expect(native.start).toHaveBeenCalledWith("node", [], {});
    expect((await linux.run("true", 5)).output).toBe("ok");
  });
});

describe("packs", () => {
  it("counts anything not plainly installed as broken", () => {
    expect(parsePacks({ go: "installed", php: "broken", browser: 7 })).toEqual({
      installed: ["go"],
      broken: ["php", "browser"],
    });
    expect(parsePacks(undefined)).toEqual({ installed: [], broken: [] });
  });

  it("hands a pack to the native side, and has none where there is no Linux", async () => {
    const { native } = fakeNative();
    const request = { name: "go", source: "/a", sha256: "b", version: "1", applyCommand: "x" };
    await createPhoneLinux(native).installPack(request);
    expect(native.installPack).toHaveBeenCalledWith("go", "/a", "b", "1", 0, "x");
    expect(createPhoneLinux(null).packs()).toEqual({ installed: [], broken: [] });
  });
});
