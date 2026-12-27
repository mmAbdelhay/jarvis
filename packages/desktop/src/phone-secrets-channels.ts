// The `secrets:*` channels. The first four change or show the choices and answer this computer's
// window only; the next three answer a signed-in phone app; the rest are the phone's own core.
// An answer's reason is one of a few fixed words: nothing read from disk or a tool goes in it.
import type { PhoneAccount } from "@jarvis/wire";
import type { Handler, Origin } from "./dispatch.js";
import type { SecretsSource } from "./phone-secrets-source.js";
import { phoneSshKey, SecretRefused, type SecretsStore } from "./phone-secrets-store.js";

export type SecretsChannel =
  | "secrets:view"
  | "secrets:setProject"
  | "secrets:setSignins"
  | "secrets:setTerminal"
  | "secrets:accounts"
  | "secrets:forget"
  | "secrets:manifest"
  | "secrets:read"
  | "secrets:ack"
  | "secrets:state"
  | "secrets:put"
  | "secrets:drop"
  | "secrets:keep"
  | "secrets:note"
  | "secrets:sshKey";

export function createSecretsHandlers(deps: {
  isPhone: boolean;
  source: SecretsSource;
  store: SecretsStore;
  home: string;
  env(): NodeJS.ProcessEnv;
  /** The phone's "Accounts". */
  accounts?: () => Promise<PhoneAccount[]>;
  /** The end of a sync on the phone: what arrived can be put to work. */
  synced?: () => void;
}): Record<SecretsChannel, Handler> {
  const answer = async (work: () => Promise<object>): Promise<object> => {
    try {
      return { ok: true, ...(await work()) };
    } catch (error) {
      return { ok: false, reason: error instanceof SecretRefused ? error.message : "failed" };
    }
  };

  /** Only the app paired with the phone's own core: never a window, never a laptop. */
  const onPhone =
    (work: (args: readonly unknown[]) => Promise<object>): Handler =>
    (args, origin: Origin) => {
      if (!deps.isPhone || origin.kind !== "remote") throw new Error("secrets: not allowed");
      return answer(() => work(args));
    };

  const { source, store } = deps;
  return {
    "secrets:view": (_args, origin) => source.view(origin),
    "secrets:setProject": ([project, patch], origin) => source.setProject(origin, project, patch),
    "secrets:setSignins": ([patch], origin) => source.setSignins(origin, patch),
    "secrets:setTerminal": ([patch], origin) => source.setTerminal(origin, patch),
    "secrets:accounts": onPhone(async () => ({ accounts: (await deps.accounts?.()) ?? [] })),
    "secrets:forget": ([deviceId], origin) => source.forget(origin, deviceId),
    "secrets:manifest": (_args, origin) => answer(() => source.manifest(origin)),
    "secrets:read": ([id], origin) =>
      answer(async () => {
        const content = await source.read(origin, id);
        if (content === null) throw new SecretRefused("not-found");
        return content;
      }),
    "secrets:ack": ([held], origin) => answer(() => source.ack(origin, held)),
    "secrets:state": onPhone(([name]) => store.state(name)),
    "secrets:put": onPhone(([input]) => store.put(input)),
    "secrets:drop": onPhone(([name, ids, force]) => store.drop(name, ids, force)),
    "secrets:keep": onPhone(([name, id]) => store.keep(name, id)),
    "secrets:note": onPhone(async ([name, logins]) => {
      const noted = await store.note(name, logins);
      deps.synced?.();
      return noted;
    }),
    "secrets:sshKey": onPhone(async () => ({ key: await phoneSshKey(deps.home, deps.env()) })),
  };
}
