import { Pressable, StyleSheet, Text, View } from "react-native";
import type { ChangeCountsView } from "@/lib/change-counts";
import type { SessionSummary } from "@/lib/dashboard-store";
import { type ActiveRow, activeRows, activeSubtitle, activeTitle } from "@/lib/home-active";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { type WhereHere, asOf } from "@/lib/where-context";
import { MachineHeading } from "@/components/MachineTag";

/**
 * Phone Home's "Active" section: the live sessions, waiting ones first, each
 * with the agent, how long it has run and (once the laptop has pushed them)
 * its +/- line counts. One typed into a Jarvis terminal opens that
 * terminal; one outside Jarvis is shown but cannot be opened.
 */
export function ActiveList(props: {
  language: Language;
  /** Without a connection an empty list says nothing about the computer. */
  connected: boolean;
  sessions: readonly SessionSummary[];
  counts: ChangeCountsView;
  now: number;
  onOpen(sessionId: string): void;
  onAll(): void;
  /** Two machines: each one's sessions under its own name. */
  where?: WhereHere | undefined;
  /** Wide Home has this machine's in its own table. */
  onlyThere?: boolean;
}) {
  const rows = activeRows(props.sessions, props.counts);
  const { where, language } = props;
  return (
    <View style={styles.section} accessibilityLabel={t(props.language, "home.active")}>
      <View style={styles.header}>
        <Text style={styles.title}>{t(props.language, "home.active")}</Text>
        <Pressable accessibilityRole="link" onPress={props.onAll}>
          <Text style={styles.link}>{t(props.language, "dashboard.allSessions")}</Text>
        </Pressable>
      </View>
      {where !== undefined ? (
        (["laptop", "phone"] as const).map((side) => {
          const here = side === where.here;
          if (here && props.onlyThere === true) return null;
          // Never heard from: there is nothing to say about it.
          if (!here && where.other === undefined) return null;
          const own = here ? rows : activeRows(where.other?.sessions ?? [], {});
          return (
            <View key={side} style={styles.section}>
              <MachineHeading
                side={side}
                text={t(language, side === "laptop" ? "where.onLaptop" : "where.onPhone")}
                note={here ? undefined : asOf(language, where)}
              />
              {own.length === 0 && <Text style={styles.empty}>{t(language, "where.nothing")}</Text>}
              {own.map((row) => {
                const session = here
                  ? undefined
                  : where.other?.sessions.find((other) => other.id === row.id);
                const onPress =
                  session === undefined
                    ? openRow(row, props.onOpen)
                    : row.openId === undefined
                      ? undefined
                      : () => where.open(session);
                return (
                  <Row
                    key={row.id}
                    row={row}
                    subtitle={activeSubtitle(language, row, props.now)}
                    onPress={onPress}
                  />
                );
              })}
            </View>
          );
        })
      ) : rows.length === 0 ? (
        <Text style={styles.empty}>
          {t(props.language, props.connected ? "dashboard.noSessions" : "dashboard.whenConnected")}
        </Text>
      ) : (
        rows.map((row) => (
          <Row
            key={row.id}
            row={row}
            subtitle={activeSubtitle(props.language, row, props.now)}
            onPress={openRow(row, props.onOpen)}
          />
        ))
      )}
    </View>
  );
}

function openRow(row: ActiveRow, onOpen: (id: string) => void): (() => void) | undefined {
  const { openId } = row;
  return openId === undefined ? undefined : () => onOpen(openId);
}

function Row(props: { row: ActiveRow; subtitle: string; onPress: (() => void) | undefined }) {
  const { row } = props;
  const title = activeTitle(row);
  return (
    <Pressable
      style={styles.row}
      onPress={props.onPress}
      disabled={props.onPress === undefined}
      accessibilityRole={props.onPress === undefined ? undefined : "button"}
      accessibilityLabel={props.onPress === undefined ? undefined : title}
    >
      <View
        style={[
          styles.dot,
          { backgroundColor: row.waiting ? theme.colors.warning : theme.colors.accent },
        ]}
      />
      <View style={styles.text}>
        <Text style={styles.rowTitle} numberOfLines={1}>
          {title}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {props.subtitle}
        </Text>
      </View>
      {row.counts !== undefined && (
        <Text style={styles.counts}>
          <Text style={styles.added}>+{row.counts.insertions}</Text>{" "}
          <Text style={styles.removed}>−{row.counts.deletions}</Text>
        </Text>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  title: { ...theme.type.sectionLabelLarge, color: theme.colors.textMuted },
  link: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.colors.link },
  empty: { ...theme.type.body, color: theme.colors.textMuted },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  dot: { width: 10, height: 10, borderRadius: theme.radius.full },
  text: { flex: 1, minWidth: 0 },
  rowTitle: { ...theme.type.rowTitle, color: theme.colors.text },
  sub: { ...theme.type.meta, color: theme.colors.textMuted },
  counts: { ...theme.type.mono, color: theme.colors.textMuted },
  added: { color: theme.colors.success },
  removed: { color: theme.colors.dangerText },
});
