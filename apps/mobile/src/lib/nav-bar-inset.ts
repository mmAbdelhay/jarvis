// Android draws the app edge-to-edge, under the system navigation bar. Most
// screens never padded for it, so their last rows, buttons and inputs sat
// under the bar. The root layout now reserves the bar's height once on
// Android (`navBarReserve`) and hands every screen a bottom inset of 0
// (`insetsBelowReserve`), so screens that do pad for the inset (composers,
// keyboard padding, the tab bar) do not pad twice. iOS and web keep the
// insets as they were: their home indicator area is meant to be drawn under.
import type { EdgeInsets } from "react-native-safe-area-context";

/** Bottom padding the root view reserves for the system navigation bar. */
export function navBarReserve(platform: string, bottomInset: number): number {
  if (platform !== "android") return 0;
  return Number.isFinite(bottomInset) ? Math.max(0, bottomInset) : 0;
}

/** The insets every screen below the reserve sees. On its side a phone has the bar, and the
 *  camera's cut-out, at the left or right. */
export function insetsBelowReserve(platform: string, insets: EdgeInsets): EdgeInsets {
  const taken = [insets.bottom, insets.left, insets.right].some(
    (inset) => navBarReserve(platform, inset) > 0,
  );
  return taken ? { ...insets, bottom: 0, left: 0, right: 0 } : insets;
}

/** The padding for a bar or cut-out at the side. It stays on one physical edge of the screen, so
 *  in a right-to-left language the start of the row is the right edge. */
export function sideReserve(
  platform: string,
  insets: EdgeInsets,
  rtl: boolean,
): { paddingStart: number; paddingEnd: number } {
  const left = navBarReserve(platform, insets.left);
  const right = navBarReserve(platform, insets.right);
  return rtl
    ? { paddingStart: right, paddingEnd: left }
    : { paddingStart: left, paddingEnd: right };
}
