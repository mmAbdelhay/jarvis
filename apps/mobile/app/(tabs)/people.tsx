// The People tab (Phone-People.dc.html): one search box over Direct (contacts and 1:1 chats),
// Groups (group chats) and Rooms. A tap opens the existing /chat or /rooms screen on that
// person, conversation or room. Connect requests wait in the Inbox (the footer links there).
// Everything shown is a contact's or the laptop's text, already cleaned by the stores.

import { useFocusEffect, useRouter } from "expo-router";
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
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { type ChatState, createChatStore } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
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
import { createRoomsStore, type RoomsState } from "@/lib/rooms-store";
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

  const status = collabView.status;
  const self = status?.state === "signed-in" ? status.login : chatView.self;
  const signedIn =
    status === undefined || status.state === "signing-in"
      ? undefined
      : status.state === "signed-in";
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
  const nothing = sections.direct.length + sections.groups.length + sections.rooms.length === 0;
  const badge = tabBadge(inbox.count);

  const refresh = useCallback(() => {
    setRefreshing(true);
    collab.refresh();
    chat.refresh();
    rooms.refresh();
    inbox.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [collab, chat, rooms, inbox]);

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
          {badge !== undefined && <Text style={styles.headerBadge}>{badge}</Text>}
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.iconSquare}
          accessibilityRole="button"
          accessibilityLabel={t(language, "people.add")}
          onPress={() => router.push("/collab")}
        >
          <Text style={styles.plus}>+</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.search}>
        <Text style={styles.searchIcon}>⌕</Text>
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
        {empty === undefined && nothing && query.trim() !== "" && (
          <Text style={styles.note}>{t(language, "people.noMatch", { query: query.trim() })}</Text>
        )}
        {empty === undefined && signedIn === undefined && nothing && query.trim() === "" && (
          <Text style={styles.note}>{t(language, "people.loading")}</Text>
        )}

        {sections.direct.length > 0 && <Label text={t(language, "people.direct")} />}
        {sections.direct.map((row) => (
          <TouchableOpacity
            key={row.login}
            style={styles.row}
            accessibilityRole="button"
            onPress={() => openDirect(row)}
          >
            <Avatar login={row.login} name={row.name} online={row.online} />
            <View style={styles.rowBody}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {row.name ?? `@${row.displayLogin}`}
              </Text>
              <Text style={styles.rowSub} numberOfLines={1}>
                {directLine(row, language)}
              </Text>
            </View>
            <Trailing unread={row.unread} at={row.last?.at} />
          </TouchableOpacity>
        ))}

        {sections.groups.length > 0 && <Label text={t(language, "people.groups")} />}
        {sections.groups.map((row) => (
          <TouchableOpacity
            key={row.conv}
            style={styles.row}
            accessibilityRole="button"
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

        {sections.rooms.length > 0 && <Label text={t(language, "people.rooms")} />}
        {sections.rooms.map((row) => (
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
    </View>
  );
}

function directLine(row: DirectRow, language: Language): string {
  if (row.pending) return t(language, "people.pending");
  if (row.last !== undefined)
    return row.last.mine ? t(language, "people.you", { text: row.last.text }) : row.last.text;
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
    height: 44,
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
    height: 18,
    borderRadius: 9,
    overflow: "hidden",
    backgroundColor: theme.colors.warning,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 11,
    textAlign: "center",
    lineHeight: 18,
    paddingHorizontal: 4,
  },
  iconSquare: {
    width: 44,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  plus: { color: theme.colors.text, fontSize: 22, fontFamily: theme.font.semibold },
  search: {
    marginHorizontal: 16,
    marginBottom: 6,
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
  },
  searchIcon: { color: theme.colors.textMuted, fontSize: 16 },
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
  rowSub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  mono: { fontFamily: theme.font.mono },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  unread: {
    minWidth: 22,
    height: 22,
    borderRadius: 11,
    overflow: "hidden",
    backgroundColor: theme.colors.text,
    color: theme.colors.ground,
    fontFamily: theme.font.bold,
    fontSize: 12,
    textAlign: "center",
    lineHeight: 22,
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
    paddingVertical: 10,
  },
  emptyButtonText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 14 },
});
