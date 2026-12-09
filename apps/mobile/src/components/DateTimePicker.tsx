// The Jarvis date and time picker (the laptop's date-time-picker.ts): quick picks, a month
// calendar and a time field with 15-minute steps. Every target is 48 dp; the week starts on
// Saturday in Arabic and Sunday in English; screen readers get a label per day.

import { useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import {
  atMinutes,
  formatTime,
  minutesOf,
  monthGrid,
  parseTime,
  quickPickTimes,
  sameDay,
  shiftMonth,
  stepTime,
} from "@/lib/date-time-pick";
import { tap } from "@/lib/haptics";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

export function DateTimePicker(props: {
  value: number;
  onChange(ms: number): void;
  language: Language;
  now?: number;
  quickPicks?: boolean;
}) {
  const { value, onChange, language } = props;
  const now = props.now ?? Date.now();
  const locale = language === "ar" ? "ar" : "en-US";
  const weekStart = language === "ar" ? 6 : 0;
  const picked = new Date(value);
  const [view, setView] = useState({ y: picked.getFullYear(), m: picked.getMonth() });
  const [timeText, setTimeText] = useState(formatTime(minutesOf(value)));
  const grid = useMemo(() => monthGrid(view.y, view.m, weekStart), [view, weekStart]);
  const monthName = new Date(view.y, view.m, 1).toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
  });
  const weekdays = useMemo(
    () =>
      Array.from({ length: 7 }, (_, i) =>
        new Date(2024, 0, 7 + ((weekStart + i) % 7)).toLocaleDateString(locale, {
          weekday: "narrow",
        }),
      ),
    [locale, weekStart],
  );
  const today = new Date(now);
  const quick = quickPickTimes(now);

  const commit = (ms: number) => {
    tap();
    onChange(ms);
    setTimeText(formatTime(minutesOf(ms)));
    const d = new Date(ms);
    setView({ y: d.getFullYear(), m: d.getMonth() });
  };
  const step = (dir: 1 | -1) => {
    const next = stepTime(minutesOf(value), dir);
    commit(atMinutes(picked, next));
  };

  return (
    <View style={styles.root}>
      {props.quickPicks !== false && (
        <View
          style={styles.quick}
          accessibilityRole="radiogroup"
          accessibilityLabel={t(language, "picker.quick")}
        >
          {(
            [
              ["picker.in30", quick.in30],
              ["picker.in1h", quick.in1h],
              ["picker.tomorrow", quick.tomorrow],
              ["picker.monday", quick.monday],
            ] as const
          ).map(([key, ms]) => (
            <Pressable
              key={key}
              accessibilityRole="button"
              onPress={() => commit(ms)}
              style={styles.chip}
            >
              <Text style={styles.chipText}>{t(language, key)}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.monthRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(language, "picker.prev")}
          style={styles.nav}
          onPress={() => setView(shiftMonth(view, -1))}
        >
          <Text style={styles.navText}>{language === "ar" ? "›" : "‹"}</Text>
        </Pressable>
        <Text style={styles.month} accessibilityRole="header">
          {monthName}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(language, "picker.next")}
          style={styles.nav}
          onPress={() => setView(shiftMonth(view, 1))}
        >
          <Text style={styles.navText}>{language === "ar" ? "‹" : "›"}</Text>
        </Pressable>
      </View>
      <View style={styles.week}>
        {weekdays.map((w, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: seven fixed columns.
          <Text key={i} style={styles.weekday} accessibilityElementsHidden>
            {w}
          </Text>
        ))}
      </View>
      <View style={styles.grid}>
        {grid.map((d) => {
          const inMonth = d.getMonth() === view.m;
          const isPicked = sameDay(d, picked);
          const past =
            new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59).getTime() < now &&
            !sameDay(d, today);
          return (
            <Pressable
              key={d.getTime()}
              accessibilityRole="button"
              accessibilityLabel={d.toLocaleDateString(locale, {
                weekday: "long",
                day: "numeric",
                month: "long",
              })}
              accessibilityState={{ selected: isPicked, disabled: past }}
              disabled={past}
              onPress={() => commit(atMinutes(d, minutesOf(value)))}
              style={[styles.day, isPicked && styles.dayPicked]}
            >
              <Text
                style={[
                  styles.dayText,
                  !inMonth && styles.dayOut,
                  past && styles.dayPast,
                  sameDay(d, today) && styles.dayToday,
                  isPicked && styles.dayPickedText,
                ]}
              >
                {d.getDate().toLocaleString(locale)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View style={styles.timeRow}>
        <Text style={styles.timeLabel}>{t(language, "picker.time")}</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(language, "picker.earlier")}
          style={styles.nav}
          onPress={() => step(-1)}
        >
          <Text style={styles.navText}>−</Text>
        </Pressable>
        <TextInput
          style={styles.timeInput}
          value={timeText}
          keyboardType="numbers-and-punctuation"
          accessibilityLabel={t(language, "picker.time")}
          onChangeText={(text) => {
            setTimeText(text);
            const m = parseTime(text);
            if (m !== undefined) onChange(atMinutes(picked, m));
          }}
          onEndEditing={() => setTimeText(formatTime(minutesOf(value)))}
          maxLength={8}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t(language, "picker.later")}
          style={styles.nav}
          onPress={() => step(1)}
        >
          <Text style={styles.navText}>+</Text>
        </Pressable>
      </View>
    </View>
  );
}

const CELL = `${100 / 7}%` as const;
const styles = StyleSheet.create({
  root: { gap: 8 },
  quick: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    minHeight: 48,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    justifyContent: "center",
  },
  chipText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  monthRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  month: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 15 },
  nav: {
    minWidth: 48,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
  },
  navText: { color: theme.colors.accentText, fontSize: 24, fontFamily: theme.font.semibold },
  week: { flexDirection: "row" },
  weekday: {
    width: CELL,
    textAlign: "center",
    color: theme.colors.textMuted,
    fontFamily: theme.font.semibold,
    fontSize: 12,
  },
  grid: { flexDirection: "row", flexWrap: "wrap" },
  day: {
    width: CELL,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  dayPicked: { backgroundColor: theme.colors.accent },
  dayText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14 },
  dayOut: { color: theme.colors.textMuted },
  dayPast: { color: theme.colors.textFaint },
  dayToday: { color: theme.colors.accentText },
  dayPickedText: { color: theme.colors.primaryText },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  timeLabel: {
    flex: 1,
    color: theme.colors.textSecondary,
    fontFamily: theme.font.semibold,
    fontSize: 14,
  },
  timeInput: {
    minWidth: 88,
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
    textAlign: "center",
    fontFamily: theme.font.mono,
    fontSize: 16,
  },
});
