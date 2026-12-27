// Data of a pairing that was refused and never paired again: it can be deleted
// here, since no machine is left to remove.
import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { dialogs } from "@/lib/dialog";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { phoneVault } from "@/lib/todos-cache-file";
import { clearTodosCache } from "@/lib/todos-shared";

export function KeptData() {
  const language = useLanguage();
  const [kept, setKept] = useState<{ id: string; name: string }[]>([]);
  const read = useCallback(() => {
    void phoneVault
      .kept()
      .then(setKept)
      .catch(() => undefined);
  }, []);
  useEffect(read, [read]);
  if (kept.length === 0) return null;
  return (
    <>
      {kept.map(({ id, name }) => (
        <View key={id} style={styles.card}>
          <Text style={styles.title}>{t(language, "kept.title")}</Text>
          <Text style={styles.body}>{t(language, "kept.body", { name })}</Text>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() =>
              dialogs.confirm({
                title: t(language, "kept.confirmTitle", { name }),
                message: t(language, "kept.confirmBody"),
                confirmText: t(language, "kept.delete"),
                destructive: true,
                onConfirm: () => void clearTodosCache(id).then(read),
              })
            }
          >
            <Text style={styles.buttonText}>{t(language, "kept.delete")}</Text>
          </Pressable>
        </View>
      ))}
    </>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: theme.spacing.sm,
    padding: 14,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  title: { ...theme.type.body, color: theme.colors.text, fontFamily: theme.font.bold },
  body: { ...theme.type.body, color: theme.colors.textMuted },
  button: { minHeight: 44, justifyContent: "center", alignSelf: "flex-start" },
  buttonText: { ...theme.type.button, color: theme.colors.danger },
});
