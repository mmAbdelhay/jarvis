// PR review threads on the phone (design/collab/beta2/chat-round.html, screen 5): the status
// pill with whose turn and the round, the chip a marker reply shows, the offer to track, and the
// header at the top of a thread screen. It draws what the laptop derived; the buttons post
// marker replies through the laptop (the phone never calls GitHub).
import { useState } from "react";
import { Linking, Pressable, StyleSheet, Text, View } from "react-native";
import type { PrInfo, PrManualState } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import {
  isDonePr,
  isTrackedPr,
  type PrTone,
  fixRoomHeader,
  prEventLabel,
  prHeaderActions,
  prMarkerLabel,
  prRoundLabel,
  prStatusLabel,
  prTone,
  prTurnLabel,
  showsTurn,
} from "@/lib/pr-model";
import { theme } from "@/lib/theme";

const TONE: Record<PrTone, { bg: string; fg: string }> = {
  warn: { bg: theme.colors.warningSurface, fg: theme.colors.warning },
  bad: { bg: theme.colors.dangerSurface, fg: theme.colors.danger },
  good: { bg: theme.colors.successSurface, fg: theme.colors.success },
  violet: { bg: theme.colors.surfaceAlt, fg: theme.colors.violet },
  muted: { bg: theme.colors.surfaceAlt, fg: theme.colors.textMuted },
  accent: { bg: theme.colors.accentSoft, fg: theme.colors.accentText },
};

const MARKER_TONE: Record<PrManualState | "track", PrTone> = {
  "changes-requested": "bad",
  approved: "good",
  fixed: "accent",
  merged: "violet",
  closed: "muted",
  reopened: "warn",
  track: "accent",
};

/** "● Changes requested" · "Your turn · re-review" · "Round 2". */
export function PrLine(props: { pr: PrInfo; language: Language; compact?: boolean }) {
  const { pr, language } = props;
  const tone = TONE[prTone(pr.status)];
  const turn = pr.turn ?? "none";
  return (
    <View style={styles.line}>
      <View style={[styles.pill, { backgroundColor: tone.bg }]}>
        <Text style={[styles.pillText, { color: tone.fg }]}>
          {`● ${prStatusLabel(pr.status, language)}`}
        </Text>
      </View>
      {pr.checks !== undefined && (
        <Text style={[styles.pillText, styles[pr.checks]]}>
          {t(language, `pr.checks.${pr.checks}`)}
        </Text>
      )}
      {showsTurn(pr) && (
        <View style={[styles.pill, turn === "me" ? styles.turnMe : styles.turnOther]}>
          <Text style={[styles.pillText, turn === "me" ? styles.turnMeText : styles.turnOtherText]}>
            {prTurnLabel(pr, language)}
          </Text>
        </View>
      )}
      {props.compact !== true && <Text style={styles.round}>{prRoundLabel(pr, language)}</Text>}
    </View>
  );
}

/** The chip a marker reply shows instead of its text. */
export function PrMarkerChip(props: { kind: PrManualState | "track"; language: Language }) {
  const tone = TONE[MARKER_TONE[props.kind]];
  return (
    <View style={[styles.marker, { backgroundColor: tone.bg }]}>
      <Text style={[styles.markerText, { color: tone.fg }]}>
        {`● ${prMarkerLabel(props.kind, props.language)}`}
      </Text>
    </View>
  );
}

function Btn(props: { label: string; onPress(): void; primary?: boolean; hint?: string }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      onPress={props.onPress}
      style={[styles.btn, props.primary === true && styles.btnPrimary]}
    >
      <Text style={[styles.btnText, props.primary === true && styles.btnPrimaryText]}>
        {props.label}
      </Text>
    </Pressable>
  );
}

/** "@x tracks this PR review: Track / Not now" under an announcement. */
export function PrOffer(props: { pr: PrInfo; language: Language; onTrack(on: boolean): void }) {
  const { language } = props;
  return (
    <View style={styles.offer}>
      <Text style={styles.offerText}>
        {t(language, "pr.offer", { who: props.pr.offeredBy ?? "" })}
      </Text>
      <Btn label={t(language, "pr.offer.track")} primary onPress={() => props.onTrack(true)} />
      <Btn label={t(language, "pr.offer.notNow")} onPress={() => props.onTrack(false)} />
    </View>
  );
}

