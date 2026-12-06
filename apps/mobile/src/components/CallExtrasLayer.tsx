// Beta 2: the phone call screen's extras, matching design/collab/beta2/phone-chat.html screen 4 and
// the laptop: reactions (a picker and floating emoji), a raised hand (badge, note, vibration),
// captions (a bar, plus a sheet with "Show captions", "Translate to" and "I speak"), flip camera.
// Every decision is in src/lib (call-extras-store.ts, call-captions.ts, call-extras-view.ts); this
// file draws state and forwards taps. Touch targets are 48dp, every control has a label, and floating
// emoji fade in place when the system asks for reduced motion.
import { REACTIONS } from "@jarvis/wire";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  Vibration,
  View,
} from "react-native";
import type { CaptionsController, CaptionsState, SpokenLang } from "@/lib/call-captions";
import { SPOKEN_LANGS } from "@/lib/call-captions";
import {
  type CallExtrasStore,
  type ExtrasState,
  FLOAT_MS,
  type FloatItem,
  SELF_KEY,
} from "@/lib/call-extras-store";
import { captionRows, engineNotice, TRANSLATE_CHOICES } from "@/lib/call-extras-view";
import { type Language, type MessageKey, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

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

function useReducedMotion(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => live && setOn(v));
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setOn);
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return on;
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
  const still = useReducedMotion();
  return (
    <View style={styles.floatLayer} pointerEvents="none" accessibilityElementsHidden>
      {floats.map((f) => (
        <FloatingEmoji key={f.id} item={f} still={still} />
      ))}
    </View>
  );
}

export function HandBadge({ label }: { label: string }) {
  return (
    <View style={styles.badge} accessible accessibilityRole="image" accessibilityLabel={label}>
      <Text style={styles.badgeGlyph}>✋</Text>
    </View>
  );
}

/** "@login raised their hand", for a few seconds. */
export function HandNote({ login, language }: { login: string; language: Language }) {
  return (
    <View style={styles.note} accessibilityRole="alert" accessibilityLiveRegion="polite">
      <Text style={styles.noteText}>
        ✋ {t(language, "call.hand.raised", { login: `@${login}` })}
      </Text>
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
            {r.primary}
          </Text>
          {r.original !== undefined && <Text style={styles.captionOrig}>{r.original}</Text>}
        </View>
      ))}
    </View>
  );
}

function RoundButton(props: {
  label: string;
  glyph: string;
  onPress: () => void;
  on?: boolean;
  warn?: boolean;
  expanded?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{
        selected: props.on === true,
        ...(props.expanded === undefined ? {} : { expanded: props.expanded }),
      }}
      onPress={props.onPress}
      style={[
        styles.small,
        props.on === true && styles.smallOn,
        props.warn === true && styles.smallWarn,
      ]}
    >
      <Text style={[styles.smallGlyph, props.warn === true && styles.smallGlyphWarn]}>
        {props.glyph}
      </Text>
    </Pressable>
  );
}

/** The row of extras above the main controls: reactions, hand, captions, flip camera. */
export function ExtraControls(props: {
  language: Language;
  extras: ExtrasState;
  captions: CaptionsState;
  canFlip: boolean;
  onReact: (emoji: string) => void;
  onHand: () => void;
  onFlip: () => void;
  onCaptions: () => void;
}) {
  const { language, extras } = props;
  const [picker, setPicker] = useState(false);
  const handUp = extras.hands.includes(SELF_KEY);
  return (
    <View>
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
      <View style={styles.extraRow}>
        <RoundButton
          label={t(language, "call.react")}
          glyph="☺"
          on={picker}
          expanded={picker}
          onPress={() => setPicker((p) => !p)}
        />
        <RoundButton
          label={t(language, handUp ? "call.hand.lower" : "call.hand.raise")}
          glyph="✋"
          warn={handUp}
          onPress={props.onHand}
        />
        <RoundButton
          label={t(language, "call.cc")}
          glyph="CC"
          on={props.captions.on}
          onPress={props.onCaptions}
        />
        {props.canFlip && (
          <RoundButton label={t(language, "call.flip")} glyph="⟳" onPress={props.onFlip} />
        )}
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

/** "Show captions", "Translate to", "I speak". */
export function CaptionsSheet(props: {
  visible: boolean;
  language: Language;
  captions: CaptionsState;
  controller: CaptionsController;
  onClose: () => void;
}) {
  const { language, captions, controller } = props;
  const notice = engineNotice(captions.engine);
  const langName = (l: string): string => t(language, `call.lang.${l}` as MessageKey);
  return (
    <Modal transparent animationType="slide" visible={props.visible} onRequestClose={props.onClose}>
      <Pressable
        style={styles.scrim}
        onPress={props.onClose}
        accessibilityLabel={t(language, "call.cc.done")}
      />
      <View style={styles.sheet}>
        <ScrollView>
          <View style={styles.sheetRow}>
            <Text style={styles.sheetTitle}>{t(language, "call.cc.show")}</Text>
            <Switch
              accessibilityLabel={t(language, "call.cc.show")}
              value={captions.on}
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
    </Modal>
  );
}

const styles = StyleSheet.create({
  floatLayer: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0, overflow: "hidden" },
  floating: { position: "absolute", bottom: 90, fontSize: 30 },
  badge: {
    position: "absolute",
    start: 10,
    top: 10,
    backgroundColor: theme.colors.warning,
    borderRadius: 9,
    paddingVertical: 4,
    paddingHorizontal: 8,
  },
  badgeGlyph: { fontSize: 14 },
  note: {
    alignSelf: "center",
    backgroundColor: theme.colors.warning,
    borderRadius: 9,
    paddingVertical: 6,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  noteText: { color: theme.colors.onWarning, fontFamily: theme.font.bold, fontSize: 12.5 },
  caption: {
    marginHorizontal: 12,
    marginBottom: 8,
    backgroundColor: theme.colors.scrim,
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
  },
  captionText: { color: theme.colors.text, fontSize: 14, lineHeight: 21 },
  captionWho: { color: theme.colors.accentText, fontFamily: theme.font.bold },
  captionOrig: { color: theme.colors.textDim, fontSize: 12, lineHeight: 18 },
  extraRow: { flexDirection: "row", justifyContent: "center", gap: 12, paddingTop: 8 },
  small: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: theme.colors.surfaceAlt,
    alignItems: "center",
    justifyContent: "center",
  },
  smallOn: { backgroundColor: theme.colors.accentSoft },
  smallWarn: { backgroundColor: theme.colors.warning },
  smallGlyph: { color: theme.colors.text, fontSize: 18, fontFamily: theme.font.bold },
  smallGlyphWarn: { color: theme.colors.onWarning },
  picker: {
    alignSelf: "center",
    flexDirection: "row",
    gap: 4,
    padding: 6,
    borderRadius: 14,
    backgroundColor: theme.colors.surfaceAlt,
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
  scrim: { flex: 1, backgroundColor: theme.colors.scrim },
  sheet: {
    maxHeight: "75%",
    backgroundColor: theme.colors.surface,
    borderTopStartRadius: 18,
    borderTopEndRadius: 18,
    padding: 16,
  },
  sheetRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  sheetTitle: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 16 },
  sheetLabel: { color: theme.colors.textMuted, fontSize: 12, marginTop: 16, marginBottom: 8 },
  sheetNote: { color: theme.colors.textDim, fontSize: 12, marginTop: 16 },
  warn: { color: theme.colors.warningText, fontSize: 13, marginTop: 12 },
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
  choiceText: { color: theme.colors.textSecondary, fontSize: 14 },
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
