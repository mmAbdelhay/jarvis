// People → Threads: every thread I am in, newest activity first, with All / Unread filters and
// "Mark all read". A tap opens the thread screen. Once a thread tracks a pull request a "PR
// reviews" chip appears, with "On me" / "On them" under it (design screen 5).
import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { Avatar } from "@/components/Avatar";
import type { ChatSummary, ThreadSummary } from "@/lib/chat-store";
import { TaskCard } from "@/components/chat/TaskCard";
import { compactWhen } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import {
  hasTasks,
  isTaskFilter,
  TASK_NARROW,
  type TaskFilter,
  type TaskView,
  taskFilterCount,
  taskFilterLabel,
} from "@/lib/task-share-model";
import { theme } from "@/lib/theme";
import {
  filterCount,
  isPrFilter,
  PR_NARROW,
  type ThreadFilter,
  taskRows,
  threadRows,
  visibleFilters,
} from "@/lib/threads-model";
import { PrLine } from "@/components/chat/PrBadges";
import { isTrackedPr } from "@/lib/pr-model";

export function ThreadsList(props: {
  language: Language;
  now: number;
  threads: readonly ThreadSummary[];
  /** The shared tasks (the Tasks chip shows once there is one). */
  tasks: readonly TaskView[];
  conversations: readonly ChatSummary[];
  self?: string;
  query: string;
  onOpen(conv: string, root: string): void;
  /** Opens a shared task's point in Todos. */
  onOpenTask(pointId: string): void;
  onMarkAll(): void;
}): React.JSX.Element {
  const { language } = props;
  const [chosen, setFilter] = useState<ThreadFilter | TaskFilter>("all");
  // Without tasks (they all went away) a chosen Tasks filter falls back to every thread.
  const filter = isTaskFilter(chosen) && !hasTasks(props.tasks) ? "all" : chosen;
  const tasksShown = isTaskFilter(filter);
  const threadFilter: ThreadFilter = isTaskFilter(filter) ? "all" : filter;
  const rows = threadRows({
    threads: props.threads,
    conversations: props.conversations,
    ...(props.self === undefined ? {} : { self: props.self }),
    filter: threadFilter,
    query: props.query,
  });
  const cards = taskRows({
    tasks: props.tasks,
    conversations: props.conversations,
    ...(props.self === undefined ? {} : { self: props.self }),
    filter: isTaskFilter(filter) ? filter : "tasks",
    query: props.query,
  });
  const anyUnread = props.threads.some((x) => x.unread > 0);
  return (
    <View>
      <View style={styles.bar} accessibilityLabel={t(language, "threads.filters")}>
        {visibleFilters(props.threads).map((f) => (
          <TouchableOpacity
            key={f}
            style={[
              styles.chip,
              !tasksShown &&
                (filter === f || (f === "pr" && isPrFilter(threadFilter))) &&
                styles.chipOn,
            ]}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === f }}
            onPress={() => setFilter(f)}
          >
            <Text style={styles.chipText}>
              {t(language, `threads.${f}`)}
              {f === "pr" ? ` ${filterCount(props.threads, "pr")}` : ""}
            </Text>
          </TouchableOpacity>
        ))}
        {hasTasks(props.tasks) && (
          <TouchableOpacity
            style={[styles.chip, tasksShown && styles.chipOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: tasksShown }}
            onPress={() => setFilter("tasks")}
          >
            <Text style={styles.chipText}>
              {`${taskFilterLabel("tasks", language)} ${taskFilterCount(props.tasks, "tasks")}`}
            </Text>
          </TouchableOpacity>
        )}
        <View style={styles.spacer} />
        {anyUnread && (
          <TouchableOpacity accessibilityRole="button" onPress={props.onMarkAll}>
            <Text style={styles.markAll}>{t(language, "threads.markAll")}</Text>
          </TouchableOpacity>
        )}
      </View>
      {isPrFilter(threadFilter) && (
        <View style={styles.bar}>
          {PR_NARROW.map((f) => (
            <TouchableOpacity
              key={f}
              style={[styles.chip, filter === f && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === f }}
              // The chosen narrowing again goes back to every PR review.
              onPress={() => setFilter(filter === f ? "pr" : f)}
            >
              <Text style={styles.chipText}>
                {`${t(language, f === "me" ? "threads.onMe" : "threads.onThem")} ${filterCount(props.threads, f)}`}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {tasksShown && (
        <View style={styles.bar}>
          {TASK_NARROW.map((f) => (
            <TouchableOpacity
              key={f}
              style={[styles.chip, filter === f && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: filter === f }}
              // The chosen narrowing again goes back to every task.
              onPress={() => setFilter(filter === f ? "tasks" : f)}
            >
              <Text style={styles.chipText}>
                {`${taskFilterLabel(f, language)} ${taskFilterCount(props.tasks, f)}`}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      )}
      {tasksShown && cards.length === 0 && (
        <Text style={styles.note}>{t(language, "task.noTasks")}</Text>
      )}
      {tasksShown &&
        cards.map(({ task, convName }) => (
          <TouchableOpacity
            key={task.taskId}
            style={styles.taskRow}
            accessibilityRole="button"
            accessibilityLabel={`${t(language, "threads.in", { name: convName })}. ${task.title}`}
            onPress={() => props.onOpen(task.conv, task.root)}
          >
            <Text style={styles.where} numberOfLines={1}>
              {t(language, "threads.in", { name: convName })}
            </Text>
            <TaskCard task={task} language={language} self={props.self} onOpen={props.onOpenTask} />
          </TouchableOpacity>
        ))}
      {!tasksShown && rows.length === 0 && (
        <Text style={styles.note}>
          {t(
            language,
            isPrFilter(threadFilter)
              ? "threads.noPr"
              : filter === "unread"
                ? "threads.noUnread"
                : "threads.empty",
          )}
        </Text>
      )}
      {(tasksShown ? [] : rows).map((r) => {
        const replies =
          r.replies === 1
            ? t(language, "threads.replies1")
            : t(language, "threads.replies", { count: String(r.replies) });
        return (
          <TouchableOpacity
            key={`${r.conv}/${r.root}`}
            style={styles.row}
            accessibilityRole="button"
            accessibilityLabel={`${t(language, "threads.in", { name: r.convName })}. ${r.text}. ${replies}${
              r.unread > 0
                ? `. ${t(language, "threads.unreadA11y", { count: String(r.unread) })}`
                : ""
            }`}
            onPress={() => props.onOpen(r.conv, r.root)}
          >
            <Avatar login={r.from} />
            <View style={styles.body}>
              <View style={styles.top}>
                <Text style={styles.where} numberOfLines={1}>
                  {t(language, "threads.in", { name: r.convName })}
                </Text>
                <Text style={styles.when}>{compactWhen(r.activityAt, props.now, language)}</Text>
              </View>
              {isTrackedPr(r.pr) && r.pr !== undefined && (
                <Text style={styles.prRef}>{`${r.pr.repo} #${r.pr.number}`}</Text>
              )}
              <Text style={styles.root} numberOfLines={1}>
                {r.pr?.title ?? r.text}
              </Text>
              {r.last !== undefined && (
                <Text style={styles.last} numberOfLines={1}>
                  {`@${r.last.from}: ${r.last.text}`}
                </Text>
              )}
              {isTrackedPr(r.pr) && r.pr !== undefined ? (
                <PrLine pr={r.pr} language={language} compact />
              ) : (
                <Text style={styles.replies}>{replies}</Text>
              )}
            </View>
            {r.unread > 0 && (
              <Text style={styles.unread}>{r.unread > 99 ? "99+" : String(r.unread)}</Text>
            )}
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  // Same side padding (16) as the Chats list rows.
  bar: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 8,
    paddingVertical: 8,
    paddingHorizontal: 16,
  },
  spacer: { flex: 1 },
  chip: {
    minHeight: 36,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  chipOn: { backgroundColor: theme.colors.selected, borderColor: theme.colors.selected },
  chipText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  markAll: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 13 },
  taskRow: { gap: 6, paddingVertical: 10, paddingHorizontal: 16 },
  note: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13, padding: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  body: { flex: 1, minWidth: 0, gap: 2 },
  top: { flexDirection: "row", alignItems: "center", gap: 8 },
  where: { flex: 1, color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 12 },
  when: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  prRef: { color: theme.colors.textMuted, fontFamily: theme.font.mono, fontSize: 11.5 },
  root: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14.5 },
  last: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 13 },
  replies: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  unread: {
    minWidth: 22,
    minHeight: 22,
    borderRadius: 11,
    overflow: "hidden",
    backgroundColor: theme.colors.text,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 12,
    textAlign: "center",
    paddingVertical: 2,
    paddingHorizontal: 6,
  },
});
