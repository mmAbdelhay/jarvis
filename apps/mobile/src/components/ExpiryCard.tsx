// The last days of an app signed with a free Apple Account, on Home. Android and store builds
// have no such date, so nothing is drawn there.
import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { armNativeExpiryWarning } from "@/lib/native-provisioning";
import { theme } from "@/lib/theme";

export function ExpiryCard() {
  const language = useLanguage();
  const [days, setDays] = useState<number | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    void armNativeExpiryWarning(language).then((state) => {
      if (!gone && state.warn) setDays(state.daysLeft);
    });
    return () => {
      gone = true;
    };
  }, [language]);
  if (days === undefined) return null;
  return (
    <View style={styles.card}>
      <View style={styles.text}>
        <Text style={styles.title}>
          {t(language, days <= 1 ? "expiry.today" : "expiry.tomorrow")}
        </Text>
        <Text style={styles.how}>{t(language, "expiry.how")}</Text>
      </View>
      <TouchableOpacity
        style={styles.hide}
        accessibilityRole="button"
        onPress={() => setDays(undefined)}
      >
        <Text style={styles.hideText}>{t(language, "expiry.hide")}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 14,
    borderWidth: 1,
    borderColor: theme.colors.warning,
    borderRadius: 14,
    backgroundColor: theme.colors.surface,
  },
  text: { flex: 1, gap: 3 },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  how: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.medium,
    fontSize: 13,
    lineHeight: 19,
  },
  hide: { minHeight: 44, justifyContent: "center", paddingHorizontal: 8 },
  hideText: { color: theme.colors.warning, fontFamily: theme.font.bold, fontSize: 14 },
});
