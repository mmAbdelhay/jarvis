// The phone's Rooms screen (A2 Task 3): read the rooms the laptop hosts or joined, open one,
// read its messages and task board, and post as yourself. Creating and joining rooms stay on
// the laptop (R-A2-2), so there are no such buttons here. Everything is rendered as <Text>.

import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
  AppState,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  createRoomsStore,
  displayName,
  MAX_POST,
  type RoomsState,
  type RoomSummary,
  type Selected,
} from "@/lib/rooms-store";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";

export default function RoomsRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "rooms.title")}>
        <RoomsScreen />
      </WidePanel>
    </WideShell>
  );
}

function hhmm(at: number): string {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function roomLabel(room: RoomSummary, language: Language): string {
  const title = room.title === "" ? t(language, "rooms.untitled") : room.title;
  return room.closed ? `${title} · ${t(language, "rooms.closed")}` : title;
}

function RoomsScreen() {
  const language = useLanguage();
  const client = useRpcClient();
  const store = useMemo(() => createRoomsStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<RoomsState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [showTasks, setShowTasks] = useState(false);

  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      store.open();
      setView(store.get());
      return () => {
        unsubscribe();
        store.close();
      };
    }, [store]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store]);

  const open = (sel: Selected) => {
    setShowTasks(false);
    store.select(sel);
  };

  const sel = view.selected;
  const me = t(language, "rooms.me");
  const remoteMe =
    sel?.host === undefined
      ? undefined
      : view.rooms.find((p) => p.key === sel.projectKey)?.remote.find((r) => r.host === sel.host)
          ?.me;

  const agent = t(language, "rooms.agent");
  const draft = view.draft;
  const name = (sender: string): string =>
    sel === undefined
      ? sender
      : displayName(sender, sel.host, remoteMe, me, view.people, agent, (login) =>
          t(language, "rooms.hostAgent", { login }),
        );

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.error)}
        </Text>
      )}
      {sel === undefined ? (
        <>
          {view.phase !== "ready" && (
            <Text style={styles.meta}>{t(language, "rooms.loading")}</Text>
          )}
          {view.phase === "ready" && !view.unavailable && view.rooms.length === 0 && (
            <Text style={styles.meta}>{t(language, "rooms.empty")}</Text>
          )}
          {view.rooms.map((p) => (
            <View key={p.key} style={styles.project}>
              <Text style={styles.projectTitle}>{p.project}</Text>
              {p.hosted !== undefined && (
                <>
                  <Text style={styles.sectionTitle}>
                    {t(language, "rooms.hostedByMe")} ·{" "}
                    {t(language, p.hosted.members === 1 ? "rooms.member" : "rooms.members", {
                      count: String(p.hosted.members),
                    })}
                  </Text>
                  {p.hosted.rooms.length === 0 && (
                    <Text style={styles.meta}>{t(language, "rooms.noRooms")}</Text>
                  )}
                  {p.hosted.rooms.map((r) => (
                    <TouchableOpacity
                      key={r.id}
                      style={styles.row}
                      accessibilityRole="button"
                      onPress={() => open({ projectKey: p.key, roomId: r.id, title: r.title })}
                    >
                      <Text style={styles.rowText} numberOfLines={1}>
                        {roomLabel(r, language)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </>
              )}
              {p.remote.map((g) => (
                <View key={g.host} style={styles.group}>
                  <Text style={styles.sectionTitle}>
                    {t(language, "rooms.hostedBy", { host: g.host })}
                  </Text>
                  {g.status === "host-offline" && (
                    <Text style={styles.banner}>{t(language, "rooms.banner.offline")}</Text>
                  )}
                  {g.status === "not-allowed" && (
                    <Text style={styles.bannerBad}>
                      {t(language, "rooms.banner.notAllowed", { host: g.host })}
                    </Text>
                  )}
                  {g.restartAgents && (
                    <Text style={styles.meta}>{t(language, "rooms.restartAgents")}</Text>
                  )}
                  {g.rooms.length === 0 && (
                    <Text style={styles.meta}>{t(language, "rooms.noRooms")}</Text>
                  )}
                  {g.rooms.map((r) => (
                    <TouchableOpacity
                      key={r.id}
                      style={styles.row}
                      accessibilityRole="button"
                      onPress={() =>
                        open({ projectKey: p.key, host: g.host, roomId: r.id, title: r.title })
                      }
                    >
                      <Text style={styles.rowText} numberOfLines={1}>
                        {roomLabel(r, language)}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ))}
            </View>
          ))}
        </>
      ) : (
        <>
          <TouchableOpacity accessibilityRole="button" onPress={() => store.select(undefined)}>
            <Text style={styles.link}>‹ {t(language, "rooms.back")}</Text>
          </TouchableOpacity>
          <Text style={styles.projectTitle}>
            {sel.title === "" ? t(language, "rooms.untitled") : sel.title}
          </Text>
          {view.status === "host-offline" && (
            <Text style={styles.banner}>{t(language, "rooms.banner.offline")}</Text>
          )}
          {view.status === "not-allowed" && (
            <Text style={styles.bannerBad}>
              {t(language, "rooms.banner.notAllowed", { host: sel.host ?? "" })}
            </Text>
          )}
          <TouchableOpacity accessibilityRole="button" onPress={() => setShowTasks((v) => !v)}>
            <Text style={styles.link}>
              {t(language, "rooms.tasks", { count: String(view.tasks.length) })}
            </Text>
          </TouchableOpacity>
          {showTasks &&
            view.tasks.map((task) => (
              <Text key={task.number} style={styles.meta}>
                #{task.number} [{t(language, `rooms.task.${task.status}`)}
                {task.blocked ? `, ${t(language, "rooms.blocked")}` : ""}] {task.title}
                {task.holder !== undefined ? ` — ${name(task.holder)}` : ""}
              </Text>
            ))}
          {view.messages.length === 0 && (
            <Text style={styles.meta}>{t(language, "rooms.noMessages")}</Text>
          )}
          {view.messages.map((m) => (
            <Text key={m.seq} selectable style={styles.message}>
              <Text style={styles.meta}>[{hhmm(m.at)}] </Text>
              <Text style={styles.sender}>{name(m.from)}: </Text>
              {m.text}
            </Text>
          ))}
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={(text) => store.setDraft(text)}
            placeholder={t(language, "rooms.compose")}
            placeholderTextColor={theme.colors.textDim}
            multiline
            maxLength={MAX_POST}
            editable={!view.posting}
          />
          {view.postError !== undefined && (
            <Text selectable style={styles.error}>
              {t(language, view.postError)}
              {view.postDetail !== undefined ? ` ${view.postDetail}` : ""}
            </Text>
          )}
          <TouchableOpacity
            style={[styles.button, (view.posting || draft.trim() === "") && styles.disabled]}
            disabled={view.posting || draft.trim() === ""}
            accessibilityRole="button"
            onPress={() => void store.post(draft)}
          >
            <Text style={styles.buttonText}>{t(language, "rooms.send")}</Text>
          </TouchableOpacity>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  project: { gap: theme.spacing.sm },
  projectTitle: {
    color: theme.colors.text,
    fontSize: theme.font.size.md,
    fontWeight: theme.font.weight.bold,
  },
  group: { gap: theme.spacing.sm },
  sectionTitle: {
    color: theme.colors.textMuted,
    fontSize: theme.font.size.sm,
    fontWeight: theme.font.weight.bold,
    marginTop: theme.spacing.sm,
  },
  row: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
  },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1 },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  sender: { color: theme.colors.accentText, fontWeight: theme.font.weight.bold },
  message: { color: theme.colors.text, fontSize: theme.font.size.md },
  link: { color: theme.colors.accent, fontSize: theme.font.size.sm },
  banner: { color: theme.colors.warning, fontSize: theme.font.size.sm },
  bannerBad: { color: theme.colors.danger, fontSize: theme.font.size.sm },
  button: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
    alignSelf: "flex-start",
  },
  buttonText: { color: theme.colors.primaryText, fontWeight: theme.font.weight.bold },
  disabled: { opacity: 0.4 },
  input: {
    color: theme.colors.text,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    minHeight: 60,
  },
  error: { color: theme.colors.danger },
});
