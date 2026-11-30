import { chmod, mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadOrCreateDeviceKey, sshFingerprint, sshMailbox, verifySsh } from "./device-key.js";

const fixtureDir = new URL("../../test-fixtures/collab/", import.meta.url);
const fixturePub = async () => (await readFile(new URL("ed25519.pub", fixtureDir), "utf8")).trim();
const fixtureFp = async () => (await readFile(new URL("ed25519.fp", fixtureDir), "utf8")).trim();
const tmp = () => mkdtemp(join(tmpdir(), "jarvis-devkey-"));

describe("device key", () => {
  it("fingerprint matches ssh-keygen", async () => {
    const fp = sshFingerprint(await fixturePub());
    expect(fp).toBe(await fixtureFp());
    expect(fp).toMatch(/^SHA256:[A-Za-z0-9+/]{43}$/);
  });

  it("mbox is 32 lowercase hex", async () => {
    expect(sshMailbox(await fixturePub())).toMatch(/^[0-9a-f]{32}$/);
  });

  it("sign/verify round-trip", async () => {
    const key = await loadOrCreateDeviceKey(await tmp());
    expect(key.publicSsh).toMatch(/^ssh-ed25519 AAAA/);
    expect(key.fp).toBe(sshFingerprint(key.publicSsh));
    expect(key.mbox).toBe(sshMailbox(key.publicSsh));
    const sig = key.sign("hello");
    expect(sig).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(verifySsh(key.publicSsh, "hello", sig)).toBe(true);
    expect(verifySsh(key.publicSsh, "hellp", sig)).toBe(false);
  });

  it("verify rejects bad input", async () => {
    const a = await loadOrCreateDeviceKey(await tmp());
    const b = await loadOrCreateDeviceKey(await tmp());
    const sig = a.sign("data");
    const bytes = Buffer.from(sig, "base64url");
    bytes[0] = (bytes[0] ?? 0) ^ 1;
    expect(verifySsh(a.publicSsh, "data", bytes.toString("base64url"))).toBe(false);
    expect(verifySsh(b.publicSsh, "data", sig)).toBe(false);
    expect(verifySsh("ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAAAgQ", "data", sig)).toBe(false);
    expect(verifySsh(a.publicSsh, "data", "!!!not base64!!!")).toBe(false);
    expect(verifySsh("garbage", "data", sig)).toBe(false);
    expect(verifySsh(a.publicSsh, "data", "")).toBe(false);
  });

  it("key persists", async () => {
    const dir = await tmp();
    const one = await loadOrCreateDeviceKey(dir);
    const two = await loadOrCreateDeviceKey(dir);
    expect(two.fp).toBe(one.fp);
  });

  it.skipIf(process.platform === "win32")("file modes", async () => {
    const root = await tmp();
    const dir = join(root, "key");
    await loadOrCreateDeviceKey(dir);
    expect((await stat(dir)).mode & 0o777).toBe(0o700);
    expect((await stat(join(dir, "device-key.pem"))).mode & 0o777).toBe(0o600);
  });

  it.skipIf(process.platform === "win32")(
    "re-tightens an existing key to 0600 on load",
    async () => {
      const dir = await tmp();
      const one = await loadOrCreateDeviceKey(dir);
      const file = join(dir, "device-key.pem");
      await chmod(file, 0o644);
      const two = await loadOrCreateDeviceKey(dir);
      expect(two.fp).toBe(one.fp);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    },
  );
});
