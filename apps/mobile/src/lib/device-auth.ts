// The device-owner check in front of the stored refresh token (Phase 0
// owner login): Face ID, fingerprint, or the device passcode as fallback,
// via expo-local-authentication. auth-session.ts holds the gating logic.

import * as LocalAuthentication from "expo-local-authentication";
import type { DeviceAuth } from "./auth-session";

export function createDeviceAuth(prompt: () => string, os: string): DeviceAuth {
  const ask = () =>
    LocalAuthentication.authenticateAsync({
      promptMessage: prompt(),
      disableDeviceFallback: false,
    });
  return {
    async hasPasscode() {
      const level = await LocalAuthentication.getEnrolledLevelAsync();
      return level !== LocalAuthentication.SecurityLevel.NONE;
    },
    async authenticate() {
      const result = await ask();
      if (result.success || os !== "android" || result.error !== "app_cancel") {
        return result.success;
      }
      // Android rebuilt the app's window under an open prompt: the prompt is gone,
      // the module still counts it as open, and refuses every later one.
      await LocalAuthentication.cancelAuthenticate();
      return (await ask()).success;
    },
  };
}
