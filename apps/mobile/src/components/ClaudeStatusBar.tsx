import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Icon } from "@/components/Icon";
import { type ClaudeStatus, elapsed, retryText } from "@/lib/claude-status";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

/** What Claude is doing, above the text box, so a busy or stuck Claude never
 *  looks finished: working (with how long), waiting for the network (with when
 *  it retries), waiting for an answer, or stopped by an error. */
export function ClaudeStatusBar(props: {
  language: Language;
  status: ClaudeStatus;
  disabled: boolean;
  onStop(): void;
}) {
  const { language, status } = props;
  const busy = status.kind === "working" || status.kind === "waiting";
  // Claude's own screen carries the time; this counts when it does not.
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    if (!busy) return;
    setSeconds(0);
    const timer = setInterval(() => setSeconds((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);
  const time = status.time ?? elapsed(seconds);
  const title =
    status.kind === "working"
      ? t(language, "chat.status.working", { time })
      : status.kind === "waiting"
        ? status.retry === undefined
          ? t(language, "chat.status.waiting")
          : t(language, "chat.status.retry", { time: retryText(status.retry) })
        : t(language, status.kind === "asking" ? "chat.status.asking" : "chat.status.error");
  const bad = status.kind === "error" || status.kind === "waiting";
  return (
    <View
      style={[styles.bar, bad && styles.bad]}
      accessibilityRole="alert"
      accessibilityLiveRegion="polite"
    >
      <View style={styles.text}>
        <Text style={styles.title}>{title}</Text>
        {status.detail !== undefined && (
          <Text style={styles.detail} numberOfLines={2}>
            {status.detail}
          </Text>
        )}
      </View>
      {status.kind !== "error" && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: props.disabled }}
          disabled={props.disabled}
          onPress={props.onStop}
          style={[styles.stop, props.disabled && styles.disabled]}
        >
          <Icon name="stop" size={14} color={theme.colors.dangerText} />
          <Text style={styles.stopText}>{t(language, "chat.stop")}</Text>
        </Pressable>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 4,
    paddingStart: 12,
    paddingEnd: 4,
    borderWidth: 1,
    borderColor: theme.colors.claudeWorkingBorder,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  bad: { borderColor: theme.colors.warning },
  text: { flex: 1, minWidth: 0 },
  title: { fontFamily: theme.font.semibold, fontSize: 13, color: theme.colors.text },
  detail: { fontFamily: theme.font.mono, fontSize: 11, color: theme.colors.textMuted },
  stop: {
    minHeight: 44,
    minWidth: 44,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingHorizontal: 12,
  },
  stopText: { fontFamily: theme.font.bold, fontSize: 13, color: theme.colors.dangerText },
  disabled: { opacity: 0.5 },
});
