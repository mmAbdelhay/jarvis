// Screens of cached work draw through this: after 7 days without the laptop
// they show the lock instead, and nothing cached is mounted behind it.
import { useRouter } from "expo-router";
import type { ReactNode } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { ScreenHeader } from "@/components/ScreenHeader";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useReconnect } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useSyncStatus } from "@/lib/todos-sync-status";
import { useLayoutClass } from "@/lib/use-layout-class";
import { useOfflineLock } from "@/lib/use-offline-lock";

export function OfflineGate(props: { title: string; children: ReactNode }) {
  const lock = useOfflineLock();
  const router = useRouter();
  const wide = useLayoutClass().kind === "wide";
  if (lock === "open") return <>{props.children}</>;
  return (
    <WideShell>
      <WidePanel title={props.title}>
        <View style={styles.root}>
          {!wide && (
            <ScreenHeader
              title={props.title}
              bordered={false}
              onBack={router.canGoBack() ? router.back : undefined}
            />
          )}
          {lock === "checking" ? (
            <ActivityIndicator color={theme.colors.accent} style={styles.wait} />
          ) : (
            <LockedPanel />
          )}
        </View>
      </WidePanel>
    </WideShell>
  );
}

export function LockedPanel() {
  const language = useLanguage();
  const reconnect = useReconnect();
  const { status } = useSyncStatus(useMachineId());
  return (
    <View style={styles.panel}>
      <Icon name="lock" size={44} color={theme.colors.warning} />
      <Text style={styles.title} accessibilityRole="header">
        {t(language, "locked.title")}
      </Text>
      <Text style={styles.body}>
        {`${t(language, "locked.body")} ${
          status.waiting > 0
            ? t(language, "locked.unsent", { n: status.waiting })
            : t(language, "locked.kept")
        }`}
      </Text>
      <Pressable accessibilityRole="button" onPress={() => void reconnect()} style={styles.button}>
        <Text style={styles.buttonText}>{t(language, "locked.signIn")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  wait: { marginTop: theme.spacing.lg },
  panel: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: theme.spacing.md,
    padding: theme.spacing.gutter,
  },
  title: {
    ...theme.type.body,
    color: theme.colors.text,
    fontFamily: theme.font.bold,
    fontSize: theme.font.size.xl,
    textAlign: "center",
  },
  body: { ...theme.type.body, color: theme.colors.textMuted, textAlign: "center" },
  button: {
    alignSelf: "stretch",
    minHeight: 48,
    justifyContent: "center",
    alignItems: "center",
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.primary,
  },
  buttonText: { ...theme.type.button, color: theme.colors.primaryText },
});
