import * as Clipboard from "expo-clipboard";
import { useEffect, useRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { tap } from "@/lib/haptics";
import type { IconName } from "@/lib/icon-paths";
import { t, type Language } from "@/lib/i18n";
import { KEY_CAPS, KEY_LABEL_KEYS } from "@/lib/session-screen";
import type { Latches } from "@/lib/session-input";
import { type BarKey, PANEL_KEYS, REPEAT_KEYS } from "@/lib/terminal-keys";
import { theme } from "@/lib/theme";

const HOLD_MS = 400;
const REPEAT_MS = 80;

/** The phone's "⋯" keys, above the text box so typing stays possible. Arrows
 *  and Backspace repeat while held. Laid out as on a keyboard in any language. */
export function KeyPanel(props: {
  language: Language;
  disabled: boolean;
  armed: Latches;
  onKey(key: BarKey): void;
  onPaste(text: string): void;
  /** Previous / next command, when the shell marks its prompts. */
  onJump?: (to: "prevCommand" | "nextCommand") => void;
}) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const repeated = useRef(false);
  const onKey = useRef(props.onKey);
  onKey.current = props.onKey;
  const stop = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);

  function hold(key: BarKey): void {
    repeated.current = false;
    if (!REPEAT_KEYS.has(key)) return;
    const again = (delay: number) => {
      timer.current = setTimeout(() => {
        repeated.current = true;
        onKey.current(key);
        again(REPEAT_MS);
      }, delay);
    };
    stop();
    again(HOLD_MS);
  }

  function cell(
    id: string,
    label: string,
    content: { text: string } | { icon: IconName },
    onPress: () => void,
    extra?: { key?: BarKey; armed?: boolean },
  ) {
    const key = extra?.key;
    return (
      <Pressable
        key={id}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ disabled: props.disabled, selected: extra?.armed === true }}
        disabled={props.disabled}
        onPressIn={() => key !== undefined && hold(key)}
        onPressOut={stop}
        onPress={() => {
          // The hold already sent it, as often as it was held.
          if (repeated.current) {
            repeated.current = false;
            return;
          }
          tap();
          onPress();
        }}
        style={({ pressed }) => [
          styles.cap,
          extra?.armed === true && styles.armed,
          pressed && styles.pressed,
          props.disabled && styles.disabled,
        ]}
      >
        {"icon" in content ? (
          <Icon name={content.icon} size={16} color={theme.colors.textSecondary} />
        ) : (
          <Text style={[styles.text, extra?.armed === true && styles.armedText]} numberOfLines={1}>
            {content.text}
          </Text>
        )}
      </Pressable>
    );
  }

  const jump = props.onJump;
  return (
    <View style={styles.panel}>
      {PANEL_KEYS.map((key) =>
        cell(
          key,
          t(props.language, KEY_LABEL_KEYS[key]),
          { text: KEY_CAPS[key] },
          () => props.onKey(key),
          { key, armed: key === "alt" && props.armed.alt },
        ),
      )}
      {jump !== undefined &&
        (["prevCommand", "nextCommand"] as const).map((to) =>
          cell(
            to,
            t(props.language, `terminal.${to}`),
            { icon: to === "prevCommand" ? "chevronUp" : "chevronDown" },
            () => jump(to),
          ),
        )}
      {cell(
        "paste",
        t(props.language, "term.paste"),
        { text: t(props.language, "term.paste") },
        () => {
          void Clipboard.getStringAsync().then(props.onPaste, () => props.onPaste(""));
        },
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { direction: "ltr", flexDirection: "row", flexWrap: "wrap", gap: 4 },
  cap: {
    flexGrow: 1,
    flexBasis: 44,
    minHeight: 44,
    paddingHorizontal: 2,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 9,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  armed: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  pressed: { backgroundColor: theme.colors.accentSoft },
  disabled: { opacity: 0.4 },
  text: { ...theme.type.mono, color: theme.colors.textSecondary },
  armedText: { color: theme.colors.primaryText },
});
