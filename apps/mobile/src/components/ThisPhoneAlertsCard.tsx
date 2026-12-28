// On This phone, until its alerts can reach the user: one card with the next step
// (this-phone-alerts-ask.ts). Read again whenever the app comes back from Android's settings.
import { useEffect, useMemo, useState } from "react";
import { AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { connectedService } from "@/lib/connected-service";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { createNativeNotificationsAdapter } from "@/lib/native-notifications";
import { usePushRegistration } from "@/lib/push-context";
import { useMachineId } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { type AlertsAsk, alertsAsk } from "@/lib/this-phone-alerts-ask";

const TEXT = {
  allow: { body: "thisPhone.alerts.off", action: "thisPhone.alerts.allow" },
  settings: { body: "thisPhone.alerts.off", action: "thisPhone.alerts.settings" },
  battery: { body: "settings.battery.hint", action: "settings.battery.allow" },
} as const;

export function ThisPhoneAlertsCard() {
  const shown = isThisPhone(useMachineId()) && Platform.OS === "android";
  return shown ? <Card /> : null;
}

function Card() {
  const language = useLanguage();
  const notifications = useMemo(createNativeNotificationsAdapter, []);
  // Android's permission and Jarvis's own switch: both must be on, and this turns on both.
  const push = usePushRegistration();
  const [phase, setPhase] = useState(push.get().phase);
  const [ask, setAsk] = useState<AlertsAsk | undefined>(undefined);
  const [round, setRound] = useState(0);

  useEffect(() => {
    setPhase(push.get().phase);
    return push.subscribe((view) => setPhase(view.phase));
  }, [push]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new round reads again.
  useEffect(() => {
    let live = true;
    notifications.getPermission().then(
      (permission) => {
        if (live)
          setAsk(alertsAsk(permission, phase === "on", connectedService.battery()?.ignoring));
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [notifications, round, phase]);
  useEffect(() => {
    const listener = AppState.addEventListener("change", (next) => {
      if (next === "active") setRound((n) => n + 1);
    });
    return () => listener.remove();
  }, []);

  if (ask === undefined || phase === "requesting") return null;
  const act = async () => {
    if (ask === "battery") connectedService.battery()?.request();
    else if (ask === "settings") await Linking.openSettings();
    else await push.setEnabled(true);
    setRound((n) => n + 1);
  };
  return (
    <View style={styles.card}>
      <Text style={styles.body}>{t(language, TEXT[ask].body)}</Text>
      <Pressable
        accessibilityRole="button"
        style={styles.button}
        onPress={() => void act().catch(() => undefined)}
      >
        <Text style={styles.buttonText}>{t(language, TEXT[ask].action)}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: 10,
    padding: 12,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.warning,
    backgroundColor: theme.colors.surface,
  },
  body: { ...theme.type.body, color: theme.colors.text },
  button: {
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.small,
    backgroundColor: theme.colors.primary,
  },
  buttonText: { fontFamily: theme.font.bold, fontSize: 15, color: theme.colors.background },
});
