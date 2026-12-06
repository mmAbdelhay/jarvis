import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import {
  type ChatState,
  conversationName,
  createChatStore,
  formatSize,
  MAX_TEXT_BYTES,
  type Transfer,
} from "@/lib/chat-store";
import { chatRows, directPeer } from "@/lib/chat-view";
import { isOnline } from "@/lib/collab-ui";
import { type CollabState, createCollabStore } from "@/lib/collab-store";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";

// People chat (B1), styled after design/collab/Phone-Chat.dc.html. Every message, login, title
// and file name is a contact's text: shown in <Text> only, already cleaned by chat-store's
// parsers. Opened from People with `?to=<login>` (a 1:1) or `?conv=<id>`. The header's call
// buttons only open the call screen, which starts nothing until its own Start tap; they are
// off while the contact is offline. Sending files stays on the laptop (files:offer).

export default function ChatRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "chat.title")}>
        <ChatScreen />
      </WidePanel>
    </WideShell>
  );
}

function transferLine(x: Transfer, language: Language): string {
  const vars = {
    name: x.name,
    size: formatSize(x.size),
    received: formatSize(x.received),
    login: x.peer,
    path: x.path ?? "",
    error: x.error ?? "",
  };
  if (x.direction === "in") {
    switch (x.state) {
      case "offered":
        return t(language, "chat.file.offer", vars);
      case "accepted":
      case "streaming":
        return t(language, "chat.file.receiving", vars);
      case "done":
        return t(language, "chat.file.saved", vars);
      case "declined":
        return t(language, "chat.file.declined", vars);
      case "failed":
        return t(language, "chat.file.failed", vars);
    }
  }
  switch (x.state) {
    case "offered":
      return t(language, "chat.file.waiting", vars);
    case "accepted":
    case "streaming":
      return t(language, "chat.file.sending", vars);
    case "done":
      return t(language, "chat.file.sent", vars);
    case "declined":
      return t(language, "chat.file.theyDeclined", vars);
    case "failed":
      return t(language, "chat.file.failed", vars);
  }
}

