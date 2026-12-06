// "Send later": quick picks and "when {name} is online" over the app's one Jarvis date and time
// picker (the same as the status sheet's), then a button that says when it will go.
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { DateTimePicker } from "../DateTimePicker";
import { scheduleLabel } from "@/lib/chat-model";
import { quickPickTimes } from "@/lib/chat-schedule";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Sheet } from "../Sheet";

export function ScheduleSheet(props: {
  visible: boolean;
  language: Language;
  /** The other person of a 1:1, for "when {name} is online"; undefined in a group. */
  onlineName?: string;
  onSchedule(input: { sendAt?: number; whenOnline?: boolean }): void;
  onClose(): void;
}) {
  const { language } = props;
  const now = Date.now();
  const [picked, setPicked] = useState(() => Math.ceil((now + 3_600_000) / 900_000) * 900_000);
  const quick = quickPickTimes(now);
  const past = picked <= now;
  const when = scheduleLabel(picked, now, language);
  const quickRows = [
    { key: "in30", label: t(language, "chat.later.in30"), at: quick.in30 },
    { key: "in1h", label: t(language, "chat.later.in1h"), at: quick.in1h },
    { key: "tomorrow", label: t(language, "chat.later.tomorrow"), at: quick.tomorrow },
    { key: "monday", label: t(language, "chat.later.monday"), at: quick.monday },
  ];
  const go = (input: { sendAt?: number; whenOnline?: boolean }) => {
    props.onClose();
    props.onSchedule(input);
  };

  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      tall
      title={t(language, "chat.later.title")}
    >
      <ScrollView keyboardShouldPersistTaps="handled">
        <View style={styles.quickRow}>
          {quickRows.map((q) => (
            <Pressable
              key={q.key}
              style={styles.quick}
              accessibilityRole="button"
              onPress={() => go({ sendAt: q.at })}
            >
              <Text style={styles.quickText}>{q.label}</Text>
            </Pressable>
          ))}
          {props.onlineName !== undefined && (
            <Pressable
              style={styles.quick}
              accessibilityRole="button"
              onPress={() => go({ whenOnline: true })}
            >
              <Text style={styles.quickText}>
                {t(language, "chat.later.whenOnline", { name: props.onlineName })}
              </Text>
            </Pressable>
          )}
        </View>
        <DateTimePicker
          value={picked}
          onChange={setPicked}
          language={language}
          now={now}
          quickPicks={false}
        />
        {past && <Text style={styles.warn}>{t(language, "chat.later.past")}</Text>}
        <Pressable
          style={[styles.set, past && styles.setOff]}
          disabled={past}
          accessibilityRole="button"
          accessibilityState={{ disabled: past }}
          onPress={() => go({ sendAt: picked })}
        >
          <Text style={styles.setText}>{t(language, "chat.later.set", { when })}</Text>
        </Pressable>
      </ScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 },
  quick: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  quickText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  warn: {
    color: theme.colors.warning,
    fontFamily: theme.font.body,
    fontSize: 12.5,
    marginTop: 8,
    textAlign: "center",
  },
  set: {
    minHeight: 52,
    borderRadius: 14,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
    marginTop: 14,
  },
  setOff: { opacity: 0.45 },
  setText: { color: theme.colors.sendOn, fontFamily: theme.font.extrabold, fontSize: 15 },
});
