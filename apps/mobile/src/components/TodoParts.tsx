// The small pieces the Todos screens share: the check button, chips and a row
// with its inline sub-tasks.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { isRtl, type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { DueTone, RowBadge, RowModel } from "@/lib/todos-view";

export type TodoChipTone = "accent" | "warning" | "danger" | "success" | "muted" | "violet";

const CHIP_PALETTE: Record<TodoChipTone, { ground: string; text: string }> = {
  accent: { ground: theme.colors.accentSoft, text: theme.colors.accentText },
  warning: { ground: theme.colors.warningSurface, text: theme.colors.warning },
  danger: { ground: theme.colors.dangerSurface, text: theme.colors.dangerText },
  success: { ground: theme.colors.successSurface, text: theme.colors.success },
  muted: { ground: theme.colors.surfaceAlt, text: theme.colors.textMuted },
  violet: { ground: theme.colors.accentSoft, text: theme.colors.violet },
};

const PRIORITY_TONE: Record<1 | 2 | 3, TodoChipTone> = { 1: "danger", 2: "warning", 3: "muted" };
const DUE_TONE: Record<DueTone, TodoChipTone> = {
  overdue: "danger",
  today: "warning",
  upcoming: "muted",
};

/** The check button's accessibility name, with the point's title. */
export function checkLabel(language: Language, done: boolean, title: string): string {
  return t(language, done ? "todos.uncheckNamed" : "todos.checkNamed", { title });
}

/** Violet marks "from @owner", blue "with @assignee", amber waiting, grey a stopped share. */
export function badgeTone(kind: RowBadge["kind"]): TodoChipTone {
  switch (kind) {
    case "from":
      return "violet";
    case "waiting":
      return "warning";
    case "stopped":
      return "muted";
    default:
      return "accent";
  }
}

export function priorityTone(priority: 1 | 2 | 3): TodoChipTone {
  return PRIORITY_TONE[priority];
}

export function dueChipTone(tone: DueTone): TodoChipTone {
  return DUE_TONE[tone];
}

/** A small rounded label; it wraps rather than overflowing the row. */
export function TodoChip(props: { label: string; tone?: TodoChipTone }) {
  const palette = CHIP_PALETTE[props.tone ?? "muted"];
  return (
    <View style={[styles.chip, { backgroundColor: palette.ground }]}>
      <Text style={[styles.chipText, { color: palette.text }]}>{props.label}</Text>
    </View>
  );
}

/** The round-cornered check box; a 44dp touch target around a 22dp box. */
export function TodoCheck(props: { done: boolean; label: string; onPress(): void; size?: number }) {
  const size = props.size ?? 22;
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: props.done }}
      accessibilityLabel={props.label}
      onPress={props.onPress}
      hitSlop={10}
      style={styles.checkHit}
    >
      <View
        style={[
          styles.box,
          { width: size, height: size },
          props.done && { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
        ]}
      >
        {props.done && (
          <Icon name="check" size={size - 8} color={theme.colors.primaryText} strokeWidth={3.4} />
        )}
      </View>
    </Pressable>
  );
}

export function TodoChips(props: { language: Language; row: RowModel; showProgress?: boolean }) {
  const { row } = props;
  return (
    <View style={styles.chips}>
      {row.badges.map((badge) => (
        <TodoChip key={badge.kind} label={badge.label} tone={badgeTone(badge.kind)} />
      ))}
      <TodoChip label={row.priorityLabel} tone={priorityTone(row.priority)} />
      {row.tags.map((tag) => (
        <TodoChip key={tag} label={tag} tone="accent" />
      ))}
      {props.showProgress !== false && row.progress !== undefined && (
        <TodoChip label={row.progress.text} />
      )}
      {row.due !== undefined && <TodoChip label={row.due.label} tone={dueChipTone(row.due.tone)} />}
    </View>
  );
}

/** The one line shown while the phone is offline. */
export function OfflineLine(props: { language: Language }) {
  return <Text style={styles.offline}>{t(props.language, "todos.offline")}</Text>;
}

/** After a sync that dropped changes; tapping dismisses it. */
export function SyncDroppedLine(props: { language: Language; count: number; onDismiss(): void }) {
  return (
    <Pressable accessibilityRole="button" onPress={props.onDismiss}>
      <Text style={styles.dropped}>
        {t(props.language, "todos.syncDropped", { n: props.count })}
      </Text>
    </Pressable>
  );
}

