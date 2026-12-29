// Apple's own command line tools: what they are asked, and what their answers mean. Nothing here
// opens Xcode's window, and the Apple password never passes through Jarvis.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApplePlugged, AppleProblem, AppleTeam } from "@jarvis/wire";

/** The code of a tool that was stopped before it answered, as `timeout` has it. */
export const NO_ANSWER = 124;

export type RunResult = { code: number; out: string };
/** Runs one program without a shell. `out` is stdout and stderr together. */
export type Run = (
  file: string,
  args: string[],
  o?: { signal?: AbortSignal; cwd?: string; ms?: number },
) => Promise<RunResult>;

const object = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** Xcode keeps the signed-in accounts' teams in its preferences. */
export function parseTeams(json: string): AppleTeam[] {
  let read: unknown;
  try {
    read = JSON.parse(json);
  } catch {
    return [];
  }
  const teams = new Map<string, AppleTeam>();
  for (const list of Object.values(object(read))) {
    for (const entry of Array.isArray(list) ? list : []) {
      const { teamID, teamName, isFreeProvisioningTeam } = object(entry);
      if (typeof teamID !== "string" || !/^[A-Z0-9]{10}$/.test(teamID)) continue;
      const free = isFreeProvisioningTeam === true || isFreeProvisioningTeam === 1;
      const name = text(teamName).replace(/ \(Personal Team\)$/, "");
      teams.set(teamID, { id: teamID, name, free });
    }
  }
  return [...teams.values()];
}

/** `productType`: Apple's name for the hardware, such as "iPad8,9". `os`, `build`: its iOS. */
export type ReachedDevice = ApplePlugged & { productType: string; os: string; build: string };

/** iPhones and iPads the Mac can reach now, over the cable or Wi-Fi. */
export function parseDevices(json: string): ReachedDevice[] {
  let read: unknown;
  try {
    read = JSON.parse(json);
  } catch {
    return [];
  }
  const list = object(object(read)["result"])["devices"];
  return (Array.isArray(list) ? list : []).flatMap((entry): ReachedDevice[] => {
    const connection = object(object(entry)["connectionProperties"]);
    const device = object(object(entry)["deviceProperties"]);
    const hardware = object(object(entry)["hardwareProperties"]);
    const { udid, deviceType, reality } = hardware;
    if (typeof udid !== "string" || !/^[0-9A-Fa-f-]{20,40}$/.test(udid)) return [];
    if (deviceType !== "iPad" && deviceType !== "iPhone") return [];
    // Known from before, but not reachable now.
    if (reality !== "physical" || typeof connection["transportType"] !== "string") return [];
    return [
      {
        udid,
        kind: deviceType,
        productType: text(hardware["productType"]),
        os: text(device["osVersionNumber"]),
        build: text(device["osBuildUpdate"]),
        name: text(device["name"]) || deviceType,
        model: text(hardware["marketingName"]) || deviceType,
        trusted: connection["pairingState"] === "paired",
        developerMode: device["developerModeStatus"] === "enabled",
        wired: connection["transportType"] === "wired",
      },
    ];
  });
}

export type Permission = {
  uuid: string;
  expires: number;
  devices: string[];
  /** SHA-1 of every certificate it allows: one per computer the account signs on. */
  certificates: string[];
  appId: string;
};

/** Apple's permission file, as `security cms -D` prints it. */
export function parsePermission(plist: string): Permission | undefined {
  const after = (key: string, tag: string) =>
    new RegExp(`<key>${key}</key>\\s*<${tag}>([^<]*)</${tag}>`).exec(plist)?.[1];
  const list = (key: string) =>
    new RegExp(`<key>${key}</key>\\s*<array>([\\s\\S]*?)</array>`).exec(plist)?.[1] ?? "";
  const uuid = after("UUID", "string");
  const expires = Date.parse(after("ExpirationDate", "date") ?? "");
  const certificates = [...list("DeveloperCertificates").matchAll(/<data>([\s\S]*?)<\/data>/g)].map(
    (found) =>
      createHash("sha1")
        .update(Buffer.from(found[1] ?? "", "base64"))
        .digest("hex")
        .toUpperCase(),
  );
  const appId = after("application-identifier", "string");
  if (
    uuid === undefined ||
    Number.isNaN(expires) ||
    certificates.length === 0 ||
    appId === undefined
  ) {
    return undefined;
  }
  return {
    uuid,
    expires,
    devices: [...list("ProvisionedDevices").matchAll(/<string>([^<]*)<\/string>/g)].map(
      (found) => found[1] ?? "",
    ),
    certificates,
    appId,
  };
}

const MEANS: [RegExp, AppleProblem][] = [
  [/maximum number of (installed )?apps|free (developer|development) profile/i, "three-apps"],
  [/maximum app id|app ids? every|no more app ids/i, "app-ids"],
  [/license agreement|program license|agree to the (latest|xcode)/i, "terms"],
  [
    /no accounts?\b|no account for team|unable to log in|session has expired|sign in (again|with)|authentication failed/i,
    "account",
  ],
  [/developer mode/i, "developer-mode"],
  [/device (is|was) locked|passcode|could not be,? unlocked/i, "locked"],
  [
    /not connected|disconnected|no longer (connected|available)|(unable|failed) to (locate|find) .*device|device .*(was )?not found|connection .*(interrupted|invalidated|lost)/i,
    "gone",
  ],
  [
    /appears to be offline|NSURLErrorDomain|network connection|could not connect to the server/i,
    "offline",
  ],
];

export const problemOf = (out: string): AppleProblem =>
  MEANS.find(([pattern]) => pattern.test(out))?.[1] ?? "failed";

/** The line that says what went wrong, without anybody's address or this Mac's folders. */
export function detailOf(out: string): string {
  const lines = out.split("\n").map((line) => line.trim());
  const line = lines.find((l) => /error:/i.test(l)) ?? lines.filter(Boolean).at(-1) ?? "";
  return line
    .replace(/[\w.+-]+@[\w.-]+/g, "…")
    .replace(/\/(Users|private|var)\/\S+/g, "…")
    .slice(0, 300);
}

/** Apple's tools write JSON to a file; stdout is for people. */
export async function listDevices(run: Run): Promise<ReachedDevice[]> {
  const folder = await mkdtemp(join(tmpdir(), "jarvis-apple-"));
  try {
    const file = join(folder, "devices.json");
    const args = ["devicectl", "list", "devices", "--json-output", file];
    const { code } = await run("/usr/bin/xcrun", args, { ms: 20_000 });
    return code === 0 ? parseDevices(await readFile(file, "utf8")) : [];
  } catch {
    return [];
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
