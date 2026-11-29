// The browser build's call screen: calls need the phone app's native WebRTC
// (react-native-webrtc has no web build here), so this only says so.
import { StyleSheet, Text, View } from "react-native";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

export default function CallWebRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "call.title")}>
        <View style={styles.container}>
          <Text style={styles.text}>{t(language, "call.webUnsupported")}</Text>
        </View>
      </WidePanel>
    </WideShell>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: theme.colors.background, padding: theme.spacing.lg },
  text: { color: theme.colors.text, fontSize: theme.font.size.md },
});
