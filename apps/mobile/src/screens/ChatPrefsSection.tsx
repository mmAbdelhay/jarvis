// Settings → General: the two chat choices kept on this phone (chat-local.json): the clock's
// format for every chat time, and whether a chat message plays its sound while the app is open.
import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { AppSwitch } from "@/components/AppSwitch";
import { chatLocal } from "@/lib/chat-local-file";
import { TEXT_SIZES, type TimeFormat, messageSoundOn, textSizeOf } from "@/lib/chat-local";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

const FORMATS: readonly TimeFormat[] = ["auto", "12h", "24h"];

export function ChatPrefsSection(props: { language: Language }): React.JSX.Element {
  const [local, setLocal] = useState(chatLocal.get());
  useEffect(() => {
    const off = chatLocal.subscribe(setLocal);
    void chatLocal.load();
    setLocal(chatLocal.get());
    return off;
  }, []);
  const format: TimeFormat = local.timeFormat ?? "auto";
  const sound = messageSoundOn(local);
  const label = t(props.language, "settings.chatSound");
  return (
    <>
      <View style={styles.block}>
        <Text style={styles.hint}>{t(props.language, "settings.timeFormat")}</Text>
        <View style={styles.row}>
          {FORMATS.map((f) => (
            <TouchableOpacity
              key={f}
              style={[styles.button, format === f && styles.buttonOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: format === f }}
              onPress={() => chatLocal.setTimeFormat(f)}
            >
              <Text style={styles.buttonText}>{t(props.language, `settings.timeFormat.${f}`)}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={styles.sub}>{t(props.language, "settings.timeFormat.hint")}</Text>
      </View>
      <View style={styles.block}>
        <Text style={styles.hint}>{t(props.language, "settings.textSize")}</Text>
        <View style={styles.row}>
          {TEXT_SIZES.map((size) => (
            <TouchableOpacity
              key={size}
              style={[styles.button, textSizeOf(local) === size && styles.buttonOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: textSizeOf(local) === size }}
              onPress={() => chatLocal.setTextSize(size)}
            >
              <Text style={styles.buttonText} maxFontSizeMultiplier={1.3}>
                {t(props.language, `settings.textSize.${size}`)}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
        <Text style={styles.sub}>{t(props.language, "settings.textSize.hint")}</Text>
      </View>
      <View style={styles.block}>
        <View style={styles.switchRow}>
          <Text style={styles.hint}>{label}</Text>
          <AppSwitch
            value={sound}
            accessibilityLabel={label}
            onValueChange={(on) => chatLocal.setMessageSound(on)}
          />
        </View>
        <Text style={styles.sub}>{t(props.language, "settings.chatSound.hint")}</Text>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  block: { gap: 8 },
  row: { flexDirection: "row", gap: theme.spacing.sm },
  hint: { color: theme.colors.textSecondary, fontSize: 14, lineHeight: 20 },
  sub: { color: theme.colors.textMuted, fontSize: theme.font.size.sm },
  button: {
    flex: 1,
    borderColor: theme.colors.border,
    borderWidth: 1,
    height: 44,
    justifyContent: "center",
    borderRadius: 9,
    alignItems: "center",
  },
  buttonOn: { backgroundColor: theme.colors.selected, borderColor: theme.colors.selected },
  buttonText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing.sm,
  },
});
