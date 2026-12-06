import { DirModal } from "../DirModal";
// A bottom sheet for the chat: dims the screen, grabber, closes on a backdrop tap or the system
// back, lifts above the keyboard, respects the bottom inset, and does not slide when the system
// asks to reduce motion.
import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useReduceMotion } from "@/lib/use-reduce-motion";

/** Runs `run` once a sheet that was just closed is gone: iOS cannot present a second modal (or an
 *  Alert) in the same tick as the first one's dismissal. */
export function afterSheet(run: () => void): void {
  if (Platform.OS === "ios") setTimeout(run, 350);
  else run();
}

export function Sheet(props: {
  visible: boolean;
  onClose(): void;
  children: ReactNode;
  /** Fraction of the screen height the sheet may fill at most (default none: fits its content). */
  tall?: boolean;
}) {
  const language = useLanguage();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const keyboard = useKeyboardHeight();
  // A field in a sheet (search, send later) must stay above the keyboard: lift the sheet by it.
  const bottom =
    keyboard > 0
      ? keyboard + (Platform.OS === "android" ? insets.bottom : 0) + 12
      : insets.bottom + 12;
  return (
    <DirModal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType={reduce ? "none" : "slide"}
      visible={props.visible}
      onRequestClose={props.onClose}
    >
      <View style={styles.root}>
        <Pressable
          style={styles.backdrop}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.sheet.close")}
          onPress={props.onClose}
        />
        <View
          style={[styles.sheet, props.tall && styles.tall, { paddingBottom: bottom }]}
          accessibilityViewIsModal
        >
          <View style={styles.grabber} />
          {props.children}
        </View>
      </View>
    </DirModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: theme.colors.scrim },
  sheet: {
    backgroundColor: theme.colors.raised,
    borderTopStartRadius: theme.radius.sheet,
    borderTopEndRadius: theme.radius.sheet,
    paddingHorizontal: 12,
    paddingTop: 10,
    maxHeight: "88%",
  },
  tall: { height: "78%" },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    backgroundColor: theme.colors.handle,
    marginBottom: 12,
  },
});