/** A change waiting in the queue: a check, the title and a small pending chip. */
export function PendingRow(props: {
  language: Language;
  title: string;
  done: boolean;
  size?: number;
  onCheck(): void;
}) {
  return (
    <View style={styles.pendingRow}>
      <TodoCheck
        done={props.done}
        size={props.size}
        label={checkLabel(props.language, props.done, props.title)}
        onPress={props.onCheck}
      />
      <View style={styles.rowBody}>
        <Text style={[styles.title, props.done && styles.titleDone]}>{props.title}</Text>
        <View style={styles.chips}>
          <TodoChip label={t(props.language, "todos.pending")} tone="muted" />
        </View>
      </View>
    </View>
  );
}

/**
 * One point: check, a ▸/▾ toggle when it has sub-tasks, priority, title, tag
 * chips, progress and due. Sub-tasks show inline while expanded.
 */
export function TodoRow(props: {
  language: Language;
  row: RowModel;
  subtasks: RowModel[];
  expanded: boolean;
  onToggle(): void;
  onOpen(id: string): void;
  onCheck(id: string, done: boolean): void;
}) {
  const { language, row } = props;
  const rtl = isRtl(language);
  const arrow = props.expanded ? "▾" : rtl ? "◂" : "▸";
  return (
    <View style={styles.card}>
      <View style={styles.rowTop}>
        <TodoCheck
          done={row.done}
          label={checkLabel(language, row.done, row.title)}
          onPress={() => props.onCheck(row.id, !row.done)}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={row.title}
          onPress={() => props.onOpen(row.id)}
          style={styles.rowBody}
        >
          <Text style={[styles.title, row.done && styles.titleDone]}>{row.title}</Text>
          <TodoChips language={language} row={row} />
        </Pressable>
        {row.hasChildren && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t(language, props.expanded ? "todos.collapse" : "todos.expand")}
            accessibilityState={{ expanded: props.expanded }}
            onPress={props.onToggle}
            hitSlop={8}
            style={styles.toggle}
          >
            <Text style={styles.toggleText}>{arrow}</Text>
          </Pressable>
        )}
      </View>
      {props.expanded &&
        props.subtasks.map((sub) => (
          <View key={sub.id} style={styles.sub}>
            <TodoCheck
              done={sub.done}
              size={18}
              label={checkLabel(language, sub.done, sub.title)}
              onPress={() => props.onCheck(sub.id, !sub.done)}
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={sub.title}
              onPress={() => props.onOpen(sub.id)}
              style={styles.rowBody}
            >
              <Text style={[styles.subTitle, sub.done && styles.titleDone]}>{sub.title}</Text>
            </Pressable>
          </View>
        ))}
    </View>
  );
}

const styles = StyleSheet.create({
  offline: {
    ...theme.type.meta,
    color: theme.colors.warning,
    writingDirection: "auto",
    textAlign: "auto",
  },
  dropped: {
    ...theme.type.meta,
    color: theme.colors.danger,
    writingDirection: "auto",
    textAlign: "auto",
  },
  pendingRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    padding: 12,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  chip: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: theme.radius.tiny,
    maxWidth: "100%",
  },
  chipText: {
    ...theme.type.mono,
    fontFamily: theme.font.monoMedium,
    fontSize: 11,
    writingDirection: "auto",
    textAlign: "auto",
  },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  checkHit: { paddingTop: 1, justifyContent: "flex-start" },
  box: {
    borderRadius: theme.radius.tiny,
    borderWidth: 1.5,
    borderColor: theme.colors.checkboxOff,
    alignItems: "center",
    justifyContent: "center",
  },
  card: {
    gap: 10,
    padding: 12,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  rowTop: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  rowBody: { flex: 1, minWidth: 0, gap: 6 },
  title: {
    ...theme.type.rowTitle,
    color: theme.colors.text,
    lineHeight: 20,
    flexShrink: 1,
    writingDirection: "auto",
    textAlign: "auto",
  },
  titleDone: { color: theme.colors.textDim, textDecorationLine: "line-through" },
  toggle: { minWidth: 32, minHeight: 32, alignItems: "center", justifyContent: "center" },
  toggleText: { ...theme.type.body, color: theme.colors.textMuted },
  sub: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 12,
    paddingStart: 34,
  },
  subTitle: {
    ...theme.type.body,
    color: theme.colors.textSecondary,
    lineHeight: 20,
    writingDirection: "auto",
    textAlign: "auto",
  },
});
