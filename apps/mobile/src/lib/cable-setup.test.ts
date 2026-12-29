import type { CablePart, PhoneSays } from "@jarvis/wire";
import { describe, expect, it, vi } from "vitest";
import { type NativeCable, createCableSetup } from "./cable-setup";
import type { PackName } from "./jarvis-phone";
import type { ThisPhoneState } from "./this-phone-controller";

const part = (name: CablePart["name"], letter: string, bytes = 100): CablePart => ({
  name,
  version: "1",
  sha256: letter.repeat(64),
  bytes,
  unpackedBytes: bytes * 3,
});
const BASE = part("base", "a");
const PHP = part("php", "b", 50);

function world(over: Partial<ThisPhoneState> = {}) {
  const said: PhoneSays[] = [];
  const here = new Map<string, number>();
  let out = false;
  let listener: (event: { kind: string; value: unknown }) => void = () => {};
  const native: NativeCable = {
    phone: () => ({ model: "Phone 1", android: "14" }),
    connect: async () => true,
    say: async (json) => {
      if (out) throw new Error("no laptop");
      said.push(JSON.parse(json));
    },
    expect: async (sha256) => {
      if (out) throw new Error("no laptop");
      return here.get(sha256) ?? 0;
    },
    have: async (sha256) => `/cache/cable/${sha256}.tar.gz`,
    clear: vi.fn(async () => {}),
    close: () => {},
    addListener: (_event, next) => {
      listener = next;
      return { remove: () => {} };
    },
  };
  let phoneState: ThisPhoneState = {
    loaded: true,
    linux: { status: "not-installed" },
    paired: false,
    keepRunning: false,
    packs: { installed: [], broken: [] },
    chosen: [],
    ...over,
  };
  const watching = new Set<(state: ThisPhoneState) => void>();
  const become = (next: Partial<ThisPhoneState>) => {
    phoneState = { ...phoneState, ...next };
    for (const watch of watching) watch(phoneState);
  };
  const phone = {
    get: () => phoneState,
    subscribe: (watch: (state: ThisPhoneState) => void) => {
      watching.add(watch);
      return () => watching.delete(watch);
    },
    load: async () => {},
    confirmOwner: vi.fn(async () => true),
    setUp: vi.fn(async () => {
      become({
        linux: { status: "installing", phase: "unpack", done: 5, total: 10, version: "1" },
      });
      become({ linux: { status: "running", version: "1" }, paired: true });
      return true;
    }),
    addPacks: vi.fn(async (packs: readonly { name: PackName }[]) => {
      for (const { name } of packs) {
        become({
          linux: {
            status: "installing",
            phase: "unpack",
            done: 1,
            total: 2,
            version: "1",
            pack: name,
          },
        });
      }
      become({ linux: { status: "running", version: "1" } });
      return true;
    }),
  };
  const setup = createCableSetup({ native, phone, app: "0.6.0", free: () => 1e9, log: () => {} });
  const steps: string[] = [];
  setup.subscribe((state) => steps.push(state.step));
  const hear = (message: unknown) => listener({ kind: "message", value: JSON.stringify(message) });
  const kinds = () => said.map((message) => message.t);
  return {
    setup,
    said,
    kinds,
    here,
    phone,
    native,
    steps,
    become,
    hear,
    hello: () => hear({ t: "hello", protocol: 1, id: "x", laptop: "Laptop" }),
    offer: (...parts: CablePart[]) => hear({ t: "offer", parts }),
    event: (kind: string, value: unknown = null) => listener({ kind, value }),
    pullOut() {
      out = true;
      listener({ kind: "closed", value: null });
    },
    plugIn() {
      out = false;
    },
  };
}
const until = (check: () => void) => vi.waitFor(check, { interval: 1 });

