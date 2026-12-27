// The People tab (Phone-People.dc.html): one search box over Direct (contacts and 1:1 chats),
// Groups (group chats) and Rooms. A tap opens the existing /chat or /rooms screen on that
// person, conversation or room. Connect requests wait in the Inbox (the footer links there).
// Everything shown is a contact's or the laptop's text, already cleaned by the stores.

import { useTimeFormat } from "@/lib/use-time-format";
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useState } from "react";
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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { SegmentTabs } from "@/components/SegmentTabs";
import { Icon } from "@/components/Icon";
import { PeopleDevice } from "@/components/PeopleDevice";
import { ThisPhoneAlertsCard } from "@/components/ThisPhoneAlertsCard";
import { PhoneContactsAdmin } from "@/components/PhoneContactsAdmin";
import { StatusSheet } from "@/components/StatusSheet";
import { END_KEY } from "@/lib/call-store";
import { chatLocal } from "@/lib/chat-local-file";
import { type ChatState, createChatStore } from "@/lib/chat-store";
import { compactWhen, hhmm } from "@/lib/collab-ui";
import { type CollabState, createCollabStore } from "@/lib/collab-store";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  type DirectRow,
  type GroupRow,
  peopleEmpty,
  peopleSections,
  type RoomRow,
} from "@/lib/people-model";
import {
  PEOPLE_SEGMENTS,
  type PeopleSegment,
  callListRows,
  segmentBadges,
} from "@/lib/people-segments";
import { ThreadsList } from "@/screens/chat/ThreadsList";
import { createRoomsStore, type RoomsState } from "@/lib/rooms-store";
import { type ContactStatus, liveContactStatus, STATUS_LABEL } from "@/lib/status-model";
import { useStatus } from "@/lib/use-status";
import { useRpcClient } from "@/lib/rpc-context";
import { tabBadge } from "@/lib/tab-model";
import { theme } from "@/lib/theme";
import { useInbox } from "@/lib/use-inbox";
import { useLayoutClass } from "@/lib/use-layout-class";
import { textDirection } from "@/lib/voice-screen";

type Openable = { open(): void; close(): void; subscribe(fn: () => void): () => void };

function useStore<S>(store: Openable & { get(): S }): S {
  const [view, setView] = useState<S>(store.get());
  useFocusEffect(
    useCallback(() => {
      const off = store.subscribe(() => setView(store.get()));
      store.open();
      setView(store.get());
      return () => {
        off();
        store.close();
      };
    }, [store]),
  );
  return view;
}

