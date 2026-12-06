// A light tap for selections and confirmations. Android only (react-native's own Vibration;
// iOS has no short pulse there, so it stays silent rather than buzzing for 400 ms). Never
// throws: a device without a vibrator is simply quiet.
import { Platform, Vibration } from "react-native";

export function tap(): void {
  if (Platform.OS !== "android") return;
  try {
    Vibration.vibrate(8);
  } catch {
    // No vibrator.
  }
}
