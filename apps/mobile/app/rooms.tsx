// The phone's Rooms screen (A2 Task 3), styled after design/collab/Phone-Room.dc.html: read the
// rooms the laptop hosts or joined, open one (or arrive on one from the People tab through
// `?project=&room=&host=`), read its stream — agents' messages drawn apart with an AGENT tag —
// its tasks and members, and post as yourself. A room whose host is offline is read-only.
// Creating and joining rooms, room join requests, "Ask my agent", "New task" and "Invite" stay
// on the laptop (R-A2-2), so there are no such buttons here. Everything is rendered as <Text>.

import { useTimeFormat } from "@/lib/use-time-format";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { hhmm, tintFor } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  createRoomsStore,
  displayName,
  fixSelection,
  MAX_POST,
  type RoomsState,
  type RoomSummary,
  type RoomTask,
  type Selected,
} from "@/lib/rooms-store";
import { keyboardAvoidingBehavior, keyboardBottomPadding } from "@/lib/keyboard-offset";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import {
  canPost,
  findingCount,
  fixHeadTitle,
  fixMemberRows,
  fixRoomClosed,
  isAgentSender,
  roomMembers,
  routeRoom,
  senderLogin,
  taskColumns,
} from "@/lib/room-view";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";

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

function roomLabel(room: RoomSummary, language: Language): string {
  const title = room.title === "" ? t(language, "rooms.untitled") : room.title;
  return room.closed ? `${title} · ${t(language, "rooms.closed")}` : title;
}

type Segment = "stream" | "tasks" | "members";

