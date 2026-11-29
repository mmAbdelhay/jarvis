import { existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  addCleanup,
  client,
  fakeGithub,
  runCleanups,
  scratchHome,
  seedConfig,
  startDaemon,
  until,
  WINDOWS,
} from "./collab-e2e-support.js";

// C0a end to end: two real daemons, a fake GitHub in this process (helpers in
// collab-e2e-support.ts). Needs `pnpm build` first, like the other dist tests.

afterEach(runCleanups);

type Status = { state: string; login?: string; keyPublished?: boolean; userCode?: string };

describe.skipIf(WINDOWS)("collaboration C0a, two daemons and a fake GitHub", () => {
  it("signs in, invites, previews, accepts, persists, and signs out", async () => {
    const github = await fakeGithub({ "Alice-Dev": "Alice", bob: "Bob" });
    addCleanup(() => github.close());
    const homeA = await scratchHome();
    const homeB = await scratchHome();
    await seedConfig(homeA, github.forLogin("Alice-Dev"));
    await seedConfig(homeB, github.forLogin("bob"));

    startDaemon(homeA);
    const a = await client(homeA);
    addCleanup(() => a.stop());
    const b0 = startDaemon(homeB);
    let b = await client(homeB);
    addCleanup(() => b.stop());
    const status = (c: typeof a) => c.invoke("collab:status", []) as Promise<Status>;

    // 1. Alice signs in.
    expect(await status(a)).toMatchObject({ state: "signed-out" });
    const started = (await a.invoke("collab:signIn", [])) as Status;
    expect(started).toMatchObject({ state: "signing-in", userCode: "ABCD-1234" });
    const signedA = await until(
      () => status(a),
      (s) => s.state === "signed-in",
    );
    expect(signedA).toMatchObject({ state: "signed-in", login: "Alice-Dev", keyPublished: true });
    const collabA = join(homeA, ".config", "jarvis", "collab");
    expect((await stat(join(collabA, "github-token.json"))).mode & 0o777).toBe(0o600);
    expect((await stat(join(collabA, "device-key.pem"))).mode & 0o777).toBe(0o600);

    // 2. Bob signs in.
    await b.invoke("collab:signIn", []);
    const signedB = await until(
      () => status(b),
      (s) => s.state === "signed-in",
    );
    expect(signedB).toMatchObject({ login: "bob", keyPublished: true });

    // 3. Alice's invite.
    const invite = (await a.invoke("collab:createInvite", [{}])) as { uri: string };
    expect(invite.uri.startsWith("jarvis://invite#")).toBe(true);

    // 4-5. Bob previews it; a truncated link is malformed; Alice's own is "self".
    expect(await b.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: true,
      displayLogin: "Alice-Dev",
      login: "alice-dev",
    });
    expect(
      await b.invoke("collab:previewInvite", [{ uri: invite.uri.slice(0, -5) }]),
    ).toMatchObject({ ok: false, reason: "malformed" });
    expect(await a.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: false,
      reason: "self",
    });

    // 7. Alice's key disappears from GitHub: a fresh preview says unknown-key
    // (before Bob is her contact, which is checked first); then it returns.
    github.deleteKeys("Alice-Dev");
    expect(await b.invoke("collab:previewInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: false,
      reason: "unknown-key",
    });
    github.restoreKeys("Alice-Dev");

    // 6. Bob accepts; the contact survives a daemon restart.
    expect(await b.invoke("collab:acceptInvite", [{ uri: invite.uri }])).toMatchObject({
      ok: true,
      contact: { login: "alice-dev", state: "pending-outgoing" },
    });
    const contacts = (await b.invoke("collab:contacts", [])) as Array<{ login: string }>;
    expect(contacts.map((c) => c.login)).toContain("alice-dev");

    await b.stop();
    await b0.stop();
    startDaemon(homeB);
    b = await client(homeB);
    addCleanup(() => b.stop());
    const after = (await b.invoke("collab:contacts", [])) as Array<{ login: string }>;
    expect(after.map((c) => c.login)).toContain("alice-dev");
    expect(await status(b)).toMatchObject({ state: "signed-in", login: "bob" });

    // 8. Sign out removes the token and keeps the device key.
    await a.invoke("collab:signOut", []);
    expect(existsSync(join(collabA, "github-token.json"))).toBe(false);
    expect(existsSync(join(collabA, "device-key.pem"))).toBe(true);
    expect(await status(a)).toMatchObject({ state: "signed-out" });
  }, 120_000);
});
