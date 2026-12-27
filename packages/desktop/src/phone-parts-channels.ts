// The `parts:*` channels. All but the last two are the laptop's own window (phone-parts-choices.ts checks
// that); the last two are the app talking to the phone's own core.
import type { Handler, Origin } from "./dispatch.js";
import type { PartsChoicesStore } from "./phone-parts-choices.js";
import type { PartsInstaller } from "./phone-parts-install.js";

export type PartsChannel =
  | "parts:view"
  | "parts:find"
  | "parts:save"
  | "parts:ask"
  | "parts:talk"
  | "parts:cancel"
  | "parts:state"
  | "parts:accept";

export function createPartsHandlers(deps: {
  isPhone: boolean;
  choices: PartsChoicesStore;
  installer: PartsInstaller;
}): Record<PartsChannel, Handler> {
  const onPhone = (origin: Origin) => {
    if (!deps.isPhone || origin.kind !== "remote") throw new Error("parts: not allowed");
  };
  return {
    "parts:view": (_args, origin) => deps.choices.view(origin),
    "parts:find": ([input], origin) => deps.choices.find(origin, input),
    "parts:save": ([choices], origin) => deps.choices.save(origin, choices),
    "parts:ask": ([input], origin) => deps.choices.ask(origin, input),
    "parts:talk": ([input], origin) => deps.choices.talk(origin, input),
    "parts:cancel": (_args, origin) => deps.choices.cancel(origin),
    "parts:state": (_args, origin) => {
      onPhone(origin);
      return deps.installer.state();
    },
    "parts:accept": async ([key], origin) => {
      onPhone(origin);
      return { ok: await deps.installer.accept(key) };
    },
  };
}