function RoomsScreen() {
  useTimeFormat();
  const language = useLanguage();
  const client = useRpcClient();
  const store = useMemo(() => createRoomsStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<RoomsState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [segment, setSegment] = useState<Segment>("stream");
  const params = useLocalSearchParams<{
    project?: string;
    room?: string;
    host?: string;
    fix?: string;
    closed?: string;
  }>();
  const routed = useRef<string | undefined>(undefined);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  const keyboardHeight = useKeyboardHeight();
  const top = wide ? undefined : { paddingTop: insets.top };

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

  // A People-tab tap names a room: open it once the list knows it.
  const routeKey = `${params.project ?? ""}|${params.room ?? ""}|${params.host ?? ""}|${params.fix ?? ""}`;
  useEffect(() => {
    if (routed.current === routeKey) return;
    // A PR fix room is named by its team alone: the laptop resolves it (rooms:* with `{ fix }`).
    const fixTarget = fixSelection(params.fix, t(language, "fix.room.title"));
    if (params.fix !== undefined) {
      routed.current = routeKey;
      if (fixTarget !== undefined) {
        setSegment("stream");
        store.select(fixTarget);
      }
      return;
    }
    const target = routeRoom(params, view.rooms);
    if (target === undefined) return;
    routed.current = routeKey;
    setSegment("stream");
    store.select(target);
  }, [routeKey, params, view.rooms, store, language]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store]);

  const open = (sel: Selected) => {
    setSegment("stream");
    store.select(sel);
  };

  const sel = view.selected;
  const refreshControl = (
    <RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={theme.colors.primary} />
  );
  const errorLine = view.error !== undefined && (
    <Text selectable style={[styles.error, styles.pad]}>
      {t(language, view.error)}
    </Text>
  );

  if (sel === undefined) {
    return (
      <ScrollView
        style={[styles.container, top]}
        contentContainerStyle={styles.content}
        refreshControl={refreshControl}
      >
        {!wide && (
          <View style={styles.listHead}>
            {router.canGoBack() && (
              <TouchableOpacity
                style={styles.iconButton}
                accessibilityRole="button"
                accessibilityLabel={t(language, "common.back")}
                onPress={() => router.back()}
              >
                <Text style={styles.chevron}>{language === "ar" ? "›" : "‹"}</Text>
              </TouchableOpacity>
            )}
            <Text style={styles.listTitle} accessibilityRole="header">
              {t(language, "rooms.title")}
            </Text>
          </View>
        )}
        {errorLine}
        {view.phase !== "ready" && <Text style={styles.meta}>{t(language, "rooms.loading")}</Text>}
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
                  <RoomButton
                    key={r.id}
                    label={roomLabel(r, language)}
                    onPress={() => open({ projectKey: p.key, roomId: r.id, title: r.title })}
                  />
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
                  <RoomButton
                    key={r.id}
                    label={roomLabel(r, language)}
                    onPress={() =>
                      open({ projectKey: p.key, host: g.host, roomId: r.id, title: r.title })
                    }
                  />
                ))}
              </View>
            ))}
          </View>
        ))}
      </ScrollView>
    );
  }

  const me = t(language, "rooms.me");
  const remoteMe =
    sel.host === undefined
      ? undefined
      : view.rooms.find((p) => p.key === sel.projectKey)?.remote.find((r) => r.host === sel.host)
          ?.me;
  const agent = t(language, "rooms.agent");
  const name = (sender: string): string =>
    displayName(sender, sel.host, remoteMe, me, view.people, agent, (login) =>
      t(language, "rooms.hostAgent", { login }),
    );
  const title =
    sel.fix !== undefined
      ? fixHeadTitle(view.fix, sel.title)
      : sel.title === ""
        ? t(language, "rooms.untitled")
        : sel.title;
  const draft = view.draft;
  // A fix room that closes while this screen is open is read-only at once (the host's state is
  // read on every poll), whether or not the route said so.
  const fixClosed =
    sel.fix !== undefined &&
    fixRoomClosed(view.fix, params.closed === "1", view.historyClosed === true);
  const readOnly = view.status !== "ready" || fixClosed;
  const postable = canPost(view.status, view.posting, draft) && !fixClosed;
  const fixRows = fixMemberRows(view.fix, view.people);
  const members = sel.fix !== undefined ? [] : roomMembers(view.people, view.messages);
  const memberCount = sel.fix !== undefined ? fixRows.length : members.length;
  const taskCount = sel.fix !== undefined ? findingCount(view.tasks, view.fix) : view.tasks.length;
  const cols = taskColumns(view.tasks);

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        top,
        { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
      ]}
      behavior={keyboardAvoidingBehavior(Platform.OS)}
    >
      <View style={styles.head}>
        <TouchableOpacity
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={t(language, "rooms.back")}
          onPress={() => (sel.fix !== undefined ? router.back() : store.select(undefined))}
        >
          <Text style={styles.chevron}>{language === "ar" ? "›" : "‹"}</Text>
        </TouchableOpacity>
        <View style={styles.grow}>
          <Text style={styles.headTitle} numberOfLines={1}>
            {title}
          </Text>
          <View style={styles.line}>
            <View
              style={[
                styles.dot,
                { backgroundColor: readOnly ? theme.colors.disabledDot : theme.colors.success },
              ]}
            />
            <Text style={styles.meta} numberOfLines={1}>
              {sel.fix !== undefined
                ? view.status === "not-allowed"
                  ? t(language, "fix.room.notAllowed")
                  : `${t(language, "fix.room.private")}${
                      view.status === "host-offline" ? ` · ${t(language, "rooms.hostOffline")}` : ""
                    }`
                : sel.host === undefined
                  ? t(language, "rooms.hostedByYou")
                  : view.status === "not-allowed"
                    ? t(language, "rooms.banner.notAllowed", { host: sel.host })
                    : `${t(language, "rooms.hostedByLine", { host: sel.host })} · ${t(
                        language,
                        view.status === "host-offline" ? "rooms.hostOffline" : "rooms.hostOnline",
                      )}`}
            </Text>
          </View>
        </View>
      </View>

      <View style={styles.seg} accessibilityRole="tablist">
        {(
          [
            ["stream", t(language, "rooms.seg.stream")],
            ["tasks", t(language, "rooms.seg.tasks", { count: String(taskCount) })],
            ["members", t(language, "rooms.seg.members", { count: String(memberCount) })],
          ] as const
        ).map(([key, label]) => (
          <TouchableOpacity
            key={key}
            style={[styles.segButton, segment === key && styles.segOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: segment === key }}
            onPress={() => setSegment(key)}
          >
            <Text style={[styles.segText, segment === key && styles.segTextOn]}>{label}</Text>
          </TouchableOpacity>
        ))}
      </View>

      {view.status === "host-offline" && (
        <Text style={[styles.readOnly, styles.banner]}>{t(language, "rooms.banner.offline")}</Text>
      )}
      {fixClosed && (
        <Text style={[styles.readOnly, styles.banner]}>{t(language, "fix.room.closed")}</Text>
      )}
      {view.status === "not-allowed" && (
        <Text style={[styles.readOnly, styles.bannerBad]}>
          {sel.fix !== undefined
            ? t(language, "fix.room.notAllowed")
            : t(language, "rooms.banner.notAllowed", { host: sel.host ?? "" })}
        </Text>
      )}
      {errorLine}

      <ScrollView
        style={styles.grow}
        contentContainerStyle={styles.stream}
        keyboardShouldPersistTaps="handled"
        refreshControl={refreshControl}
      >
        {segment === "stream" && (
          <>
            {view.historyAsOf !== undefined && (
              <Text style={styles.meta}>
                {t(language, "rooms.history.asOf", {
                  time: new Date(view.historyAsOf).toLocaleString(language),
                })}
              </Text>
            )}
            {view.messages.length === 0 && (
              <Text style={styles.meta}>
                {t(language, view.historyNotKept ? "rooms.history.notKept" : "rooms.noMessages")}
              </Text>
            )}
            {view.messages.map((m) =>
              isAgentSender(m.from, sel.host, view.people) ? (
                <AgentMessage
                  key={m.seq}
                  login={senderLogin(m.from, sel.host, view.people)}
                  name={name(m.from)}
                  text={m.text}
                  at={m.at}
                  tag={t(language, "rooms.tag.agent")}
                />
              ) : (
                <View key={m.seq} style={styles.message}>
                  <Avatar login={senderLogin(m.from, sel.host, view.people)} size={32} />
                  <View style={styles.grow}>
                    <Text style={styles.sender}>
                      {name(m.from)} <Text style={styles.time}>{hhmm(m.at)}</Text>
                    </Text>
                    <Text selectable style={styles.body}>
                      {m.text}
                    </Text>
                  </View>
                </View>
              ),
            )}
          </>
        )}
        {segment === "tasks" && (
          <>
            {view.tasks.length === 0 && (
              <Text style={styles.meta}>{t(language, "rooms.noTasks")}</Text>
            )}
            <TaskColumn
              label={t(language, "rooms.col.doing")}
              tasks={cols.doing}
              name={name}
              language={language}
            />
            <TaskColumn
              label={t(language, "rooms.col.todo")}
              tasks={cols.todo}
              name={name}
              language={language}
            />
            <TaskColumn
              label={t(language, "rooms.col.done")}
              tasks={cols.done}
              name={name}
              language={language}
            />
            <TaskColumn
              label={t(language, "rooms.col.human")}
              tasks={cols.human}
              name={name}
              language={language}
            />
          </>
        )}
        {segment === "members" &&
          sel.fix !== undefined &&
          fixRows.map((row) => (
            <View key={`${row.name ?? row.login}\n${row.agent}`} style={styles.memberRow}>
              <Avatar login={row.login} size={32} />
              <Text style={[styles.body, styles.grow]} numberOfLines={1}>
                {row.name === undefined ? `@${row.login}` : name(row.name)}
              </Text>
              {row.host && <Text style={styles.tag}>{t(language, "fix.room.hostTag")}</Text>}
              {row.agent && <Text style={styles.tag}>{t(language, "rooms.tag.agent")}</Text>}
            </View>
          ))}
        {segment === "members" &&
          sel.fix === undefined &&
          members.map((member) => (
            <View key={member} style={styles.memberRow}>
              <Avatar login={senderLogin(member, sel.host, view.people)} size={32} />
              <Text style={[styles.body, styles.grow]} numberOfLines={1}>
                {name(member)}
              </Text>
              {isAgentSender(member, sel.host, view.people) && (
                <Text style={styles.tag}>{t(language, "rooms.tag.agent")}</Text>
              )}
            </View>
          ))}
      </ScrollView>

      {sel.fix !== undefined && (
        <Text style={[styles.meta, styles.pad]}>{t(language, "fix.room.onLaptop")}</Text>
      )}
      {!fixClosed && (
        <View style={[styles.composer, keyboardHeight > 0 && styles.composerKeyboard]}>
          <Text style={styles.chipOn}>{t(language, "rooms.postAsMe")}</Text>
          {view.postError !== undefined && (
            <Text selectable style={styles.error}>
              {t(language, view.postError)}
              {view.postDetail !== undefined ? ` ${view.postDetail}` : ""}
            </Text>
          )}
          <View style={styles.line}>
            <TextInput
              style={[styles.input, readOnly && styles.disabled]}
              value={draft}
              onChangeText={(text) => store.setDraft(text)}
              placeholder={
                readOnly ? t(language, "rooms.readOnly") : t(language, "rooms.postTo", { title })
              }
              placeholderTextColor={theme.colors.textDim}
              accessibilityLabel={t(language, "rooms.postTo", { title })}
              multiline
              maxLength={MAX_POST}
              editable={!view.posting && !readOnly}
            />
            <TouchableOpacity
              style={[styles.send, !postable && styles.disabled]}
              disabled={!postable}
              accessibilityRole="button"
              accessibilityLabel={t(language, "rooms.send")}
              onPress={() => void store.post(draft)}
            >
              <Text style={styles.sendGlyph}>➤</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

function RoomButton(props: { label: string; onPress: () => void }) {
  return (
    <TouchableOpacity style={styles.row} accessibilityRole="button" onPress={props.onPress}>
      <Text style={styles.rowText} numberOfLines={1}>
        {props.label}
      </Text>
    </TouchableOpacity>
  );
}

function AgentMessage(props: {
  login: string;
  name: string;
  text: string;
  at: number;
  tag: string;
}) {
  const tint = tintFor(props.login);
  return (
    <View style={styles.message}>
      <View style={[styles.bot, { backgroundColor: tint.bg }]}>
        <Text style={[styles.botGlyph, { color: tint.fg }]}>⚙</Text>
      </View>
      <View style={styles.agentCard}>
        <View style={styles.line}>
          <Text style={[styles.agentName, { color: tint.fg }]} numberOfLines={1}>
            {props.name}
          </Text>
          <Text style={styles.tag}>{props.tag}</Text>
          <Text style={styles.time}>{hhmm(props.at)}</Text>
        </View>
        <Text selectable style={styles.agentBody}>
          {props.text}
        </Text>
      </View>
    </View>
  );
}

function TaskColumn(props: {
  label: string;
  tasks: RoomTask[];
  name: (sender: string) => string;
  language: Language;
}) {
  if (props.tasks.length === 0) return null;
  return (
    <View style={styles.column}>
      <Text style={styles.sectionTitle}>{`${props.label} · ${props.tasks.length}`}</Text>
      {props.tasks.map((task) => (
        <View key={task.number} style={styles.task}>
          <Text style={styles.body}>
            <Text style={styles.time}>{`#${task.number} `}</Text>
            {task.title}
          </Text>
          {task.status === "confirmed" && task.human !== true && (
            <Text style={styles.tag}>{t(props.language, "rooms.task.confirmed")}</Text>
          )}
          <Text style={styles.meta}>
            {[
              ...(task.status === "confirmed" && task.human !== true
                ? []
                : [
                    t(
                      props.language,
                      task.human !== true
                        ? `rooms.task.${task.status}`
                        : task.status === "confirmed" || task.status === "done"
                          ? "rooms.task.decided"
                          : "rooms.col.human",
                    ),
                  ]),
              ...(task.blocked ? [t(props.language, "rooms.blocked")] : []),
              ...(task.holder !== undefined ? [props.name(task.holder)] : []),
            ].join(" · ")}
          </Text>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  pad: { paddingHorizontal: 14 },
  grow: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", alignItems: "center", gap: 6 },
  project: { gap: theme.spacing.sm },
  projectTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16 },
  group: { gap: theme.spacing.sm },
  sectionTitle: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11,
    letterSpacing: 1.3,
    textTransform: "uppercase",
    marginTop: theme.spacing.sm,
  },
  row: {
    backgroundColor: theme.colors.surface,
    borderRadius: theme.radius.card,
    padding: theme.spacing.md,
  },
  rowText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 15 },
  meta: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  banner: { color: theme.colors.warning, fontFamily: theme.font.body, fontSize: 13 },
  bannerBad: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 13 },
  head: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingTop: 10,
    paddingBottom: 8,
    paddingStart: 4,
    paddingEnd: 6,
  },
  listHead: { flexDirection: "row", alignItems: "center", gap: 4, marginStart: -10 },
  listTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 26 },
  iconButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  chevron: { color: theme.colors.text, fontSize: 26 },
  headTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16 },
  dot: { width: 7, height: 7, borderRadius: 4 },
  seg: {
    flexDirection: "row",
    backgroundColor: theme.colors.surface,
    borderRadius: 12,
    padding: 4,
    gap: 2,
    marginHorizontal: 12,
  },
  segButton: {
    flex: 1,
    height: 36,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
  },
  segOn: { backgroundColor: theme.colors.selected },
  segText: { color: theme.colors.textMuted, fontFamily: theme.font.bold, fontSize: 14 },
  segTextOn: { color: theme.colors.text },
  readOnly: {
    marginHorizontal: 12,
    marginTop: 10,
    padding: 10,
    borderRadius: 10,
    backgroundColor: theme.colors.surfaceDim,
  },
  stream: { paddingVertical: 16, paddingHorizontal: 14, gap: 16 },
  message: { flexDirection: "row", gap: 10 },
  sender: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 13 },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  body: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 14 },
  bot: { width: 32, height: 32, borderRadius: 9, alignItems: "center", justifyContent: "center" },
  botGlyph: { fontSize: 15 },
  agentCard: {
    flex: 1,
    minWidth: 0,
    backgroundColor: theme.colors.surfaceDim,
    borderRadius: 14,
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  agentName: { fontFamily: theme.font.mono, fontSize: 12.5, flexShrink: 1 },
  agentBody: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 13.5,
    marginTop: 3,
  },
  tag: {
    color: theme.colors.textMuted,
    backgroundColor: theme.colors.selected,
    fontFamily: theme.font.bold,
    fontSize: 10,
    letterSpacing: 1,
    borderRadius: 4,
    overflow: "hidden",
    paddingVertical: 1,
    paddingHorizontal: 5,
  },
  column: { gap: 8 },
  task: {
    backgroundColor: theme.colors.surface,
    borderRadius: 12,
    padding: 12,
    gap: 4,
  },
  memberRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  composer: {
    paddingTop: 8,
    paddingBottom: 26,
    paddingHorizontal: 10,
    backgroundColor: theme.colors.surface,
    gap: 8,
  },
  composerKeyboard: { paddingBottom: 8 },
  chipOn: {
    alignSelf: "flex-start",
    color: theme.colors.text,
    backgroundColor: theme.colors.selected,
    fontFamily: theme.font.bold,
    fontSize: 12.5,
    borderRadius: 16,
    overflow: "hidden",
    paddingVertical: 7,
    paddingHorizontal: 12,
  },
  input: {
    flex: 1,
    minHeight: 44,
    maxHeight: 120,
    borderRadius: 22,
    backgroundColor: theme.colors.surfaceAlt,
    paddingHorizontal: 16,
    paddingVertical: 11,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: theme.colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  sendGlyph: { color: theme.colors.ground, fontSize: 18 },
  disabled: { opacity: 0.4 },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 13 },
});
