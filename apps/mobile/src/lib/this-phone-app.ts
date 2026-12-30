// The one This phone controller over the real Linux, keychain and sockets. Thin and untested:
// this-phone-controller.ts holds the decisions.

import { parsePairingUri } from "@jarvis/wire";
import Constants from "expo-constants";
import { DownloadTask, File, Paths } from "expo-file-system";
import { AppState, Platform } from "react-native";
import { phoneLinux } from "@/phone-linux";
import { nativeCable } from "@/phone-linux/cable";
import { type CableSetup, createCableSetup } from "./cable-setup";
import { clientPlatformFor, clientStringFor } from "./client-platform";
import { realClock } from "./clock";
import { endpointOf } from "./connect-stored";
import { createDeviceAuth } from "./device-auth";
import { nativeFilePicker } from "./file-picker";
import {
  type ImageSpec,
  PHONE_HOST,
  PHONE_PORT,
  type PackName,
  packManifestAddress,
  parseManifest,
  parsePackManifest,
} from "./jarvis-phone";
import { t } from "./i18n";
import { probeMachine } from "./machine-probe";
import type { MachineSessions } from "./machine-sessions";
import { machineStore, openMachineStore } from "./machine-store-instance";
import { computerTransport } from "./computer-transport";
import { nativeTransport } from "./native-transport";
import { pair } from "./pairing";
import { HASH_CHUNK_BYTES, sha256Hex } from "./phone-update";
import { secureRandomBytes } from "./random-bytes";
import { createRpcClient } from "./rpc-client";
import { expoSecureStore } from "./secure-store";
import { THIS_PHONE_ID, isThisPhone } from "./this-phone";
import { type ThisPhoneController, createThisPhoneController } from "./this-phone-controller";
import { passwordLogin } from "./this-phone-login";
import { askComputers } from "./wake-linux";

const CLIENT_STRING = clientStringFor(Platform.OS, Constants.expoConfig?.version ?? "0.0.0");
const PLATFORM = clientPlatformFor(Platform.OS);
const LOOK_EVERY_MS = 3_000;
const log = (line: string): void => console.log(line);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function* chunksOf(file: File): AsyncIterable<Uint8Array> {
  const handle = file.open();
  try {
    for (let left = file.size; left > 0; ) {
      const bytes = handle.readBytes(Math.min(HASH_CHUNK_BYTES, left));
      if (bytes.length === 0) throw new Error("short read");
      left -= bytes.length;
      yield bytes;
      // Lets the screen answer in between. Timers stand still in the background.
      if (AppState.currentState === "active") await new Promise((next) => setTimeout(next, 0));
    }
  } finally {
    handle.close();
  }
}

let cable: CableSetup | undefined;

/** Null wherever the phone cannot run Linux: nothing of This phone appears there. */
export function createAppThisPhone(
  sessions: Pick<MachineSessions, "addAndSwitch" | "borrow" | "current" | "forget" | "retryNow">,
  prompt: () => string,
): ThisPhoneController | undefined {
  if (!phoneLinux.supported) return undefined;
  const controller = createThisPhoneController({
    linux: phoneLinux,
    secrets: expoSecureStore,
    deviceAuth: createDeviceAuth(prompt, Platform.OS),
    newPassword: () =>
      Array.from(secureRandomBytes(24), (b) => b.toString(16).padStart(2, "0")).join(""),
    machine: {
      retry: () => sessions.retryNow(THIS_PHONE_ID),
      async held() {
        await openMachineStore();
        return machineStore.has(THIS_PHONE_ID)
          ? (await machineStore.load(THIS_PHONE_ID))?.record
          : undefined;
      },
      async add(record, credential, tokens) {
        await sessions.addAndSwitch(record, credential, tokens);
      },
      async forget(cause) {
        return (await sessions.forget(THIS_PHONE_ID, cause)).kind !== "clearFailed";
      },
    },
    async pair(uri, deviceName) {
      const link = parsePairingUri(uri);
      // Only the daemon on this phone, whatever the answer claims.
      if (link === undefined || link.host !== PHONE_HOST || link.port !== PHONE_PORT) {
        return { ok: false, reason: "invalid-link" };
      }
      // Pinned by its certificate: another app listening on the port cannot stand in.
      const outcome = await pair(
        { transport: nativeTransport, clock: realClock, client: CLIENT_STRING, platform: PLATFORM },
        { ...link, name: undefined },
        deviceName,
      );
      if (!outcome.ok) return outcome;
      return { ...outcome, record: { ...outcome.record, laptopName: t("en", "thisPhone.title") } };
    },
    login: (record, credential, password) =>
      passwordLogin(
        createRpcClient({
          transport: nativeTransport,
          clock: realClock,
          random: Math.random,
          client: CLIENT_STRING,
          log,
        }),
        realClock,
        endpointOf(record),
        credential,
        password,
      ),
    probe: async (record) =>
      (await probeMachine({ transport: nativeTransport, clock: realClock }, record)) === "online",
    now: () => Date.now(),
    sleep,
    log,
    // The Mac that is setting this device up is there already, and may not be paired yet.
    askComputer: async (ownerPassed) =>
      (await cable?.wake()) ??
      askComputers({
        async computers() {
          await openMachineStore();
          const held = (await machineStore.listReadable())
            .filter(({ id }) => !isThisPhone(id))
            .sort((a, b) => b.record.pairedAt - a.record.pairedAt);
          const online = await Promise.all(
            held.map(({ record }) =>
              probeMachine({ transport: computerTransport, clock: realClock }, record),
            ),
          );
          return held.filter((_, at) => online[at] === "online").map(({ id }) => id);
        },
        borrow: (id) => sessions.borrow(id),
        onScreen: (id) => sessions.current().id === id,
        ownerPassed,
        now: () => Date.now(),
        sleep,
      }),
    async discard(source) {
      // The picker's copy only: a file the user put somewhere stays theirs.
      if (source.startsWith(Paths.cache.uri)) new File(source).delete();
    },
    free: () => Paths.availableDiskSpace,
    async download(name, source, onProgress, signal) {
      // One name per pack: what a killed app left behind is written over, never added to.
      const file = new File(Paths.cache, `jarvis-pack-${name}.tar.gz`);
      const clear = () => {
        if (file.exists) file.delete();
      };
      clear();
      try {
        const task = new DownloadTask(source, file, {
          // As in Fetcher.kt: the archive as it is, or its hash is another one.
          headers: { "Accept-Encoding": "identity" },
          onProgress: ({ bytesWritten, totalBytes }) => onProgress(bytesWritten, totalBytes),
          signal,
        });
        if ((await task.downloadAsync()) === null) throw new Error("the download was cut short");
        return { file: file.uri, sha256: await sha256Hex(chunksOf(file)) };
      } catch (error) {
        clear();
        throw error;
      }
    },
  });
  AppState.addEventListener("change", (next) => {
    if (next === "background") controller.left();
  });
  return controller;
}

