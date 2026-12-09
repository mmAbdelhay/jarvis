import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadOrCreateDeviceKey } from "@jarvis/platform";
import { describe, expect, it } from "vitest";
import { sshMailbox, verifySshEd25519 } from "./verify.js";

describe("verify", () => {
  it("matches platform's device key: signature, mailbox, rejections", async () => {
    const key = await loadOrCreateDeviceKey(mkdtempSync(join(tmpdir(), "rdv-v-")));
    const sig = key.sign("hello");
    expect(await verifySshEd25519(key.publicSsh, "hello", sig)).toBe(true);
    expect(await verifySshEd25519(key.publicSsh, "hellO", sig)).toBe(false);
    expect(await verifySshEd25519(key.publicSsh, "hello", sig.slice(1))).toBe(false);
    expect(await verifySshEd25519("ssh-rsa AAAA", "hello", sig)).toBe(false);
    expect(await verifySshEd25519("junk", "hello", "!!")).toBe(false);
    expect(await sshMailbox(key.publicSsh)).toBe(key.mbox);
    expect(await sshMailbox("junk")).toBeUndefined();
  });
});
