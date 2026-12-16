import { describe, expect, it } from "vitest";

import { TokenUnavailableError } from "@jarvis/core/tracker";
import type { CommandRunner } from "../process/run-command.js";

import { createMemorySecretStore, profileTokenKey } from "./secret-store.js";
import { resolveProfileToken } from "./token.js";

const ghProfile = { id: "profile-gh", githubLogin: "work-account", tokenSource: "gh" as const };
const keychainProfile = {
  id: "profile-keychain",
  githubLogin: "pasted-account",
  tokenSource: "keychain" as const,
};

// Fake gh: no test may call the real one.
const ghRunner: CommandRunner = (_command, args) =>
  Promise.resolve(
    args.includes("work-account")
      ? { stdout: "gho_fromGh\n", stderr: "", exitCode: 0 }
      : { stdout: "", stderr: "no oauth token found", exitCode: 1 },
  );

const failingRunner: CommandRunner = () =>
  Promise.reject(new Error("gh must not be called for a keychain profile"));

describe("resolveProfileToken", () => {
  it("reads a gh profile from gh", async () => {
    expect(await resolveProfileToken(ghProfile, { runner: ghRunner })).toBe("gho_fromGh");
  });

  it("passes on gh errors for a login gh does not know", async () => {
    await expect(
      resolveProfileToken({ ...ghProfile, githubLogin: "stranger" }, { runner: ghRunner }),
    ).rejects.toMatchObject({ name: "GhError", kind: "not-logged-in" });
  });

  it("reads a keychain profile from the secret store", async () => {
    const secretStore = createMemorySecretStore({
      [profileTokenKey(keychainProfile.id)]: "ghp_pasted",
    });
    expect(await resolveProfileToken(keychainProfile, { runner: failingRunner, secretStore })).toBe(
      "ghp_pasted",
    );
  });

  it("explains that a keychain token needs the app when there is no secret store", async () => {
    const error = await resolveProfileToken(keychainProfile, { runner: failingRunner }).catch(
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(TokenUnavailableError);
    expect(error).toMatchObject({ reason: "no-secret-store", profileId: keychainProfile.id });
    expect((error as Error).message).toMatch(/only available in the app/u);
  });

  it("reports a keychain profile with nothing stored", async () => {
    const secretStore = createMemorySecretStore();
    await expect(
      resolveProfileToken(keychainProfile, { runner: failingRunner, secretStore }),
    ).rejects.toMatchObject({ name: "TokenUnavailableError", reason: "no-token" });
  });

  it("reports a secret store that fails to read without passing on its message", async () => {
    const secretStore = {
      ...createMemorySecretStore(),
      get: () => Promise.reject(new Error("cannot decrypt ghp_leakedSecret123")),
    };
    const error = await resolveProfileToken(keychainProfile, {
      runner: failingRunner,
      secretStore,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(TokenUnavailableError);
    expect(error).toMatchObject({ reason: "unreadable", profileId: keychainProfile.id });
    expect((error as Error).message).toMatch(/couldn't be read/u);
    expect((error as Error).message).not.toContain("ghp_leakedSecret123");
  });
});

describe("createMemorySecretStore", () => {
  it("sets, gets and deletes", async () => {
    const store = createMemorySecretStore();
    await store.set("key", "value");
    expect(await store.get("key")).toBe("value");
    await store.delete("key");
    expect(await store.get("key")).toBeUndefined();
  });
});
