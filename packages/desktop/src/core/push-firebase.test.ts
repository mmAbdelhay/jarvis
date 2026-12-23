import { generateKeyPairSync } from "node:crypto";
import { createMemorySecretStore } from "@jarvis/platform/tracker";
import { describe, expect, it } from "vitest";
import {
  createFirebaseStore,
  FIREBASE_SECRET_KEY,
  parseGoogleServices,
  parseServiceAccount,
} from "./push-firebase.js";

const SENTINEL = "-----BEGIN PRIVATE KEY-----SENTINEL-7f3a";
const RSA_PEM = generateKeyPairSync("rsa", { modulusLength: 2048 })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();
const EC_PEM = generateKeyPairSync("ec", { namedCurve: "P-256" })
  .privateKey.export({ type: "pkcs8", format: "pem" })
  .toString();

const SA = {
  type: "service_account",
  project_id: "jarvis-5f4f5",
  private_key_id: "a".repeat(40),
  private_key: RSA_PEM,
  client_email: "jarvis@jarvis-5f4f5.iam.gserviceaccount.com",
};

function googleServices(clients: { pkg: string; appId?: string; apiKey?: string }[]): string {
  return JSON.stringify({
    project_info: { project_id: "jarvis-5f4f5", project_number: "123456789012" },
    client: clients.map((c) => ({
      client_info: {
        mobilesdk_app_id: c.appId ?? "1:123456789012:android:0123456789abcdef",
        android_client_info: { package_name: c.pkg },
      },
      api_key: [{ current_key: c.apiKey ?? `AIza${"A".repeat(35)}` }],
    })),
  });
}
const GS_OK = googleServices([{ pkg: "dev.jarvis.mobile" }]);

describe("parseGoogleServices", () => {
  it.each([
    ["no jarvis client", googleServices([{ pkg: "com.other" }]), "no-android-app"],
    ["bad api key", googleServices([{ pkg: "dev.jarvis.mobile", apiKey: "nope" }]), "bad-field"],
    ["not json", "{", "not-json"],
    ["too large", " ".repeat(65_537), "too-large"],
  ])("%s", (_n, text, code) => {
    expect(parseGoogleServices(text)).toEqual({ ok: false, code });
  });

  it("picks the dev.jarvis.mobile client even when it is not first", () => {
    const r = parseGoogleServices(
      googleServices([
        { pkg: "com.other", appId: "1:123456789012:android:aaaaaa" },
        { pkg: "dev.jarvis.mobile", appId: "1:123456789012:android:0123456789abcdef" },
      ]),
    );
    expect(r).toMatchObject({
      ok: true,
      options: { appId: "1:123456789012:android:0123456789abcdef" },
    });
  });
});

describe("parseServiceAccount", () => {
  it.each([
    ["wrong type", { ...SA, type: "authorized_user" }, "not-service-account"],
    ["other project", { ...SA, project_id: "someone-else" }, "project-mismatch"],
    ["bad email", { ...SA, client_email: "x@evil.example" }, "bad-field"],
    ["bad key id", { ...SA, private_key_id: "zz" }, "bad-field"],
    ["ec key", { ...SA, private_key: EC_PEM }, "bad-private-key"],
    ["garbage key", { ...SA, private_key: SENTINEL }, "bad-private-key"],
  ])("%s", (_n, sa, code) => {
    expect(parseServiceAccount(JSON.stringify(sa), "jarvis-5f4f5")).toEqual({ ok: false, code });
  });

  it("ignores token_uri", () => {
    expect(
      parseServiceAccount(
        JSON.stringify({ ...SA, token_uri: "https://evil.example/token" }),
        "jarvis-5f4f5",
      ),
    ).toMatchObject({ ok: true });
  });
});

