// THE bottom sheet of the app (design .sheet): raised ground, 18dp top radius, a 40x4 grabber,
// the scrim, an optional title (one style everywhere), drag down on the grabber to dismiss, lifts
// above the keyboard, respects the bottom inset, follows the live language (DirModal), and does
// not slide when the system asks to reduce motion. Every sheet in the app is built on it.
import { type ReactNode, useMemo, useRef } from "react";
import {
  Animated,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { initialWindowMetrics, useSafeAreaInsets } from "react-native-safe-area-context";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { DirModal } from "./DirModal";
import { useNavBarReserve } from "./NavBarInset";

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
  title?: string;
  /** A tall sheet (a list or a picker) fills most of the screen. */
  tall?: boolean;
}) {
  const language = useLanguage();
  const insets = useSafeAreaInsets();
  const keyboard = useKeyboardHeight();
  // Android reports the keyboard without the navigation bar under it, and the live inset can read
  // 0 here: the sheet's last button would then stay behind the keyboard.
  const reserve = useNavBarReserve();
  const navigationBar = Math.max(insets.bottom, reserve, initialWindowMetrics?.insets.bottom ?? 0);
  // A field in a sheet (search, send later) must stay above the keyboard: lift the sheet by it.
  const bottom =
    keyboard > 0
      ? keyboard + (Platform.OS === "android" ? navigationBar : 0) + 12
      : // A Modal's safe-area insets can read 0 on Android: keep a floor above the nav bar.
        Math.max(navigationBar, Platform.OS === "android" ? 16 : 0) + 12;
  const drag = useRef(new Animated.Value(0)).current;
  const close = useRef(props.onClose);
  close.current = props.onClose;
  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderMove: (_e, g) => drag.setValue(Math.max(0, g.dy)),
        onPanResponderRelease: (_e, g) => {
          if (g.dy > 80 || g.vy > 0.5) {
            drag.setValue(0);
            close.current();
          } else
            Animated.spring(drag, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start();
        },
        onPanResponderTerminate: () =>
          Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
      }),
    [drag],
  );
  return (
    <DirModal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="slide"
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
        <Animated.View
          style={[
            styles.sheet,
            props.tall && styles.tall,
            { paddingBottom: bottom, transform: [{ translateY: drag }] },
          ]}
          accessibilityViewIsModal
        >
          <View {...pan.panHandlers} style={styles.grabHit}>
            <View style={styles.grabber} />
          </View>
          {props.title !== undefined && (
            <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
              {props.title}
            </Text>
          )}
          {props.tall ? (
            props.children
          ) : (
            // A sheet taller than the screen scrolls instead of clipping its last button.
            <ScrollView
              style={styles.body}
              bounces={false}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {props.children}
            </ScrollView>
          )}
        </Animated.View>
      </View>
    </DirModal>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: theme.colors.scrim },
  sheet: {
    // A phone is narrower than this; on a tablet the sheet keeps a readable width.
    width: "100%",
    maxWidth: 640,
    alignSelf: "center",
    backgroundColor: theme.colors.raised,
    borderTopStartRadius: theme.radius.sheet,
    borderTopEndRadius: theme.radius.sheet,
    paddingHorizontal: 12,
    maxHeight: "88%",
  },
  body: { flexGrow: 0, flexShrink: 1 },
  tall: { height: "78%" },
  grabHit: { height: 28, alignItems: "center", justifyContent: "center" },
  grabber: { width: 40, height: 4, borderRadius: 2, backgroundColor: theme.colors.grabber },
  title: {
    color: theme.colors.text,
    fontFamily: theme.font.extrabold,
    fontSize: 17,
    paddingBottom: 8,
  },
});
