import Constants from "expo-constants";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";
import { KeptData } from "@/components/KeptData";
import { NavRow } from "@/components/NavRow";
import { WideShell } from "@/components/WideShell";
import { realClock } from "@/lib/clock";
import { clientPlatformFor } from "@/lib/client-platform";
import { dialogs } from "@/lib/dialog";
import { platformKey, t } from "@/lib/i18n";
import { platformRtl } from "@/lib/platform-rtl";
import { useApplyLanguage, useLanguage } from "@/lib/language-context";
import { connectedPrefs } from "@/lib/connected-prefs-instance";
import { useMachineSessions, useNavigatorGate } from "@/lib/machine-context";
import { applyForgetOutcome } from "@/lib/machine-sessions";
import { idleLockMs } from "@/lib/machine-view";
import { IN_MACHINE_VIEW } from "@/lib/machine-view-env";
import { loadScreenMachine, machineStore } from "@/lib/machine-store-instance";
import { filePrefsStore } from "@/lib/prefs-file";
import { usePushRegistration } from "@/lib/push-context";
import { useAuthSession, useConnectionStore, useMachineId, useRpcClient } from "@/lib/rpc-context";
import { isThisPhone } from "@/lib/this-phone";
import { useThisPhone } from "@/lib/this-phone-context";
import { SETTINGS_SCOPES, type SettingsScope, settingsWideLayout } from "@/lib/settings-sections";
import { createSettingsStore, type SettingsView } from "@/lib/settings-store";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useVoiceController } from "@/lib/voice-context";
import { SegmentTabs } from "@/components/SegmentTabs";
import { SettingsSections } from "@/screens/SettingsSections";

const APP_VERSION = Constants.expoConfig?.version ?? "0.0.0";
const PLATFORM = clientPlatformFor(Platform.OS);

// Wide layout: Settings is a root stack screen, so it draws the WideShell
// itself to open inside the shell (on a phone the shell adds nothing).
export default function SettingsRoute() {
  return (
    <WideShell>
      <SettingsScreen />
    </WideShell>
  );
}

