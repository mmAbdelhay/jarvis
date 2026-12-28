import { describe, expect, it } from "vitest";
import type { AuthView } from "./auth-session";
import {
  unlockCanRetryConnection,
  lockCauseKey,
  runWebAutoSignIn,
  servicesUnlocked,
  registerMessageKey,
  shouldAutoPasskey,
  shouldCloseUnlock,
  shouldShowUnlock,
  unlockMessageKey,
} from "./unlock-screen";

const UNLOCKED: AuthView = {
  lockedLocally: false,
  busy: false,
  biometricUnavailable: false,
  autoPrompt: false,
};

describe("unlock-screen", () => {
  it("shows the unlock screen when the connection is locked or the phone locked itself", () => {
    expect(shouldShowUnlock("locked", UNLOCKED, "/dashboard")).toBe(true);
    expect(shouldShowUnlock("open", UNLOCKED, "/dashboard")).toBe(false);
    expect(
      shouldShowUnlock("reconnecting", { ...UNLOCKED, lockedLocally: true }, "/sessions"),
    ).toBe(true);
  });

  it("waits while an automatic resume is in flight", () => {
    expect(shouldShowUnlock("locked", { ...UNLOCKED, busy: true }, "/dashboard")).toBe(false);
  });

  it("never routes from the unlock screen itself, pairing, or the entry redirect", () => {
    for (const path of ["/unlock", "/pair", "/"]) {
      expect(shouldShowUnlock("locked", UNLOCKED, path)).toBe(false);
    }
  });

  it("opens this phone's services only to a session that is signed in and not locked", () => {
    expect(servicesUnlocked("open", UNLOCKED)).toBe(true);
    expect(servicesUnlocked("open", { ...UNLOCKED, lockedLocally: true })).toBe(false);
    // Not connected proves nothing: right after the app starts nobody has unlocked anything yet.
    for (const state of ["locked", "idle", "reconnecting", "closed"] as const) {
      expect(servicesUnlocked(state, UNLOCKED)).toBe(false);
    }
  });

  describe("offline todos while locked", () => {
    const LOCKED = { ...UNLOCKED, lockedLocally: true };

    it("offline todos path allowed only with flag", () => {
      expect(shouldShowUnlock("closed", LOCKED, "/todos")).toBe(true);
      expect(shouldShowUnlock("closed", LOCKED, "/todos", true)).toBe(false);
      expect(shouldShowUnlock("reconnecting", LOCKED, "/todos/abc", true)).toBe(false);
      expect(shouldShowUnlock("locked", UNLOCKED, "/todos/abc", true)).toBe(false);
    });

    it("other paths still redirect with flag", () => {
      for (const path of [
        "/dashboard",
        "/settings",
        "/todos-evil",
        "/todos/../settings",
        "/todos/a/b",
        "/todos/",
        "/x/todos",
        "/todos?x=1",
      ]) {
        expect(shouldShowUnlock("closed", LOCKED, path, true)).toBe(true);
      }
    });

    it("flag ignored when state open", () => {
      expect(shouldShowUnlock("open", LOCKED, "/dashboard", true)).toBe(true);
      expect(shouldShowUnlock("open", LOCKED, "/todos", true)).toBe(true);
    });
  });

  it("maps each unlock outcome to its message (or none)", () => {
    expect(unlockMessageKey("unlocked")).toBeUndefined();
    expect(unlockMessageKey("no-stored-token")).toBeUndefined();
    expect(unlockMessageKey("cancelled")).toBeUndefined();
    expect(unlockMessageKey("password-required")).toBe("auth.reason.signedOut");
    expect(unlockMessageKey("wrong-password")).toBe("auth.wrongPassword");
    expect(unlockMessageKey("rate-limited")).toBe("auth.rateLimited");
    expect(unlockMessageKey("offline")).toBe("auth.offline");
    expect(unlockMessageKey("failed")).toBe("auth.failed");
    expect(unlockMessageKey("passkey-unsupported")).toBe("auth.passkeyUnsupported");
    expect(unlockMessageKey("passkey-refused")).toBe("auth.passkeyRefused");
  });

  it("the browser tries a passkey on its own only after the stored sign-in found nothing", () => {
    const ready = { supported: true, platformAuthenticator: true, hasPasskeys: true };
    expect(shouldAutoPasskey("no-stored-token", ready)).toBe(true);
    expect(shouldAutoPasskey("password-required", ready)).toBe(true);
    expect(shouldAutoPasskey("unlocked", ready)).toBe(false);
    // A laptop that can't be reached isn't asked twice.
    expect(shouldAutoPasskey("offline", ready)).toBe(false);
    expect(shouldAutoPasskey("no-stored-token", { ...ready, supported: false })).toBe(false);
    expect(shouldAutoPasskey("no-stored-token", { ...ready, hasPasskeys: false })).toBe(false);
    // No user-verifying platform authenticator: the button, not the sheet.
    expect(shouldAutoPasskey("no-stored-token", { ...ready, platformAuthenticator: false })).toBe(
      false,
    );
  });

  it("maps each passkey registration outcome to its message", () => {
    expect(registerMessageKey("registered")).toBe("passkey.added");
    expect(registerMessageKey("cancelled")).toBeUndefined();
    expect(registerMessageKey("exists")).toBe("passkey.exists");
    expect(registerMessageKey("wrong-password")).toBe("auth.wrongPassword");
    expect(registerMessageKey("rate-limited")).toBe("auth.rateLimited");
    expect(registerMessageKey("offline")).toBe("auth.offline");
    expect(registerMessageKey("unsupported")).toBe("auth.passkeyUnsupported");
    expect(registerMessageKey("locked")).toBe("passkey.failed");
    expect(registerMessageKey("failed")).toBe("passkey.failed");
  });

  it("maps each lock cause to its message", () => {
    expect(lockCauseKey(undefined)).toBeUndefined();
    expect(lockCauseKey("idle")).toBe("auth.reason.idle");
    expect(lockCauseKey("expired")).toBe("auth.reason.expired");
    expect(lockCauseKey("logout")).toBe("auth.reason.logout");
    expect(lockCauseKey("signed-out")).toBe("auth.reason.signedOut");
  });
});

