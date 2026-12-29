// The phone's half of setting it up over the USB cable (packages/wire/src/phone-cable.ts): answers
// the laptop, shows what it offers, and only after a yes here takes the files and installs them.
// A cable that comes out loses nothing: the same offer goes on without asking again.
import {
  type AppleWake,
  CABLE_PROTOCOL,
  type CablePart,
  type LaptopSays,
  parseLaptopSays,
  type PhoneSays,
} from "@jarvis/wire";
import { type ImageSpec, type PackName, isPackName } from "./jarvis-phone";
import type { ThisPhoneController, ThisPhoneState } from "./this-phone-controller";

export type NativeCable = {
  phone(): { model: string; android: string };
  connect(): Promise<boolean>;
  say(json: string): Promise<void>;
  /** From which byte the phone goes on; all of them when the file is here. */
  expect(sha256: string, bytes: number): Promise<number>;
  have(sha256: string, bytes: number): Promise<string>;
  clear(): Promise<void>;
  close(): void;
  addListener(
    event: "onCable",
    listener: (event: { kind: string; value: unknown }) => void,
  ): { remove(): void };
};

export type CableSetupState =
  | { step: "none" }
  | { step: "connected"; laptop: string }
  | {
      step: "asking";
      laptop: string;
      parts: CablePart[];
      bytes: number;
      /** Packs on the phone that a new system comes without. */
      removes: PackName[];
    }
  | {
      step: "copying";
      laptop: string;
      part: CablePart["name"];
      /** Over all parts, so the bar never goes back. */
      done: number;
      total: number;
    }
  | { step: "installing"; laptop: string; part: CablePart["name"] }
  /** The cable is out in the middle of it. */
  | { step: "waiting"; laptop: string }
  | { step: "done"; laptop: string }
  | { step: "failed"; laptop: string; reason: string };

export type CableSetup = ReturnType<typeof createCableSetup>;

const keyOf = (parts: readonly CablePart[]) => parts.map((part) => part.sha256).join();

