import { Pressable, StyleSheet, Text, View } from "react-native";
import { checkLabel, OfflineLine, TodoCheck, TodoChips } from "@/components/TodoParts";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { TodoSnapshotView } from "@/lib/todos-store";
import { childrenByParent, dashboardPoints, rowModel, todosSubtitle } from "@/lib/todos-view";

/**
 * Home's TODOS section, next to REVIEWS: the overdue / due-today counts and up
 * to three Today points with a check button. Hidden while the laptop has not
 * answered, or does not serve todos at all.
 */
export function TodosSection(props: {
  language: Language;
  snapshot: TodoSnapshotView | undefined;
  now: Date;
  failed?: boolean;
  offline?: boolean;
  onOpen(id: string): void;
  onCheck(id: string): void;
  onAll(): void;
}) {
  const { language, snapshot } = props;
  if (snapshot === undefined || snapshot.unavailable === true) return null;
  const points = dashboardPoints(snapshot);
  const byParent = childrenByParent(snapshot.points);
  const childrenOf = (id: string) => byParent.get(id) ?? [];
  return (
    <View style={styles.section} accessibilityLabel={t(language, "todos.title")}>
      <View style={styles.header}>
        <Text style={styles.sectionTitle}>{t(language, "todos.section")}</Text>
        <Text style={styles.count} numberOfLines={1}>
          {todosSubtitle(language, snapshot.counts)}
        </Text>
        <View style={styles.spacer} />
        <Pressable accessibilityRole="link" onPress={props.onAll} hitSlop={14}>
          <Text style={styles.link}>{t(language, "todos.all")}</Text>
        </Pressable>
      </View>
      {props.offline === true && <OfflineLine language={language} />}
      {points.length === 0 && (
        <Text style={styles.empty}>{t(language, "todos.dashboardEmpty")}</Text>
      )}
      {points.map((point) => {
        const row = rowModel(
          point,
          childrenOf(point.id),
          props.now,
          language,
          snapshot.shares[point.id],
        );
        return (
          <View key={point.id} style={styles.card}>
            <TodoCheck
              done={false}
              label={checkLabel(language, false, point.title)}
              onPress={() => props.onCheck(point.id)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={point.title}
              onPress={() => props.onOpen(point.id)}
              style={styles.body}
            >
              <Text style={styles.title}>{point.title}</Text>
              <TodoChips language={language} row={row} />
            </Pressable>
          </View>
        );
      })}
      {props.failed === true && (
        <Text style={styles.error}>{t(language, "todos.updateFailed")}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  header: { flexDirection: "row", alignItems: "baseline", gap: 10 },
  sectionTitle: { ...theme.type.sectionLabelLarge, color: theme.colors.textMuted },
  count: {
    flexShrink: 1,
    fontFamily: theme.font.semibold,
    fontSize: 13,
    color: theme.colors.accentText,
  },
  spacer: { flex: 1 },
  link: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.colors.link },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  error: { ...theme.type.body, color: theme.colors.danger },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 12,
    borderRadius: theme.radius.card16,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  body: { flex: 1, minWidth: 0, gap: 6 },
  title: {
    ...theme.type.rowTitle,
    color: theme.colors.text,
    lineHeight: 20,
    writingDirection: "auto",
    textAlign: "auto",
  },
});
