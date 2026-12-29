// The splash drawn over the app while it starts. It takes over from the native still image, so
// the J is the same size at the same exact centre, and nothing else may move it.
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Platform, StyleSheet, Text, View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";
import { SPLASH_FADE_MS, SPLASH_SLOW_MS, splashView } from "@/lib/app-splash";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { useReduceMotion } from "@/lib/use-reduce-motion";

const LOGO = 128;
const WORD_SIZE = 24;
const WORD_SPACING = WORD_SIZE * 0.24;
const TRACK = 144;
const PIECE = 48;

export function AppSplash(props: {
  ready: boolean;
  fontsLoaded: boolean;
  language: Language | null;
  onLayout: () => void;
  /** Faded out: unmount it. */
  onGone: () => void;
}) {
  const { ready, fontsLoaded, language, onLayout, onGone } = props;
  const reduceMotion = useReduceMotion();
  const [elapsed, setElapsed] = useState(0);
  const view = splashView({ ready, fontsLoaded, language, elapsed });

  const fade = useRef(new Animated.Value(1)).current;
  const rise = useRef(new Animated.Value(0)).current;
  const run = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const timer = setTimeout(() => setElapsed(SPLASH_SLOW_MS), SPLASH_SLOW_MS);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!view.word) return;
    if (reduceMotion) {
      rise.setValue(1);
      return;
    }
    const anim = Animated.timing(rise, {
      toValue: 1,
      duration: 450,
      delay: 500,
      easing: Easing.bezier(0.2, 0.7, 0.2, 1),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [view.word, reduceMotion, rise]);

  useEffect(() => {
    if (reduceMotion) return;
    const loop = Animated.loop(
      Animated.timing(run, {
        toValue: 1,
        duration: 1100,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    const start = setTimeout(() => loop.start(), 900);
    return () => {
      clearTimeout(start);
      loop.stop();
    };
  }, [reduceMotion, run]);

  useEffect(() => {
    if (!view.leaving) return;
    if (reduceMotion) {
      onGone();
      return;
    }
    const anim = Animated.timing(fade, {
      toValue: 0,
      duration: SPLASH_FADE_MS,
      useNativeDriver: true,
    });
    anim.start(({ finished }) => {
      if (finished) onGone();
    });
    return () => anim.stop();
  }, [view.leaving, reduceMotion, fade, onGone]);

  return (
    <Animated.View
      style={[styles.ground, { opacity: fade }]}
      onLayout={onLayout}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={LOGO} height={LOGO} viewBox="220 268 560 560">
        <Path
          fill={theme.colors.logo}
          d="M628 268 h96 v368 a192 192 0 0 1 -192 192 h-64 a192 192 0 0 1 -192 -192 v-56 h96 v56 a96 96 0 0 0 96 96 h64 a96 96 0 0 0 96 -96 z"
        />
        <Rect x="456" y="268" width="268" height="92" rx="8" fill={theme.colors.logo} />
      </Svg>
      <View style={styles.below}>
        {/* Left to right in Arabic too: the name is Latin and the line runs one way. */}
        <View style={styles.mark}>
          {view.word && (
            <Animated.View
              style={{
                opacity: rise,
                transform: [
                  { translateY: rise.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
                ],
              }}
            >
              <Text style={styles.word} allowFontScaling={false}>
                JARVIS
              </Text>
            </Animated.View>
          )}
          <View style={styles.track}>
            <Animated.View
              style={[
                styles.piece,
                {
                  transform: [
                    {
                      translateX: reduceMotion
                        ? PIECE
                        : run.interpolate({ inputRange: [0, 1], outputRange: [-PIECE, TRACK] }),
                    },
                  ],
                },
              ]}
            />
          </View>
        </View>
        {view.slow && language !== null && (
          <Text style={styles.slow}>{t(language, "splash.opening")}</Text>
        )}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  ground: {
    position: "absolute",
    top: 0,
    end: 0,
    bottom: 0,
    start: 0,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.ground,
  },
  // Out of the flow, so the J stays at the centre whatever appears here.
  below: {
    position: "absolute",
    top: "50%",
    start: 0,
    end: 0,
    marginTop: LOGO / 2 + 30,
    alignItems: "center",
    gap: 24,
  },
  // A fixed height keeps the line still when the word arrives with the fonts.
  mark: {
    height: 56,
    direction: "ltr",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 24,
  },
  word: {
    color: theme.colors.text,
    fontFamily: "Manrope_700Bold",
    fontSize: WORD_SIZE,
    lineHeight: 30,
    letterSpacing: WORD_SPACING,
    // iOS leaves the spacing after the last letter too; Android shares it between both ends.
    paddingStart: Platform.OS === "ios" ? WORD_SPACING : 0,
  },
  // The piece starts off the track; until it moves it is not to be seen.
  track: {
    width: TRACK,
    height: 2,
    borderRadius: 2,
    backgroundColor: theme.colors.hairline,
    overflow: "hidden",
    alignItems: "flex-start",
  },
  piece: { width: PIECE, height: 2, borderRadius: 2, backgroundColor: theme.colors.logo },
  slow: {
    color: theme.colors.textMuted,
    fontFamily: "Manrope_500Medium",
    fontSize: 14,
    textAlign: "center",
    paddingHorizontal: 24,
  },
});
