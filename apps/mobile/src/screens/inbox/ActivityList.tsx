// The Inbox's Activity list (design/collab/beta2/chat-round.html, screen 5): what notified you in
// the last 30 days, with the laptop's filters as chips. A tap opens the chat or thread and reads
// the line. Names and previews are contacts' text, shown in <Text> only.
import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { ACTIVITY_FILTERS, type ActivityEntry, type ActivityFilter } from "@/lib/activity-model";
import { compactWhen } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

const GLYPH: Record<ActivityEntry["kind"], { glyph: string; tone: "accent" | "plain" | "bad" }> = {
  pr: { glyph: "↻", tone: "accent" },
  task: { glyph: "☑", tone: "accent" },
  mention: { glyph: "@", tone: "accent" },
  thread: { glyph: "💬", tone: "plain" },
  message: { glyph: "💬", tone: "plain" },
  call: { glyph: "✆", tone: "bad" },
  request: { glyph: "＋", tone: "plain" },
};

const PAGE = 50;

export function ActivityList(props: {
  language: Language;
  now: number;
  /** The laptop's unread count (the Unread chip shows it, not a local recount). */
  unread: number;
  /** Bumped when the log changed: the open page is read again. */
  tick: number;
  /** False for a laptop without the Activity log (an older Jarvis). */
  supported: boolean;
  load(input: {
    filter: ActivityFilter;
    limit: number;
    before?: string;
  }): Promise<{ entries: ActivityEntry[] } | undefined>;
  onOpen(entry: ActivityEntry): void;
  onMarkAll(): void;
}): React.JSX.Element {
  const { language } = props;
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [rows, setRows] = useState<ActivityEntry[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [more, setMore] = useState(false);
  const { load, tick } = props;
  // The chosen filter is asked of the laptop (it keeps 2000 lines), so every kind is reachable.
  useEffect(() => {
    let live = true;
    void tick;
    void load({ filter, limit: PAGE }).then((page) => {
      if (!live) return;
      if (page === undefined) {
        setState("error");
        return;
      }
      setRows(page.entries);
      setMore(page.entries.length >= PAGE);
      setState("ready");
    });
    return () => {
      live = false;
    };
  }, [load, filter, tick]);
  const showMore = () => {
    const last = rows[rows.length - 1];
    if (last === undefined) return;
    void load({ filter, limit: PAGE, before: last.id }).then((page) => {
      if (page === undefined) return;
      setRows((cur) => [...cur, ...page.entries]);
      setMore(page.entries.length >= PAGE);
    });
  };
  if (!props.supported) {
    return <Text style={styles.note}>{t(language, "activity.unsupported")}</Text>;
  }
  const unread = props.unread;
  return (
    <View>
      <View style={styles.bar} accessibilityLabel={t(language, "activity.filters")}>
        {ACTIVITY_FILTERS.map((f) => (
          <TouchableOpacity
            key={f}
            style={[styles.chip, filter === f && styles.chipOn]}
            accessibilityRole="button"
            accessibilityState={{ selected: filter === f }}
            onPress={() => {
              setState("loading");
              setFilter(f);
            }}
          >
            <Text style={styles.chipText}>
              {t(language, `activity.${f}`)}
              {f === "unread" && unread > 0 ? ` ${unread}` : ""}
            </Text>
          </TouchableOpacity>
        ))}
      </View>
      {unread > 0 && (
        <TouchableOpacity
          style={styles.markAll}
          accessibilityRole="button"
          onPress={props.onMarkAll}
        >
          <Text style={styles.markAllText}>{t(language, "activity.markAll")}</Text>
        </TouchableOpacity>
      )}
      {rows.length === 0 && state === "error" && (
        <Text style={styles.note}>{t(language, "activity.loadFailed")}</Text>
      )}
      {rows.length === 0 && state === "ready" && (
        <Text style={styles.note}>
          {t(
            language,
            filter === "all"
              ? "activity.empty"
              : filter === "unread"
                ? "activity.noUnread"
                : "activity.noMatch",
          )}
        </Text>
      )}
      {rows.map((e) => {
        const kind = GLYPH[e.kind] ?? GLYPH.message;
        return (
          <TouchableOpacity
            key={e.id}
            style={[styles.row, !e.read && styles.rowUnread]}
            accessibilityRole="button"
            accessibilityLabel={`${e.title}${e.read ? "" : `, ${t(language, "activity.unreadA11y")}`}`}
            onPress={() => {
              setRows((cur) => cur.map((x) => (x.id === e.id ? { ...x, read: true } : x)));
              props.onOpen(e);
            }}
          >
            <View
              style={[
                styles.kind,
                kind.tone === "accent" && styles.kindAccent,
                kind.tone === "bad" && styles.kindBad,
              ]}
            >
              <Text style={styles.kindText}>{kind.glyph}</Text>
            </View>
            <View style={styles.body}>
              <Text style={[styles.title, e.read && styles.titleRead]} numberOfLines={1}>
                {e.title}
              </Text>
              {e.body !== "" && (
                <Text style={styles.preview} numberOfLines={1}>
                  {e.body}
                </Text>
              )}
            </View>
            <Text style={styles.when}>{compactWhen(e.at, props.now, language)}</Text>
          </TouchableOpacity>
        );
      })}
      {more && (
        <TouchableOpacity style={styles.markAll} accessibilityRole="button" onPress={showMore}>
          <Text style={styles.markAllText}>{t(language, "activity.more")}</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 8 },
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
  markAll: {
    minHeight: 44,
    justifyContent: "center",
    alignSelf: "flex-start",
    paddingHorizontal: 4,
  },
  markAllText: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 13 },
  note: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13, padding: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 64,
    paddingVertical: 10,
    paddingHorizontal: 4,
  },
  rowUnread: { borderStartWidth: 3, borderStartColor: theme.colors.accent },
  kind: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  kindAccent: { backgroundColor: theme.colors.accentSoft },
  kindBad: { backgroundColor: theme.colors.dangerSurface },
  kindText: { color: theme.colors.textSecondary, fontSize: 14 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  titleRead: { color: theme.colors.textSecondary, fontFamily: theme.font.body },
  preview: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  when: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11.5 },
});
