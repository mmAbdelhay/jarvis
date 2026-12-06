// System haptics (expo-haptics: UIKit feedback generators on iOS, the platform's haptic constants
// on Android). `tap()` keeps its old signature for the callers that already use it; the named
// ones are for what the gesture means. Never throws (no haptic engine, or a simulator).
import * as Haptics from "expo-haptics";

function run(fn: () => Promise<void>): void {
  try {
    void fn().catch(() => undefined);
  } catch {
    // No haptic engine.
  }
}

/** A light tap: long-press, record start, picking a date. */
export function tap(_ms?: number): void {
  run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light));
}
/** A choice changed: a reaction, a toggle. */
export function selection(): void {
  run(() => Haptics.selectionAsync());
}
/** A gesture reached its trigger point: swipe-to-reply. */
export function medium(): void {
  run(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
}
/** Cancelled or refused: a voice note cancelled. */
export function warn(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning));
}
export function success(): void {
  run(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
}