/** The header of a PR thread's screen: status, title, turn, buttons, the timeline. */
export function PrHeader(props: {
  pr: PrInfo;
  rootText: string;
  language: Language;
  self?: string;
  onSetState(state: PrManualState): void;
  onTrack(on: boolean): void;
  /** Opens this PR's fix room (the Rooms screen, by team). */
  onOpenRoom?(team: string, closed: boolean): void;
}) {
  const { pr, language } = props;
  const room = fixRoomHeader(pr, language);
  const [more, setMore] = useState(false);
  const title = pr.title ?? props.rootText;
  if (!isTrackedPr(pr)) {
    return (
      <View style={styles.head}>
        <Text style={styles.ref}>{`${pr.repo} #${pr.number}`}</Text>
        <Text style={styles.title} numberOfLines={2}>
          {title}
        </Text>
        <PrOffer pr={pr} language={language} onTrack={props.onTrack} />
      </View>
    );
  }
  const actions = prHeaderActions(pr, props.self);
  const tone = TONE[prTone(pr.status)];
  return (
    <View style={styles.head}>
      <View style={styles.row}>
        <Text style={styles.ref}>{`${pr.repo} #${pr.number}`}</Text>
        <View style={styles.spacer} />
        <View style={[styles.pill, { backgroundColor: tone.bg }]}>
          <Text style={[styles.pillText, { color: tone.fg }]}>
            {`● ${prStatusLabel(pr.status, language)}`}
          </Text>
        </View>
      </View>
      <Text style={styles.title} numberOfLines={3}>
        {title}
      </Text>
      <PrLine pr={{ ...pr, status: pr.status ?? "waiting-review" }} language={language} />
      {pr.github === "unavailable" && (
        <Text style={styles.note}>{t(language, "pr.ghUnavailable")}</Text>
      )}
      {pr.checkedAt !== undefined && (
        <Text style={styles.round}>{t(language, "pr.checked", { time: hhmm(pr.checkedAt) })}</Text>
      )}
      {(room.progress !== undefined || room.laptopNote !== undefined) && (
        <View style={styles.acts}>
          {room.progress !== undefined && room.team !== undefined && (
            <Btn
              label={room.progress}
              onPress={() => props.onOpenRoom?.(room.team as string, room.closed === true)}
            />
          )}
          {room.laptopNote !== undefined && <Text style={styles.note}>{room.laptopNote}</Text>}
        </View>
      )}
      <View style={styles.acts}>
        {actions.approve && (
          <Btn
            label={t(language, "pr.approve")}
            primary={actions.primary === "approve"}
            onPress={() => props.onSetState("approved")}
          />
        )}
        {actions.changes && (
          <Btn
            label={t(language, "pr.changes")}
            onPress={() => props.onSetState("changes-requested")}
          />
        )}
        {actions.fixed && (
          <Btn
            label={t(language, "pr.fixed")}
            primary={actions.primary === "fixed"}
            onPress={() => props.onSetState("fixed")}
          />
        )}
        <Btn
          label={t(language, "pr.github")}
          onPress={() => void Linking.openURL(pr.url).catch(() => undefined)}
        />
        <Btn label="⋯" onPress={() => setMore(!more)} />
      </View>
      {more && (
        <View style={styles.menu}>
          {!isDonePr(pr) && (
            <>
              <Btn
                label={t(language, "pr.markMerged")}
                onPress={() => {
                  setMore(false);
                  props.onSetState("merged");
                }}
              />
              <Btn
                label={t(language, "pr.markClosed")}
                onPress={() => {
                  setMore(false);
                  props.onSetState("closed");
                }}
              />
            </>
          )}
          {actions.reopen && (
            <Btn
              label={t(language, "pr.reopen")}
              onPress={() => {
                setMore(false);
                props.onSetState("reopened");
              }}
            />
          )}
          <Btn
            label={t(language, "pr.stop")}
            onPress={() => {
              setMore(false);
              props.onTrack(false);
            }}
          />
        </View>
      )}
      {(pr.events ?? []).length > 0 && (
        <View style={styles.timeline}>
          {(pr.events ?? []).map((e) => (
            <View key={`${e.at}:${e.kind}`} style={styles.ev}>
              <View
                style={[styles.dot, { backgroundColor: TONE[prTone(eventStatus(e.kind))].fg }]}
              />
              <Text style={styles.evText}>{prEventLabel(e, language)}</Text>
              <Text style={styles.evWhen}>{hhmm(e.at)}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

function eventStatus(
  kind: string,
): "changes-requested" | "approved" | "merged" | "closed" | "re-review" {
  switch (kind) {
    case "changes-requested":
      return "changes-requested";
    case "approved":
      return "approved";
    case "merged":
      return "merged";
    case "closed":
      return "closed";
    default:
      return "re-review";
  }
}

const styles = StyleSheet.create({
  passing: { color: theme.colors.successText },
  failing: { color: theme.colors.dangerText },
  running: { color: theme.colors.textMuted },
  line: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6, marginTop: 6 },
  pill: {
    minHeight: 22,
    paddingHorizontal: 9,
    borderRadius: 11,
    justifyContent: "center",
  },
  pillText: { fontFamily: theme.font.bold, fontSize: 11.5 },
  turnMe: { backgroundColor: theme.colors.accent },
  turnMeText: { color: theme.colors.primaryText },
  turnOther: { backgroundColor: theme.colors.surfaceAlt },
  turnOtherText: { color: theme.colors.textMuted },
  round: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  marker: { borderRadius: 8, paddingHorizontal: 9, paddingVertical: 4, alignSelf: "flex-start" },
  markerText: { fontFamily: theme.font.semibold, fontSize: 12.5 },
  offer: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8, marginTop: 6 },
  offerText: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12.5 },
  btn: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  btnPrimary: { backgroundColor: theme.colors.accent, borderColor: theme.colors.accent },
  btnText: { color: theme.colors.textSecondary, fontFamily: theme.font.semibold, fontSize: 12.5 },
  btnPrimaryText: { color: theme.colors.primaryText },
  head: {
    marginHorizontal: 12,
    marginVertical: 8,
    padding: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 8 },
  spacer: { flex: 1 },
  ref: { color: theme.colors.textMuted, fontFamily: theme.font.mono, fontSize: 11.5 },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 13, marginVertical: 6 },
  note: { color: theme.colors.warning, fontFamily: theme.font.body, fontSize: 12, marginTop: 6 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 10 },
  menu: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  timeline: {
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
  },
  ev: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 3 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  evText: { flex: 1, color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  evWhen: { color: theme.colors.textFaint, fontFamily: theme.font.mono, fontSize: 10.5 },
});
