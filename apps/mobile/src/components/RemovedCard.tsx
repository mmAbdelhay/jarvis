// Said on /pair when the tree there came from a removal that left no machine.
import { createContext, useContext } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

/** The layout's revoked signal (revoked-signal.ts), for the screens under it. */
export const RemovedContext = createContext(false);

export function RemovedCard() {
  const language = useLanguage();
  if (!useContext(RemovedContext)) return null;
  return (
    <View style={styles.card} accessibilityRole="alert">
      <Icon name="lock" size={44} color={theme.colors.warning} />
      <Text style={styles.title}>{t(language, "removed.title")}</Text>
      <Text style={styles.body}>{t(language, "removed.body")}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { alignItems: "center", gap: theme.spacing.sm, padding: theme.spacing.md },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: theme.font.size.lg },
  body: { ...theme.type.body, color: theme.colors.textMuted, textAlign: "center" },
});