describe("shouldCloseUnlock", () => {
  it("closes once open, unlocked and on top", () => {
    expect(shouldCloseUnlock("open", false, true)).toBe(true);
  });

  it("stays while /pair is on top of it: going back would pop /pair", () => {
    expect(shouldCloseUnlock("open", false, false)).toBe(false);
  });

  it("stays while the connection is not open, or the phone has locked itself", () => {
    expect(shouldCloseUnlock("locked", false, true)).toBe(false);
    expect(shouldCloseUnlock("open", true, true)).toBe(false);
  });
});

describe("runWebAutoSignIn (the browser's page-load sign-in)", () => {
  const ready = { supported: true, platformAuthenticator: true, hasPasskeys: true };

  it("stops after a stored sign-in that unlocked", async () => {
    let passkey = 0;
    const outcome = await runWebAutoSignIn({
      storedSignIn: async () => "unlocked",
      passkeyContext: async () => ready,
      passkeySignIn: async () => {
        passkey += 1;
        return "unlocked";
      },
    });
    expect(outcome).toBe("unlocked");
    expect(passkey).toBe(0);
  });

  it("raises the passkey sheet when nothing was stored and the platform can verify", async () => {
    const outcome = await runWebAutoSignIn({
      storedSignIn: async () => "no-stored-token",
      passkeyContext: async () => ready,
      passkeySignIn: async () => "cancelled",
    });
    expect(outcome).toBe("cancelled");
  });

  it("leaves the button when the platform has no verifying authenticator", async () => {
    let passkey = 0;
    const outcome = await runWebAutoSignIn({
      storedSignIn: async () => "no-stored-token",
      passkeyContext: async () => ({ ...ready, platformAuthenticator: false }),
      passkeySignIn: async () => {
        passkey += 1;
        return "unlocked";
      },
    });
    expect(outcome).toBe("no-stored-token");
    expect(passkey).toBe(0);
  });

  it("any step that throws ends as failed, never a stuck screen", async () => {
    for (const broken of ["stored", "context", "passkey"] as const) {
      const outcome = await runWebAutoSignIn({
        storedSignIn: async () => {
          if (broken === "stored") throw new Error("x");
          return "no-stored-token";
        },
        passkeyContext: async () => {
          if (broken === "context") throw new Error("x");
          return ready;
        },
        passkeySignIn: async () => {
          if (broken === "passkey") throw new Error("x");
          return "unlocked";
        },
      });
      expect(outcome).toBe("failed");
    }
  });
});

describe("unlockCanRetryConnection (D3)", () => {
  it("offers a retry only with no socket at all", () => {
    expect(unlockCanRetryConnection("idle")).toBe(true);
    expect(unlockCanRetryConnection("closed")).toBe(true);
    for (const state of [
      "connecting",
      "authenticating",
      "reconnecting",
      "locked",
      "open",
    ] as const) {
      expect(unlockCanRetryConnection(state)).toBe(false);
    }
  });
});
