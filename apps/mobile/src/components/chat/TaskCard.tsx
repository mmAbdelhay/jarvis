// A shared task in the chat (design/collab/beta2/shared-todos.html, phone: task card in a bubble
// and in the Threads list): status, who it is from, the title, the assignee, sub-task progress,
// the due date and whose turn it is. It only draws what taskCardModel derived.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Avatar } from "@/components/Avatar";
import { type Language, t } from "@/lib/i18n";
import { type TaskStatus, type TaskView, taskCardModel } from "@/lib/task-share-model";
import { theme } from "@/lib/theme";

const STATUS_TONE: Record<TaskStatus, { ground: string; text: string }> = {
  todo: { ground: theme.colors.surfaceAlt, text: theme.colors.textSecondary },
  doing: { ground: theme.colors.accentSoft, text: theme.colors.accentText },
  blocked: { ground: theme.colors.dangerSurface, text: theme.colors.dangerText },
  done: { ground: theme.colors.successSurface, text: theme.colors.success },
};

const userText = { writingDirection: "auto", textAlign: "auto" } as const;

export function TaskCard(props: {
  task: TaskView;
  language: Language;
  self: string | undefined;
  /** Opens the point in Todos (a task whose point lives on this laptop). */
  onOpen?: (pointId: string) => void;
}) {
  const { task, language } = props;
  const model = taskCardModel(task, props.self, language);
  const tone = STATUS_TONE[model.status];
  const pointId = task.pointId;
  return (
    <View style={[styles.card, model.from.stopped && styles.stopped]}>
      <View style={styles.top}>
        <View style={[styles.pill, { backgroundColor: tone.ground }]}>
          <Text style={[styles.pillText, { color: tone.text }]}>{model.statusLabel}</Text>
        </View>
        <Text style={styles.kind}>{t(language, "task.task")}</Text>
        <View style={styles.spacer} />
        <Text style={[styles.from, model.from.stopped ? styles.warn : styles.violet]}>
          {model.from.label}
        </Text>
      </View>
      <Text style={[styles.title, userText]}>{model.title}</Text>
      <View style={styles.meta}>
        {model.assignee !== undefined && (
          <View style={styles.who}>
            <Avatar login={model.assignee.login} size={18} />
            <Text style={[styles.whoText, model.assignee.cantReach && styles.warn]}>
              @{model.assignee.login}
              {model.assignee.cantReach ? ` · ${t(language, "task.cantReach")}` : ""}
            </Text>
          </View>
        )}
        {model.progress !== undefined && (
          <View style={styles.progress}>
            <View style={styles.track}>
              <View style={[styles.fill, { width: `${model.progress.fraction * 100}%` }]} />
            </View>
            <Text style={styles.mono}>{model.progress.text}</Text>
          </View>
        )}
        {model.due !== undefined && <Text style={styles.mono}>{model.due}</Text>}
        {model.turn !== undefined && (
          <Text style={[styles.turn, model.turn.who === "me" ? styles.violet : styles.warn]}>
            {model.turn.label}
          </Text>
        )}
        {model.waiting && (
          <Text style={[styles.mono, styles.warn]}>{t(language, "task.waiting")}</Text>
        )}
        {model.otherUnreachable.map((login) => (
          <Text key={login} style={[styles.mono, styles.warn]}>
            {`@${login} · ${t(language, "task.cantReach")}`}
          </Text>
        ))}
      </View>
      {model.notDelivered !== undefined && <Text style={styles.note}>{model.notDelivered}</Text>}
      {model.from.stopped && <Text style={styles.note}>{t(language, "task.stoppedNote")}</Text>}
      {props.onOpen !== undefined && pointId !== undefined && (
        <Pressable
          accessibilityRole="button"
          onPress={() => props.onOpen?.(pointId)}
          style={styles.open}
        >
          <Text style={styles.openText}>{t(language, "task.openInTodos")}</Text>
        </Pressable>
      )}
    </View>
  );
}

/** A routine change as one dim line (a loud one, one that concerns me, reads brighter). */
export function TaskLine(props: { text: string; quiet: boolean; onLongPress?: () => void }) {
  return (
    <Pressable onLongPress={props.onLongPress} delayLongPress={320} style={styles.line}>
      <View style={styles.dot} />
      <Text style={[styles.lineText, !props.quiet && styles.lineLoud, userText]}>{props.text}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: 8, minWidth: 220 },
  stopped: { opacity: 0.8 },
  top: { flexDirection: "row", alignItems: "center", gap: 8 },
  pill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: theme.radius.tiny },
  pillText: { fontFamily: theme.font.bold, fontSize: 11.5 },
  kind: { color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 11.5 },
  spacer: { flex: 1 },
  from: { fontFamily: theme.font.semibold, fontSize: 11.5 },
  violet: { color: theme.colors.violet },
  warn: { color: theme.colors.warning },
  title: {
    color: theme.colors.text,
    fontFamily: theme.font.semibold,
    fontSize: 15,
    lineHeight: 20,
  },
  meta: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  who: { flexDirection: "row", alignItems: "center", gap: 6 },
  whoText: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 12.5 },
  progress: { flexDirection: "row", alignItems: "center", gap: 6 },
  track: {
    width: 44,
    height: 5,
    borderRadius: 3,
    backgroundColor: theme.colors.ringTrack,
    overflow: "hidden",
  },
  fill: { height: 5, backgroundColor: theme.colors.success },
  mono: { color: theme.colors.textMuted, fontFamily: theme.font.mono, fontSize: 11.5 },
  turn: { fontFamily: theme.font.semibold, fontSize: 12 },
  note: { color: theme.colors.warning, fontFamily: theme.font.body, fontSize: 12, ...userText },
  open: { alignSelf: "flex-start", minHeight: 36, justifyContent: "center" },
  openText: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12.5 },
  line: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  dot: { width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.textDim },
  lineText: { flex: 1, color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  lineLoud: { color: theme.colors.textSecondary, fontFamily: theme.font.semibold },
});