function param(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function ChatScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  // `draft`: what the composer starts with (a request quoted from the Inbox, to answer it here).
  const params = useLocalSearchParams<{ to?: string; conv?: string; draft?: string }>();
  const store = useMemo(() => createChatStore({ client, appState: AppState }), [client]);
  const collab = useMemo(() => createCollabStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<ChatState>(store.get());
  const [collabView, setCollabView] = useState<CollabState>(collab.get());
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState(() => {
    const d = Array.isArray(params.draft) ? params.draft[0] : params.draft;
    return typeof d === "string" ? d.slice(0, 4000) : "";
  });
  const [newTo, setNewTo] = useState("");
  const scroll = useRef<ScrollView>(null);
  // The route's ?to= / ?conv= opens that chat once the list is in.
  const applied = useRef<string | undefined>(undefined);
  const toParam = param(params.to);
  const convParam = param(params.conv);
  const fromRoute = toParam !== undefined || convParam !== undefined;

  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      const offCollab = collab.subscribe(setCollabView);
      store.open();
      collab.open();
      setView(store.get());
      setCollabView(collab.get());
      return () => {
        unsubscribe();
        offCollab();
        store.close();
        collab.close();
      };
    }, [store, collab]),
  );

  useEffect(() => {
    const key = `${toParam ?? ""}|${convParam ?? ""}`;
    if (!fromRoute || view.phase !== "ready" || applied.current === key) return;
    applied.current = key;
    if (convParam !== undefined) store.select(convParam);
    else if (toParam !== undefined) store.startDirect(toParam);
  }, [store, view.phase, toParam, convParam, fromRoute]);

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    collab.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store, collab]);

  const open = view.open;
  const summary =
    open !== undefined && "conv" in open
      ? view.conversations.find((c) => c.id === open.conv)
      : undefined;
  const memberCount = summary?.members.length ?? 2;
  const peer = directPeer(open, summary, view.self);
  const online = peer === undefined ? undefined : isOnline(collabView.presence, peer);
  const title =
    summary !== undefined
      ? conversationName(summary, view.self)
      : open !== undefined && "to" in open
        ? `@${open.to}`
        : t(language, "chat.title");
  const rows = chatRows(view.messages, memberCount, Date.now(), language);

  const goBack = () => {
    if (open !== undefined && !fromRoute) {
      store.back();
      setDraft("");
    } else if (router.canGoBack()) router.back();
    else store.back();
  };
  const call = (kind: "audio" | "video") => {
    if (peer === undefined) return;
    router.push({ pathname: "/call", params: { to: peer, kind } });
  };

  return (
    <View style={[styles.container, wide ? undefined : { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.iconButton}
          onPress={goBack}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.back")}
        >
          <Text style={styles.backIcon}>{language === "ar" ? "›" : "‹"}</Text>
        </TouchableOpacity>
        {open !== undefined && peer !== undefined && (
          <Avatar login={peer} size={36} online={online} ring={theme.colors.surface} />
        )}
        <View style={styles.headerText}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
          {open !== undefined && (
            <Text style={styles.headerSub} numberOfLines={1}>
              {peer !== undefined
                ? t(language, online === true ? "people.online" : "people.offline")
                : t(language, "people.members", { count: String(memberCount) })}
            </Text>
          )}
        </View>
        {peer !== undefined && (
          <>
            <TouchableOpacity
              style={[styles.iconButton, online !== true && styles.disabled]}
              disabled={online !== true}
              onPress={() => call("audio")}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.voiceCall")}
              accessibilityState={{ disabled: online !== true }}
            >
              <Text style={styles.callIcon}>✆</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.iconButton, online !== true && styles.disabled]}
              disabled={online !== true}
              onPress={() => call("video")}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.videoCall")}
              accessibilityState={{ disabled: online !== true }}
            >
              <Text style={styles.callIcon}>▶︎</Text>
            </TouchableOpacity>
          </>
        )}
      </View>

      <ScrollView
        ref={scroll}
        style={styles.list}
        contentContainerStyle={open === undefined ? styles.listContent : styles.thread}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (open !== undefined) scroll.current?.scrollToEnd({ animated: false });
        }}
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

        {open === undefined ? (
          <>
            <View style={styles.actions}>
              <TextInput
                style={[styles.field, styles.grow]}
                value={newTo}
                onChangeText={setNewTo}
                placeholder={t(language, "chat.newPlaceholder")}
                placeholderTextColor={theme.colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
              />
              <TouchableOpacity
                style={styles.button}
                onPress={() => {
                  store.startDirect(newTo);
                  if (store.get().open !== undefined) setNewTo("");
                }}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>{t(language, "chat.message")}</Text>
              </TouchableOpacity>
            </View>
            <Text style={styles.meta}>{t(language, "chat.groupDesktop")}</Text>
            {view.phase === "loading" && (
              <Text style={styles.meta}>{t(language, "chat.loading")}</Text>
            )}
            {view.phase === "ready" && view.conversations.length === 0 && (
              <Text style={styles.meta}>{t(language, "chat.empty")}</Text>
            )}
            {view.conversations.map((c) => (
              <TouchableOpacity
                key={c.id}
                style={styles.row}
                onPress={() => store.select(c.id)}
                accessibilityRole="button"
              >
                <Avatar
                  login={
                    c.members.find((m) => m.toLowerCase() !== view.self?.toLowerCase()) ?? c.id
                  }
                  size={40}
                />
                <View style={styles.headerText}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {conversationName(c, view.self)}
                  </Text>
                  {c.last !== undefined && (
                    <Text style={styles.meta} numberOfLines={1}>
                      {t(language, "people.lastFrom", {
                        login: c.last.from,
                        text: c.last.text,
                      })}
                    </Text>
                  )}
                </View>
                {c.unread > 0 && <Text style={styles.unread}>{String(c.unread)}</Text>}
              </TouchableOpacity>
            ))}
          </>
        ) : (
          <>
            {peer !== undefined && online === false && (
              <Text style={styles.offline}>{t(language, "chat.offlineNote", { login: peer })}</Text>
            )}
            {(summary?.unreachable ?? []).map((login) => (
              <Text key={login} style={styles.error}>
                {t(language, "chat.unreachable", { login })}
              </Text>
            ))}
            {(summary?.cantReach ?? []).map((r) => (
              <Text key={`${r.from}>${r.to}`} style={styles.error}>
                {t(language, "chat.cantReach", r)}
              </Text>
            ))}
            {rows.map((row) => {
              if (row.kind === "day")
                return (
                  <Text key={row.key} style={styles.day}>
                    {row.label}
                  </Text>
                );
              if (row.kind === "receipt")
                return (
                  <Text key={row.key} style={styles.receipt}>
                    {row.text}
                  </Text>
                );
              const m = row.message;
              return (
                <View
                  key={row.key}
                  style={[
                    styles.bubble,
                    m.mine ? styles.mine : styles.theirs,
                    row.first && styles.runStart,
                  ]}
                >
                  {!m.mine && peer === undefined && row.first && (
                    <Text style={styles.sender}>@{m.from}</Text>
                  )}
                  <Text selectable style={styles.bubbleText}>
                    {m.deleted ? t(language, "chat.deleted") : m.text}
                    {m.edited ? ` ${t(language, "chat.edited")}` : ""}
                  </Text>
                </View>
              );
            })}
            {view.transfers.map((x) => {
              const inFlight = view.busy.includes(x.xfer);
              return (
                <View
                  key={x.xfer}
                  style={[styles.file, x.direction === "out" ? styles.mineSide : undefined]}
                >
                  <View style={styles.fileHead}>
                    <View style={styles.fileIcon}>
                      <Text style={styles.fileGlyph}>▤</Text>
                    </View>
                    <View style={styles.headerText}>
                      <Text style={styles.fileName} numberOfLines={1}>
                        {x.name}
                      </Text>
                      <Text style={styles.fileSize}>{formatSize(x.size)}</Text>
                    </View>
                  </View>
                  <Text style={styles.fileState}>{transferLine(x, language)}</Text>
                  {x.direction === "in" && x.state === "offered" && (
                    <View style={styles.actions}>
                      <TouchableOpacity
                        style={[styles.fileButton, styles.good, inFlight && styles.disabled]}
                        disabled={inFlight}
                        onPress={() => void store.accept(x.xfer)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.goodText}>{t(language, "chat.file.accept")}</Text>
                      </TouchableOpacity>
                      <TouchableOpacity
                        style={[styles.fileButton, inFlight && styles.disabled]}
                        disabled={inFlight}
                        onPress={() => void store.decline(x.xfer)}
                        accessibilityRole="button"
                      >
                        <Text style={styles.fileButtonText}>
                          {t(language, "chat.file.decline")}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              );
            })}
          </>
        )}
      </ScrollView>

      {open !== undefined && (
        <View style={[styles.composer, wide ? undefined : { paddingBottom: insets.bottom + 10 }]}>
          <TextInput
            style={styles.compose}
            value={draft}
            onChangeText={setDraft}
            placeholder={
              peer !== undefined
                ? t(language, "chat.messageTo", { login: peer })
                : t(language, "chat.placeholder")
            }
            placeholderTextColor={theme.colors.textMuted}
            maxLength={MAX_TEXT_BYTES}
            multiline
          />
          <TouchableOpacity
            style={[styles.send, (view.sending || draft.trim() === "") && styles.disabled]}
            disabled={view.sending || draft.trim() === ""}
            onPress={() => {
              void store.send(draft).then((ok) => {
                if (ok) setDraft("");
              });
            }}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.send")}
          >
            <Text style={styles.sendIcon}>↑</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 10,
    paddingStart: 4,
    paddingEnd: 6,
    backgroundColor: theme.colors.surface,
  },
  headerText: { flex: 1, minWidth: 0, marginStart: 6 },
  headerTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  headerSub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  iconButton: {
    width: 44,
    height: 44,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  backIcon: { color: theme.colors.text, fontSize: 28, lineHeight: 30 },
  callIcon: { color: theme.colors.text, fontSize: 18 },
  list: { flex: 1 },
  listContent: { padding: 16, gap: 10 },
  thread: { padding: 14, gap: 6, flexGrow: 1, justifyContent: "flex-end" },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    minHeight: 64,
  },
  rowTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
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
  day: {
    alignSelf: "center",
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11,
    letterSpacing: 1.3,
    textTransform: "uppercase",
    marginVertical: 6,
  },
  bubble: { maxWidth: "80%", paddingVertical: 9, paddingHorizontal: 13, borderRadius: 16 },
  runStart: { marginTop: 6 },
  mine: {
    alignSelf: "flex-end",
    backgroundColor: theme.colors.userBubble,
    borderBottomEndRadius: 4,
  },
  theirs: {
    alignSelf: "flex-start",
    backgroundColor: theme.colors.surfaceAlt,
    borderBottomStartRadius: 4,
  },
  sender: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  bubbleText: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 15 },
  receipt: {
    alignSelf: "flex-end",
    color: theme.colors.textDim,
    fontFamily: theme.font.mono,
    fontSize: 11,
  },
  offline: {
    alignSelf: "center",
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    textAlign: "center",
    backgroundColor: theme.colors.surface,
    borderRadius: 12,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 6,
  },
  file: {
    alignSelf: "flex-start",
    width: 280,
    maxWidth: "85%",
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: 16,
    padding: 12,
    gap: 8,
    marginTop: 6,
  },
  mineSide: { alignSelf: "flex-end" },
  fileHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  fileIcon: {
    width: 40,
    height: 40,
    borderRadius: 10,
    backgroundColor: theme.colors.selected,
    alignItems: "center",
    justifyContent: "center",
  },
  fileGlyph: { color: theme.colors.textSecondary, fontSize: 18 },
  fileName: { color: theme.colors.text, fontFamily: theme.font.mono, fontSize: 12.5 },
  fileSize: { color: theme.colors.textDim, fontFamily: theme.font.body, fontSize: 12 },
  fileState: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  fileButton: {
    flex: 1,
    height: 40,
    borderRadius: 12,
    backgroundColor: theme.colors.selected,
    alignItems: "center",
    justifyContent: "center",
  },
  fileButtonText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 13 },
  good: { backgroundColor: theme.colors.successQuiet },
  goodText: { color: theme.colors.success, fontFamily: theme.font.bold, fontSize: 13 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingTop: 8,
    paddingBottom: 10,
    paddingHorizontal: 10,
    backgroundColor: theme.colors.surface,
  },
  compose: {
    flex: 1,
    minHeight: 44,
    maxHeight: 140,
    borderRadius: 22,
    backgroundColor: theme.colors.surfaceAlt,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingHorizontal: 16,
    paddingTop: 11,
    paddingBottom: 11,
  },
  send: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: theme.colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  sendIcon: { color: theme.colors.ground, fontFamily: theme.font.bold, fontSize: 20 },
  meta: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  actions: { flexDirection: "row", gap: 8, alignItems: "center" },
  grow: { flex: 1 },
  field: {
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingHorizontal: 14,
  },
  button: {
    height: 44,
    borderRadius: 12,
    backgroundColor: theme.colors.accent,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 14 },
  disabled: { opacity: 0.4 },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 13 },
});
