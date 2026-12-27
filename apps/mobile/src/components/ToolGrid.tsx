import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { Sheet } from "@/components/Sheet";
import type { IconName } from "@/lib/icon-paths";
import { theme } from "@/lib/theme";

export type GridItem = {
  key: string;
  label: string;
  icon: IconName;
  /** Why it cannot be used here; the tile is then dimmed and off. */
  reason?: string;
  onPress(): void;
};

/** A bottom sheet of tools, two to a row. Choosing one closes the sheet first, as ActionSheet does. */
export function ToolGrid(props: {
  visible: boolean;
  title: string;
  items: readonly GridItem[];
  onClose(): void;
}) {
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={props.title}>
      <View style={styles.grid}>
        {props.items.map((item) => {
          const off = item.reason !== undefined;
          return (
            <Pressable
              key={item.key}
              accessibilityRole="button"
              accessibilityState={{ disabled: off }}
              disabled={off}
              onPress={() => {
                props.onClose();
                item.onPress();
              }}
              style={[styles.tile, off && styles.off]}
            >
              <Icon name={item.icon} size={22} color={theme.colors.link} />
              <Text style={styles.name} numberOfLines={1}>
                {item.label}
              </Text>
              {off && (
                <Text style={styles.reason} numberOfLines={2}>
                  {item.reason}
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 16 },
  tile: {
    flexGrow: 1,
    flexBasis: "45%",
    minHeight: 72,
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    padding: 10,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  off: { opacity: 0.45 },
  name: { ...theme.type.rowTitle, color: theme.colors.text },
  reason: { ...theme.type.meta, color: theme.colors.textMuted, textAlign: "center" },
});