describe("setting this phone up over the cable", () => {
  it("answers the laptop's hello with what it is and has", () => {
    const w = world({
      linux: { status: "running", version: "1" },
      packs: { installed: ["php", "later"], broken: [] },
    });
    w.hello();
    expect(w.said).toEqual([
      {
        t: "hello",
        protocol: 1,
        id: "x",
        model: "Phone 1",
        android: "14",
        app: "0.6.0",
        freeBytes: 1e9,
        linux: { version: "1", packs: ["php"] },
      },
    ]);
  });

  it("asks the Mac at the other end to allow Linux, and no one when there is none", async () => {
    const w = world();
    expect(await w.setup.wake()).toBeUndefined();
    w.hello();
    const answer = w.setup.wake();
    await until(() => expect(w.kinds()).toContain("wake"));
    w.hear({ t: "woke", answer: "on" });
    expect(await answer).toBe("on");
    const cut = w.setup.wake();
    await until(() => expect(w.kinds().filter((kind) => kind === "wake")).toHaveLength(2));
    w.pullOut();
    expect(await cut).toBe("not-here");
    expect(await w.setup.wake()).toBeUndefined();
  });

  it("takes nothing before the person says yes", async () => {
    const w = world();
    w.hello();
    w.offer(BASE, PHP);
    expect(w.setup.get()).toEqual({
      step: "asking",
      laptop: "Laptop",
      parts: [BASE, PHP],
      bytes: 150,
      removes: [],
    });
    expect(w.kinds()).toEqual(["hello"]);
    w.setup.refuse();
    expect(w.kinds()).toEqual(["hello", "refused"]);
    expect(w.phone.setUp).not.toHaveBeenCalled();
  });

  it("copies everything first, then installs the system and the packs", async () => {
    const w = world();
    w.hello();
    w.offer(PHP, BASE);
    await w.setup.accept();
    await until(() => expect(w.said.at(-1)).toEqual({ t: "want", sha256: BASE.sha256, at: 0 }));
    w.event("copied", 60);
    expect(w.setup.get()).toMatchObject({ step: "copying", part: "base", done: 60, total: 150 });
    w.event("file", "/cache/cable/base");
    await until(() => expect(w.said.at(-1)).toEqual({ t: "want", sha256: PHP.sha256, at: 0 }));
    expect(w.phone.setUp).not.toHaveBeenCalled();
    w.event("copied", 10);
    expect(w.setup.get()).toMatchObject({ part: "php", done: 110 });
    w.event("file", "/cache/cable/php");
    await until(() => expect(w.setup.get().step).toBe("done"));
    expect(w.phone.setUp).toHaveBeenCalledWith(
      expect.objectContaining({ source: "file:///cache/cable/base", sha256: BASE.sha256 }),
      { unattended: true },
    );
    // One yes and one screen lock are enough for both.
    expect(w.phone.addPacks).toHaveBeenCalledWith(
      [{ name: "php", pack: expect.objectContaining({ source: "file:///cache/cable/php" }) }],
      { unattended: true },
    );
    expect(w.said).toContainEqual({
      t: "progress",
      part: "base",
      phase: "unpack",
      done: 5,
      total: 10,
    });
    // Told as soon as the next one begins, not all at the end.
    const baseIn = w.said.findIndex((m) => m.t === "installed" && m.part === "base");
    const phpOn = w.said.findIndex((m) => m.t === "progress" && m.part === "php");
    expect(baseIn).toBeGreaterThan(0);
    expect(baseIn).toBeLessThan(phpOn);
    expect(w.said.at(-1)).toEqual({ t: "ready" });
    expect(w.native.clear).toHaveBeenCalled();
  });

  it("goes on after the cable was out, without asking again", async () => {
    const w = world();
    w.hello();
    w.offer(BASE);
    await w.setup.accept();
    await until(() => expect(w.kinds()).toContain("want"));
    w.pullOut();
    expect(w.setup.get().step).toBe("waiting");
    w.plugIn();
    w.here.set(BASE.sha256, 40);
    w.hello();
    w.offer(BASE);
    await until(() => expect(w.said.at(-1)).toEqual({ t: "want", sha256: BASE.sha256, at: 40 }));
    expect(w.steps.filter((step) => step === "asking")).toHaveLength(1);
    w.event("file", "/cache/cable/base");
    await until(() => expect(w.setup.get().step).toBe("done"));
  });

  it("asks again for another offer than the accepted one", async () => {
    const w = world();
    w.hello();
    w.offer(BASE);
    await w.setup.accept();
    await until(() => expect(w.kinds()).toContain("want"));
    w.offer(BASE, PHP);
    expect(w.said.at(-1)).toMatchObject({ t: "failed" });
    expect(w.setup.get().step).toBe("copying");
  });

  it("asks for the screen lock at the yes, and copies nothing without it", async () => {
    const w = world();
    w.hello();
    w.offer(BASE);
    w.phone.confirmOwner.mockResolvedValueOnce(false);
    await w.setup.accept();
    expect(w.setup.get().step).toBe("asking");
    expect(w.kinds()).toEqual(["hello"]);

    // Two taps are one question.
    await Promise.all([w.setup.accept(), w.setup.accept()]);
    expect(w.phone.confirmOwner).toHaveBeenCalledTimes(2);
    expect(w.setup.get().step).toBe("copying");
  });

  it("takes the yes for what was on screen only", async () => {
    const w = world();
    w.hello();
    w.offer(BASE);
    w.phone.confirmOwner.mockImplementationOnce(async () => {
      w.offer(BASE, PHP);
      return true;
    });
    await w.setup.accept();
    expect(w.setup.get().step).toBe("asking");
    expect(w.kinds()).not.toContain("accepted");
  });

  it("skips what is already installed and what was copied before", async () => {
    const w = world({ linux: { status: "running", version: "1" }, paired: true });
    w.here.set(PHP.sha256, PHP.bytes);
    w.hello();
    w.offer(BASE, PHP);
    await w.setup.accept();
    await until(() => expect(w.setup.get().step).toBe("done"));
    expect(w.kinds()).not.toContain("want");
    expect(w.phone.setUp).not.toHaveBeenCalled();
    expect(w.phone.addPacks).toHaveBeenCalledWith(expect.anything(), { unattended: true });
  });

  it("finishes what an earlier try left before it says the phone is set up", async () => {
    const w = world({ linux: { status: "running", version: "1" }, paired: false });
    w.here.set(PHP.sha256, PHP.bytes);
    w.hello();
    w.offer(BASE, PHP);
    await w.setup.accept();
    await until(() => expect(w.said.at(-1)).toEqual({ t: "ready" }));
    expect(w.phone.setUp).toHaveBeenCalledWith(undefined, { unattended: true });

    w.become({ paired: false });
    w.phone.setUp.mockResolvedValue(false);
    w.offer(BASE);
    await w.setup.accept();
    await until(() => expect(w.setup.get().step).toBe("failed"));
    expect(w.said.at(-1)).toMatchObject({ t: "failed" });
  });

  it("says which packs a new system would come without", () => {
    const w = world({
      linux: { status: "running", version: "0" },
      packs: { installed: ["php", "go"], broken: [] },
    });
    w.hello();
    w.offer(BASE, PHP);
    expect(w.setup.get()).toMatchObject({ step: "asking", removes: ["go"] });
    // The same system only gains packs.
    w.become({ linux: { status: "running", version: "1" } });
    w.offer(BASE, PHP);
    expect(w.setup.get()).toMatchObject({ removes: [] });
  });

  it("tells the laptop why it failed", async () => {
    const w = world({ failure: { key: "thisPhone.fail.install", detail: "no\nspace" } });
    w.phone.setUp.mockResolvedValue(false);
    w.here.set(BASE.sha256, BASE.bytes);
    w.hello();
    w.offer(BASE);
    await w.setup.accept();
    await until(() => expect(w.setup.get().step).toBe("failed"));
    expect(w.said.at(-1)).toEqual({ t: "failed", reason: "no space" });
  });

  it("forgets the question when the laptop or the cable goes", () => {
    const w = world();
    w.hello();
    w.offer(BASE);
    w.hear({ t: "cancel" });
    expect(w.setup.get().step).toBe("none");
    w.offer(BASE);
    w.pullOut();
    expect(w.setup.get().step).toBe("none");
  });
});
