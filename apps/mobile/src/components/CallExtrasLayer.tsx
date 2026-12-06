// Beta 2: the phone call screen's extras, matching design/collab/beta2/phone-chat.html screen 4 and
// the laptop: reactions (a picker and floating emoji), a raised hand (badge, note, vibration),
// captions (a bar, plus a sheet with "Show captions", "Translate to" and "I speak"), flip camera.
// Every decision is in src/lib (call-extras-store.ts, call-captions.ts, call-extras-view.ts); this
// file draws state and forwards taps. One family of round glass buttons (46dp drawn, 48dp target),
// real icons from the app's icon set, every control labelled, and floating emoji fade in place when
// the system asks for reduced motion.
import { REACTIONS } from "@jarvis/wire";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  Vibration,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { DirModal } from "@/components/DirModal";
import { Icon } from "@/components/Icon";
import type { CaptionsController, CaptionsState, SpokenLang } from "@/lib/call-captions";
import { SPOKEN_LANGS } from "@/lib/call-captions";
import {
  type CallExtrasStore,
  type ExtrasState,
  FLOAT_MS,
  type FloatItem,
  SELF_KEY,
} from "@/lib/call-extras-store";
import {
  captionRows,
  engineNotice,
  lineDirection,
  TRANSLATE_CHOICES,
} from "@/lib/call-extras-view";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import type { IconName } from "@/lib/icon-paths";
import { theme } from "@/lib/theme";
import { useReduceMotion } from "@/lib/use-reduce-motion";

/** Re-renders with the store's state. */
export function useExtras(store: { extras: CallExtrasStore; captions: CaptionsController }): {
  extras: ExtrasState;
  captions: CaptionsState;
} {
  const [extras, setExtras] = useState(store.extras.get());
  const [captions, setCaptions] = useState(store.captions.get());
  useEffect(() => {
    setExtras(store.extras.get());
    setCaptions(store.captions.get());
    const a = store.extras.subscribe(setExtras);
    const b = store.captions.subscribe(setCaptions);
    void store.captions.load();
    return () => {
      a();
      b();
    };
  }, [store]);
  return { extras, captions };
}

/** A short buzz and a spoken note when someone else raises their hand. */
export function useHandAlert(extras: ExtrasState, language: Language): void {
  const seen = useRef<string | undefined>(undefined);
  const login = extras.note?.login;
  useEffect(() => {
    if (login === undefined || seen.current === login) {
      seen.current = login;
      return;
    }
    seen.current = login;
    Vibration.vibrate(60);
    AccessibilityInfo.announceForAccessibility(
      t(language, "call.hand.raised", { login: `@${login}` }),
    );
  }, [login, language]);
}

function FloatingEmoji({ item, still }: { item: FloatItem; still: boolean }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.timing(v, { toValue: 1, duration: FLOAT_MS, useNativeDriver: true }).start();
  }, [v]);
  const opacity = v.interpolate({ inputRange: [0, 0.1, 0.7, 1], outputRange: [0, 1, 1, 0] });
  const translateY = still ? 0 : v.interpolate({ inputRange: [0, 1], outputRange: [0, -220] });
  return (
    <Animated.Text
      style={[styles.floating, { start: `${item.x}%`, opacity, transform: [{ translateY }] }]}
    >
      {item.emoji}
    </Animated.Text>
  );
}

/** The emoji drifting up over the call; decorative (the hand note is the announced part). */
export function FloatLayer({ floats }: { floats: readonly FloatItem[] }) {
  const still = useReduceMotion();
  return (
    <View
      style={styles.floatLayer}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {floats.map((f) => (
        <FloatingEmoji key={f.id} item={f} still={still} />
      ))}
    </View>
  );
}

/** A transparent-to-black (or reverse) fade behind the overlays, drawn with the SVG the app has. */
export function CallGradient({ direction }: { direction: "down" | "up" }) {
  const from = direction === "up" ? theme.colors.callGradientStart : theme.colors.callGradientEnd;
  const to = direction === "up" ? theme.colors.callGradientEnd : theme.colors.callGradientStart;
  return (
    <Svg style={StyleSheet.absoluteFill} width="100%" height="100%" pointerEvents="none">
      <Defs>
        <LinearGradient id={`g-${direction}`} x1="0" y1="0" x2="0" y2="1">
          <Stop offset="0" stopColor={from} />
          <Stop offset="1" stopColor={to} />
        </LinearGradient>
      </Defs>
      <Rect x="0" y="0" width="100%" height="100%" fill={`url(#g-${direction})`} />
    </Svg>
  );
}

