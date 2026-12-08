import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  BackHandler,
  PixelRatio,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { IconButton } from "@/components/IconButton";
import { WelcomeHeadline } from "@/components/WelcomeHeadline";
import { WelcomeOrb } from "@/components/WelcomeOrb";
import { tap } from "@/lib/haptics";
import { isRtl, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { filePrefsStore } from "@/lib/prefs-file";
import { setWelcomeSeen } from "@/lib/prefs";
import { usePushRegistration } from "@/lib/push-context";
import { theme } from "@/lib/theme";
import { useReduceMotion } from "@/lib/use-reduce-motion";
import {
  WELCOME_STEPS,
  type WelcomeStep,
  backAction,
  BODY_MAX_FONT_SCALE,
  headlineWords,
  orbSizeFor,
  parseMode,
  primaryAction,
  primaryKey,
  skipAction,
  stepIndex,
} from "@/lib/welcome-model";

const LOCALE = Intl.DateTimeFormat().resolvedOptions().locale;
const MAX_WIDTH = 480;

// Segmented step indicator: the current segment is wide and filled with the accent.
function Segments(props: { step: WelcomeStep }) {
  const current = stepIndex(props.step);
  return (
    <View
      style={styles.segments}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {WELCOME_STEPS.map((s, i) => (
        <View
          key={s}
          style={[
            styles.segment,
            i === current && styles.segmentCurrent,
            i < current && styles.segmentDone,
          ]}
        />
      ))}
    </View>
  );
}

// The step's text block fades in again whenever the step changes.
function FadeIn(props: { reduceMotion: boolean; active: boolean; children: React.ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (!props.active) return;
    const a = Animated.timing(v, {
      toValue: 1,
      duration: props.reduceMotion ? 160 : 520,
      delay: props.reduceMotion ? 0 : 120,
      useNativeDriver: true,
    });
    a.start();
    return () => a.stop();
  }, [v, props.reduceMotion, props.active]);
  return <Animated.View style={{ opacity: v }}>{props.children}</Animated.View>;
}