function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const layout = useLayoutClass();
  const language = useLanguage();
  const applyLanguage = useApplyLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const connection = useConnectionStore();
  const voiceController = useVoiceController();
  const push = usePushRegistration();
  const authSession = useAuthSession();
  const sessions = useMachineSessions();
  const gate = useNavigatorGate();
  const machineId = useMachineId();
  const thisPhone = useThisPhone();
  const [scope, setScope] = useState<SettingsScope>("browser");
  // Home's update banner opens /settings?section=updates: scroll there once
  // both the sections and the Updates section have been laid out.
  const { section } = useLocalSearchParams<{ section?: string }>();
  const scrollRef = useRef<ScrollView>(null);
  const sectionsY = useRef<number | undefined>(undefined);
  const updatesY = useRef<number | undefined>(undefined);
  const scrolledToSection = useRef(false);
  const scrollToUpdates = useCallback(() => {
    if (section !== "updates" || scrolledToSection.current) return;
    if (sectionsY.current === undefined || updatesY.current === undefined) return;
    scrolledToSection.current = true;
    scrollRef.current?.scrollTo({ y: sectionsY.current + updatesY.current, animated: true });
  }, [section]);
  const wide = layout.kind === "wide";
  const wideLayout = settingsWideLayout({
    language,
    // The root view carries the direction (live language switch), not the native flag.
    platformRtl: platformRtl(language),
  });

  const store = useMemo(
    () =>
      createSettingsStore({
        prefs: filePrefsStore,
        localeTag: Intl.DateTimeFormat().resolvedOptions().locale,
        machineId,
        // This screen's machine, fixed at mount, whichever is active by then.
        loadRecord: async () => {
          return (await loadScreenMachine(machineId))?.record;
        },
        // The same shared read+connect `_layout.tsx` uses on entry — one read
        // path for connecting in the app.
        connectFromStored: (shouldConnect) => sessions.reconnect(shouldConnect),
        connection,
        client,
        clock: realClock,
        appVersion: APP_VERSION,
        machineCount: () => machineStore.count(),
        unpair: () => sessions.forget(machineId, "unpair"),
        afterForget: (outcome) =>
          applyForgetOutcome({
            id: machineId,
            cause: "unpair",
            outcome,
            sessions,
            gate,
            navigateToPair: () => router.replace("/pair"),
          }),
        navigateToPair: () => {
          gate.navigate(() => {
            // A reconnect that ends after a switch leaves the new machine's screen.
            if (sessions.current().id === machineId) router.replace("/pair");
          });
        },
        log: console.log,
        // M10 Task 6, rule 10 of settings-store.ts: this store only relays
        // `push`'s own view and forwards `setNotifications` to it — the
        // one `PushRegistration` `PushProvider` built for this machine's scope
        // (push-context.tsx), never a second instance built here.
        push,
        connectedPrefs,
        onLanguageApplied: applyLanguage,
        auth: authSession,
        // A Jarvis window (machine view) keeps no idle lock whatever is picked.
        setIdleMs: (ms) => sessions.setIdleMs(idleLockMs(IN_MACHINE_VIEW, ms)),
      }),
    [machineId, sessions, gate, client, connection, router, push, authSession, applyLanguage],
  );

  const [view, setView] = useState<SettingsView>(store.get());
  useFocusEffect(
    useCallback(() => {
      setView(store.get());
      return store.subscribe(setView);
    }, [store]),
  );

  function handleUnpair(): void {
    dialogs.confirm({
      title: t(language, platformKey("settings.unpair", PLATFORM)),
      message: t(language, platformKey("settings.unpairConfirm", PLATFORM)),
      cancelText: t(language, "common.cancel"),
      confirmText: t(language, "common.ok"),
      destructive: true,
      onConfirm: () => {
        void store.unpair();
      },
    });
  }

  function handleLogout(): void {
    dialogs.confirm({
      title: t(language, "settings.logout"),
      message: t(language, platformKey("settings.logoutConfirm", PLATFORM)),
      cancelText: t(language, "common.cancel"),
      confirmText: t(language, "common.ok"),
      destructive: true,
      onConfirm: () => {
        void store.logout();
      },
    });
  }

  const content = (
    <View
      style={wide && styles.wideSections}
      onLayout={(event) => {
        sectionsY.current = event.nativeEvent.layout.y;
        scrollToUpdates();
      }}
    >
      {thisPhone !== undefined && (!wide || scope === "browser") && (
        <NavRow
          icon="smartphone"
          title={t(language, "thisPhone.title")}
          description={t(language, "thisPhone.screenTitle")}
          onPress={() => router.push("/this-phone")}
        />
      )}
      {(!wide || scope === "browser") && <KeptData />}
      <SettingsSections
        thisPhone={isThisPhone(machineId)}
        language={language}
        platform={PLATFORM}
        view={view}
        store={store}
        wide={wide}
        scope={wide ? scope : undefined}
        onSpeakReplies={(on) => {
          // Prefs first, controller only once the write actually lands —
          // `store.setSpeakReplies` leaves its own view unchanged on a
          // rejected write, and since the switch is bound to that view
          // (not local state), a failed write reverts the switch on its
          // own without the controller ever having heard about the
          // change (fix round 1, Minor 1).
          void store
            .setSpeakReplies(on)
            .then(() => voiceController.setSpeakReplies(on))
            // M6: a rejected write already leaves the store's view (and
            // so the switch, bound to it) unchanged on its own — this
            // only keeps that rejection from surfacing as an unhandled
            // promise rejection (a RN LogBox warning in dev).
            .catch(() => {});
        }}
        onValueChange={(on) => void store.setNotifications(on)}
        onLogout={handleLogout}
        onUnpair={handleUnpair}
        onShowWelcome={() => router.push({ pathname: "/welcome", params: { mode: "revisit" } })}
        onUpdatesLayout={(y) => {
          updatesY.current = y;
          scrollToUpdates();
        }}
      />
    </View>
  );

  if (wide) {
    return (
      <ScrollView
        ref={scrollRef}
        style={[styles.container, { direction: wideLayout.direction }]}
        contentContainerStyle={styles.wideContent}
        automaticallyAdjustKeyboardInsets
      >
        <Text style={styles.wideTitle} accessibilityRole="header">
          {t(language, "settings.title")}
        </Text>
        <SegmentTabs
          variant="inline"
          label={t(language, "settings.scopeTabs")}
          tabs={SETTINGS_SCOPES.map((key) => ({
            key,
            label: t(
              language,
              key === "browser"
                ? platformKey("settings.thisDevice", PLATFORM)
                : "settings.theLaptop",
            ),
            selected: scope === key,
            onPress: () => setScope(key),
          }))}
        />
        {content}
      </ScrollView>
    );
  }

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.container}
      contentContainerStyle={[styles.phoneContent, { paddingTop: insets.top + 8 }]}
      automaticallyAdjustKeyboardInsets
    >
      <View style={styles.header}>
        <TouchableOpacity
          style={styles.back}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel={t(language, "common.back")}
        >
          <Icon name="back" size={24} color={theme.colors.textSecondary} />
        </TouchableOpacity>
        <Text style={styles.title}>{t(language, "settings.title")}</Text>
      </View>
      {content}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background },
  wideContent: { paddingHorizontal: 32, paddingVertical: 28, paddingBottom: 40, gap: 20 },
  wideSections: { gap: 16 },
  wideTitle: { color: theme.colors.text, fontSize: 26, fontFamily: theme.font.extrabold },
  phoneContent: { paddingHorizontal: 20, paddingBottom: 34, gap: 8 },
  header: { flexDirection: "row", alignItems: "center", marginStart: -8, marginBottom: 4 },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  title: { color: theme.colors.text, fontSize: 22, fontFamily: theme.font.bold },
});