export function HandBadge({ label }: { label: string }) {
  return (
    <View style={styles.badge} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Icon name="hand" size={14} color={theme.colors.onWarning} />
    </View>
  );
}

/**
 * "@login raised their hand", for a few seconds. Not a live region: useHandAlert announces it once
 * (iOS ignores live regions; Android would read both), so this is plain visible text.
 */
export function HandNote({ login, language }: { login: string; language: Language }) {
  return (
    <View style={styles.note} importantForAccessibility="no-hide-descendants">
      <Icon name="hand" size={14} color={theme.colors.onWarning} />
      <Text style={styles.noteText}>{t(language, "call.hand.raised", { login: `@${login}` })}</Text>
    </View>
  );
}

export function CaptionBar(props: {
  extras: ExtrasState;
  captions: CaptionsState;
  language: Language;
}) {
  const { extras, captions, language } = props;
  if (!captions.on) return null;
  const rows = captionRows(extras.captions, captions.translations);
  if (rows.length === 0) return null;
  return (
    <View style={styles.caption} accessibilityLiveRegion="polite">
      {rows.map((r) => (
        <View key={r.key}>
          <Text style={styles.captionText}>
            <Text style={styles.captionWho}>
              {r.login === null ? t(language, "call.you") : `@${r.login}`}{" "}
            </Text>
            <Text style={lineStyle(r.primary)}>{r.primary}</Text>
          </Text>
          {r.original !== undefined && (
            <Text style={[styles.captionOrig, lineStyle(r.original)]}>{r.original}</Text>
          )}
        </View>
      ))}
    </View>
  );
}

/** Each caption line is laid out in the direction of its own script. */
function lineStyle(text: string) {
  return { writingDirection: lineDirection(text) } as const;
}

/** One family of round glass buttons: 46dp drawn, 48dp to touch. */
export function CallButton(props: {
  icon: IconName;
  label: string;
  onPress: () => void;
  on?: boolean;
  warn?: boolean;
  danger?: boolean;
  /** Muted / camera off: the control shows the off state. */
  off?: boolean;
  expanded?: boolean;
  testID?: string;
}) {
  const color = props.warn
    ? theme.colors.onWarning
    : props.danger
      ? theme.colors.ground
      : props.on
        ? theme.colors.accentText
        : theme.colors.text;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{
        ...(props.on === undefined && props.off === undefined
          ? {}
          : { selected: props.on === true || props.off === true }),
        ...(props.expanded === undefined ? {} : { expanded: props.expanded }),
      }}
      hitSlop={1}
      testID={props.testID}
      onPress={props.onPress}
      style={({ pressed }) => [
        styles.round,
        props.on === true && styles.roundOn,
        props.off === true && styles.roundOff,
        props.warn === true && styles.roundWarn,
        props.danger === true && styles.roundDanger,
        pressed && styles.pressed,
      ]}
    >
      <Icon name={props.icon} size={22} color={props.off === true ? theme.colors.ground : color} />
    </Pressable>
  );
}

/**
 * The bottom bar over the video: captions, the reaction picker and two rows of round buttons
 * (design screen 4). Row 1: reactions, hand, captions, share screen, flip. Row 2: mic, camera, end.
 */
