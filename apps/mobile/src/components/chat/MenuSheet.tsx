// A sheet of rows (icon, label, optional note), 48dp each: the header's ⋯ menu and the composer's
// ＋ menu. Choosing a row closes the sheet first, then runs it.
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { isRtl, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import type { IconName } from "@/lib/icon-paths";
import { Icon } from "../Icon";
import { DirModal } from "../DirModal";
import { afterSheet, Sheet } from "../Sheet";

export type MenuRow = {
  key: string;
  label: string;
  icon: IconName;
  note?: string;
  danger?: boolean;
  onPress(): void;
};

export function MenuSheet(props: {
  visible: boolean;
  title: string;
  rows: readonly MenuRow[];
  onClose(): void;
}) {
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      {props.rows.map((r) => (
        <Pressable
          key={r.key}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          accessibilityRole="button"
          accessibilityLabel={r.note === undefined ? r.label : `${r.label}, ${r.note}`}
          onPress={() => {
            props.onClose();
            afterSheet(r.onPress);
          }}
        >
          <Icon
            name={r.icon}
            size={20}
            color={r.danger ? theme.colors.danger : theme.colors.textSecondary}
          />
          <Text style={[styles.label, r.danger && styles.danger]} numberOfLines={1}>
            {r.label}
          </Text>
          {r.note !== undefined && <Text style={styles.note}>{r.note}</Text>}
        </Pressable>
      ))}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  pressed: { backgroundColor: theme.colors.selected },
  label: { flex: 1, color: theme.colors.text, fontFamily: theme.font.body, fontSize: 15 },
  danger: { color: theme.colors.danger },
  note: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
});

/**
 * The header's ⋯ menu (design screen 1b): a 230dp popover anchored under the button at the end
 * edge, not a bottom sheet. Rows are the same MenuRow as the sheet's.
 */
export function MenuPopover(props: {
  visible: boolean;
  anchor: { x: number; y: number; width: number; height: number } | undefined;
  rows: readonly MenuRow[];
  onClose(): void;
}) {
  const language = useLanguage();
  const { width: window } = useWindowDimensions();
  const a = props.anchor ?? { x: window - 56, y: 56, width: 48, height: 48 };
  // `end` is the distance from the reading-end edge: the right in LTR, the left in RTL.
  const end = isRtl(language) ? Math.max(8, a.x) : Math.max(8, window - (a.x + a.width));
  return (
    <DirModal
      transparent
      statusBarTranslucent
      animationType="fade"
      visible={props.visible}
      onRequestClose={props.onClose}
    >
      <Pressable
        style={StyleSheet.absoluteFill}
        accessibilityRole="button"
        accessibilityLabel={t(language, "chat.sheet.close")}
        onPress={props.onClose}
      />
      <View style={[popStyles.box, { top: a.y + a.height + 4, end }]} accessibilityViewIsModal>
        {props.rows.map((r) => (
          <Pressable
            key={r.key}
            style={({ pressed }) => [popStyles.row, pressed && popStyles.pressed]}
            accessibilityRole="menuitem"
            onPress={() => {
              props.onClose();
              afterSheet(r.onPress);
            }}
          >
            <Icon
              name={r.icon}
              size={18}
              color={r.danger ? theme.colors.danger : theme.colors.textSecondary}
            />
            <Text style={[popStyles.label, r.danger && popStyles.danger]} numberOfLines={1}>
              {r.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </DirModal>
  );
}

const popStyles = StyleSheet.create({
  box: {
    position: "absolute",
    width: 230,
    paddingVertical: 6,
    borderRadius: 14,
    backgroundColor: theme.colors.raised,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 14,
  },
  pressed: { backgroundColor: theme.colors.selected },
  label: { flex: 1, color: theme.colors.text, fontFamily: theme.font.body, fontSize: 14.5 },
  danger: { color: theme.colors.danger },
});
