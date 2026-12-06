import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AppState,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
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
import { Icon } from "@/components/Icon";
import {
  agentAsk,
  agentChipText,
  agentMentions,
  applyMention,
  mentionOptions,
  mentionQuery,
  parseAgentReply,
} from "@/lib/chat-agent";
import { gifSize, parseGifLine } from "@/lib/chat-gif";
import { createWorkStore, type WorkGrant, type WorkState } from "@/lib/work-store";
import { keyboardAvoidingBehavior, keyboardBottomPadding } from "@/lib/keyboard-offset";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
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
  // Grants (whose agent may be asked) and sent requests (the chips): the work snapshot.
  const work = useMemo(() => createWorkStore({ client, appState: AppState }), [client]);
  const [workView, setWorkView] = useState<WorkState>(work.get());
  // @x-agent with more than one project: which one, before anything is sent.
  const [picking, setPicking] = useState<{ login: string; grants: WorkGrant[] } | undefined>();
  const [agentNote, setAgentNote] = useState<string | undefined>();
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState(() => {
    const d = Array.isArray(params.draft) ? params.draft[0] : params.draft;
    return typeof d === "string" ? d.slice(0, 4000) : "";
  });
  const [newTo, setNewTo] = useState("");
  const scroll = useRef<ScrollView>(null);
  const keyboardHeight = useKeyboardHeight();
  const [offlineNote, setOfflineNote] = useState(false);
  // The newest message stays in view: on open, on every new message, when the list resizes
  // (the keyboard opening shrinks it) and when the keyboard shows. Deferred a frame so the
  // final layout (GIF sizes are fixed up front) is what gets scrolled.
  const toEnd = useCallback(() => {
    requestAnimationFrame(() => scroll.current?.scrollToEnd({ animated: false }));
  }, []);
  useEffect(() => {
    const sub = Keyboard.addListener(
      Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow",
      () => toEnd(),
    );
    return () => sub.remove();
  }, [toEnd]);
  // The route's ?to= / ?conv= opens that chat once the list is in.
  const applied = useRef<string | undefined>(undefined);
  const toParam = param(params.to);
  const convParam = param(params.conv);
  const fromRoute = toParam !== undefined || convParam !== undefined;

  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      const offCollab = collab.subscribe(setCollabView);
      const offWork = work.subscribe(setWorkView);
      store.open();
      collab.open();
      work.open();
      setView(store.get());
      setCollabView(collab.get());
      return () => {
        unsubscribe();
        offCollab();
        offWork();
        store.close();
        collab.close();
        work.close();
      };
    }, [store, collab, work]),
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
  // A 1:1 is titled like the laptop: the contact's name, then @login and their status below.
  const peerContact =
    peer === undefined
      ? undefined
      : collabView.contacts.find((c) => c.login.toLowerCase() === peer.toLowerCase());
  const title =
    peerContact?.name !== undefined && peerContact.name !== ""
      ? peerContact.name
      : summary !== undefined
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
    // Offline: leave them a missed call they see when they are back, as on the laptop.
    if (online !== true) {
      void store.offlineCall(peer, kind).then((ok) => setOfflineNote(ok));
      return;
    }
    router.push({ pathname: "/call", params: { to: peer, kind } });
  };
  const members = summary?.members ?? (peer !== undefined ? [peer] : []);
  const query = open === undefined ? undefined : mentionQuery(draft);
  const options = query === undefined ? [] : mentionOptions(query, members, view.self);

  /** Sends the draft: a plain message, or (with @x-agent) also a Request to x's agent. */
  const sendDraft = (project?: string) => {
    const text = draft;
    const agents = agentMentions(text, members, view.self);
    setAgentNote(undefined);
    if (agents.length > 1) {
      setAgentNote(t(language, "chat.agentOne"));
      return;
    }
    const login = agents[0];
    if (login === undefined) {
      void store.send(text).then((ok) => {
        if (ok) setDraft("");
      });
      return;
    }
    let key = project;
    if (key === undefined) {
      const ask = agentAsk(workView.grants, login, isOnline(collabView.presence, login) === true);
      if (ask.kind !== "ready") {
        setAgentNote(
          t(
            language,
            ask.kind === "older"
              ? "chat.agentOlder"
              : ask.kind === "offline"
                ? "chat.agentOffline"
                : "chat.agentNoAccess",
            { login },
          ),
        );
        return;
      }
      if (ask.grants.length > 1) {
        setPicking({ login, grants: ask.grants });
        return;
      }
      key = ask.grants[0]?.key;
    }
    if (key === undefined) return;
    setPicking(undefined);
    void store.sendToAgent(text, login, key).then((r) => {
      if (r.ok) {
        setDraft("");
        work.refresh();
      } else if (r.reason === "empty") setAgentNote(t(language, "chat.agentEmpty"));
    });
  };

  // Calls need a contact (not a group, not someone still pending).
  const canCall = peer !== undefined && peerContact?.state === "active";

  return (
    // iOS: KeyboardAvoidingView's padding. Android (edge-to-edge): the screen pads itself by the
    // measured keyboard strip (keyboard-offset.ts), so the composer sits right on the keyboard.
    <KeyboardAvoidingView
      behavior={keyboardAvoidingBehavior(Platform.OS)}
      style={[
        styles.container,
        wide ? undefined : { paddingTop: insets.top },
        { paddingBottom: keyboardBottomPadding(Platform.OS, keyboardHeight, insets.bottom) },
      ]}
    >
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
          <Avatar
            login={peer}
            {...(peerContact?.name === undefined ? {} : { name: peerContact.name })}
            size={36}
            online={online}
            ring={theme.colors.surface}
            photo
          />
        )}
        <View style={styles.headerText}>
          <Text style={styles.headerTitle} numberOfLines={1}>
            {title}
          </Text>
          {open !== undefined && (
            <Text style={styles.headerSub} numberOfLines={1}>
              {peer !== undefined
                ? `@${peer} · ${t(language, online === true ? "people.online" : "people.offline")}`
                : t(language, "people.members", { count: String(memberCount) })}
            </Text>
          )}
        </View>
        {peer !== undefined && (
          <>
            <TouchableOpacity
              style={[styles.iconButton, !canCall && styles.disabled]}
              disabled={!canCall}
              onPress={() => call("audio")}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.voiceCall")}
              accessibilityState={{ disabled: !canCall }}
            >
              <Icon name="phone" size={19} color={theme.colors.text} />
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.iconButton, !canCall && styles.disabled]}
              disabled={!canCall}
              onPress={() => call("video")}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.videoCall")}
              accessibilityState={{ disabled: !canCall }}
            >
              <Icon name="video" size={20} color={theme.colors.text} />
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
          if (open !== undefined) toEnd();
        }}
        onLayout={() => {
          if (open !== undefined) toEnd();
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
            {offlineNote && peer !== undefined && (
              <Text style={styles.offline}>{t(language, "chat.missedLeft", { login: peer })}</Text>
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
              const agentReply = m.deleted ? undefined : parseAgentReply(m.text);
              if (agentReply !== undefined) {
                const asked = view.messages.find((x) => x.id === agentReply.msg);
                return (
                  <View key={row.key} style={[styles.agentReply, row.first && styles.runStart]}>
                    <View style={styles.agentHead}>
                      <Icon name="robot" size={14} color={theme.colors.accentText} />
                      <Text style={styles.agentWho}>
                        {t(language, "chat.agentOf", { login: m.from })}
                      </Text>
                    </View>
                    {asked !== undefined && !asked.deleted && (
                      <Text style={styles.agentQuote} numberOfLines={3}>
                        {asked.text}
                      </Text>
                    )}
                    <Text selectable style={styles.bubbleText}>
                      {agentReply.reply}
                    </Text>
                  </View>
                );
              }
              const sentReq = m.mine ? workView.sent.find((x) => x.chat?.msg === m.id) : undefined;
              const answered =
                sentReq !== undefined &&
                view.messages.some((x) => parseAgentReply(x.text)?.msg === m.id);
              const gif = m.deleted ? undefined : parseGifLine(m.text);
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
                  {gif !== undefined ? (
                    // A GIF message: the picture at its own size (fixed up front, so the
                    // scroll to the newest message lands right); a tap opens it full size.
                    <TouchableOpacity
                      accessibilityRole="imagebutton"
                      accessibilityLabel={t(language, "chat.gif")}
                      onPress={() => void Linking.openURL(gif.url)}
                    >
                      <Image
                        source={{ uri: gif.url }}
                        style={[styles.gif, gifSize(gif, 240)]}
                        resizeMode="cover"
                      />
                    </TouchableOpacity>
                  ) : (
                    <Text selectable style={styles.bubbleText}>
                      {m.deleted ? t(language, "chat.deleted") : m.text}
                      {m.edited ? ` ${t(language, "chat.edited")}` : ""}
                    </Text>
                  )}
                  {sentReq !== undefined && (
                    <View style={styles.agentChip} accessibilityRole="text">
                      <Icon name="robot" size={12} color={theme.colors.accentText} />
                      <Text
                        style={[
                          styles.agentChipText,
                          (sentReq.state === "refused" || sentReq.state === "no-answer") &&
                            styles.agentChipBad,
                        ]}
                      >
                        {agentChipText(sentReq, answered, language)}
                      </Text>
                    </View>
                  )}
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

      {open !== undefined && agentNote !== undefined && (
        <Text style={styles.agentNote} accessibilityLiveRegion="polite">
          {agentNote}
        </Text>
      )}
      {open !== undefined && picking !== undefined && (
        <View style={styles.pickRow}>
          <Text style={styles.pickTitle}>
            {t(language, "chat.agentPick", { login: picking.login })}
          </Text>
          {picking.grants.map((g) => (
            <TouchableOpacity
              key={g.key}
              style={styles.pickBtn}
              accessibilityRole="button"
              onPress={() => sendDraft(g.key)}
            >
              <Text style={styles.pickText}>{g.name}</Text>
            </TouchableOpacity>
          ))}
          <TouchableOpacity
            style={styles.pickBtn}
            accessibilityRole="button"
            onPress={() => setPicking(undefined)}
          >
            <Text style={styles.pickText}>{t(language, "chat.cancel")}</Text>
          </TouchableOpacity>
        </View>
      )}
      {open !== undefined && options.length > 0 && (
        <ScrollView horizontal style={styles.mentionRow} keyboardShouldPersistTaps="always">
          {options.map((o) => (
            <TouchableOpacity
              key={o}
              style={styles.mentionBtn}
              accessibilityRole="button"
              onPress={() => setDraft(applyMention(draft, o))}
            >
              {o.endsWith("-agent") && (
                <Icon name="robot" size={13} color={theme.colors.accentText} />
              )}
              <Text style={styles.mentionText}>@{o}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}
      {open !== undefined && (
        <View
          style={[
            styles.composer,
            // While the keyboard is up the screen's padding already covers the bottom inset.
            wide || keyboardHeight > 0 ? undefined : { paddingBottom: insets.bottom + 10 },
          ]}
        >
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
            onPress={() => sendDraft()}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.send")}
          >
            <Text style={styles.sendIcon}>↑</Text>
          </TouchableOpacity>
        </View>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  gif: { borderRadius: 10, backgroundColor: theme.colors.surfaceAlt },
  agentReply: {
    alignSelf: "flex-start",
    maxWidth: "85%",
    gap: 4,
    paddingVertical: 9,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: theme.colors.surfaceAlt,
    borderStartWidth: 3,
    borderStartColor: theme.colors.accent,
  },
  agentHead: { flexDirection: "row", alignItems: "center", gap: 6 },
  agentWho: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  agentQuote: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  agentChip: { flexDirection: "row", alignItems: "center", gap: 5, marginTop: 4 },
  agentChipText: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 11.5 },
  agentChipBad: { color: theme.colors.danger },
  agentNote: {
    color: theme.colors.warning,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    paddingHorizontal: 14,
    paddingVertical: 6,
  },
  pickRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
  },
  pickTitle: {
    width: "100%",
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 12,
  },
  pickBtn: {
    minHeight: 40,
    paddingHorizontal: 12,
    borderRadius: 10,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  pickText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  mentionRow: { flexGrow: 0, paddingHorizontal: 10, paddingVertical: 4 },
  mentionBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    minHeight: 40,
    paddingHorizontal: 12,
    marginEnd: 6,
    borderRadius: 999,
    backgroundColor: theme.colors.surfaceAlt,
  },
  mentionText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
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
