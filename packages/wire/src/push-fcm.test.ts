import { describe, expect, it } from "vitest";
import { isExpoPushToken, parsePushRegistration } from "./push.js";
import {
  isFcmKind,
  parseFcmRegistration,
  parseFirebaseClientOptions,
  parsePushFirebaseOffer,
} from "./push-fcm.js";

const OPTIONS = {
  projectId: "jarvis-5f4f5",
  senderId: "123456789012",
  appId: "1:123456789012:android:0123456789abcdef",
  apiKey: `AIza${"A".repeat(35)}`,
};
const TOKEN = `${"f".repeat(22)}:APA91b${"x".repeat(140)}`;
// base64 of 32 bytes of 0x07 (no Buffer: this package has no Node globals).
const KEY = `${"BwcH".repeat(10)}Bwc=`;
const SHORT_KEY = `${"A".repeat(22)}==`;

describe("push-fcm", () => {
  it("parses an offer of each kind and drops extra keys", () => {
    expect(
      parsePushFirebaseOffer({ kind: "firebase", options: { ...OPTIONS, extra: 1 }, x: 2 }),
    ).toEqual({ kind: "firebase", options: OPTIONS });
    expect(parsePushFirebaseOffer({ kind: "none" })).toEqual({ kind: "none" });
    expect(
      parsePushFirebaseOffer({ kind: "firebase", options: { ...OPTIONS, projectId: "a/../b" } }),
    ).toBeUndefined();
  });
  it("registration needs an FCM token, a 32-byte key and a valid project", () => {
    expect(
      parseFcmRegistration({
        token: TOKEN,
        pushKey: KEY,
        projectId: "jarvis-5f4f5",
        language: "ar",
      }),
    ).toEqual({ token: TOKEN, pushKey: KEY, projectId: "jarvis-5f4f5", language: "ar" });
    expect(
      parseFcmRegistration({
        token: "ExponentPushToken[abcdefgh]",
        pushKey: KEY,
        projectId: "jarvis-5f4f5",
        language: "en",
      }),
    ).toBeUndefined();
    expect(
      parseFcmRegistration({
        token: TOKEN,
        pushKey: SHORT_KEY,
        projectId: "jarvis-5f4f5",
        language: "en",
      }),
    ).toBeUndefined();
    expect(
      parseFcmRegistration({
        token: "x".repeat(4097),
        pushKey: KEY,
        projectId: "jarvis-5f4f5",
        language: "en",
      }),
    ).toBeUndefined();
  });
  it("the Expo path is unchanged: an FCM token is not an Expo token", () => {
    expect(isExpoPushToken(TOKEN)).toBe(false);
    expect(
      parsePushRegistration({ token: TOKEN, platform: "android", language: "en" }),
    ).toBeUndefined();
  });
  it("project ids that bend a URL are refused", () => {
    for (const p of ["a/../b", "x?y", "UPPER-case", "ab", "-lead", "trail-", "a".repeat(31)])
      expect(parseFirebaseClientOptions({ ...OPTIONS, projectId: p })).toBeUndefined();
  });
  it("knows its kinds", () => {
    expect(isFcmKind("call-end")).toBe(true);
    expect(isFcmKind("nope")).toBe(false);
  });
});
