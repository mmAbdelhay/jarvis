// Settings → General: the two chat choices kept on this phone (chat-local.json): the clock's
// format for every chat time, and the volume of the new-message sound.
import { useEffect, useState } from "react";
import { StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { chatLocal } from "@/lib/chat-local-file";
import { type TimeFormat, volumeOf } from "@/lib/chat-local";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

export const VOLUME_STEP = 10;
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
  const volume = volumeOf(local);
  const label = t(props.language, "settings.notificationVolume");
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
        <Text style={styles.hint}>{label}</Text>
        <View style={styles.row}>
          <TouchableOpacity
            style={styles.button}
            accessibilityRole="button"
            accessibilityLabel={t(props.language, "settings.notificationVolume.down")}
            disabled={volume <= 0}
            onPress={() => chatLocal.setSoundVolume(Math.max(0, volume - VOLUME_STEP))}
          >
            <Text style={styles.buttonText}>-</Text>
          </TouchableOpacity>
          <View style={styles.value} accessible accessibilityLabel={`${label}, ${volume}%`}>
            <Text style={styles.buttonText}>{`${volume}%`}</Text>
          </View>
          <TouchableOpacity
            style={styles.button}
            accessibilityRole="button"
            accessibilityLabel={t(props.language, "settings.notificationVolume.up")}
            disabled={volume >= 100}
            onPress={() => chatLocal.setSoundVolume(Math.min(100, volume + VOLUME_STEP))}
          >
            <Text style={styles.buttonText}>+</Text>
          </TouchableOpacity>
        </View>
        <Text style={styles.sub}>{t(props.language, "settings.notificationVolume.hint")}</Text>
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
  value: { flex: 2, alignItems: "center", justifyContent: "center" },
});