export function CallControls(props: {
  language: Language;
  extras: ExtrasState;
  captions: CaptionsState;
  mic: boolean;
  cam: boolean;
  screen: boolean;
  canShare: boolean;
  canFlip: boolean;
  onReact: (emoji: string) => void;
  onHand: () => void;
  onFlip: () => void;
  onCaptions: () => void;
  onMic: () => void;
  onCam: () => void;
  onShare: () => void;
  onEnd: () => void;
  children?: React.ReactNode;
}) {
  const { language, extras } = props;
  const insets = useSafeAreaInsets();
  const [picker, setPicker] = useState(false);
  const handUp = extras.hands.includes(SELF_KEY);
  return (
    <View style={[styles.bar, { paddingBottom: insets.bottom + 16 }]}>
      <CallGradient direction="up" />
      {props.children}
      {picker && (
        <View
          style={styles.picker}
          accessibilityRole="toolbar"
          accessibilityLabel={t(language, "call.react.group")}
        >
          {REACTIONS.map((e) => (
            <Pressable
              key={e}
              accessibilityRole="button"
              accessibilityLabel={t(language, "call.react.send", { emoji: e })}
              style={styles.emojiBtn}
              onPress={() => props.onReact(e)}
            >
              <Text style={styles.emoji}>{e}</Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.crow}>
        <CallButton
          icon="smile"
          label={t(language, "call.react")}
          on={picker}
          expanded={picker}
          onPress={() => setPicker((p) => !p)}
        />
        <CallButton
          icon="hand"
          label={t(language, handUp ? "call.hand.lower" : "call.hand.raise")}
          warn={handUp}
          onPress={props.onHand}
        />
        <CallButton
          icon="cc"
          label={t(language, "call.cc")}
          on={props.captions.on}
          onPress={props.onCaptions}
        />
        {props.canShare && (
          <CallButton
            icon="screenShare"
            label={t(language, props.screen ? "call.stopShare" : "call.shareScreen")}
            on={props.screen}
            onPress={props.onShare}
          />
        )}
        {props.canFlip && (
          <CallButton icon="flip" label={t(language, "call.flip")} onPress={props.onFlip} />
        )}
      </View>
      <View style={styles.crow}>
        <CallButton
          icon={props.mic ? "mic" : "micOff"}
          label={t(language, props.mic ? "call.mute" : "call.unmute")}
          off={!props.mic}
          onPress={props.onMic}
        />
        <CallButton
          icon={props.cam ? "video" : "videoOff"}
          label={t(language, props.cam ? "call.camOff" : "call.camOn")}
          off={!props.cam}
          onPress={props.onCam}
        />
        <CallButton
          icon="phoneDown"
          label={t(language, "call.hangup")}
          danger
          onPress={props.onEnd}
        />
      </View>
    </View>
  );
}

function Choice(props: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityLabel={props.label}
      accessibilityState={{ selected: props.on }}
      onPress={props.onPress}
      style={[styles.choice, props.on && styles.choiceOn]}
    >
      <Text style={[styles.choiceText, props.on && styles.choiceTextOn]}>{props.label}</Text>
    </Pressable>
  );
}

/** "Show captions", "Translate to", "I speak": a bottom sheet like the app's others. */
export function CaptionsSheet(props: {
  visible: boolean;
  language: Language;
  captions: CaptionsState;
  controller: CaptionsController;
  onClose: () => void;
}) {
  const { language, captions, controller } = props;
  const insets = useSafeAreaInsets();
  const notice = engineNotice(captions.engine);
  const langName = (l: string): string => t(language, `call.lang.${l}` as MessageKey);
  return (
    <DirModal
      transparent
      statusBarTranslucent
      navigationBarTranslucent
      animationType="slide"
      visible={props.visible}
      onRequestClose={props.onClose}
    >
      <View style={styles.sheetRoot}>
        <Pressable
          style={styles.scrim}
          accessibilityRole="button"
          accessibilityLabel={t(language, "call.cc.done")}
          onPress={props.onClose}
        />
        <View
          style={[styles.sheet, { paddingBottom: insets.bottom + 12 }]}
          accessibilityViewIsModal
        >
          <View style={styles.grabber} />
          <ScrollView>
            <View style={styles.sheetRow}>
              <Text style={styles.sheetTitle}>{t(language, "call.cc.show")}</Text>
              <Switch
                accessibilityLabel={t(language, "call.cc.show")}
                value={captions.on}
                trackColor={{ true: theme.colors.accent, false: theme.colors.disabledDot }}
                thumbColor={theme.colors.text}
                onValueChange={(on) => controller.setOn(on)}
              />
            </View>
            <Text style={styles.sheetLabel}>{t(language, "call.cc.speak")}</Text>
            <View style={styles.choices}>
              {SPOKEN_LANGS.map((l: SpokenLang) => (
                <Choice
                  key={l}
                  label={langName(l)}
                  on={captions.settings.spoken === l}
                  onPress={() => controller.setSpoken(l)}
                />
              ))}
            </View>
            <Text style={styles.sheetLabel}>{t(language, "call.cc.translate")}</Text>
            <View style={styles.choices}>
              {TRANSLATE_CHOICES.map((l) => (
                <Choice
                  key={l}
                  label={l === "off" ? t(language, "call.cc.off") : langName(l)}
                  on={captions.settings.translateTo === l}
                  onPress={() => controller.setTranslateTo(l)}
                />
              ))}
            </View>
            {notice !== undefined && <Text style={styles.warn}>{t(language, notice)}</Text>}
            <Text style={styles.sheetNote}>{t(language, "call.cc.note")}</Text>
          </ScrollView>
          <Pressable accessibilityRole="button" style={styles.done} onPress={props.onClose}>
            <Text style={styles.doneText}>{t(language, "call.cc.done")}</Text>
          </Pressable>
        </View>
      </View>
    </DirModal>
  );
}

const styles = StyleSheet.create({
  floatLayer: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, overflow: "hidden" },
  floating: { position: "absolute", bottom: 230, fontSize: 30 },
  badge: {
    position: "absolute",
    start: 10,
    top: 10,
    backgroundColor: theme.colors.warning,
    borderRadius: 9,
    paddingVertical: 5,
    paddingHorizontal: 8,
  },
  note: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "center",
    backgroundColor: theme.colors.warning,
    borderRadius: 9,
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  noteText: { color: theme.colors.onWarning, fontFamily: theme.font.extrabold, fontSize: 12.5 },
  bar: { position: "absolute", start: 0, end: 0, bottom: 0, paddingTop: 28, paddingHorizontal: 12 },
  caption: {
    marginBottom: 10,
    backgroundColor: theme.colors.callCaption,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  captionText: {
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 14,
    lineHeight: 21,
  },
  captionWho: { color: theme.colors.accentText, fontFamily: theme.font.bold },
  captionOrig: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 12,
    lineHeight: 18,
  },
  crow: { flexDirection: "row", justifyContent: "space-around", marginBottom: 10 },
  round: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: theme.colors.callGlass,
    alignItems: "center",
    justifyContent: "center",
  },
  roundOn: { backgroundColor: theme.colors.accentSoft },
  roundOff: { backgroundColor: theme.colors.text },
  roundWarn: { backgroundColor: theme.colors.warning },
  roundDanger: { backgroundColor: theme.colors.danger },
  pressed: { opacity: 0.8 },
  picker: {
    alignSelf: "center",
    flexDirection: "row",
    gap: 4,
    padding: 6,
    marginBottom: 10,
    borderRadius: 14,
    backgroundColor: theme.colors.raised,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  emojiBtn: {
    width: 48,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 10,
  },
  emoji: { fontSize: 24 },
  sheetRoot: { flex: 1, justifyContent: "flex-end" },
  scrim: { ...StyleSheet.absoluteFill, backgroundColor: theme.colors.scrim },
  sheet: {
    maxHeight: "78%",
    backgroundColor: theme.colors.raised,
    borderTopStartRadius: theme.radius.sheet,
    borderTopEndRadius: theme.radius.sheet,
    paddingHorizontal: 16,
    paddingTop: 10,
  },
  grabber: {
    width: 40,
    height: 4,
    borderRadius: 2,
    alignSelf: "center",
    backgroundColor: theme.colors.handle,
    marginBottom: 12,
  },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 48,
  },
  sheetTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16 },
  sheetLabel: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    marginTop: 16,
    marginBottom: 8,
  },
  sheetNote: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 12,
    marginTop: 16,
  },
  warn: {
    color: theme.colors.warningText,
    fontFamily: theme.font.body,
    fontSize: 13,
    marginTop: 12,
  },
  choices: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  choice: {
    minHeight: 48,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
  },
  choiceOn: {
    backgroundColor: theme.colors.accentSoft,
    borderWidth: 1,
    borderColor: theme.colors.accent,
  },
  choiceText: { color: theme.colors.textSecondary, fontFamily: theme.font.body, fontSize: 14 },
  choiceTextOn: { color: theme.colors.accentText, fontFamily: theme.font.bold },
  done: {
    minHeight: 48,
    marginTop: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.text,
    alignItems: "center",
    justifyContent: "center",
  },
  doneText: { color: theme.colors.ground, fontFamily: theme.font.bold, fontSize: 15 },
});