export default function WelcomeRoute() {
  const language = useLanguage();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const reduceMotion = useReduceMotion();
  const push = usePushRegistration();
  const params = useLocalSearchParams<{ mode?: string }>();
  const mode = parseMode(params.mode);
  const [step, setStep] = useState<WelcomeStep>("welcome");
  const [busy, setBusy] = useState(false);
  const [focused, setFocused] = useState(true);
  // A fast second tap lands on the new step's primary button: ignore presses just after a change.
  const stepChangedAt = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `step` is the trigger, not a read
  useEffect(() => {
    stepChangedAt.current = Date.now();
  }, [step]);

  // Every loop stops while the screen is not focused (the pairing screen replaces it).
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, []),
  );

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/dashboard");
  }, [router]);

  const goBack = useCallback((): boolean => {
    // While the permission request is open, back does nothing (it would be undone by the result).
    if (busy) return true;
    const action = backAction(step, mode);
    if (action.kind === "step") {
      setStep(action.step);
      return true;
    }
    if (action.kind === "close") {
      close();
      return true;
    }
    return false; // the system handles it: leaves the app on a first run
  }, [busy, step, mode, close]);

  useFocusEffect(
    useCallback(() => {
      if (Platform.OS !== "android") return undefined;
      const sub = BackHandler.addEventListener("hardwareBackPress", goBack);
      return () => sub.remove();
    }, [goBack]),
  );

  const finish = useCallback(
    async (destination: "/pair" | "close") => {
      try {
        await setWelcomeSeen(filePrefsStore, LOCALE);
      } catch {
        // A failed write only means the welcome may show once more.
      }
      if (destination === "close") close();
      else router.replace("/pair");
    },
    [close, router],
  );

  const onPrimary = useCallback(async () => {
    if (busy || Date.now() - stepChangedAt.current < 350) return;
    tap();
    const action = primaryAction(step, mode);
    if (action.kind === "next") {
      setStep(action.step);
    } else if (action.kind === "request-notifications") {
      // The same path as Settings → Notifications: the push controller asks for the permission and
      // goes into connected mode when there is no push service.
      setBusy(true);
      try {
        await push.setEnabled(true);
      } catch {
        // The controller keeps the reason in its view; the welcome just moves on.
      }
      setBusy(false);
      setStep((current) => (current === "notifications" ? action.after : current));
    } else {
      setBusy(true);
      await finish(action.destination);
      setBusy(false);
    }
  }, [busy, step, mode, push, finish]);

  const onSkip = useCallback(() => {
    const skip = skipAction(step);
    if (skip === undefined) return;
    setStep(skip.step);
  }, [step]);

  const words = useMemo(
    () =>
      headlineWords(
        {
          pre: t(language, `welcome.h.${step}.pre`),
          accent: t(language, `welcome.h.${step}.accent`),
          post: ".",
        },
        language,
        { from: theme.colors.accentPale, to: theme.colors.violet },
      ),
    [language, step],
  );

  const orbSize = orbSizeFor({ width, height, fontScale: PixelRatio.getFontScale() });
  const showBack = step !== "welcome" || mode === "revisit";

  return (
    <View style={[styles.root, { paddingTop: insets.top, paddingBottom: insets.bottom + 16 }]}>
      {/* Scrolls when large text or a small screen makes the content taller than the screen, so
          the buttons are always reachable; flexGrow lets the orb take the free space otherwise. */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.column}
        showsVerticalScrollIndicator={false}
        bounces={false}
      >
        <View style={styles.top}>
          {showBack && (
            <IconButton
              icon="back"
              label={t(language, "welcome.back")}
              size={44}
              mirrorInRtl
              onPress={() => {
                goBack();
              }}
            />
          )}
        </View>

        <View style={styles.orb}>
          <WelcomeOrb step={step} size={orbSize} reduceMotion={reduceMotion} active={focused} />
        </View>

        <FadeIn key={step} reduceMotion={reduceMotion} active={focused}>
          <View style={styles.copy}>
            <Text
              style={[styles.kicker, isRtl(language) && styles.kickerRtl]}
              maxFontSizeMultiplier={BODY_MAX_FONT_SCALE}
            >
              {t(language, `welcome.kicker.${step}`)}
            </Text>
            <WelcomeHeadline
              key={`${step}-${language}`}
              words={words}
              typed={step === "welcome"}
              reduceMotion={reduceMotion}
              active={focused}
            />
            <Text style={styles.lead} maxFontSizeMultiplier={BODY_MAX_FONT_SCALE}>
              {t(language, `welcome.lead.${step}`)}
            </Text>
          </View>
        </FadeIn>

        <View style={styles.bottom}>
          <Segments step={step} />
          <View style={styles.actions}>
            {skipAction(step) !== undefined && (
              <Pressable
                accessibilityRole="button"
                onPress={onSkip}
                disabled={busy}
                style={styles.skip}
              >
                <Text style={styles.skipText}>{t(language, "welcome.notNow")}</Text>
              </Pressable>
            )}
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: busy }}
              onPress={() => void onPrimary()}
              disabled={busy}
              style={[styles.primary, busy && styles.primaryBusy]}
            >
              <Text style={styles.primaryText} maxFontSizeMultiplier={BODY_MAX_FONT_SCALE}>
                {t(language, primaryKey(step, mode))}
              </Text>
            </Pressable>
          </View>
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground, alignItems: "center" },
  scroll: { flex: 1, width: "100%" },
  column: {
    flexGrow: 1,
    width: "100%",
    maxWidth: MAX_WIDTH,
    alignSelf: "center",
    paddingHorizontal: theme.spacing.gutter,
  },
  top: { height: 56, justifyContent: "center", alignItems: "flex-start" },
  orb: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 96,
    paddingVertical: 8,
  },
  copy: { alignItems: "center", paddingBottom: theme.spacing.lg },
  kicker: {
    color: theme.colors.accentText,
    fontFamily: "Manrope_700Bold",
    fontSize: 11,
    letterSpacing: 2.4,
    marginBottom: 10,
  },
  kickerRtl: { letterSpacing: 0 },
  lead: {
    color: theme.colors.textMuted,
    fontFamily: "Manrope_400Regular",
    fontSize: 15,
    lineHeight: 23,
    textAlign: "center",
    marginTop: 10,
  },
  bottom: { gap: theme.spacing.lg, paddingTop: theme.spacing.md },
  segments: { flexDirection: "row", gap: 6, alignSelf: "center", alignItems: "center" },
  segment: { width: 14, height: 4, borderRadius: 2, backgroundColor: theme.colors.border },
  segmentCurrent: { width: 38, backgroundColor: theme.colors.accent },
  segmentDone: { backgroundColor: theme.colors.accentBorder },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 8,
  },
  skip: { minHeight: 48, paddingHorizontal: 16, justifyContent: "center" },
  skipText: { color: theme.colors.textMuted, fontFamily: "Manrope_700Bold", fontSize: 14 },
  primary: {
    flexShrink: 1,
    minHeight: 48,
    paddingHorizontal: 22,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  primaryBusy: { opacity: 0.6 },
  primaryText: {
    textAlign: "center",
    color: theme.colors.primaryText,
    fontFamily: "Manrope_700Bold",
    fontSize: 15,
  },
});
