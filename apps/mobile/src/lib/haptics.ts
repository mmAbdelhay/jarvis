// A short tap for long-press, reactions and recording start. React Native's Vibration is the only
// haptic API in the app's dependencies; iOS ignores the duration (a fixed buzz), so it is Android
// only. Never throws, and never when the device has no vibrator.
import { Platform, Vibration } from "react-native";

export function tap(ms = 12): void {
  if (Platform.OS !== "android") return;
  try {
    Vibration.vibrate(ms);
  } catch {
    // No vibrator, or the permission is missing.
  }
}
