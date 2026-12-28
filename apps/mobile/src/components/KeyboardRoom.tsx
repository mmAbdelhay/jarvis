import type React from "react";
import { useCallback, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  type LayoutChangeEvent,
  Platform,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { keyboardAvoidingBehavior, keyboardTopOffset } from "@/lib/keyboard-offset";

/** A screen that makes room for the keyboard, wherever on the window it sits.
 *  React Native compares the keyboard with the view's place in its parent, so
 *  below a tab strip (a tablet) it comes up short by that strip's height and
 *  the keyboard covers the text field. Its real place is measured instead. */
export function KeyboardRoom(props: {
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}): React.JSX.Element {
  const probe = useRef<View>(null);
  const [offset, setOffset] = useState(0);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    if (Platform.OS !== "ios") return;
    const inParent = event.nativeEvent.layout.y;
    probe.current?.measureInWindow((_x, y) => setOffset(keyboardTopOffset(y, inParent)));
  }, []);
  return (
    <KeyboardAvoidingView
      style={props.style}
      behavior={keyboardAvoidingBehavior(Platform.OS)}
      keyboardVerticalOffset={offset}
      onLayout={onLayout}
    >
      <View ref={probe} style={styles.probe} collapsable={false} pointerEvents="none" />
      {props.children}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  probe: { position: "absolute", top: 0, start: 0, width: 1, height: 0 },
});
