// A sheet of rows (icon, label, optional note), 48dp each: the header's ⋯ menu and the composer's
// ＋ menu. Choosing a row closes the sheet first, then runs it.
import { Pressable, StyleSheet, Text } from "react-native";
import { theme } from "@/lib/theme";
import type { IconName } from "@/lib/icon-paths";
import { Icon } from "../Icon";
import { afterSheet, Sheet } from "./Sheet";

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
    <Sheet visible={props.visible} onClose={props.onClose}>
      <Text style={styles.title} accessibilityRole="header" numberOfLines={1}>
        {props.title}
      </Text>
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
  title: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 12,
    letterSpacing: 0.6,
    paddingHorizontal: 6,
    paddingBottom: 6,
  },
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
  note: { color: theme.colors.textDim, fontFamily: theme.font.body, fontSize: 12 },
});
