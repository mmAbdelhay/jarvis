import { generateKeyPairSync } from "node:crypto";
import { createMemorySecretStore } from "@jarvis/platform/tracker";
import { describe, expect, it, vi } from "vitest";
import {
  createFirebaseStore,
  createPushFirebaseSettings,
  type FirebaseStore,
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

  it("a failing secret delete keeps the account and answers remove-failed", async () => {
    const memory = createMemorySecretStore();
    const secrets = {
      ...memory,
      get: memory.get.bind(memory),
      set: memory.set.bind(memory),
      delete: async () => {
        throw new Error("disk");
      },
    };
    const store = createFirebaseStore({
      secrets: secrets as never,
      writeSummary: async () => ({ ok: true }),
      summary: () => undefined,
    });
    await store.save({ appConfig: GS_OK, serviceAccount: JSON.stringify(SA) });
    expect(await store.remove()).toEqual({ ok: false, code: "remove-failed" });
    expect(store.account()).toBeDefined();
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

describe("push firebase settings", () => {
  const PHONE = {
    deviceId: "d1",
    token: "t".repeat(70),
    platform: "android" as const,
    language: "en" as const,
  };
  const FCM_PHONE = { ...PHONE, service: "fcm" as const };
  const EXPO_PHONE = {
    ...PHONE,
    token: "ExponentPushToken[abcdefgh12345678]",
    service: "expo" as const,
  };

  function make(
    opts: {
      pushEnabled?: boolean;
      phones?: unknown[];
      authFailed?: boolean;
      controlSent?: number;
    } = {},
  ) {
    const order: string[] = [];
    const broadcasts: unknown[] = [];
    const logs: string[] = [];
    let authFailed = opts.authFailed ?? false;
    const real = createFirebaseStore({
      secrets: createMemorySecretStore(),
      writeSummary: async () => ({ ok: true }),
      summary: () => undefined,
    });
    const store: FirebaseStore = {
      load: () => real.load(),
      account: () => real.account(),
      save: async (input) => {
        order.push("store.save");
        return real.save(input);
      },
      remove: async () => {
        order.push("store.remove");
        return real.remove();
      },
    };
    let targets = (opts.phones ?? [FCM_PHONE]) as never[];
    const remote = {
      setFirebase: vi.fn((account: unknown) => {
        order.push(`setFirebase:${account === undefined ? "undefined" : "account"}`);
        authFailed = false;
      }),
      sendFirebaseControl: vi.fn(async (kind: string) => {
        order.push(`control:${kind}`);
        return (
          opts.controlSent ?? targets.filter((t: { service: string }) => t.service === "fcm").length
        );
      }),
      pushTargets: () => targets,
      pushSettings: () => ({ enabled: opts.pushEnabled ?? true, includeProjectNames: false }),
      clearAllFcm: vi.fn(async () => {
        order.push("clearAllFcm");
        targets = targets.filter((t: { service: string }) => t.service !== "fcm");
        return 1;
      }),
    };
    const settings = createPushFirebaseSettings({
      store,
      remote,
      changed: () => {
        order.push("changed");
        broadcasts.push(null);
      },
      lastAuthFailed: () => authFailed,
    });
    return {
      settings,
      order,
      remote,
      broadcasts,
      logs,
      store,
      setAuthFailed: (v: boolean) => (authFailed = v),
    };
  }
  const INPUT = { appConfig: GS_OK, serviceAccount: JSON.stringify(SA) };

  it("info is off before a save, then ready with the phone count", async () => {
    const h = make({ phones: [FCM_PHONE, EXPO_PHONE] });
    expect(await h.settings.info()).toEqual({ state: "off" });
    await h.settings.save(INPUT);
    expect(await h.settings.info()).toEqual({
      state: "ready",
      projectId: "jarvis-5f4f5",
      clientEmail: "jarvis@jarvis-5f4f5.iam.gserviceaccount.com",
      phones: 1,
    });
  });

  it("info is an oauth-refused error while the sender says its credentials were refused", async () => {
    const h = make({ authFailed: true });
    await h.settings.save(INPUT);
    h.setAuthFailed(true);
    expect(await h.settings.info()).toMatchObject({
      state: "error",
      reason: "oauth-refused",
      phones: 1,
    });
  });

  it("save stores, then hands the account to the sender, then announces, then answers info", async () => {
    const h = make();
    const result = await h.settings.save(INPUT);
    expect(h.order).toEqual(["store.save", "setFirebase:account", "changed"]);
    expect(result).toMatchObject({ ok: true, info: { state: "ready", projectId: "jarvis-5f4f5" } });
  });

  it("a rejected save changes nothing and announces nothing", async () => {
    const h = make();
    expect(await h.settings.save({ appConfig: "{", serviceAccount: "{" })).toEqual({
      ok: false,
      code: "not-json",
    });
    expect(h.order).toEqual(["store.save"]);
  });

  it("remove sends unregister to every phone, then deletes the key, clears targets and resets the sender", async () => {
    const h = make();
    await h.settings.save(INPUT);
    h.order.length = 0;
    const result = await h.settings.remove();
    expect(h.order).toEqual([
      "control:unregister",
      "store.remove",
      "clearAllFcm",
      "setFirebase:undefined",
      "changed",
    ]);
    expect(result).toEqual({ ok: true, info: { state: "off" } });
  });

  it("remove that cannot delete the secret still resets the sender and says so", async () => {
    const h = make();
    await h.settings.save(INPUT);
    h.order.length = 0;
    h.store.remove = async () => {
      h.order.push("store.remove");
      return { ok: false, code: "remove-failed" };
    };
    const result = await h.settings.remove();
    expect(h.order).toEqual([
      "control:unregister",
      "store.remove",
      "clearAllFcm",
      "setFirebase:undefined",
      "changed",
    ]);
    expect(result).toMatchObject({ ok: false, code: "remove-failed" });
  });

  it("remove survives a throwing store.remove: the sender is still reset", async () => {
    const h = make();
    await h.settings.save(INPUT);
    h.order.length = 0;
    h.store.remove = async () => {
      throw new Error("boom");
    };
    const result = await h.settings.remove();
    expect(h.order).toContain("setFirebase:undefined");
    expect(result).toMatchObject({ ok: false, code: "remove-failed" });
  });

  it("remove gives up waiting on the unregister pushes after three request timeouts, then carries on", async () => {
    const h = make();
    h.remote.sendFirebaseControl.mockImplementation(() => {
      h.order.push("control:unregister");
      return new Promise<number>(() => {});
    });
    let fire: (() => void) | undefined;
    let waited: number | undefined;
    const settings = createPushFirebaseSettings({
      store: h.store,
      remote: h.remote,
      changed: () => h.order.push("changed"),
      lastAuthFailed: () => false,
      timers: {
        setTimeout: (fn, ms) => {
          fire = fn;
          waited = ms;
          return 1;
        },
        clearTimeout: () => {},
      },
    });
    const done = settings.remove();
    await Promise.resolve();
    await Promise.resolve();
    fire?.();
    await done;
    expect(waited).toBe(30_000);
    expect(h.order).toEqual([
      "control:unregister",
      "store.remove",
      "clearAllFcm",
      "setFirebase:undefined",
      "changed",
    ]);
  });

  it("test with no phones says so", async () => {
    const h = make({ phones: [EXPO_PHONE] });
    await h.settings.save(INPUT);
    expect(await h.settings.test()).toEqual({ ok: false, code: "no-phones" });
    expect(h.remote.sendFirebaseControl).not.toHaveBeenCalled();
  });

  it("test before a save says not-set-up", async () => {
    const h = make();
    expect(await h.settings.test()).toEqual({ ok: false, code: "not-set-up" });
  });

  it("test answers how many phones it reached", async () => {
    const h = make({ phones: [FCM_PHONE, { ...FCM_PHONE, deviceId: "d2" }] });
    await h.settings.save(INPUT);
    expect(await h.settings.test()).toEqual({ ok: true, sent: 2 });
    expect(h.remote.sendFirebaseControl).toHaveBeenCalledWith("test");
  });

  it("test reports oauth-refused when the credentials were refused", async () => {
    const h = make();
    await h.settings.save(INPUT);
    h.remote.sendFirebaseControl.mockImplementation(async () => {
      h.setAuthFailed(true);
      return 1;
    });
    expect(await h.settings.test()).toEqual({ ok: false, code: "oauth-refused" });
  });

  it("test with the push switch off says so; remove still sends unregister", async () => {
    const h = make({ pushEnabled: false });
    await h.settings.save(INPUT);
    expect(await h.settings.test()).toEqual({ ok: false, code: "push-off" });
    expect(h.remote.sendFirebaseControl).not.toHaveBeenCalledWith("test");
    h.order.length = 0;
    await h.settings.remove();
    expect(h.order[0]).toBe("control:unregister");
  });

  it("no IPC result, broadcast or log carries the key", async () => {
    const h = make();
    const results = [
      await h.settings.save(INPUT),
      await h.settings.save({ appConfig: GS_OK, serviceAccount: `{"private_key":"${SENTINEL}",` }),
      await h.settings.info(),
      await h.settings.test(),
      await h.settings.remove(),
      h.broadcasts,
      h.logs,
    ];
    expect(JSON.stringify(results)).not.toContain("PRIVATE KEY");
    expect(JSON.stringify(results)).not.toContain(SENTINEL);
  });
});
