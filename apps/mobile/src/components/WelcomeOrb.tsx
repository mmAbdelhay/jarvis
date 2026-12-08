import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Animated, Easing, StyleSheet, View } from "react-native";
import Svg, { Circle, Defs, RadialGradient, Stop } from "react-native-svg";
import { theme } from "@/lib/theme";
import type { WelcomeStep } from "@/lib/welcome-model";
import {
  type Dot,
  MERIDIAN_COUNT,
  bellDots,
  dotShade,
  meridianDots,
  meridianScaleX,
  phoneDots,
} from "@/lib/welcome-orb-shapes";

// The orb: dots that are drawn once and never re-rendered. Everything that moves is a native-driver
// transform or opacity on a whole layer: the sphere's meridian rings change width (a sphere turning
// about its vertical axis), the whole orb breathes, and the shapes morph by cross-fading layers.
// Nothing here calls setState per frame.

const SPIN_MS = 26_000;
const BREATH_MS = 3_400;
const SPIN_SAMPLES = 24;
const VIEW = 2.3; // unit-space width shown (dots live in [-1, 1])

const TONES = [theme.colors.accentText, theme.colors.accent, theme.colors.violet] as const;

const DotLayer = memo(function DotLayer(props: { dots: Dot[]; size: number; dotRadius: number }) {
  const { dots, size, dotRadius } = props;
  return (
    <Svg width={size} height={size} viewBox={`${-VIEW / 2} ${-VIEW / 2} ${VIEW} ${VIEW}`}>
      {dots.map((d, i) => (
        <Circle
          // The set is fixed, so the index is a stable key.
          // biome-ignore lint/suspicious/noArrayIndexKey: fixed precomputed dots
          key={i}
          cx={d.x}
          cy={d.y}
          r={dotRadius * (0.75 + dotShade(i) * 0.5)}
          fill={TONES[i % TONES.length]}
          fillOpacity={0.55 + dotShade(i + 31) * 0.45}
        />
      ))}
    </Svg>
  );
});

const Glow = memo(function Glow(props: { size: number }) {
  return (
    <Svg
      width={props.size}
      height={props.size}
      viewBox="0 0 100 100"
      style={StyleSheet.absoluteFill}
    >
      <Defs>
        <RadialGradient id="welcomeGlow" cx="50" cy="50" r="50" gradientUnits="userSpaceOnUse">
          <Stop offset="0" stopColor={theme.colors.accent} stopOpacity="0.2" />
          <Stop offset="0.55" stopColor={theme.colors.violet} stopOpacity="0.07" />
          <Stop offset="1" stopColor={theme.colors.violet} stopOpacity="0" />
        </RadialGradient>
      </Defs>
      <Circle cx="50" cy="50" r="50" fill="url(#welcomeGlow)" />
    </Svg>
  );
});

type Shape = "sphere" | "bell" | "phone";
const SHAPE_FOR_STEP: Record<WelcomeStep, Shape> = {
  welcome: "sphere",
  notifications: "bell",
  pair: "phone",
};

