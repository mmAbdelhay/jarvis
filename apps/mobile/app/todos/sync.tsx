// What this phone still has to send, what the laptop refused, and when the two
// last agreed. Under /todos so the offline todos unlock reaches it too.
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { compactWhen } from "@/lib/collab-ui";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { syncNow, waitingLines } from "@/lib/sync-screen";
import { theme } from "@/lib/theme";
import { sharedTodosOffline } from "@/lib/todos-shared";
import { refusalMessageKey, useSyncStatus } from "@/lib/todos-sync-status";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useOwnTodos } from "@/lib/use-own-todos";
import { useTimeFormat } from "@/lib/use-time-format";

export default function SyncRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "sync.title")}>
      <SyncScreen />
    </OfflineGate>
  );
}

function SyncScreen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const machineId = useMachineId();
  const insets = useSafeAreaInsets();
  const wide = useLayoutClass().kind === "wide";
  useTimeFormat();
  const { status, dismiss } = useSyncStatus(machineId);
  const [open, setOpen] = useState(client.state() === "open");
  useEffect(() => {
    setOpen(client.state() === "open");
    return client.onState((state) => setOpen(state === "open"));
  }, [client]);
  const offline = machineId === null ? undefined : sharedTodosOffline(machineId);
  const own = useOwnTodos();
  const waiting = [
    ...waitingLines(language, offline?.queue() ?? []),
    ...(own?.titles ?? []).map((text, n) => ({
      id: `own-${n}`,
      text: t(language, "sync.item.quickAdd", { text }),
    })),
  ];
  // This phone's queue only ever reaches its own Jarvis, so its time says nothing of a laptop.
  const lastSyncAt = own === undefined ? status.lastSyncAt : (own.syncedAt ?? undefined);
  const [sync, setSync] = useState<"idle" | "busy" | "done" | "failed">("idle");
  const busy = sync === "busy";
  const onSyncNow = () => {
    if (offline === undefined) return;
    setSync("busy");
    void (async () => {
      const queued = await syncNow(offline, (channel, args) => client.call(channel, args));
      const agreed = own === undefined || (await own.sync());
      setSync(agreed ? queued : "failed");
    })();
  };
  const title = t(language, "sync.title");
  return (
    <WideShell>
      <WidePanel title={title}>
        <View style={styles.root}>
          {!wide && (
            <ScreenHeader
              title={title}
              size="page"
              bordered={false}
              onBack={router.canGoBack() ? router.back : undefined}
            />
          )}
          <ScrollView
            contentContainerStyle={[styles.content, { paddingBottom: 24 + insets.bottom }]}
          >
            {!open && <Text style={styles.warning}>{t(language, "sync.offline")}</Text>}
            {status.stuck === "laptop-outdated" && (
              <Text style={styles.warning}>{t(language, "sync.laptopOutdated")}</Text>
            )}
            <Pressable
              accessibilityRole="button"
              // Without a label Android keeps saying "busy" after the state is gone.
              accessibilityLabel={t(language, busy ? "sync.busy" : "sync.now")}
              accessibilityState={{ disabled: !open || busy, busy }}
              disabled={!open || busy}
              onPress={onSyncNow}
              style={[styles.button, (!open || busy) && styles.disabled]}
            >
              <Text style={styles.buttonText}>{t(language, busy ? "sync.busy" : "sync.now")}</Text>
            </Pressable>
            {(sync === "done" || sync === "failed") && (
              <Text
                accessibilityLiveRegion="polite"
                style={sync === "done" ? styles.muted : styles.warning}
              >
                {t(language, sync === "done" ? "sync.done" : "sync.failed")}
              </Text>
            )}
            <Text style={styles.label}>{t(language, "sync.onPhone").toUpperCase()}</Text>
            <View style={styles.card}>
              {waiting.length === 0 ? (
                <Text style={styles.muted}>{t(language, "sync.nothing")}</Text>
              ) : (
                waiting.map((line) => (
                  <Text key={line.id} style={styles.text}>
                    {line.text}
                  </Text>
                ))
              )}
            </View>
            {own !== undefined && own.count > 0 && own.refused > 0 && (
              <Text style={styles.warning}>{t(language, "sync.notTaken", { n: own.refused })}</Text>
            )}
            {status.refused.length > 0 && (
              <>
                <Text style={styles.label}>{t(language, "sync.refusedTitle").toUpperCase()}</Text>
                {status.refused.map((change) => (
                  <View key={change.id} style={styles.refused}>
                    <View style={styles.refusedText}>
                      <Text style={styles.text}>{change.text}</Text>
                      <Text style={styles.muted}>
                        {t(language, refusalMessageKey(change.reason))}
                      </Text>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t(language, "sync.dismiss")}: ${change.text}`}
                      onPress={() => dismiss(change.id)}
                      style={styles.dismiss}
                    >
                      <Text style={styles.dismissText}>{t(language, "sync.dismiss")}</Text>
                    </Pressable>
                  </View>
                ))}
              </>
            )}
            <Text style={styles.muted}>
              {lastSyncAt === undefined
                ? t(language, "sync.never")
                : t(language, "sync.lastSynced", {
                    when: compactWhen(lastSyncAt, Date.now(), language),
                  })}
            </Text>
          </ScrollView>
        </View>
      </WidePanel>
    </WideShell>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: {
    paddingHorizontal: theme.spacing.gutter,
    paddingTop: theme.spacing.sm,
    gap: theme.spacing.md,
  },
  warning: { ...theme.type.body, color: theme.colors.warning },
  button: {
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.primary,
  },
  disabled: { opacity: 0.5 },
  buttonText: { ...theme.type.button, color: theme.colors.primaryText },
  label: { ...theme.type.sectionLabel, color: theme.colors.textMuted },
  card: {
    gap: theme.spacing.sm,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  text: { ...theme.type.body, color: theme.colors.text, writingDirection: "auto" },
  muted: { ...theme.type.body, color: theme.colors.textMuted },
  refused: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing.md,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  refusedText: { flex: 1, minWidth: 0, gap: 2 },
  dismiss: { minHeight: 44, justifyContent: "center", paddingHorizontal: theme.spacing.sm },
  dismissText: { ...theme.type.button, color: theme.colors.accentText },
});