export function createCableSetup(deps: {
  native: NativeCable;
  phone: Pick<
    ThisPhoneController,
    "get" | "subscribe" | "load" | "setUp" | "addPacks" | "confirmOwner"
  >;
  app: string;
  free(): number;
  log(line: string): void;
}) {
  const { native, phone } = deps;
  const listeners = new Set<(state: CableSetupState) => void>();
  let state: CableSetupState = { step: "none" };
  let laptop = "";
  let offered: CablePart[] = [];
  /** The offer the person said yes to. */
  let accepted: string | undefined;
  let copying: { part: CablePart; before: number } | undefined;
  let arrived: ((path: string) => void) | undefined;
  let working = false;
  let confirming = false;
  let woke: ((answer: AppleWake) => void) | undefined;

  const set = (next: CableSetupState) => {
    state = next;
    for (const listener of [...listeners]) listener(state);
  };
  const say = (message: PhoneSays) => native.say(JSON.stringify(message)).catch(() => undefined);
  const busy = () => working || state.step === "copying" || state.step === "installing";
  const total = () => offered.reduce((n, part) => n + part.bytes, 0);

  function has(part: CablePart): boolean {
    const { linux, packs } = phone.get();
    if (!("version" in linux) || linux.version !== part.version) return false;
    return part.name === "base" || packs.installed.includes(part.name);
  }

  /** A new system starts without packs, so those that are not offered would be gone. */
  function removes(): PackName[] {
    const base = offered.find((part) => part.name === "base");
    if (base === undefined || has(base)) return [];
    return phone
      .get()
      .packs.installed.filter(isPackName)
      .filter((name) => !offered.some((part) => part.name === name));
  }

  /** The file, copied over the cable unless it is here. Waits through a cable that comes out. */
  async function bring(part: CablePart, before: number): Promise<string> {
    copying = { part, before };
    set({ step: "copying", laptop, part: part.name, done: before, total: total() });
    const done = new Promise<string>((resolve) => {
      arrived = resolve;
    });
    await want();
    const path = await done;
    copying = undefined;
    arrived = undefined;
    return path;
  }

  async function want(): Promise<void> {
    if (copying === undefined) return;
    const { sha256, bytes } = copying.part;
    let at: number;
    try {
      at = await native.expect(sha256, bytes);
    } catch {
      // No cable right now: asked again when it is back.
      return;
    }
    if (at >= bytes) arrived?.(await native.have(sha256, bytes));
    else await say({ t: "want", sha256, at });
  }

  async function install(): Promise<void> {
    if (working) return;
    working = true;
    const unsubscribe = phone.subscribe(tell);
    try {
      await phone.load();
      const parts = [...offered].sort(
        (a, b) => Number(b.name === "base") - Number(a.name === "base"),
      );
      const ready: { part: CablePart; image: ImageSpec }[] = [];
      let before = 0;
      for (const part of parts) {
        if (!has(part)) {
          const source = `file://${await bring(part, before)}`;
          const { sha256, version, unpackedBytes } = part;
          ready.push({ part, image: { source, sha256, version, unpackedBytes } });
        }
        before += part.bytes;
      }
      // The screen lock was asked for at the yes: minutes later nobody may be there.
      const how = { unattended: true };
      const base = ready.find(({ part }) => part.name === "base");
      const packs = ready.filter(({ part }) => part.name !== "base");
      if (base !== undefined) {
        set({ step: "installing", laptop, part: "base" });
        if (!(await phone.setUp(base.image, how))) throw new Error(why());
      }
      if (packs.length > 0) {
        const named = packs.map(({ part, image }) => ({
          name: part.name as PackName,
          pack: image,
        }));
        if (!(await phone.addPacks(named, how))) throw new Error(why());
      }
      // An earlier try may have put the system in and failed after it: here is not yet set up.
      const now = phone.get();
      if (!now.paired || now.linux.status !== "running") {
        if (!(await phone.setUp(undefined, how))) throw new Error(why());
      }
      for (const part of parts) await say({ t: "installed", part: part.name });
      await native.clear().catch(() => undefined);
      accepted = undefined;
      set({ step: "done", laptop });
      await say({ t: "ready" });
    } catch (error) {
      const reason = (error instanceof Error ? error.message : "")
        .replace(/\s+/g, " ")
        .slice(0, 300);
      deps.log("phone setup over the cable failed");
      set({ step: "failed", laptop, reason });
      await say({ t: "failed", reason });
    } finally {
      unsubscribe();
      copying = undefined;
      working = false;
    }
  }

  const why = () => phone.get().failure?.detail ?? "";

  /** Passes the phone's own install progress on to the laptop. */
  function tell({ linux }: ThisPhoneState): void {
    if (linux.status !== "installing" || linux.phase === "download") return;
    const part = (linux.pack ?? "base") as CablePart["name"];
    if (!offered.some(({ name }) => name === part)) return;
    if (state.step !== "installing" || state.part !== part) {
      // They go in one after the other: the one before is in.
      if (state.step === "installing") void say({ t: "installed", part: state.part });
      set({ step: "installing", laptop, part });
    }
    const { phase, done } = linux;
    void say({ t: "progress", part, phase, done: Math.round(done), total: linux.total ?? 0 });
  }

  function heard(message: LaptopSays): void {
    switch (message.t) {
      case "hello": {
        const { linux, packs } = phone.get();
        laptop = message.laptop;
        void say({
          t: "hello",
          protocol: CABLE_PROTOCOL,
          id: message.id,
          ...native.phone(),
          app: deps.app,
          freeBytes: Math.max(0, Math.floor(deps.free())),
          linux:
            linux.status === "unsupported"
              ? null
              : {
                  version: "version" in linux ? linux.version : null,
                  packs: packs.installed.filter(isPackName),
                },
        });
        if (!busy() && state.step !== "waiting") set({ step: "connected", laptop });
        break;
      }
      case "offer":
        // The laptop says it again after the cable was out.
        if (working && accepted === keyOf(message.parts)) {
          void say({ t: "accepted" });
          if (copying !== undefined) {
            const { part, before } = copying;
            set({ step: "copying", laptop, part: part.name, done: before, total: total() });
            void want();
          }
          break;
        }
        if (working) {
          void say({ t: "failed", reason: "The phone is still installing something else" });
          break;
        }
        offered = message.parts;
        set({ step: "asking", laptop, parts: offered, bytes: total(), removes: removes() });
        break;
      case "cancel":
        // What is being unpacked finishes: half a system would be worse.
        if (state.step === "asking" || state.step === "connected") set({ step: "none" });
        break;
      case "woke":
        woke?.(message.answer);
        break;
      case "file":
        break;
    }
  }

  native.addListener("onCable", ({ kind, value }) => {
    if (kind === "message" && typeof value === "string") {
      let message: LaptopSays | undefined;
      try {
        message = parseLaptopSays(JSON.parse(value));
      } catch {
        message = undefined;
      }
      if (message !== undefined) heard(message);
    } else if (kind === "copied" && copying !== undefined && typeof value === "number") {
      const { part, before } = copying;
      set({ step: "copying", laptop, part: part.name, done: before + value, total: total() });
    } else if (kind === "file" && typeof value === "string") arrived?.(value);
    else if (kind === "closed") {
      woke?.("not-here");
      if (copying !== undefined) set({ step: "waiting", laptop });
      else if (state.step === "asking" || state.step === "connected") set({ step: "none" });
    }
  });

  return {
    get: () => state,
    subscribe(listener: (state: CableSetupState) => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** When the app opens or comes to the front: Android starts it for the cable. */
    async look(): Promise<void> {
      await phone.load();
      await native.connect().catch(() => false);
    },
    /** iPhone and iPad: the Mac at the other end allows Linux. undefined: there is none. */
    async wake(): Promise<AppleWake | undefined> {
      if (!working && state.step !== "connected") return undefined;
      const answer = new Promise<AppleWake>((resolve) => {
        woke = resolve;
      });
      try {
        await native.say(JSON.stringify({ t: "wake" } satisfies PhoneSays));
      } catch {
        return undefined;
      }
      return answer.finally(() => {
        woke = undefined;
      });
    },
    async accept(): Promise<void> {
      if (state.step !== "asking" || confirming) return;
      const offer = keyOf(offered);
      confirming = true;
      const passed = await phone.confirmOwner();
      confirming = false;
      // Another offer may have come in under the question.
      if (!passed || state.step !== "asking" || keyOf(offered) !== offer) return;
      accepted = offer;
      void say({ t: "accepted" });
      void install();
    },
    refuse(): void {
      if (state.step !== "asking") return;
      set({ step: "connected", laptop });
      void say({ t: "refused" });
    },
    dismiss(): void {
      if (state.step === "done" || state.step === "failed") set({ step: "none" });
    },
  };
}
