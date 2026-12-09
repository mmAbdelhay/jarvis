import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { Sheet } from "@/components/Sheet";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import type { MergedRow } from "@/lib/sessions-merge";
import { theme } from "@/lib/theme";

/** The sessions (live and saved) as a bottom sheet, to pick the one whose
 *  changes the screen shows. Choosing one closes the sheet, then selects. */
export function SessionPickerSheet(props: {
  visible: boolean;
  rows: readonly MergedRow[];
  selectedId: string | undefined;
  onSelect(id: string): void;
  onClose(): void;
}) {
  const language = useLanguage();
  return (
    <Sheet visible={props.visible} onClose={props.onClose} title={t(language, "changes.sessions")}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.list}>
        {props.rows.map((row) => (
          <Pressable
            key={row.id}
            accessibilityRole="button"
            accessibilityState={{ selected: row.id === props.selectedId }}
            onPress={() => {
              props.onClose();
              props.onSelect(row.id);
            }}
            style={[styles.row, row.id === props.selectedId && styles.rowSelected]}
          >
            <Text style={styles.name} numberOfLines={1}>
              {row.summary}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {row.branch === undefined ? row.label : `${row.label} · ${row.branch}`}
            </Text>
          </Pressable>
        ))}
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  scroll: { flexGrow: 0 },
  list: { padding: 16, gap: 8 },
  row: {
    minHeight: 52,
    justifyContent: "center",
    gap: 2,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  rowSelected: { borderColor: theme.colors.accent, backgroundColor: theme.colors.accentSoft },
  name: { ...theme.type.rowTitle, color: theme.colors.text },
  meta: { ...theme.type.meta, color: theme.colors.textMuted },
});