/** Listens for a laptop on the USB cable from the start: Android may open the app for one. */
export function createAppCableSetup(phone: ThisPhoneController): CableSetup | undefined {
  if (nativeCable === null) return undefined;
  const setup = createCableSetup({
    native: nativeCable,
    phone,
    app: Constants.expoConfig?.version ?? "0.0.0",
    free: () => Paths.availableDiskSpace,
    log,
  });
  const look = () => {
    if (AppState.currentState === "active") void setup.look();
  };
  cable = setup;
  look();
  // Android says a cable came in only to the app it opens for it, not to one already open.
  setInterval(look, LOOK_EVERY_MS);
  return setup;
}

export type PickedManifest = NonNullable<ReturnType<typeof parseManifest>>;

/** `undefined`: nothing was picked. `"bad"`: what was picked is no manifest. */
export async function pickManifest(): Promise<PickedManifest | "bad" | undefined> {
  const file = await nativeFilePicker.pick();
  if (file === undefined) return undefined;
  try {
    return parseManifest(await new File(file.uri).text(), undefined) ?? "bad";
  } catch {
    return "bad";
  }
}

export async function pickImage(manifest: PickedManifest): Promise<ImageSpec | undefined> {
  const file = await nativeFilePicker.pick();
  return file === undefined ? undefined : { ...manifest, source: file.uri };
}

export async function fetchImage(address: string): Promise<ImageSpec | "bad"> {
  const url = address.trim();
  if (!url.startsWith("https://")) return "bad";
  try {
    const response = await fetch(url);
    if (!response.ok) return "bad";
    const manifest = parseManifest(await response.text(), url);
    return manifest?.source === undefined ? "bad" : { ...manifest, source: manifest.source };
  } catch {
    return "bad";
  }
}

export type PickedPack = NonNullable<ReturnType<typeof parsePackManifest>>;

export async function pickPackManifest(name: PackName): Promise<PickedPack | "bad" | undefined> {
  const file = await nativeFilePicker.pick();
  if (file === undefined) return undefined;
  try {
    return parsePackManifest(await new File(file.uri).text(), name, undefined) ?? "bad";
  } catch {
    return "bad";
  }
}

/** The pack beside an image that came from an address; undefined when there is none to be had. */
export async function findPack(
  image: ImageSpec | undefined,
  name: PackName,
  version: string,
): Promise<(PickedPack & { source: string }) | undefined> {
  if (image === undefined) return undefined;
  const address = packManifestAddress(image.source, name, version);
  if (address === undefined) return undefined;
  try {
    const response = await fetch(address);
    if (!response.ok) return undefined;
    const pack = parsePackManifest(await response.text(), name, address);
    return pack?.source === undefined ? undefined : { ...pack, source: pack.source };
  } catch {
    return undefined;
  }
}
