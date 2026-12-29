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
import { Avatar } from "@/components/Avatar";
import { NavRow } from "@/components/NavRow";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { type CoeditState, createCoeditStore } from "@/lib/coedit-store";
import { createCollabStore, type CollabState, RENDEZVOUS_KEY } from "@/lib/collab-store";
import { type Language, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { contactStatusOf } from "@/lib/status-store";
import { theme } from "@/lib/theme";
import { useStatus } from "@/lib/use-status";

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

function statusLine(state: CollabState, language: Language): string {
  const s = state.status;
  if (s === undefined) return t(language, "collab.loading");
  switch (s.state) {
    case "unconfigured":
      return s.error ?? t(language, "collab.status.unconfigured");
    case "signed-out":
      return s.error ?? t(language, "collab.status.signedOut");
    case "signing-in":
      return t(language, "collab.status.signingIn");
    case "signed-in":
      // Pure interpolation (no translatable words): login, then the rendezvous line.
      return `@${s.login}  ·  ${t(language, RENDEZVOUS_KEY[s.rendezvous])}`;
  }
}

function CollabScreen() {
  const language = useLanguage();
  const client = useRpcClient();
  const router = useRouter();
  const statusView = useStatus();
  const store = useMemo(() => createCollabStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<CollabState>(store.get());
  const [refreshing, setRefreshing] = useState(false);
  const [draft, setDraft] = useState("");
  const coedit = useMemo(() => createCoeditStore({ client, appState: AppState }), [client]);
  const [live, setLive] = useState<CoeditState>(coedit.get());

  // Opening (and every 60 s while focused) asks for presence, which is what
  // makes the laptop dial contacts on demand; closing stops it.
  useFocusEffect(
    useCallback(() => {
      const unsubscribe = store.subscribe(setView);
      store.open();
      setView(store.get());
      const unsubscribeLive = coedit.subscribe(setLive);
      coedit.open();
      setLive(coedit.get());
      return () => {
        unsubscribe();
        store.close();
        unsubscribeLive();
        coedit.close();
      };
    }, [store, coedit]),
  );

  const refresh = useCallback(() => {
    setRefreshing(true);
    store.refresh();
    coedit.refresh();
    setTimeout(() => setRefreshing(false), 250);
  }, [store, coedit]);

  const preview = view.preview;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={refresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      <Text selectable style={styles.status}>
        {statusLine(view, language)}
      </Text>
      {view.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.error)}
        </Text>
      )}
      <View style={styles.navList}>
        <NavRow
          icon="chat"
          title={t(language, "collab.nav.chat")}
          description={t(language, "collab.nav.chatDesc")}
          onPress={() => router.push("/chat")}
        />
        <NavRow
          icon="phone"
          title={t(language, "collab.nav.calls")}
          description={t(language, "collab.nav.callsDesc")}
          onPress={() => router.push("/call")}
        />
        <NavRow
          icon="bolt"
          title={t(language, "collab.nav.work")}
          description={t(language, "collab.nav.workDesc")}
          onPress={() => router.push("/work")}
        />
        <NavRow
          icon="inbox"
          title={t(language, "collab.nav.inbox")}
          description={t(language, "collab.nav.inboxDesc")}
          onPress={() => router.push("/inbox")}
        />
      </View>

      {view.requests.length > 0 && (
        <Text style={styles.sectionTitle}>{t(language, "collab.requests")}</Text>
      )}
      {view.requests.map((r) => {
        const inFlight = view.busy.includes(r.login);
        return (
          <View key={r.login} style={styles.row}>
            <Text style={styles.rowText}>
              {t(language, "collab.request", { login: r.displayLogin })}
              {r.name !== undefined ? `  ${r.name}` : ""}
            </Text>
            <View style={styles.actions}>
              <TouchableOpacity
                style={[styles.button, inFlight && styles.disabled]}
                disabled={inFlight}
                onPress={() => void store.approve(r.login)}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>{t(language, "collab.approve")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.buttonDanger, inFlight && styles.disabled]}
                disabled={inFlight}
                onPress={() => void store.decline(r.login)}
                accessibilityRole="button"
              >
                <Text style={styles.buttonText}>{t(language, "collab.decline")}</Text>
              </TouchableOpacity>
            </View>
          </View>
        );
      })}
      {view.requestError !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, view.requestError)}
        </Text>
      )}

      {live.available && (live.owned.length > 0 || live.joined.length > 0) && (
        <Text style={styles.sectionTitle}>{t(language, "coedit.title")}</Text>
      )}
      {live.available &&
        live.owned.map((o) => {
          const ending = live.ending.includes(o.sid);
          return (
            <View key={o.sid} style={styles.row}>
              <Text style={styles.rowText}>
                {t(language, "coedit.sharing", { project: o.project })}
                {`  ·  ${t(language, "coedit.files", { count: o.files })}`}
              </Text>
              {o.participants.length === 0 && (
                <Text style={styles.meta}>{t(language, "coedit.noParticipants")}</Text>
              )}
              {o.participants.map((p) => (
                <View key={p.login} style={styles.contactRow}>
                  <Text style={styles.rowText}>{`@${p.login}`}</Text>
                  <Text style={styles.meta}>{t(language, `coedit.participant.${p.state}`)}</Text>
                </View>
              ))}
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.buttonDanger, ending && styles.disabled]}
                  disabled={ending}
                  onPress={() => void coedit.end(o.sid)}
                  accessibilityRole="button"
                >
                  <Text style={styles.buttonText}>{t(language, "coedit.end")}</Text>
                </TouchableOpacity>
              </View>
            </View>
          );
        })}
      {live.available &&
        live.joined.map((j) => (
          <View key={j.sid} style={styles.row}>
            <Text style={styles.rowText}>
              {t(language, "coedit.joinedWith", { project: j.project, login: j.owner })}
            </Text>
            {j.alsoHere.length > 0 && (
              <Text style={styles.meta}>
                {t(language, "coedit.alsoHere", {
                  logins: j.alsoHere.map((l) => `@${l}`).join(", "),
                })}
              </Text>
            )}
          </View>
        ))}
      {live.error !== undefined && (
        <Text selectable style={styles.error}>
          {t(language, live.error)}
        </Text>
      )}

      <Text style={styles.sectionTitle}>{t(language, "collab.contacts")}</Text>
      {view.contacts.map((c) => {
        const online = view.presence[c.login] === "online";
        const custom = contactStatusOf(statusView, c.login, Date.now());
        // Their own status wins; otherwise online is the plain dot and offline the ring.
        const dot =
          custom !== undefined && custom.status !== "available"
            ? custom.status
            : online
              ? undefined
              : "offline";
        return (
          <View key={c.login} style={styles.contactRow}>
            <Avatar
              login={c.login}
              name={c.name}
              size={40}
              online={online}
              {...(dot === undefined ? {} : { status: dot })}
            />
            <Text style={styles.rowText}>
              {`@${c.displayLogin}`}
              {c.name !== undefined ? `  ${c.name}` : ""}
            </Text>
            <Text style={styles.meta}>{t(language, `collab.state.${c.state}`)}</Text>
          </View>
        );
      })}

      <Text style={styles.sectionTitle}>{t(language, "collab.addSomeone")}</Text>
      <TextInput
        style={styles.input}
        value={draft}
        onChangeText={(text) => {
          setDraft(text);
          store.clearPreview();
        }}
        placeholder={t(language, "collab.placeholder")}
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
          <Text style={styles.buttonText}>{t(language, "collab.check")}</Text>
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
            <Text style={styles.buttonText}>{t(language, "collab.add")}</Text>
          </TouchableOpacity>
        )}
      </View>
      {preview.kind === "ok" && (
        <Text selectable style={styles.rowText}>
          {t(language, "collab.verified", { login: preview.login })}
          {preview.name !== undefined
            ? `  ${t(language, "collab.nameGiven", { name: preview.name })}`
            : ""}
        </Text>
      )}
      {preview.kind === "failed" && (
        <Text selectable style={styles.error}>
          {t(language, preview.key, {
            who: preview.who ?? t(language, "collab.thatPerson"),
          })}
        </Text>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.lg, gap: theme.spacing.md },
  status: { color: theme.colors.text, fontSize: theme.font.size.md },
  navList: { gap: 10 },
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
  grow: { flexGrow: 1 },
  rowText: { color: theme.colors.text, fontSize: theme.font.size.md, flexShrink: 1 },
  meta: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  actions: { flexDirection: "row", gap: theme.spacing.sm },
  button: {
    minHeight: 48,
    justifyContent: "center",
    backgroundColor: theme.colors.primary,
    borderRadius: theme.radius.sm,
    paddingVertical: theme.spacing.sm,
    paddingHorizontal: theme.spacing.md,
  },
  buttonDanger: {
    minHeight: 48,
    justifyContent: "center",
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
