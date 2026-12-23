// A fix-room line in a PR thread (design screen 5): routine ones are one muted line with no
// badge, milestones carry a coloured bar. A `push` line offers Push / Not yet only while its own
// request is the one waiting (a stale line never offers a decision); a `done` line offers
// "Fixed · re-review". It draws what the laptop sent: never a path, URL, command or token.
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { PushRequest } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import {
  type PushResult,
  pushResultLabel,
  pushRetryable,
  pushWantsLabel,
  type RoomMarkerTone,
  roomMarkerLabel,
} from "@/lib/pr-model";
import { theme } from "@/lib/theme";

const userText = { writingDirection: "auto", textAlign: "auto" } as const;

const BAR: Record<RoomMarkerTone, string> = {
  warn: theme.colors.warning,
  bad: theme.colors.danger,
  good: theme.colors.success,
  muted: theme.colors.textFaint,
  violet: theme.colors.violet,
};

export type RoomLineProps = {
  marker: { kind: string; quiet: boolean };
  /** The marker's readable line. */
  text: string;
  at: number;
  language: Language;
  /** The push request this `push` line is about, while it is the one waiting. */
  pending?: PushRequest;
  /** What became of the request decided from this phone (kept after it stops waiting). */
  result?: PushResult;
  onDecide?(id: string, push: boolean): void;
  /** Shown on a `done` line: the human's call, never automatic. */
  onFixed?(): void;
  /** The push line's request id (to show its answer once it is no longer waiting). */
  pushId?: string;
  /** The commit the request named (kept after it stops waiting), for "Pushed <sha7>". */
  head?: string;
};

export function RoomMarkerLine(props: RoomLineProps) {
  const { language } = props;
  const label = roomMarkerLabel(props.marker, props.text);
  if (label.muted) {
    return (
      <View style={styles.quiet}>
        <View style={styles.dot} />
        <Text style={[styles.quietText, userText]}>{label.text}</Text>
      </View>
    );
  }
  const pending = props.pending;
  const answer =
    props.result === undefined
      ? undefined
      : pushResultLabel(props.result, language, pending?.head ?? props.head);
  const busy = props.result === "busy";
  const final = props.result !== undefined && !busy && !pushRetryable(props.result);
  return (
    <View style={[styles.mark, { borderStartColor: BAR[label.tone] }]}>
      <View style={styles.row}>
        <Text style={[styles.text, userText]}>{label.text}</Text>
        <Text style={styles.when}>{hhmm(props.at)}</Text>
      </View>
      {props.marker.kind === "done" && props.onFixed !== undefined && (
        <Btn label={t(language, "pr.fixed")} primary onPress={props.onFixed} />
      )}
      {pending !== undefined && props.marker.kind === "push" && (
        <View style={styles.card}>
          <Text style={[styles.cardLine, userText]}>{pushWantsLabel(pending, language)}</Text>
          {!final && <Text style={styles.sub}>{t(language, "fix.push.onlyYou")}</Text>}
          {answer !== undefined && <Text style={styles.sub}>{answer}</Text>}
          {!final && props.onDecide !== undefined && (
            <View style={styles.acts}>
              <Btn
                label={t(language, "fix.push.push")}
                primary
                disabled={busy}
                onPress={() => props.onDecide?.(pending.id, true)}
              />
              <Btn
                label={t(language, "fix.push.notYet")}
                disabled={busy}
                onPress={() => props.onDecide?.(pending.id, false)}
              />
            </View>
          )}
        </View>
      )}
      {pending === undefined && props.marker.kind === "push" && answer !== undefined && (
        <Text style={styles.sub}>{answer}</Text>
      )}
    </View>
  );
}

function Btn(props: { label: string; onPress(): void; primary?: boolean; disabled?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.btn,
        props.primary === true && styles.btnPrimary,
        props.disabled === true && styles.disabled,
      ]}
    >
      <Text style={[styles.btnText, props.primary === true && styles.btnPrimaryText]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  quiet: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingVertical: 2,
    paddingHorizontal: 14,
  },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: theme.colors.textFaint },
  quietText: { flex: 1, color: theme.colors.textFaint, fontFamily: theme.font.body, fontSize: 12 },
  mark: {
    marginHorizontal: 12,
    marginVertical: 4,
    padding: 10,
    gap: 8,
    borderRadius: 8,
    borderStartWidth: 3,
    backgroundColor: theme.colors.surface,
  },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  text: { flex: 1, color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 13 },
  when: { color: theme.colors.textFaint, fontFamily: theme.font.mono, fontSize: 10.5 },
  card: { gap: 6 },
  cardLine: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 13 },
  sub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  btn: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: "center",
    alignSelf: "flex-start",
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  btnPrimary: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  disabled: { opacity: 0.5 },
  btnText: { color: theme.colors.textSecondary, fontFamily: theme.font.semibold, fontSize: 12.5 },
  btnPrimaryText: { color: theme.colors.primaryText },
});
