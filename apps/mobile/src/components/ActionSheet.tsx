import { Pressable, StyleSheet, Text, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { theme } from "@/lib/theme";

export type SheetAction = { key: string; label: string; onPress(): void };

/**
 * A short bottom sheet of actions (a screen's "⋯" menu). Choosing one closes
 * the sheet first, then runs it, so a navigation never leaves it open.
 */
export function ActionSheet(props: {
  visible: boolean;
  title: string;
  actions: readonly SheetAction[];
  /** Shown above the actions, e.g. when there is nothing to pick from. */
  emptyText?: string;
  onClose(): void;
}) {
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      <View style={styles.list}>
        {props.emptyText !== undefined && <Text style={styles.empty}>{props.emptyText}</Text>}
        {props.actions.map((action) => (
          <Pressable
            key={action.key}
            accessibilityRole="button"
            onPress={() => {
              props.onClose();
              action.onPress();
            }}
            style={styles.row}
          >
            <Text style={styles.name} numberOfLines={1}>
              {action.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  list: { padding: 16, gap: 8 },
  row: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  name: { ...theme.type.rowTitle, color: theme.colors.text },
});
