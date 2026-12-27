// A tool that cannot work on This phone says so in place of failing against its daemon.
import { StyleSheet, Text, View } from "react-native";
import { type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

export function UnavailableOnPhone(props: { reason: MessageKey }) {
  const language = useLanguage();
  return (
    <View style={styles.root}>
      <Text style={styles.text}>{t(language, props.reason)}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: theme.spacing.gutter, backgroundColor: theme.colors.background },
  text: { color: theme.colors.textSecondary, ...theme.type.body },
});
