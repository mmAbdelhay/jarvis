// The chosen project's running Claude sessions, and the way to every session
// (what used to be the Sessions tab).
import type { Session } from "@jarvis/core";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { ResumeButton } from "@/components/ResumeButton";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { parseSession } from "@/lib/session-parse";
import { paneRoute } from "@/lib/pane-attention";
import { canOpenRow, mergeSessions, recentRows } from "@/lib/sessions-merge";
import { parseSessionList, type SessionRowView } from "@/lib/sessions-store";
import { theme } from "@/lib/theme";

function savedSessions(value: unknown): Session[] {
  const list = Array.isArray(value) ? value : (value as { sessions?: unknown } | null)?.sessions;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => parseSession(item) ?? []);
}

export function WorkspaceSessions({ project }: { project: string }) {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const [rows, setRows] = useState<SessionRowView[]>([]);
  const [history, setHistory] = useState<Session[]>([]);
  useFocusEffect(
    useCallback(() => {
      let live = true;
      const show = (value: unknown) => {
        if (live) setRows(parseSessionList(value));
      };
      const stop = client.onPush("sessions:update", show);
      // The other screens keep their own subscription to this channel.
      client.subscribe("sessions:update");
      const load = () => {
        void client.call("sessions:list", []).then((reply) => {
          if (reply.ok) show(reply.value);
        });
        void client.call("history:list", [{ limit: 30 }]).then((reply) => {
          if (live && reply.ok) setHistory(savedSessions(reply.value));
        });
      };
      load();
      // The laptop only notices a finished terminal agent when it looks again.
      void client.call("sessions:refresh", []).then((reply) => {
        if (reply.ok && live) load();
      });
      return () => {
        live = false;
        stop();
      };
    }, [client]),
  );
  const own = recentRows(mergeSessions(rows, history), project, Date.now());
  return (
    <View style={styles.section}>
      <Text style={styles.title}>{t(language, "nav.sessions")}</Text>
      {own.map((row) => (
        <Pressable
          key={row.id}
          accessibilityRole="button"
          disabled={!canOpenRow(row)}
          onPress={() =>
            router.push(
              row.terminalPaneKey === undefined
                ? { pathname: "/session/[id]", params: { id: row.id } }
                : paneRoute(row.terminalPaneKey),
            )
          }
          style={styles.row}
        >
          <Icon name="sessions" size={18} color={theme.colors.accent} />
          <View style={styles.text}>
            <Text style={styles.name} numberOfLines={1}>
              {row.summary === "" ? row.label : row.summary}
            </Text>
            <Text style={styles.meta} numberOfLines={1}>
              {t(
                language,
                row.state === "done" || row.state === "dead"
                  ? "sessions.finished"
                  : `sessions.state.${row.state}`,
              )}
            </Text>
          </View>
          <ResumeButton
            variant="inline"
            sessionId={row.id}
            project={row.project}
            state={row.state}
          />
        </Pressable>
      ))}
      <Pressable
        accessibilityRole="button"
        onPress={() => router.navigate("/sessions")}
        style={styles.row}
      >
        <Icon name="history" size={18} color={theme.colors.textMuted} />
        <Text style={[styles.name, styles.text]}>{t(language, "workspace.allSessions")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: theme.spacing.sm },
  title: { ...theme.type.sectionLabel, color: theme.colors.textDim },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: 48,
    paddingHorizontal: theme.spacing.md,
    paddingVertical: 8,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  text: { flex: 1, minWidth: 0 },
  name: { ...theme.type.rowTitle, color: theme.colors.text, textAlign: "auto" },
  meta: { ...theme.type.meta, color: theme.colors.textMuted, textAlign: "auto" },
});
