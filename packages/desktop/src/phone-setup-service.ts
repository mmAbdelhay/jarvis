// The laptop's half of "Set up a phone": builds the chosen parts and sends them over the cable. The
// window asks for the view again and again while it is open; nothing runs before it asks.
import {
  type CablePart,
  PHONE_PACKS,
  type PhonePartState,
  type PhoneSendState,
  type PhoneSetupView,
} from "@jarvis/wire";
import type { Handler, Origin } from "./dispatch.js";
import { type CableStep, setUpOverCable } from "./phone-cable/session.js";
import type { CableUsb } from "./phone-cable/usb.js";
import {
  type FinishedPart,
  type ImageBuilder,
  NoSpace,
  type PartName,
} from "./phone-image/build.js";

export type PhoneSetupChannel =
  | "phoneSetup:view"
  | "phoneSetup:build"
  | "phoneSetup:send"
  | "phoneSetup:cancel";

export type PhoneSetupService = ReturnType<typeof createPhoneSetup>;

const isPart = (value: unknown): value is PartName =>
  value === "base" || (PHONE_PACKS as readonly unknown[]).includes(value);

const stepOf = (told: CableStep): PhoneSendState =>
  told.step === "asking" ? { step: "asking", model: told.phone.model } : told;

export function createPhoneSetup(deps: {
  isPhone: boolean;
  builder: ImageBuilder;
  /** Opened on first use: the USB library is native code. */
  usb(): Promise<CableUsb>;
  laptop: string;
  log(line: string): void;
  send?: typeof setUpOverCable;
}) {
  const send = deps.send ?? setUpOverCable;
  let states = new Map<PartName, PhonePartState>();
  let parts: FinishedPart[] = [];
  let noSpace: number | undefined;
  let building: AbortController | undefined;
  let sending: AbortController | undefined;
  let sent: PhoneSendState | undefined;

  const own = (origin: Origin) => {
    if (deps.isPhone || origin.kind === "remote") throw new Error("phone setup: not allowed");
  };

  async function phones(): Promise<PhoneSetupView["phones"]> {
    // The library must not look for phones while one of them is being talked to.
    if (sending !== undefined) return [];
    try {
      return await (await deps.usb()).phones();
    } catch {
      deps.log("phone setup: USB cannot be read");
      return [];
    }
  }

  function build(names: PartName[]): void {
    if (building !== undefined || sending !== undefined) throw new Error("phone setup: busy");
    const run = new AbortController();
    building = run;
    states = new Map(names.map((name) => [name, { state: "waiting" }]));
    parts = [];
    noSpace = undefined;
    sent = undefined;
    void deps.builder
      .build(names, { signal: run.signal, told: (name, state) => states.set(name, state) })
      .then((finished) => {
        parts = finished;
      })
      .catch((error: unknown) => {
        if (run.signal.aborted) states = new Map();
        else if (error instanceof NoSpace) {
          noSpace = error.needs;
          states = new Map();
        } else {
          deps.log("phone setup: the build stopped");
          const detail = error instanceof Error ? error.message.slice(0, 300) : "";
          for (const [name, state] of states) {
            if (state.state !== "ready") states.set(name, { state: "failed", detail });
          }
        }
      })
      .finally(() => {
        building = undefined;
      });
  }

  function start(phone: string): void {
    if (building !== undefined || sending !== undefined) throw new Error("phone setup: busy");
    if (!parts.some((part) => part.name === "base")) throw new Error("phone setup: nothing built");
    const run = new AbortController();
    sending = run;
    sent = { step: "connecting" };
    void (async () => {
      const outcome = await send(await deps.usb(), {
        phone,
        laptop: deps.laptop,
        parts: parts.map((part) => ({ ...part }) satisfies CablePart & { path: string }),
        signal: run.signal,
        told: (step) => {
          sent = stepOf(step);
        },
      });
      sent = outcome.ok
        ? { step: "ready" }
        : {
            step: "stopped",
            why: outcome.why === "usb" ? outcome.code : outcome.why,
            ...("detail" in outcome && outcome.detail ? { detail: outcome.detail } : {}),
          };
    })()
      .catch((error: unknown) => {
        const detail = error instanceof Error ? error.message.slice(0, 300) : "";
        sent = { step: "stopped", why: "failed", detail };
      })
      .finally(() => {
        sending = undefined;
      });
  }

  const handlers: Record<PhoneSetupChannel, Handler> = {
    "phoneSetup:view": async (_args, origin): Promise<PhoneSetupView> => {
      own(origin);
      return {
        catalog: await deps.builder.catalog(),
        phones: await phones(),
        build: {
          running: building !== undefined,
          parts: [...states].map(([name, state]) => ({ name, state })),
          ...(noSpace === undefined ? {} : { noSpace }),
        },
        ...(sent === undefined ? {} : { send: sent }),
      };
    },
    "phoneSetup:build": ([names], origin) => {
      own(origin);
      if (!Array.isArray(names) || !names.every(isPart)) throw new Error("phone setup: bad parts");
      build([...new Set<PartName>(["base", ...names])]);
    },
    "phoneSetup:send": ([phone], origin) => {
      own(origin);
      if (typeof phone !== "string") throw new Error("phone setup: bad phone");
      start(phone);
    },
    "phoneSetup:cancel": (_args, origin) => {
      own(origin);
      building?.abort();
      sending?.abort();
    },
  };
  return {
    handlers,
    stop() {
      building?.abort();
      sending?.abort();
    },
  };
}