export function WelcomeOrb(props: {
  step: WelcomeStep;
  size: number;
  reduceMotion: boolean;
  /** False while the screen is not focused: every loop stops. */
  active: boolean;
}) {
  const { step, size, reduceMotion, active } = props;
  const shape = SHAPE_FOR_STEP[step];
  const dotRadius = 0.034;

  const meridian = useMemo(() => meridianDots(), []);
  const bell = useMemo(() => bellDots(), []);
  const phone = useMemo(() => phoneDots(), []);

  // One value per layer: 1 is fully shown. They start on the first step's shape.
  const fades = useRef({
    sphere: new Animated.Value(1),
    bell: new Animated.Value(0),
    phone: new Animated.Value(0),
  }).current;
  const spin = useRef(new Animated.Value(0)).current;
  const breath = useRef(new Animated.Value(0)).current;

  // Only the current shape and, while a fade runs, the outgoing one are mounted.
  const [mounted, setMounted] = useState<Shape[]>([shape]);

  // Morph: cross-fade (and grow/shrink slightly) to the step's layer. Reduce motion: a plain,
  // short crossfade with no scale change (the scale interpolation below is skipped as well).
  useEffect(() => {
    const ms = reduceMotion ? 160 : 700;
    const anims = (Object.keys(fades) as (keyof typeof fades)[]).map((k) =>
      Animated.timing(fades[k], {
        toValue: k === shape ? 1 : 0,
        duration: ms,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: true,
      }),
    );
    setMounted((prev) => (prev.includes(shape) ? prev : [...prev, shape]));
    const group = Animated.parallel(anims);
    group.start(({ finished }) => {
      if (finished) setMounted([shape]);
    });
    return () => group.stop();
  }, [shape, reduceMotion, fades]);

  // The loops run only while the screen is focused and motion is allowed. The sphere turns only
  // while it is the visible shape.
  useEffect(() => {
    if (!active || reduceMotion) return;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(breath, {
          toValue: 1,
          duration: BREATH_MS,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(breath, {
          toValue: 0,
          duration: BREATH_MS,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [active, reduceMotion, breath]);

  useEffect(() => {
    if (!active || reduceMotion || shape !== "sphere") return;
    // Resume from wherever the spin was paused, finish that lap, then
    // restart each lap from 0. A native Animated.loop restarts every lap
    // from the value it began at, so after a pause it would snap back
    // once per lap; 1 and 0 are the same angle, so this reset is invisible.
    let cancelled = false;
    const lap = (from: number): void => {
      Animated.timing(spin, {
        toValue: 1,
        duration: Math.max(1, SPIN_MS * (1 - from)),
        easing: Easing.linear,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (!finished || cancelled) return;
        spin.setValue(0);
        lap(0);
      });
    };
    spin.stopAnimation((value) => lap(value >= 1 ? 0 : value));
    return () => {
      cancelled = true;
      spin.stopAnimation();
    };
  }, [active, reduceMotion, shape, spin]);

  const meridianScales = useMemo(
    () =>
      Array.from({ length: MERIDIAN_COUNT }, (_, i) =>
        spin.interpolate({
          inputRange: Array.from({ length: SPIN_SAMPLES + 1 }, (_s, k) => k / SPIN_SAMPLES),
          outputRange: Array.from({ length: SPIN_SAMPLES + 1 }, (_s, k) =>
            meridianScaleX(i, k / SPIN_SAMPLES),
          ),
        }),
      ),
    [spin],
  );

  const breathScale = breath.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1.035] });
  const layerStyle = (fade: Animated.Value) => ({
    opacity: fade,
    transform: reduceMotion
      ? []
      : [{ scale: fade.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] }) }],
  });

  return (
    <View
      style={{ width: size, height: size }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Glow size={size} />
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { transform: reduceMotion ? [] : [{ scale: breathScale }] },
        ]}
      >
        {mounted.includes("sphere") && (
          <Animated.View style={[StyleSheet.absoluteFill, layerStyle(fades.sphere)]}>
            {meridianScales.map((scaleX, i) => (
              <Animated.View
                // biome-ignore lint/suspicious/noArrayIndexKey: fixed set of meridians
                key={i}
                style={[StyleSheet.absoluteFill, { transform: [{ scaleX }] }]}
              >
                <DotLayer dots={meridian} size={size} dotRadius={dotRadius} />
              </Animated.View>
            ))}
          </Animated.View>
        )}
        {mounted.includes("bell") && (
          <Animated.View style={[StyleSheet.absoluteFill, layerStyle(fades.bell)]}>
            <DotLayer dots={bell} size={size} dotRadius={dotRadius} />
          </Animated.View>
        )}
        {mounted.includes("phone") && (
          <Animated.View style={[StyleSheet.absoluteFill, layerStyle(fades.phone)]}>
            <DotLayer dots={phone} size={size} dotRadius={dotRadius} />
          </Animated.View>
        )}
      </Animated.View>
    </View>
  );
}
