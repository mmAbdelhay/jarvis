// The database server's login under its row in This phone's Services: what a terminal outside
// Jarvis's own tools, or a project's .env, needs.
import * as Clipboard from "expo-clipboard";
import { useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { t } from "@/lib/i18n";
import type { PhoneService } from "@/lib/jarvis-phone";
import { envBlock } from "@/lib/jarvis-phone";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";

export function DatabaseLogin({ service }: { service: PhoneService }) {
  const language = useLanguage();
  const [shown, setShown] = useState(false);
  const [copied, setCopied] = useState<"password" | "env">();
  const login = service.login;
  if (login === undefined) return null;
  const copy = (what: "password" | "env", text: string) => {
    void Clipboard.setStringAsync(text).then(() => setCopied(what));
  };
  const block = envBlock(service.port, login);
  return (
    <View style={styles.root}>
      <Text style={styles.line}>{`${login.user} @ 127.0.0.1:${service.port}`}</Text>
      <View style={styles.actions}>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.button}
          onPress={() => setShown(!shown)}
        >
          <Text style={styles.action}>
            {t(language, shown ? "thisPhone.dbHide" : "thisPhone.dbShow")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.button}
          onPress={() => copy("password", login.password)}
        >
          <Text style={styles.action}>
            {t(language, copied === "password" ? "thisPhone.dbCopied" : "thisPhone.dbCopyPassword")}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          style={styles.button}
          onPress={() => copy("env", block)}
        >
          <Text style={styles.action}>
            {t(language, copied === "env" ? "thisPhone.dbCopied" : "thisPhone.dbCopyEnv")}
          </Text>
        </TouchableOpacity>
      </View>
      {shown && (
        <Text selectable style={styles.block}>
          {block}
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { gap: 4, paddingBottom: theme.spacing.sm },
  line: {
    color: theme.colors.textSecondary,
    ...theme.type.meta,
    writingDirection: "ltr",
    alignSelf: "flex-start",
  },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing.md },
  button: { minHeight: 44, minWidth: 44, justifyContent: "center" },
  action: { color: theme.colors.accentText, ...theme.type.meta },
  block: {
    color: theme.colors.text,
    ...theme.type.meta,
    writingDirection: "ltr",
    alignSelf: "flex-start",
  },
});
