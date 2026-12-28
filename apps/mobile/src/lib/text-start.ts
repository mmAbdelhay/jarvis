import type { StyleProp, TextStyle } from "react-native";

/**
 * Text with no alignment of its own starts at the reading side. iOS aligns such text by the
 * device's language instead, so Arabic in Jarvis sat on the left of an English iPad; an explicit
 * "left" is the one it turns round with the layout. A style's own `textAlign` still wins.
 */
export function startAligned(style: StyleProp<TextStyle>): StyleProp<TextStyle> {
  return [{ textAlign: "left" }, style];
}
