import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  sign as cryptoSign,
  verify as cryptoVerify,
  type KeyObject,
} from "node:crypto";
import { chmod, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { writePrivateFileAtomic } from "./private-file.js";

export type DeviceKey = {
  /** "ssh-ed25519 AAAA…" */
  publicSsh: string;
  fp: string;
  mbox: string;
  /** Ed25519 signature of `data` (utf8), base64url. */
  sign(data: string): string;
};

const KEY_TYPE = "ssh-ed25519";
const PEM_FILE = "device-key.pem";
// SPKI DER prefix for an Ed25519 public key; the raw 32 bytes follow.
const SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

function sshString(bytes: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(bytes.length);
  return Buffer.concat([len, bytes]);
}

function blobFromRaw(raw: Buffer): Buffer {
  return Buffer.concat([sshString(Buffer.from(KEY_TYPE)), sshString(raw)]);
}

/** Parses "ssh-ed25519 <b64>" and returns the blob and the raw 32-byte key, or null. */
function parseSsh(publicSsh: string): { blob: Buffer; raw: Buffer } | null {
  const parts = publicSsh.trim().split(/\s+/);
  if (parts[0] !== KEY_TYPE || !parts[1]) return null;
  const blob = Buffer.from(parts[1], "base64");
  const type = Buffer.from(KEY_TYPE);
  if (blob.length !== 4 + type.length + 4 + 32) return null;
  if (blob.readUInt32BE(0) !== type.length) return null;
  if (!blob.subarray(4, 4 + type.length).equals(type)) return null;
  if (blob.readUInt32BE(4 + type.length) !== 32) return null;
  return { blob, raw: blob.subarray(8 + type.length) };
}

function requireBlob(publicSsh: string): Buffer {
  const parsed = parseSsh(publicSsh);
  if (!parsed) throw new Error("not an ssh-ed25519 public key");
  return parsed.blob;
}

/** OpenSSH fingerprint: "SHA256:" + unpadded base64 of sha256(blob). */
export function sshFingerprint(publicSsh: string): string {
  const digest = createHash("sha256").update(requireBlob(publicSsh)).digest("base64");
  return `SHA256:${digest.replace(/=+$/, "")}`;
}

/** 32 lowercase hex: the first 16 bytes of sha256(blob). */
export function sshMailbox(publicSsh: string): string {
  return createHash("sha256")
    .update(requireBlob(publicSsh))
    .digest()
    .subarray(0, 16)
    .toString("hex");
}

/** Never throws: any malformed input is simply "not verified". */
export function verifySsh(publicSsh: string, data: string, sigB64url: string): boolean {
  try {
    const parsed = parseSsh(publicSsh);
    if (!parsed) return false;
    if (!/^[A-Za-z0-9_-]+$/.test(sigB64url)) return false;
    const sig = Buffer.from(sigB64url, "base64url");
    if (sig.length !== 64) return false;
    const pub = createPublicKey({
      key: Buffer.concat([SPKI_PREFIX, parsed.raw]),
      format: "der",
      type: "spki",
    });
    return cryptoVerify(null, Buffer.from(data, "utf8"), pub, sig);
  } catch {
    return false;
  }
}

function toDeviceKey(privateKey: KeyObject): DeviceKey {
  const jwk = createPublicKey(privateKey).export({ format: "jwk" });
  if (typeof jwk.x !== "string") throw new Error("device key has no public part");
  const blob = blobFromRaw(Buffer.from(jwk.x, "base64url"));
  const publicSsh = `${KEY_TYPE} ${blob.toString("base64")}`;
  return {
    publicSsh,
    fp: sshFingerprint(publicSsh),
    mbox: sshMailbox(publicSsh),
    sign: (data) => cryptoSign(null, Buffer.from(data, "utf8"), privateKey).toString("base64url"),
  };
}

/** A key that is never written anywhere (the relay probe's own mailbox). */
export function createEphemeralDeviceKey(): DeviceKey {
  return toDeviceKey(generateKeyPairSync("ed25519").privateKey);
}

export async function loadOrCreateDeviceKey(dir: string): Promise<DeviceKey> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => undefined);
  const file = join(dir, PEM_FILE);
  let pem: string;
  try {
    pem = await readFile(file, "utf8");
    // A key copied in or restored from a backup may have come back group- or world-readable.
    await chmod(file, 0o600).catch(() => undefined);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const { privateKey } = generateKeyPairSync("ed25519");
    pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
    await writePrivateFileAtomic(file, pem);
  }
  return toDeviceKey(createPrivateKey(pem));
}
