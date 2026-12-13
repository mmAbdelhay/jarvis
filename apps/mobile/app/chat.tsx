// People chat (B1 + beta 2 parity): the conversation list, and a conversation (src/screens/chat/
// Conversation.tsx) — the same features as the laptop's chat: formatted messages, reactions,
// threads, pins, search, GIFs, voice notes, files, send later, @x-agent. Opened from People with
// `?to=<login>` (a 1:1) or `?conv=<id>`. The header's call buttons only open the call screen,
// which starts nothing until its own Start tap; they are off while the contact is offline.
import { useLocalSearchParams, useRouter } from "expo-router";
import { useEffect, useRef, useState } from "react";
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { Icon } from "@/components/Icon";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { conversationName } from "@/lib/chat-store";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";
import { Conversation } from "@/screens/chat/Conversation";
import { useChatStores } from "@/screens/chat/use-chat-stores";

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

function param(v: string | string[] | undefined): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function ChatScreen() {
  const language = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  const params = useLocalSearchParams<{
    to?: string;
    conv?: string;
    draft?: string;
    at?: string;
  }>();
  const stores = useChatStores();
  const { store, collab, view } = stores;
  const [refreshing, setRefreshing] = useState(false);
  const [newTo, setNewTo] = useState("");

  // The route's ?to= / ?conv= opens that chat once the list is in.
  const applied = useRef<string | undefined>(undefined);
  const toParam = param(params.to);
  const convParam = param(params.conv);
  const fromRoute = toParam !== undefined || convParam !== undefined;
  useEffect(() => {
    const key = `${toParam ?? ""}|${convParam ?? ""}`;
    if (!fromRoute || view.phase !== "ready" || applied.current === key) return;
    applied.current = key;
    if (convParam !== undefined) store.select(convParam);
    else if (toParam !== undefined) store.startDirect(toParam);
  }, [store, view.phase, toParam, convParam, fromRoute]);

  if (view.open !== undefined) {
    const at = param(params.at);
    return (
      <Conversation
        {...stores}
        fromRoute={fromRoute}
        wide={wide}
        {...(at === undefined ? {} : { at })}
      />
    );
  }

  const refresh = () => {
    setRefreshing(true);
    store.refresh();
    collab.refresh();
    setTimeout(() => setRefreshing(false), 250);
  };

  return (
    <View style={[styles.container, wide ? undefined : { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable
          style={styles.back}
          onPress={() => (router.canGoBack() ? router.back() : undefined)}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.back")}
        >
          <Icon name="back" size={22} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.title} accessibilityRole="header">
          {t(language, "chat.title")}
        </Text>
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
        {view.error !== undefined && (
          <Text selectable style={styles.error}>
            {t(language, view.error)}
          </Text>
        )}
        <View style={styles.actions}>
          <TextInput
            style={[styles.field, styles.grow]}
            value={newTo}
            onChangeText={setNewTo}
            placeholder={t(language, "chat.newPlaceholder")}
            placeholderTextColor={theme.colors.textMuted}
            accessibilityLabel={t(language, "chat.newPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <Pressable
            style={styles.button}
            onPress={() => {
              store.startDirect(newTo);
              if (store.get().open !== undefined) setNewTo("");
            }}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>{t(language, "chat.message")}</Text>
          </Pressable>
        </View>
        <Text style={styles.meta}>{t(language, "chat.groupDesktop")}</Text>
        {view.phase === "loading" && <Text style={styles.meta}>{t(language, "chat.loading")}</Text>}
        {view.phase === "ready" && view.conversations.length === 0 && (
          <Text style={styles.meta}>{t(language, "chat.empty")}</Text>
        )}
        {view.conversations.map((c) => (
          <Pressable
            key={c.id}
            style={styles.row}
            onPress={() => store.select(c.id)}
            accessibilityRole="button"
          >
            <Avatar
              login={c.members.find((m) => m.toLowerCase() !== view.self?.toLowerCase()) ?? c.id}
              size={40}
            />
            <View style={styles.rowText}>
              <Text style={styles.rowTitle} numberOfLines={1}>
                {conversationName(c, view.self)}
              </Text>
              {c.last !== undefined && (
                <Text style={styles.meta} numberOfLines={1}>
                  {t(language, "people.lastFrom", { login: c.last.from, text: c.last.text })}
                </Text>
              )}
            </View>
            {c.unread > 0 && <Text style={styles.unread}>{String(c.unread)}</Text>}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.ground },
  header: {
    flexDirection: "row",
    alignItems: "center",
    minHeight: 56,
    backgroundColor: theme.colors.surface,
  },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16 },
  list: { flex: 1 },
  listContent: { padding: 16, gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 10, minHeight: 64 },
  rowText: { flex: 1, minWidth: 0 },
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
  meta: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  actions: { flexDirection: "row", gap: 8, alignItems: "center" },
  grow: { flex: 1 },
  field: {
    height: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingHorizontal: 14,
  },
  button: {
    height: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.accent,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 14 },
  error: { color: theme.colors.danger, fontFamily: theme.font.body, fontSize: 13 },
});
