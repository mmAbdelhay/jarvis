import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import {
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
import { createCollabStore, RENDEZVOUS_LABEL, type CollabState } from "@/lib/collab-store";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";

// Wide layout: a root stack screen, so it draws the WideShell itself.
export default function CollabRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "collab.title")}>
        <CollabScreen />
      </WidePanel>
    </WideShell>
  );
}

function statusLine(state: CollabState): string {
  const s = state.status;
  if (s === undefined) return "Loading…";
  switch (s.state) {
    case "unconfigured":
      return s.error ?? "Collaboration isn't set up on your laptop.";
    case "signed-out":
      return s.error ?? "Sign in with GitHub on your laptop to use collaboration.";
    case "signing-in":
      return "Signing in on your laptop…";
    case "signed-in":
      return `@${s.login}  ·  ${RENDEZVOUS_LABEL[s.rendezvous]}`;
  }
}

function CollabScreen() {
  const client = useRpcClient();
  const store = useMemo(() => createCollabStore({ client }), [client]);
  const [view, setView] = useState<CollabState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState("");

  // Opening (and every 60 s while focused) asks for presence, which is what
  // makes the laptop dial contacts on demand; closing stops it.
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

  const preview = view.preview;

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
      <Text selectable style={styles.status}>
        {statusLine(view)}
      </Text>
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {view.error}
        </Text>
      )}

      <Text style={styles.sectionTitle}>Requests</Text>
      {view.requests.map((r) => {
        const inFlight = view.busy.includes(r.login);
        return (
          <View key={r.login} style={styles.row}>
            <Text style={styles.rowText}>
              {`@${r.displayLogin} wants to connect`}
              {r.name !== undefined ? ` (${r.name})` : ""}
            </Text>
            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.button, inFlight && styles.disabled]}
                disabled={inFlight}
                onPress={() => void store.approve(r.login)}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>Approve</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.buttonDanger, inFlight && styles.disabled]}
                disabled={inFlight}
                onPress={() => void store.decline(r.login)}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>Decline</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
      {view.requestError !== undefined && (
        <Text selectable style={styles.error}>
          {view.requestError}
        </Text>
      )}

      <Text style={styles.sectionTitle}>Contacts</Text>
      {view.contacts.map((c) => {
        const online = view.presence[c.login] === "online";
        return (
          <View key={c.login} style={styles.contactRow}>
            <Text
              accessibilityLabel={online ? "online" : "offline"}
              style={{ color: online ? theme.colors.success : theme.colors.textDim }}
            >
              {online ? "●" : "○"}
            </Text>
            <Text style={styles.rowText}>
              {`@${c.displayLogin}`}
              {c.name !== undefined ? `  ${c.name}` : ""}
            </Text>
            <Text style={styles.meta}>{c.state}</Text>
          </View>
        );
      })}

      <Text style={styles.sectionTitle}>Add someone</Text>
      <TextInput
        style={styles.input}
        value={draft}
        onChangeText={(text) => {
          setDraft(text);
          store.clearPreview();
        }}
        placeholder="paste invite link…"
        placeholderTextColor={theme.colors.textDim}
        autoCapitalize="none"
        autoCorrect={false}
      />
      <View style={styles.actions}>
        <TouchableOpacity
          style={[styles.button, view.checking && styles.disabled]}
          disabled={view.checking}
          onPress={() => void store.check(draft)}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>Check</Text>
        </TouchableOpacity>
        {preview.kind === "ok" && (
          <TouchableOpacity
            style={[styles.button, view.adding && styles.disabled]}
            disabled={view.adding}
            onPress={() => {
              void store.add().then(() => {
                if (store.get().preview.kind === "idle") setDraft("");
              });
            }}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>Add</Text>
          </TouchableOpacity>
        )}
      </View>
      {preview.kind === "ok" && (
        <Text selectable style={styles.rowText}>
          {`@${preview.login} — verified on GitHub ✓`}
          {preview.name !== undefined ? `  (name they gave: ${preview.name})` : ""}
        </Text>
      )}
      {preview.kind === "failed" && (
        <Text selectable style={styles.error}>
          {preview.text}
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  status: { color: theme.colors.text, fontSize: theme.font.size.md },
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
  contactRow: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1 },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  actions: { flexDirection: "row", gap: theme.spacing.sm },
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
