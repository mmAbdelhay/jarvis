// Puts Jarvis on one iPhone or iPad: a fresh permission from Apple, the released app signed with
// it, a copy to the device. Doing it again renews the 7 days and keeps what is on the device,
// because the app keeps its name.
import { mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AppleProblem, AppleTeam } from "@jarvis/wire";
import { SEED_PROJECT, SEED_SOURCE } from "./seed.js";
import { detailOf, parsePermission, type Permission, problemOf, type Run } from "./tools.js";

const BUILD_MS = 5 * 60_000;
const COPY_MS = 10 * 60_000;

export class AppleError extends Error {
  constructor(
    readonly why: AppleProblem,
    readonly detail = "",
  ) {
    super(`apple: ${why}`);
  }
}

/** Every account gets its own app name, so two people's copies never collide at Apple. */
export const bundleOf = (team: AppleTeam): string => `dev.jarvis.mobile.${team.id.toLowerCase()}`;

export type InstallDeps = {
  run: Run;
  home: string;
  /** Scratch folder; emptied by every run. */
  work: string;
};

async function must(run: Promise<{ code: number; out: string }>): Promise<string> {
  const { code, out } = await run;
  if (code !== 0) throw new AppleError(problemOf(out), detailOf(out));
  return out;
}

const readPermission = async (run: Run, file: string): Promise<Permission | undefined> =>
  parsePermission((await run("/usr/bin/security", ["cms", "-D", "-i", file], { ms: 20_000 })).out);

/** Xcode hands out the permission it already has until that one ends, which would renew nothing.
 *  Only the ones for Jarvis's own name are removed. */
async function forgetPermission(deps: InstallDeps, team: AppleTeam): Promise<void> {
  const folder = join(deps.home, "Library/Developer/Xcode/UserData/Provisioning Profiles");
  const files = await readdir(folder).catch((): string[] => []);
  for (const name of files) {
    if (!name.endsWith(".mobileprovision")) continue;
    const file = join(folder, name);
    const found = await readPermission(deps.run, file);
    if (found?.appId === `${team.id}.${bundleOf(team)}`) await rm(file, { force: true });
  }
}

export type Signed = { app: string; expires: number };

/** Signs a copy of `app`, which is changed in place. */
export async function signApp(
  deps: InstallDeps,
  o: { app: string; team: AppleTeam; udid: string; signal: AbortSignal },
): Promise<Signed> {
  const { run } = deps;
  const seed = join(deps.work, "seed");
  await rm(seed, { recursive: true, force: true });
  await mkdir(join(seed, "Seed.xcodeproj"), { recursive: true });
  await writeFile(join(seed, "main.c"), SEED_SOURCE);
  await writeFile(join(seed, "Seed.xcodeproj/project.pbxproj"), SEED_PROJECT);
  await forgetPermission(deps, o.team);
  await must(
    run(
      "/usr/bin/xcrun",
      [
        "xcodebuild",
        "-project",
        "Seed.xcodeproj",
        "-target",
        "Seed",
        "-configuration",
        "Release",
        `SYMROOT=${join(seed, "out")}`,
        `OBJROOT=${join(seed, "obj")}`,
        `DEVELOPMENT_TEAM=${o.team.id}`,
        `PRODUCT_BUNDLE_IDENTIFIER=${bundleOf(o.team)}`,
        "-allowProvisioningUpdates",
        "-allowProvisioningDeviceRegistration",
        "build",
      ],
      { cwd: seed, signal: o.signal, ms: BUILD_MS },
    ),
  );
  const file = join(seed, "out/Release-iphoneos/Seed.app/embedded.mobileprovision");
  const permission = await readPermission(run, file);
  if (permission === undefined) throw new AppleError("failed", "No permission file from Apple");
  // Apple adds the devices Xcode knows; one it has never met is not among them.
  if (!permission.devices.includes(o.udid)) {
    throw new AppleError("failed", "Apple's permission does not name this device");
  }
  // Another Mac's certificate may be among them, and only that Mac has its key.
  const mine = await must(
    run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], { ms: 20_000 }),
  );
  const certificate = permission.certificates.find((sha1) => mine.includes(sha1));
  if (certificate === undefined) {
    throw new AppleError("failed", "This Mac has no key for the certificate from Apple");
  }
  const plain = join(seed, "permission.plist");
  const rights = join(seed, "rights.plist");
  await must(run("/usr/bin/security", ["cms", "-D", "-i", file, "-o", plain]));
  await must(run("/usr/bin/plutil", ["-extract", "Entitlements", "xml1", "-o", rights, plain]));
  await must(run("/bin/cp", [file, join(o.app, "embedded.mobileprovision")]));
  const info = join(o.app, "Info.plist");
  await must(
    run("/usr/bin/plutil", ["-replace", "CFBundleIdentifier", "-string", bundleOf(o.team), info]),
  );
  const sign = (path: string, more: string[] = []) =>
    must(
      run(
        "/usr/bin/codesign",
        ["--force", "--sign", certificate, "--timestamp=none", ...more, path],
        { signal: o.signal, ms: BUILD_MS },
      ),
    );
  const inside = await readdir(join(o.app, "Frameworks")).catch((): string[] => []);
  for (const name of inside) {
    if (/\.(framework|dylib)$/.test(name)) await sign(join(o.app, "Frameworks", name));
  }
  await sign(o.app, ["--entitlements", rights, "--generate-entitlement-der"]);
  return { app: o.app, expires: permission.expires };
}

export async function copyToDevice(
  run: Run,
  o: { app: string; udid: string; signal: AbortSignal },
): Promise<void> {
  await must(
    run("/usr/bin/xcrun", ["devicectl", "device", "install", "app", "--device", o.udid, o.app], {
      signal: o.signal,
      ms: COPY_MS,
    }),
  );
}

/** Opens Jarvis on the device. "trust": the person has not allowed this account's apps yet. */
export async function openOnDevice(
  run: Run,
  o: { bundle: string; udid: string; signal: AbortSignal },
): Promise<"open" | "trust" | "locked" | "not-now"> {
  const { code, out } = await run(
    "/usr/bin/xcrun",
    ["devicectl", "device", "process", "launch", "--device", o.udid, o.bundle],
    { signal: o.signal, ms: 30_000 },
  );
  if (code === 0) return "open";
  if (/explicitly trusted/i.test(out)) return "trust";
  return problemOf(out) === "locked" ? "locked" : "not-now";
}
