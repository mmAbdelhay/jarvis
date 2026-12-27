// The phone installs an account's plugins by itself once its list has arrived: one account at a
// time, in the background, and again only when the list changed or the last try failed a while ago.
import { createHash } from "node:crypto";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import type { PhoneAccount } from "@jarvis/wire";
import type { SecretRun } from "./phone-secrets-run.js";
import { SETUP_DIR } from "./phone-setup-paths.js";

const RETRY_MS = 30 * 60_000;
const TIMEOUT_MS = 20 * 60_000;

type Done = Record<string, { sha256: string; ok: boolean; at: number }>;
export type PluginInstaller = ReturnType<typeof createPluginInstaller>;

export function createPluginInstaller(deps: {
  home: string;
  env(): NodeJS.ProcessEnv;
  run: SecretRun;
  /** Around the work: what it changes in the accounts' settings is not the person's doing. */
  during?: (work: () => Promise<void>) => Promise<void>;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const dir = join(deps.home, SETUP_DIR, "plugins");
  const recordPath = join(deps.home, SETUP_DIR, "plugins-done.json");
  let working: string | undefined;
  let going: Promise<void> | undefined;

  const load = async (): Promise<Done> => {
    try {
      return JSON.parse(await readFile(recordPath, "utf8")) as Done;
    } catch {
      return {};
    }
  };
  const lists = async () => {
    const files = (await readdir(dir).catch(() => [])).filter((name) => name.endsWith(".sh"));
    return Promise.all(
      files.sort().map(async (name) => ({
        id: basename(name, ".sh"),
        path: join(dir, name),
        sha256: createHash("sha256")
          .update(await readFile(join(dir, name)))
          .digest("hex"),
      })),
    );
  };

  async function install(): Promise<void> {
    for (const list of await lists()) {
      const last = (await load())[list.id];
      if (last?.sha256 === list.sha256 && (last.ok || now() - last.at < RETRY_MS)) continue;
      working = list.id;
      let code = 1;
      await (deps.during ?? ((work) => work()))(async () => {
        ({ code } = await deps.run("sh", [list.path], {
          env: deps.env(),
          timeoutMs: TIMEOUT_MS,
        }));
      });
      const done = {
        ...(await load()),
        [list.id]: { sha256: list.sha256, ok: code === 0, at: now() },
      };
      await writeFile(recordPath, JSON.stringify(done), { mode: 0o600 });
      working = undefined;
    }
  }

  return {
    /** Returns at once; the work goes on. */
    start(): Promise<void> {
      going ??= install()
        .catch(() => undefined)
        .finally(() => {
          going = undefined;
          working = undefined;
        });
      return going;
    },
    async states(): Promise<Record<string, NonNullable<PhoneAccount["plugins"]>>> {
      const done = await load();
      const states: Record<string, NonNullable<PhoneAccount["plugins"]>> = {};
      for (const { id, sha256 } of await lists()) {
        const last = done[id];
        if (working === id) states[id] = "installing";
        else if (last?.sha256 !== sha256) states[id] = "waiting";
        else states[id] = last.ok ? "installed" : "failed";
      }
      return states;
    },
  };
}
