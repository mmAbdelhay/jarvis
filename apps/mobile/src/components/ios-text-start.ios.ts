// Imported once, first, by app/_layout.tsx: every `Text` on iOS starts at the reading side.
import { type ComponentType, createElement, useContext } from "react";
import type * as ReactNative from "react-native";
import type { TextProps } from "react-native";
import { startAligned } from "@/lib/text-start";

const native = require("react-native") as typeof ReactNative & {
  unstable_TextAncestorContext: React.Context<boolean>;
};
const NativeText = native.Text as ComponentType<TextProps>;
const InsideText = native.unstable_TextAncestorContext;

function StartText(props: TextProps) {
  // Text inside text takes its parent's alignment.
  if (useContext(InsideText)) return createElement(NativeText, props);
  return createElement(NativeText, { ...props, style: startAligned(props.style) });
}
StartText.displayName = "Text";

Object.defineProperty(native, "Text", {
  configurable: true,
  enumerable: true,
  get: () => StartText,
});
