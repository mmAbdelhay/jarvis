import { useEffect, useMemo, useRef } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import { HEADLINE_MAX_FONT_SCALE, type HeadlineUnit } from "@/lib/welcome-model";
import { theme } from "@/lib/theme";

const LETTER_MS = 320;
const LETTER_STAGGER_MS = 55;

/**
 * The big headline. `typed` fades the units in one by one (letters, or words in Arabic); otherwise
 * the whole line fades in together. Opacity only, on the native driver. Remount (a `key` per step)
 * to replay.
 */
export function WelcomeHeadline(props: {
  words: HeadlineUnit[][];
  typed: boolean;
  reduceMotion: boolean;
  active: boolean;
}) {
  const { words, typed, reduceMotion, active } = props;
  const flat = useMemo(() => words.flat(), [words]);
  const values = useRef(flat.map(() => new Animated.Value(0))).current;

  useEffect(() => {
    if (!active) return;
    const one = typed && !reduceMotion;
    const anims = values.map((v, i) =>
      Animated.timing(v, {
        toValue: 1,
        duration: reduceMotion ? 160 : one ? LETTER_MS : 420,
        delay: one ? 250 + i * LETTER_STAGGER_MS : 0,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
    );
    const group = Animated.parallel(anims);
    group.start();
    return () => group.stop();
  }, [active, typed, reduceMotion, values]);

  let index = 0;
  return (
    <View
      style={styles.row}
      accessible
      accessibilityRole="header"
      accessibilityLabel={flat.map((u) => u.text).join("")}
    >
      {words.map((word, w) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list per mount
        <View key={w} style={styles.word} importantForAccessibility="no-hide-descendants">
          {word.map((unit) => {
            const i = index++;
            return (
              <Animated.Text
                maxFontSizeMultiplier={HEADLINE_MAX_FONT_SCALE}
                key={i}
                style={[
                  styles.text,
                  { opacity: values[i] ?? 1 },
                  unit.accent && { color: unit.color ?? theme.colors.accentText },
                ]}
              >
                {unit.text}
              </Animated.Text>
            );
          })}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center" },
  word: { flexDirection: "row" },
  text: {
    color: theme.colors.text,
    fontFamily: "Manrope_800ExtraBold",
    fontSize: 34,
    lineHeight: 42,
    letterSpacing: -0.6,
  },
});