export default function PeopleScreen() {
  useTimeFormat();
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  const collab = useMemo(() => createCollabStore({ client, appState: AppState }), [client]);
  const chat = useMemo(() => createChatStore({ client, appState: AppState }), [client]);
  const rooms = useMemo(() => createRoomsStore({ client, appState: AppState }), [client]);
  const collabView = useStore<CollabState>(collab);
  const chatView = useStore<ChatState>(chat);
  const roomsView = useStore<RoomsState>(rooms);
  const inbox = useInbox();
  const [query, setQuery] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  // The mute list, subscribed: muting a conversation moves the Threads badge at once.
  const [local, setLocal] = useState(chatLocal.get());
  useEffect(() => {
    void chatLocal.load();
    setLocal(chatLocal.get());
    return chatLocal.subscribe(setLocal);
  }, []);
  const [segment, setSegment] = useState<PeopleSegment>("chats");
  // The Threads list is fetched once the segment is opened, then kept fresh by chat updates.
  useEffect(() => {
    if (segment === "threads") void chat.loadThreads();
  }, [segment, chat]);
  const [statusOpen, setStatusOpen] = useState(false);
  const status = useStatus();

  const collabStatus = collabView.status;
  const self = collabStatus?.state === "signed-in" ? collabStatus.login : chatView.self;
  const signedIn =
    collabStatus === undefined || collabStatus.state === "signing-in"
      ? undefined
      : collabStatus.state === "signed-in";
  const sections = useMemo(
    () =>
      peopleSections({
        contacts: collabView.contacts,
        presence: collabView.presence,
        conversations: chatView.conversations,
        rooms: roomsView.rooms,
        ...(self === undefined ? {} : { self }),
        query,
      }),
    [collabView, chatView.conversations, roomsView.rooms, self, query],
  );
  const empty = peopleEmpty({
    signedIn,
    contacts: collabView.contacts,
    requests: collabView.requests,
    conversations: chatView.conversations,
    rooms: roomsView.rooms,
  });
  const shown = {
    direct: segment === "chats" ? sections.direct : [],
    groups: segment === "groups" ? sections.groups : [],
    rooms: segment === "groups" ? sections.rooms : [],
  };
  const nothing = shown.direct.length + shown.groups.length + shown.rooms.length === 0;
  const badge = tabBadge(inbox.count);
  const now = Date.now();
  const badges = segmentBadges({
    sections,
    history: inbox.history,
    dismissed: inbox.dismissed,
    now,
    // The same number as the tab badge: unread replies per conversation, muted ones left out.
    threads: chatView.conversations
      .filter((c) => !local.muted.includes(c.id))
      .map((c) => ({ unread: c.threadUnread })),
  });
  const names = useMemo(() => {
    const out: Record<string, string | undefined> = {};
    for (const c of collabView.contacts) out[c.login.toLowerCase()] = c.name;
    return out;
  }, [collabView.contacts]);
  const calls = callListRows({
    history: inbox.history,
    dismissed: inbox.dismissed,
    names,
    now,
  });
  const myShown = status.mine?.shown ?? "available";

  const refresh = useCallback(() => {
    setRefreshing(true);
    collab.refresh();
    chat.refresh();
    rooms.refresh();
    inbox.refresh();
    status.store.refresh();
    // Ends when the lists have answered (or after 4 s at most), not on a fixed 250 ms.
    setTimeout(() => setRefreshing(false), 1200);
  }, [collab, chat, rooms, inbox, status.store]);

  const openDirect = (row: DirectRow) =>
    router.push(
      row.conv === undefined
        ? { pathname: "/chat", params: { to: row.login } }
        : { pathname: "/chat", params: { conv: row.conv } },
    );
  const openGroup = (row: GroupRow) =>
    router.push({ pathname: "/chat", params: { conv: row.conv } });
  const openRoom = (row: RoomRow) =>
    router.push({
      pathname: "/rooms",
      params: {
        project: row.projectKey,
        room: row.roomId,
        ...(row.host ? { host: row.host } : {}),
      },
    });

  return (
    <View style={[styles.container, wide ? undefined : { paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        {self !== undefined && (
          <TouchableOpacity
            style={styles.me}
            accessibilityRole="button"
            accessibilityLabel={t(language, "status.myAvatar", {
              status: t(language, STATUS_LABEL[myShown]),
            })}
            onPress={() => setStatusOpen(true)}
          >
            <Avatar login={self} size={40} status={myShown} />
          </TouchableOpacity>
        )}
        <Text style={styles.title} accessibilityRole="header">
          {t(language, "people.title")}
        </Text>
        <TouchableOpacity
          style={styles.iconButton}
          accessibilityRole="button"
          accessibilityLabel={t(language, "people.inbox")}
          onPress={() => router.push("/inbox")}
        >
          <Text style={styles.iconText}>{t(language, "people.inbox")}</Text>
          {badge !== undefined && (
            <Text style={styles.headerBadge} maxFontSizeMultiplier={1.3}>
              {badge}
            </Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.iconSquare}
          accessibilityRole="button"
          accessibilityLabel={t(language, "people.add")}
          onPress={() => router.push("/collab")}
        >
          <Icon name="plus" size={22} color={theme.colors.text} />
        </TouchableOpacity>
      </View>
      <PeopleDevice />
      <View style={styles.alerts}>
        <ThisPhoneAlertsCard />
      </View>
      <PhoneContactsAdmin />
      <View style={styles.segments}>
        <SegmentTabs
          tall
          label={t(language, "people.segments")}
          tabs={PEOPLE_SEGMENTS.map((key) => ({
            key,
            label: t(language, `people.seg.${key}`),
            ...(badges[key] > 0 ? { badge: String(badges[key]) } : {}),
            selected: segment === key,
            onPress: () => setSegment(key),
          }))}
        />
      </View>
      <View style={styles.search}>
        <Icon name="search" size={18} color={theme.colors.textMuted} />
        <TextInput
          style={[styles.searchInput, { writingDirection: textDirection(language) }]}
          value={query}
          onChangeText={setQuery}
          placeholder={t(language, "people.search")}
          placeholderTextColor={theme.colors.textMuted}
          accessibilityLabel={t(language, "people.search")}
          autoCapitalize="none"
          autoCorrect={false}
          clearButtonMode="while-editing"
        />
      </View>
      <ScrollView
        style={styles.list}
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={refresh}
            tintColor={theme.colors.primary}
          />
        }
      >
        {empty === "signed-out" && (
          <EmptyState
            text={t(language, "people.signedOut")}
            action={t(language, "people.openCollab")}
            onPress={() => router.push("/collab")}
          />
        )}
        {empty === "no-contacts" && (
          <EmptyState
            text={t(language, "people.noContacts")}
            action={t(language, "people.add")}
            onPress={() => router.push("/collab")}
          />
        )}
        {empty === undefined &&
          segment === "groups" &&
          nothing &&
          query.trim() === "" &&
          signedIn !== undefined && (
            <EmptyState
              text={t(language, "people.noGroups")}
              action={t(language, "people.startGroup")}
              onPress={() => router.push("/collab")}
            />
          )}
        {empty === undefined &&
          segment !== "calls" &&
          segment !== "threads" &&
          nothing &&
          query.trim() !== "" && (
            <Text style={styles.note}>
              {t(language, "people.noMatch", { query: query.trim() })}
            </Text>
          )}
        {empty === undefined &&
          segment !== "calls" &&
          segment !== "threads" &&
          signedIn === undefined &&
          nothing &&
          query.trim() === "" && <Text style={styles.note}>{t(language, "people.loading")}</Text>}

        {shown.direct.length > 0 && <Label text={t(language, "people.direct")} />}
        {shown.direct.map((row) => {
          const custom = liveContactStatus(status.contacts[row.login.toLowerCase()], now);
          const line = directLine(row, language, custom);
          const title = row.name ?? `@${row.displayLogin}`;
          // A contact's own status wins; otherwise online is the plain dot and offline the ring.
          const dot =
            custom !== undefined && custom.status !== "available"
              ? custom.status
              : row.online
                ? undefined
                : "offline";
          return (
            <TouchableOpacity
              key={row.login}
              style={styles.row}
              accessibilityRole="button"
              accessibilityLabel={`${title}, ${line}${
                row.unread > 0
                  ? `, ${t(language, "people.unreadA11y", { count: String(row.unread) })}`
                  : ""
              }`}
              onPress={() => openDirect(row)}
            >
              <Avatar
                login={row.login}
                name={row.name}
                online={row.online}
                {...(dot === undefined ? {} : { status: dot })}
              />
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle} numberOfLines={1}>
                  {title}
                </Text>
                <Text style={styles.rowSub} numberOfLines={1}>
                  {line}
                </Text>
              </View>
              <Trailing unread={row.unread} at={row.last?.at} />
            </TouchableOpacity>
          );
        })}

        {shown.groups.length > 0 && <Label text={t(language, "people.groups")} />}
        {shown.groups.map((row) => (
          <TouchableOpacity
            key={row.conv}
            style={styles.row}
            accessibilityRole="button"
            accessibilityLabel={`${row.title ?? row.members.map((m) => `@${m}`).join(", ")}${
              row.unread > 0
                ? `, ${t(language, "people.unreadA11y", { count: String(row.unread) })}`
                : ""
            }`}
            onPress={() => openGroup(row)}
          >
            <View style={styles.stack}>
              {row.members.slice(0, 2).map((m, i) => (
                <View key={m} style={[styles.stacked, i > 0 && styles.stackedNext]}>
                  <Avatar login={m} size={32} />
                </View>
              ))}
            </View>
            <View style={styles.rowBody}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {row.title ?? row.members.map((m) => `@${m}`).join(", ")}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {row.last === undefined
                  ? t(language, "people.members", { count: String(row.members.length + 1) })
                  : t(language, "people.lastFrom", {
                      login: row.last.from,
                      text: row.last.text,
                    })}
              </Text>
            </View>
            <Trailing unread={row.unread} at={row.last?.at} />
          </TouchableOpacity>
        ))}

        {shown.rooms.length > 0 && <Label text={t(language, "people.rooms")} />}
        {shown.rooms.map((row) => (
          <TouchableOpacity
            key={`${row.projectKey}:${row.host ?? ""}:${row.roomId}`}
            style={styles.row}
            accessibilityRole="button"
            onPress={() => openRoom(row)}
          >
            <View style={styles.roomIcon}>
              <Text style={styles.roomHash}>#</Text>
            </View>
            <View style={styles.rowBody}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {row.title === "" ? t(language, "rooms.untitled") : row.title}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                <Text style={styles.mono}>{row.project}</Text>
                {" · "}
                {row.host === undefined
                  ? t(language, "people.hostedHere")
                  : t(language, "people.hostedBy", { host: row.host })}
                {row.status === "host-offline" ? ` · ${t(language, "people.hostOffline")}` : ""}
                {row.closed ? ` · ${t(language, "rooms.closed")}` : ""}
              </Text>
            </View>
          </TouchableOpacity>
        ))}

        {segment === "threads" && (
          <ThreadsList
            language={language}
            now={now}
            threads={chatView.threads}
            tasks={chatView.tasks}
            conversations={chatView.conversations}
            {...(self === undefined ? {} : { self })}
            query={query}
            onOpen={(conv, root) => router.push({ pathname: "/thread", params: { conv, root } })}
            onOpenTask={(id) => router.push({ pathname: "/todos/[id]", params: { id } })}
            onMarkAll={() => {
              for (const x of chatView.threads) {
                if (x.unread > 0) void chat.markThreadRead(x.conv, x.root);
              }
            }}
          />
        )}

        {segment === "calls" && (
          <CallsList
            language={language}
            now={now}
            phase={inbox.phase}
            rows={calls.filter(
              (r) =>
                query.trim() === "" ||
                `${r.peer} ${r.name ?? ""}`.toLowerCase().includes(query.trim().toLowerCase()),
            )}
            onCall={(login, kind) =>
              router.push({ pathname: "/call", params: { to: login, kind } })
            }
            onOpenAll={() => router.push("/call")}
            onRetry={() => inbox.refresh()}
          />
        )}

        {collabView.requests.length > 0 && (
          <TouchableOpacity
            style={styles.requests}
            accessibilityRole="button"
            onPress={() => router.push("/inbox")}
          >
            <Text style={styles.requestsText}>
              {t(
                language,
                collabView.requests.length === 1 ? "people.request1" : "people.requests",
                { count: String(collabView.requests.length) },
              )}
            </Text>
            <Text style={styles.requestsLink}>{t(language, "people.openInbox")}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>
      <StatusSheet visible={statusOpen} login={self ?? ""} onClose={() => setStatusOpen(false)} />
    </View>
  );
}

function CallsList(props: {
  language: Language;
  now: number;
  phase: "loading" | "ready" | "error";
  rows: ReturnType<typeof callListRows>;
  onCall(login: string, kind: "audio" | "video"): void;
  onOpenAll(): void;
  onRetry(): void;
}) {
  const { language } = props;
  return (
    <View>
      <TouchableOpacity
        style={styles.callsOpen}
        accessibilityRole="button"
        onPress={props.onOpenAll}
      >
        <Text style={styles.callsOpenText}>{t(language, "people.callsOpen")}</Text>
      </TouchableOpacity>
      {props.phase === "loading" && props.rows.length === 0 && (
        <Text style={styles.note} accessibilityLiveRegion="polite">
          {t(language, "people.callsLoading")}
        </Text>
      )}
      {props.phase === "error" && props.rows.length === 0 && (
        <View style={styles.empty}>
          <Text style={styles.emptyText}>{t(language, "people.callsFailed")}</Text>
          <TouchableOpacity
            style={styles.emptyButton}
            accessibilityRole="button"
            onPress={props.onRetry}
          >
            <Text style={styles.emptyButtonText}>{t(language, "common.retry")}</Text>
          </TouchableOpacity>
        </View>
      )}
      {props.phase === "ready" && props.rows.length === 0 && (
        <Text style={styles.note}>{t(language, "people.callsEmpty")}</Text>
      )}
      {props.rows.map((r) => {
        const who = r.name ?? `@${r.peer}`;
        const kindText = t(language, r.kind === "video" ? "people.video" : "people.voice");
        return (
          <View key={r.key} style={styles.row}>
            <Avatar login={r.peer} name={r.name} />
            <View style={styles.rowBody}>
              <View style={styles.callTitleRow}>
                <Text
                  style={[styles.rowTitle, styles.callTitle, r.missed && styles.missed]}
                  numberOfLines={1}
                  accessibilityLabel={`${who}, ${t(language, END_KEY[r.outcome])}`}
                >
                  {who}
                </Text>
                <Text style={styles.callWhen} numberOfLines={1}>
                  {compactWhen(r.at, props.now, language)}
                </Text>
              </View>
              <Text style={styles.rowSub} numberOfLines={1}>
                {`${t(language, r.direction === "in" ? "people.incoming" : "people.outgoing")} · ${kindText} · ${t(language, END_KEY[r.outcome])}`}
              </Text>
              {r.missed && r.inbox !== "none" && (
                <Text style={styles.rowHint}>
                  {t(
                    language,
                    r.inbox === "in-inbox"
                      ? "people.inInbox"
                      : r.inbox === "dismissed"
                        ? "people.dismissedInbox"
                        : "people.olderInbox",
                  )}
                </Text>
              )}
            </View>
            <TouchableOpacity
              style={styles.callBtn}
              accessibilityRole="button"
              accessibilityLabel={t(language, "people.callBack", { name: who })}
              onPress={() => props.onCall(r.peer, "audio")}
            >
              <Icon name="phone" size={20} color={theme.colors.textSecondary} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.callBtn}
              accessibilityRole="button"
              accessibilityLabel={t(language, "people.videoBack", { name: who })}
              onPress={() => props.onCall(r.peer, "video")}
            >
              <Icon name="video" size={20} color={theme.colors.textSecondary} />
            </TouchableOpacity>
          </View>
        );
      })}
    </View>
  );
}

function directLine(row: DirectRow, language: Language, custom?: ContactStatus): string {
  if (row.pending) return t(language, "people.pending");
  if (row.last !== undefined)
    return row.last.mine ? t(language, "people.you", { text: row.last.text }) : row.last.text;
  if (custom !== undefined && (custom.message !== undefined || custom.status !== "available")) {
    // statuses.html: "Busy · In a meeting until 15:00".
    const label = custom.status === "available" ? "" : t(language, STATUS_LABEL[custom.status]);
    const message =
      custom.message === undefined
        ? ""
        : `${custom.message.emoji ?? ""} ${custom.message.text}`.trim();
    const until =
      custom.until === undefined
        ? ""
        : t(language, "status.untilTime", { time: hhmm(custom.until) });
    return [label, [message, until].filter((x) => x !== "").join(" ")]
      .filter((x) => x !== "")
      .join(" · ");
  }
  const presence = t(language, row.online ? "people.online" : "people.offline");
  return row.projects.length > 0 ? `${presence} · ${row.projects.join(", ")}` : presence;
}

function Label(props: { text: string }) {
  return (
    <Text style={styles.label} accessibilityRole="header">
      {props.text}
    </Text>
  );
}

function Trailing(props: { unread: number; at: number | undefined }) {
  if (props.unread > 0)
    return <Text style={styles.unread}>{props.unread > 99 ? "99+" : String(props.unread)}</Text>;
  if (props.at !== undefined) return <Text style={styles.time}>{hhmm(props.at)}</Text>;
  return null;
}

function EmptyState(props: { text: string; action: string; onPress(): void }) {
  return (
    <View style={styles.empty}>
      <Text style={styles.emptyText}>{props.text}</Text>
      <TouchableOpacity
        style={styles.emptyButton}
        accessibilityRole="button"
        onPress={props.onPress}
      >
        <Text style={styles.emptyButtonText}>{props.action}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  alerts: { marginHorizontal: 16, marginBottom: 8 },
  container: { flex: 1, backgroundColor: theme.colors.ground },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
  },
  title: {
    flex: 1,
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: 26,
    fontWeight: theme.font.weight.bold,
  },
  iconButton: {
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  iconText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14 },
  headerBadge: {
    minWidth: 18,
    minHeight: 18,
    borderRadius: 9,
    overflow: "hidden",
    backgroundColor: theme.colors.warning,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 11,
    textAlign: "center",
    paddingVertical: 1,
    paddingHorizontal: 4,
  },
  segments: { marginHorizontal: 16, marginBottom: 8 },
  me: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  meDot: {
    position: "absolute",
    end: 2,
    bottom: 2,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: theme.colors.ground,
  },
  missed: { color: theme.colors.dangerText },
  rowHint: { color: theme.colors.textDim, fontFamily: theme.font.body, fontSize: 12 },
  callsOpen: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 16,
  },
  callsOpenText: { color: theme.colors.accentText, fontFamily: theme.font.semibold, fontSize: 14 },
  callBtn: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  iconSquare: {
    width: 48,
    height: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  search: {
    marginHorizontal: 16,
    marginBottom: 6,
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  searchInput: {
    flex: 1,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingVertical: 0,
  },
  list: { flex: 1 },
  listContent: { paddingBottom: 24 },
  label: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11,
    letterSpacing: 1.3,
    textTransform: "uppercase",
    paddingHorizontal: 16,
    paddingTop: 14,
    paddingBottom: 4,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 16,
    minHeight: 64,
  },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  callTitleRow: { flexDirection: "row", alignItems: "baseline", gap: 8 },
  callTitle: { flex: 1, minWidth: 0 },
  callWhen: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    flexShrink: 0,
  },
  rowSub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  mono: { fontFamily: theme.font.mono },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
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
  stack: { flexDirection: "row", width: 44, alignItems: "center" },
  stacked: { borderRadius: 18, borderWidth: 2, borderColor: theme.colors.ground },
  stackedNext: { marginStart: -14 },
  roomIcon: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  roomHash: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.monoSemibold,
    fontSize: 18,
  },
  requests: {
    margin: 16,
    padding: 14,
    borderRadius: 16,
    backgroundColor: theme.colors.surface,
    gap: 4,
  },
  requestsText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14 },
  requestsLink: { color: theme.colors.accent, fontFamily: theme.font.semibold, fontSize: 13 },
  note: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 14,
    paddingHorizontal: 16,
    paddingTop: 16,
  },
  empty: { padding: 24, gap: 14, alignItems: "flex-start" },
  emptyText: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 15 },
  emptyButton: {
    backgroundColor: theme.colors.accent,
    borderRadius: 12,
    paddingHorizontal: 16,
    minHeight: 48,
    justifyContent: "center",
  },
  emptyButtonText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 14 },
});
