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
import {
  type ChatState,
  conversationName,
  createChatStore,
  formatSize,
  MAX_TEXT_BYTES,
  receiptOf,
  type Transfer,
} from "@/lib/chat-store";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";

// People chat (B1). Every message, login, title and file name is a contact's text: shown in
// <Text> only, already cleaned by chat-store's parsers.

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

function ChatScreen() {
  const language = useLanguage();
  const client = useRpcClient();
  const store = useMemo(() => createChatStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<ChatState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState("");
  const [newTo, setNewTo] = useState("");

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

  const open = view.open;
  const summary =
    open !== undefined && "conv" in open
      ? view.conversations.find((c) => c.id === open.conv)
      : undefined;
  const memberCount = summary?.members.length ?? 2;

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

      {open === undefined ? (
        <>
          <View style={styles.actions}>
            <TextInput
              style={[styles.input, styles.grow]}
              value={newTo}
              onChangeText={setNewTo}
              placeholder={t(language, "chat.newPlaceholder")}
              placeholderTextColor={theme.colors.textDim}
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
              <View style={styles.rowHead}>
                <Text style={styles.rowTitle}>{conversationName(c, view.self)}</Text>
                {c.unread > 0 && <Text style={styles.badge}>{String(c.unread)}</Text>}
              </View>
              {c.last !== undefined && (
                <Text style={styles.meta} numberOfLines={1}>
                  {`@${c.last.from}: ${c.last.text}`}
                </Text>
              )}
            </TouchableOpacity>
          ))}
        </>
      ) : (
        <>
          <TouchableOpacity
            onPress={() => {
              store.back();
              setDraft("");
            }}
            accessibilityRole="button"
          >
            <Text style={styles.link}>{`‹ ${t(language, "chat.back")}`}</Text>
          </TouchableOpacity>
          <Text style={styles.sectionTitle}>
            {summary !== undefined
              ? conversationName(summary, view.self)
              : "to" in open
                ? `@${open.to}`
                : ""}
          </Text>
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
          {view.messages.map((m) => (
            <View key={m.id} style={[styles.message, m.mine && styles.mine]}>
              <Text style={styles.meta}>{m.mine ? t(language, "chat.you") : `@${m.from}`}</Text>
              <Text selectable style={styles.rowText}>
                {m.text}
              </Text>
              {m.mine && (
                <Text style={styles.meta}>
                  {t(language, `chat.receipt.${receiptOf(m, memberCount)}`)}
                </Text>
              )}
            </View>
          ))}
          {view.transfers.map((x) => {
            const inFlight = view.busy.includes(x.xfer);
            return (
              <View key={x.xfer} style={styles.row}>
                <Text style={styles.rowText}>{transferLine(x, language)}</Text>
                {x.direction === "in" && x.state === "offered" && (
                  <View style={styles.actions}>
                    <TouchableOpacity
                      style={[styles.button, inFlight && styles.disabled]}
                      disabled={inFlight}
                      onPress={() => void store.accept(x.xfer)}
                      accessibilityRole="button"
                    >
                      <Text style={styles.buttonText}>{t(language, "chat.file.accept")}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.buttonDanger, inFlight && styles.disabled]}
                      disabled={inFlight}
                      onPress={() => void store.decline(x.xfer)}
                      accessibilityRole="button"
                    >
                      <Text style={styles.buttonText}>{t(language, "chat.file.decline")}</Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })}
          <View style={styles.actions}>
            <TextInput
              style={[styles.input, styles.grow]}
              value={draft}
              onChangeText={setDraft}
              placeholder={t(language, "chat.placeholder")}
              placeholderTextColor={theme.colors.textDim}
              maxLength={MAX_TEXT_BYTES}
              multiline
            />
            <TouchableOpacity
              style={[styles.button, view.sending && styles.disabled]}
              disabled={view.sending}
              onPress={() => {
                void store.send(draft).then((ok) => {
                  if (ok) setDraft("");
                });
              }}
              accessibilityRole="button"
            >
              <Text style={styles.buttonText}>{t(language, "chat.send")}</Text>
            </TouchableOpacity>
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  sectionTitle: {
    color: theme.colors.textMuted,
    fontSize: theme.font.size.sm,
    fontWeight: theme.font.weight.bold,
    marginTop: theme.spacing.md,
  },
  row: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
    gap: theme.spacing.sm,
  },
  rowHead: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  rowTitle: {
    color: theme.colors.text,
    fontSize: theme.font.size.md,
    fontWeight: theme.font.weight.bold,
    flexShrink: 1,
  },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1 },
  badge: {
    color: theme.colors.primaryText,
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingHorizontal: theme.spacing.sm,
    fontWeight: theme.font.weight.bold,
  },
  message: {
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.sm,
    gap: theme.spacing.xs,
    alignSelf: "flex-start",
    maxWidth: "90%",
  },
  mine: { alignSelf: "flex-end", borderColor: theme.colors.primary },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  link: { color: theme.colors.primary, fontSize: theme.font.size.md },
  actions: { flexDirection: "row", gap: theme.spacing.sm, alignItems: "center" },
  grow: { flex: 1 },
  button: {
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonDanger: {
    backgroundColor: theme.colors.danger,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonText: { color: theme.colors.primaryText, fontWeight: theme.font.weight.bold },
  disabled: { opacity: 0.4 },
  input: {
    color: theme.colors.text,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.sm,
    padding: theme.spacing.md,
  },
  error: { color: theme.colors.danger },
});
