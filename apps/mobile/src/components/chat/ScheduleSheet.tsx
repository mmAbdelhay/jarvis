// "Send later": the laptop's Jarvis date and time picker on the phone — quick picks, a calendar
// month, the time in 15-minute steps (or typed) — and, in a 1:1, "when {name} is online".
import { useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { formatTime, monthGrid, parseTime, quickPickTimes, stepTime } from "@/lib/chat-schedule";
import { scheduleLabel } from "@/lib/chat-model";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Icon } from "../Icon";
import { Sheet } from "./Sheet";

const WEEK: Record<Language, string[]> = {
  en: ["S", "M", "T", "W", "T", "F", "S"],
  ar: ["ح", "ن", "ث", "ر", "خ", "ج", "س"],
};

function monthTitle(year: number, month: number, language: Language): string {
  try {
    return new Intl.DateTimeFormat(language === "ar" ? "ar" : "en", {
      month: "long",
      year: "numeric",
    }).format(new Date(year, month, 1));
  } catch {
    return `${month + 1}/${year}`;
  }
}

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
  const [start] = useState(() => new Date());
  const [picked, setPicked] = useState<Date>(
    () => new Date(Math.ceil((now + 3_600_000) / 900_000) * 900_000),
  );
  const [month, setMonth] = useState({ y: start.getFullYear(), m: start.getMonth() });
  const [timeText, setTimeText] = useState(() =>
    formatTime(picked.getHours() * 60 + picked.getMinutes()),
  );

  const minutes = picked.getHours() * 60 + picked.getMinutes();
  const setMinutes = (mins: number) => {
    const d = new Date(picked);
    d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    setPicked(d);
    setTimeText(formatTime(mins));
  };
  const grid = monthGrid(month.y, month.m, language === "ar" ? 6 : 0);
  const quick = quickPickTimes(now);
  const past = picked.getTime() <= now;
  const when = scheduleLabel(picked.getTime(), now, language);

  const shiftMonth = (d: number) => {
    const next = new Date(month.y, month.m + d, 1);
    setMonth({ y: next.getFullYear(), m: next.getMonth() });
  };

  const quickRows: { key: string; label: string; at: number }[] = [
    { key: "in30", label: t(language, "chat.later.in30"), at: quick.in30 },
    { key: "in1h", label: t(language, "chat.later.in1h"), at: quick.in1h },
    { key: "tomorrow", label: t(language, "chat.later.tomorrow"), at: quick.tomorrow },
    { key: "monday", label: t(language, "chat.later.monday"), at: quick.monday },
  ];

  return (
    <Sheet visible={props.visible} onClose={props.onClose} tall>
      <Text style={styles.title} accessibilityRole="header">
        {t(language, "chat.later.title")}
      </Text>
      <View style={styles.quickRow}>
        {quickRows.map((q) => (
          <Pressable
            key={q.key}
            style={styles.quick}
            accessibilityRole="button"
            onPress={() => {
              props.onClose();
              props.onSchedule({ sendAt: q.at });
            }}
          >
            <Text style={styles.quickText}>{q.label}</Text>
          </Pressable>
        ))}
        {props.onlineName !== undefined && (
          <Pressable
            style={styles.quick}
            accessibilityRole="button"
            onPress={() => {
              props.onClose();
              props.onSchedule({ whenOnline: true });
            }}
          >
            <Text style={styles.quickText}>
              {t(language, "chat.later.whenOnline", { name: props.onlineName })}
            </Text>
          </Pressable>
        )}
      </View>

      <Text style={styles.section}>{t(language, "chat.later.calendar")}</Text>
      <View style={styles.monthRow}>
        <Pressable
          style={styles.step}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.later.prevMonth")}
          onPress={() => shiftMonth(-1)}
        >
          <Icon name="back" size={18} color={theme.colors.text} />
        </Pressable>
        <Text style={styles.month} accessibilityLiveRegion="polite">
          {monthTitle(month.y, month.m, language)}
        </Text>
        <Pressable
          style={styles.step}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.later.nextMonth")}
          onPress={() => shiftMonth(1)}
        >
          <Icon name="send" size={18} color={theme.colors.text} />
        </Pressable>
      </View>
      <View style={styles.grid}>
        {WEEK[language].map((w, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed header row.
          <Text key={i} style={styles.week}>
            {w}
          </Text>
        ))}
        {grid.map((d) => {
          const inMonth = d.getMonth() === month.m;
          const sel = d.toDateString() === picked.toDateString();
          const before =
            new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59).getTime() < now;
          return (
            <Pressable
              key={d.getTime()}
              style={styles.dayCell}
              disabled={before}
              accessibilityRole="button"
              accessibilityState={{ selected: sel, disabled: before }}
              accessibilityLabel={t(language, "chat.later.day", {
                date: `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`,
              })}
              onPress={() => {
                const n = new Date(picked);
                n.setFullYear(d.getFullYear(), d.getMonth(), d.getDate());
                setPicked(n);
              }}
            >
              <View style={[styles.day, sel && styles.daySel]}>
                <Text
                  style={[
                    styles.dayText,
                    !inMonth && styles.dim,
                    before && styles.dim,
                    sel && styles.daySelText,
                  ]}
                >
                  {d.getDate()}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>

      <Text style={styles.section}>{t(language, "chat.later.time")}</Text>
      <View style={styles.timeRow}>
        <Pressable
          style={styles.step}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.later.earlier")}
          onPress={() => setMinutes(stepTime(minutes, -1))}
        >
          <Text style={styles.stepText}>−</Text>
        </Pressable>
        <TextInput
          style={styles.timeInput}
          value={timeText}
          onChangeText={setTimeText}
          onEndEditing={() => {
            const m = parseTime(timeText);
            if (m === undefined) setTimeText(formatTime(minutes));
            else setMinutes(m);
          }}
          keyboardType="numbers-and-punctuation"
          accessibilityLabel={t(language, "chat.later.time")}
          accessibilityHint={t(language, "chat.later.timeHint")}
          maxLength={5}
        />
        <Pressable
          style={styles.step}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.later.later")}
          onPress={() => setMinutes(stepTime(minutes, 1))}
        >
          <Text style={styles.stepText}>+</Text>
        </Pressable>
      </View>

      {past && <Text style={styles.warn}>{t(language, "chat.later.past")}</Text>}
      <Pressable
        style={[styles.set, past && styles.setOff]}
        disabled={past}
        accessibilityRole="button"
        accessibilityState={{ disabled: past }}
        onPress={() => {
          props.onClose();
          props.onSchedule({ sendAt: picked.getTime() });
        }}
      >
        <Text style={styles.setText}>{t(language, "chat.later.set", { when })}</Text>
      </Pressable>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  title: {
    color: theme.colors.text,
    fontFamily: theme.font.extrabold,
    fontSize: 17,
    paddingBottom: 8,
  },
  quickRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  quick: {
    minHeight: 44,
    paddingHorizontal: 14,
    borderRadius: 12,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  quickText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  section: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 11.5,
    letterSpacing: 0.6,
    marginTop: 14,
    marginBottom: 4,
  },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  month: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 14 },
  step: { width: 48, height: 48, alignItems: "center", justifyContent: "center", borderRadius: 12 },
  stepText: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 24 },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  week: {
    width: `${100 / 7}%`,
    textAlign: "center",
    color: theme.colors.textDim,
    fontFamily: theme.font.semibold,
    fontSize: 11,
    paddingBottom: 2,
  },
  dayCell: { width: `${100 / 7}%`, height: 44, alignItems: "center", justifyContent: "center" },
  day: { width: 38, height: 38, borderRadius: 19, alignItems: "center", justifyContent: "center" },
  daySel: { backgroundColor: theme.colors.accent },
  dayText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13.5 },
  dim: { color: theme.colors.textFaint },
  daySelText: { color: theme.colors.sendOn },
  timeRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 10 },
  timeInput: {
    minWidth: 110,
    minHeight: 48,
    textAlign: "center",
    color: theme.colors.text,
    backgroundColor: theme.colors.surfaceAlt,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    fontFamily: theme.font.mono,
    fontSize: 20,
  },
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