describe("firebase store", () => {
  const summaryOk = {
    projectId: "jarvis-5f4f5",
    senderId: "123456789012",
    appId: "1:123456789012:android:0123456789abcdef",
    apiKey: `AIza${"A".repeat(35)}`,
    clientEmail: "jarvis@jarvis-5f4f5.iam.gserviceaccount.com",
  };

  it("never echoes the key: not in results, summary, or writes", async () => {
    const writes: unknown[] = [];
    const store = createFirebaseStore({
      secrets: createMemorySecretStore(),
      writeSummary: async (s) => {
        writes.push(s);
        return { ok: true };
      },
      summary: () => undefined,
    });
    const bad = await store.save({
      appConfig: GS_OK,
      serviceAccount: `{"private_key":"${SENTINEL}",`,
    });
    const good = await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA) });
    expect(JSON.stringify([bad, good, writes])).not.toContain("PRIVATE KEY");
    expect(writes).toEqual([summaryOk]);
    expect(store.account()?.privateKey).toBe(RSA_PEM);
  });

  it("a failed summary write leaves no secret behind and clears account()", async () => {
    const secrets = createMemorySecretStore();
    const store = createFirebaseStore({
      secrets,
      writeSummary: async () => ({ ok: false, detail: "disk" }),
      summary: () => undefined,
    });
    expect(await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA) })).toEqual({
      ok: false,
      code: "write-failed",
    });
    expect(await secrets.get(FIREBASE_SECRET_KEY)).toBeUndefined();
    expect(store.account()).toBeUndefined();
  });

  describe("a failed save leaves the laptop as it was", () => {
    const SA2 = { ...SA, private_key_id: "b".repeat(40) };
    const working = async (fail: boolean) => {
      const secrets = createMemorySecretStore();
      let failing = false;
      const store = createFirebaseStore({
        secrets,
        writeSummary: async () => (failing ? { ok: false, detail: "disk" } : { ok: true }),
        summary: () => undefined,
      });
      await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA) });
      failing = fail;
      return { secrets, store };
    };

    it("bad upload keeps the old account and secret", async () => {
      const { secrets, store } = await working(false);
      const before = await secrets.get(FIREBASE_SECRET_KEY);
      expect(await store.save({ appConfig: GS_OK, serviceAccount: "{" })).toEqual({
        ok: false,
        code: "not-json",
      });
      expect(store.account()?.keyId).toBe("a".repeat(40));
      expect(await secrets.get(FIREBASE_SECRET_KEY)).toBe(before);
    });

    it("summary write failure restores the previous secret and account", async () => {
      const { secrets, store } = await working(true);
      const before = await secrets.get(FIREBASE_SECRET_KEY);
      expect(await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA2) })).toEqual({
        ok: false,
        code: "write-failed",
      });
      expect(store.account()?.keyId).toBe("a".repeat(40));
      expect(await secrets.get(FIREBASE_SECRET_KEY)).toBe(before);
    });

    it("on an empty store a write failure deletes the secret", async () => {
      const secrets = createMemorySecretStore();
      const store = createFirebaseStore({
        secrets,
        writeSummary: async () => ({ ok: false, detail: "disk" }),
        summary: () => undefined,
      });
      await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA2) });
      expect(await secrets.get(FIREBASE_SECRET_KEY)).toBeUndefined();
      expect(store.account()).toBeUndefined();
    });
  });

  it("load restores the account; remove clears secret, summary and account", async () => {
    const secrets = createMemorySecretStore();
    const writes: unknown[] = [];
    const make = () =>
      createFirebaseStore({
        secrets,
        writeSummary: async (s) => {
          writes.push(s);
          return { ok: true };
        },
        summary: () => undefined,
      });
    await make().save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA) });
    const again = make();
    expect(again.account()).toBeUndefined();
    expect((await again.load())?.keyId).toBe("a".repeat(40));
    await again.remove();
    expect(again.account()).toBeUndefined();
    expect(await secrets.get(FIREBASE_SECRET_KEY)).toBeUndefined();
    expect(writes.at(-1)).toBeUndefined();
  });

  it("rejects a non-object input without throwing", async () => {
    const store = createFirebaseStore({
      secrets: createMemorySecretStore(),
      writeSummary: async () => ({ ok: true }),
      summary: () => undefined,
    });
    expect(await store.save(42)).toEqual({ ok: false, code: "bad-field" });
  });
});
