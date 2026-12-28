// The phone's own core puts the chosen packages in: from Debian, npm or PyPI, by plain name. It
// waits until the person said yes on the phone to exactly this list. What is in is recorded inside
// the image, not in the home folder: an update of the image forgets it, and they are put in again.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  isOwnPackage,
  type OwnPackage,
  type OwnPartState,
  PHONE_PACKS,
  type PackageSource,
  type PartsList,
  type PartsState,
  type PhonePack,
} from "@jarvis/wire";
import type { SecretRun } from "./phone-secrets-run.js";
import { PARTS_TARGET } from "./phone-setup-paths.js";

const RETRY_MS = 30 * 60_000;
const TIMEOUT_MS = 30 * 60_000;

const COMMANDS: Record<PackageSource, (name: string) => [string, string[]]> = {
  apt: (name) => ["apt-get", ["install", "-y", "--no-install-recommends", "--", name]],
  npm: (name) => ["npm", ["install", "--global", "--no-audit", "--no-fund", "--", name]],
  pypi: (name) => [
    "uv",
    ["pip", "install", "--system", "--break-system-packages", "--link-mode=copy", "--", name],
  ],
};

type Done = Record<string, { ok: boolean; at: number }>;
const idOf = ({ from, name }: OwnPackage) => `${from}:${name}`;

export function asList(value: unknown): PartsList {
  const { packs, own } = (value ?? {}) as { packs?: unknown; own?: unknown };
  return {
    packs: PHONE_PACKS.filter((pack: PhonePack) => Array.isArray(packs) && packs.includes(pack)),
    own: Array.isArray(own) ? own.filter(isOwnPackage).slice(0, 200) : [],
  };
}

export type PartsInstaller = ReturnType<typeof createPartsInstaller>;

export function createPartsInstaller(deps: {
  home: string;
  /** Inside the image: gone with it. */
  recordPath: string;
  env(): NodeJS.ProcessEnv;
  run: SecretRun;
  /** Once, after a round that installed anything. */
  finished?: (failed: number) => void;
  now?: () => number;
}) {
  const now = deps.now ?? Date.now;
  const listPath = join(deps.home, PARTS_TARGET);
  const acceptedPath = join(deps.home, ".config/jarvis/phone-parts-accepted.json");
  const started = now();
  let working: string | undefined;
  let going: Promise<void> | undefined;
  /** A list was accepted while another was going in. */
  let again = false;

  const json = async (path: string): Promise<unknown> => {
    try {
      return JSON.parse(await readFile(path, "utf8"));
    } catch {
      return undefined;
    }
  };
  const write = async (path: string, value: unknown) => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, JSON.stringify(value), { mode: 0o600 });
  };
  const wanted = async () => {
    const list = asList(await json(listPath));
    const key = createHash("sha256").update(JSON.stringify(list)).digest("hex");
    return { list, key, accepted: (await json(acceptedPath)) === key };
  };
  const done = async () => ((await json(deps.recordPath)) ?? {}) as Done;

  async function install(): Promise<void> {
    const { list, accepted } = await wanted();
    if (!accepted) return;
    const env = { ...deps.env(), DEBIAN_FRONTEND: "noninteractive" };
    let updated = false;
    let tried = 0;
    let failed = 0;
    for (const entry of list.own) {
      const id = idOf(entry);
      const last = (await done())[id];
      // Adding a pack stops Linux, which looks like a failure of what was being installed.
      const recent = last !== undefined && last.at >= started && now() - last.at < RETRY_MS;
      if (last?.ok || recent) continue;
      working = id;
      // The image carries no package lists.
      if (entry.from === "apt" && !updated) {
        // Linux may have been stopped half way through the last one.
        await deps.run("dpkg", ["--configure", "-a"], { env, timeoutMs: TIMEOUT_MS });
        await deps.run("apt-get", ["update"], { env, timeoutMs: TIMEOUT_MS });
        updated = true;
      }
      const [program, args] = COMMANDS[entry.from](entry.name);
      const { code } = await deps.run(program, args, { env, timeoutMs: TIMEOUT_MS });
      await write(deps.recordPath, { ...(await done()), [id]: { ok: code === 0, at: now() } });
      working = undefined;
      tried += 1;
      if (code !== 0) failed += 1;
    }
    if (tried > 0) deps.finished?.(failed);
  }

  function start(): Promise<void> {
    going ??= (async () => {
      do {
        again = false;
        await install().catch(() => undefined);
        working = undefined;
      } while (again);
      going = undefined;
    })();
    return going;
  }

  return {
    start,
    async state(): Promise<PartsState> {
      const { list, key, accepted } = await wanted();
      const record = await done();
      const stateOf = (id: string): OwnPartState =>
        working === id
          ? "installing"
          : record[id] === undefined
            ? "waiting"
            : record[id].ok
              ? "installed"
              : "failed";
      const own = list.own.map((entry) => ({ package: entry, state: stateOf(idOf(entry)) }));
      return { list, key, accepted, own };
    },
    /** False when the list changed since it was shown. */
    async accept(key: unknown): Promise<boolean> {
      const current = await wanted();
      if (key !== current.key) return false;
      await write(acceptedPath, current.key);
      // Asked by a person: a failed one is tried again at once.
      const record = await done();
      await write(
        deps.recordPath,
        Object.fromEntries(Object.entries(record).filter(([, entry]) => entry.ok)),
      );
      again = true;
      void start();
      return true;
    },
  };
}
