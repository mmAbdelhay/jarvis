import { useState } from "react";
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/lib/icon-paths";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { KEY_CAPS, KEY_LABEL_KEYS } from "@/lib/session-screen";
import { anyLatch, type Latches } from "@/lib/session-input";
import type { BarKey } from "@/lib/terminal-keys";
import { theme } from "@/lib/theme";

/**
 * A row of key caps. `moreKeys` hide behind a trailing "⋯" cap that opens a
 * second row, so a short bar loses no key. `variant="footer"` draws no
 * ground or border of its own: the screen's footer supplies them.
 */
export function KeyBar<K extends BarKey>(props: {
  keys: readonly K[];
  moreKeys?: readonly K[];
  disabled: boolean;
  armed: Latches;
  variant?: "footer";
  /** The caps share the width instead of scrolling, 44 high (the phone). */
  fit?: boolean;
  /** A "⋯" cap that the screen owns (a mode switch) rather than the extra row. */
  modeToggle?: { open: boolean; onPress(): void };
  /** The "⋯" row closed, so its caps (and any latch armed there) are gone. */
  onMoreClose?(): void;
  /** Icon caps ahead of the keys that act on the screen, not the pty (the
   *  terminal's previous / next command). Never disabled with the keys. */
  actions?: readonly { id: string; icon: IconName; label: string; onPress(): void }[];
  onKey(key: K): void;
}) {
  const language = useLanguage();
  const [open, setOpen] = useState(false);
  const footer = props.variant === "footer";
  const more = props.moreKeys ?? [];
  // A latch armed behind a "⋯" cap stays visible on that cap.
  const latched = anyLatch(props.armed);

  function cap(key: K) {
    const armed = key === "ctrl" ? props.armed.ctrl : key === "alt" ? props.armed.alt : false;
    return (
      <TouchableOpacity
        key={key}
        disabled={props.disabled}
        accessibilityRole="button"
        accessibilityLabel={t(language, KEY_LABEL_KEYS[key])}
        accessibilityHint={
          armed ? t(language, key === "ctrl" ? "session.ctrlArmed" : "session.altArmed") : undefined
        }
        accessibilityState={{ disabled: props.disabled, selected: armed }}
        onPress={() => props.onKey(key)}
        style={[
          styles.cap,
          props.fit === true && styles.fitCap,
          armed && styles.armed,
          props.disabled && styles.disabled,
        ]}
      >
        <Text
          style={[
            styles.text,
            key === "ctrlC" && styles.danger,
            key === "ctrlR" && styles.link,
            armed && styles.armedText,
          ]}
        >
          {KEY_CAPS[key]}
        </Text>
      </TouchableOpacity>
    );
  }

  return (
    <View style={!footer && styles.frame}>
      <ScrollView
        horizontal
        scrollEnabled={props.fit !== true}
        style={styles.row}
        contentContainerStyle={[
          footer ? styles.footerContent : styles.content,
          props.fit === true && styles.fitContent,
        ]}
      >
        {props.actions?.map((action) => (
          <TouchableOpacity
            key={action.id}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            onPress={action.onPress}
            style={styles.cap}
          >
            <Icon
              name={action.icon}
              size={16}
              color={theme.colors.textSecondary}
              strokeWidth={2.4}
            />
          </TouchableOpacity>
        ))}
        {props.keys.map(cap)}
        {props.modeToggle !== undefined && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t(language, props.modeToggle.open ? "keys.less" : "keys.more")}
            accessibilityState={{ expanded: props.modeToggle.open }}
            onPress={props.modeToggle.onPress}
            style={[
              styles.cap,
              props.fit === true && styles.fitCap,
              props.modeToggle.open && styles.open,
              latched && !props.modeToggle.open && styles.armed,
            ]}
          >
            <Text
              style={[
                styles.text,
                props.modeToggle.open && styles.openText,
                latched && !props.modeToggle.open && styles.armedText,
              ]}
            >
              ⋯
            </Text>
          </TouchableOpacity>
        )}
        {more.length > 0 && (
          <TouchableOpacity
            accessibilityRole="button"
            accessibilityLabel={t(language, open ? "keys.less" : "keys.more")}
            accessibilityState={{ expanded: open }}
            onPress={() => {
              if (open) props.onMoreClose?.();
              setOpen((value) => !value);
            }}
            style={[styles.cap, open && styles.open, latched && !open && styles.armed]}
          >
            <Text
              style={[styles.text, open && styles.openText, latched && !open && styles.armedText]}
            >
              ⋯
            </Text>
          </TouchableOpacity>
        )}
      </ScrollView>
      {open && more.length > 0 && (
        <View style={[styles.moreRow, footer ? styles.footerMore : styles.moreInset]}>
          {more.map(cap)}
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    direction: "ltr",
    backgroundColor: theme.colors.ground,
    borderTopColor: theme.colors.hairlineSoft,
    borderTopWidth: 1,
  },
  row: { flexGrow: 0, direction: "ltr" },
  content: { gap: 6, paddingVertical: 8, paddingHorizontal: 12 },
  footerContent: { gap: 6 },
  fitContent: { width: "100%", gap: 4 },
  fitCap: { flex: 1, minWidth: 0, minHeight: 44, paddingHorizontal: 0 },
  moreRow: { direction: "ltr", flexDirection: "row", flexWrap: "wrap", gap: 6 },
  moreInset: { paddingBottom: 8, paddingHorizontal: 12 },
  footerMore: { paddingTop: 6 },
  cap: {
    minHeight: 36,
    minWidth: 36,
    paddingHorizontal: 12,
    alignItems: "center",
    borderRadius: 9,
    justifyContent: "center",
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border,
    borderWidth: 1,
  },
  armed: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  open: { backgroundColor: theme.colors.accentSoft, borderColor: theme.colors.accentBorder },
  disabled: { opacity: 0.4 },
  text: { ...theme.type.mono, color: theme.colors.textSecondary },
  danger: { color: theme.colors.dangerText },
  link: { color: theme.colors.link },
  armedText: { color: theme.colors.primaryText },
  openText: { color: theme.colors.link },
});
