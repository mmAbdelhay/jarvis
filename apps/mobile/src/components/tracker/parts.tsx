// The Tracker screens' shared pieces, in the app's own tokens.
import type { FeatureEnvironmentStatus } from "@jarvis/core/tracker";
import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { envKey, envTone, type Tone } from "@/lib/tracker-view";

const INK: Record<Tone, string> = {
  good: theme.colors.successText,
  warn: theme.colors.warning,
  bad: theme.colors.dangerText,
  info: theme.colors.accentText,
  dim: theme.colors.textDim,
};
const GROUND: Record<Tone, string> = {
  good: theme.colors.successSurface,
  warn: theme.colors.warningSurface,
  bad: theme.colors.dangerSurface,
  info: theme.colors.accentSoft,
  dim: theme.colors.surfaceAlt,
};

export function Button(props: {
  label: string;
  onPress(): void;
  tone?: "primary" | "plain" | "danger";
  disabled?: boolean;
  grow?: boolean;
  accessibilityLabel?: string;
}) {
  const tone = props.tone ?? "plain";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.button,
        tone === "primary" && styles.primary,
        tone === "danger" && styles.danger,
        props.grow === true && styles.grow,
        props.disabled === true && styles.off,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          tone === "primary" && styles.primaryText,
          tone === "danger" && styles.dangerText,
        ]}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

export function Chip(props: { label: string; on: boolean; onPress(): void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected: props.on }}
      onPress={props.onPress}
      style={[styles.chip, props.on && styles.chipOn]}
    >
      <Text style={[styles.chipText, props.on && styles.chipTextOn]}>{props.label}</Text>
    </Pressable>
  );
}

export function Tag(props: { label: string; tone: Tone }) {
  return (
    <View style={[styles.tag, { backgroundColor: GROUND[props.tone] }]}>
      <Text style={[styles.tagText, { color: INK[props.tone] }]}>{props.label}</Text>
    </View>
  );
}

export function Card(props: { children: ReactNode; warn?: boolean }) {
  return (
    <View style={[styles.card, props.warn === true && styles.cardWarn]}>{props.children}</View>
  );
}

export function Label(props: { text: string }) {
  return (
    <Text style={styles.label} accessibilityRole="header">
      {props.text.toUpperCase()}
    </Text>
  );
}

/** One box per environment, in promotion order: its name and where the feature stands. */
export function EnvStrip(props: { environments: readonly FeatureEnvironmentStatus[] }) {
  const language = useLanguage();
  return (
    <View style={styles.strip}>
      {props.environments.map((cell) => {
        const tone = envTone(cell.status);
        return (
          <View
            key={cell.environment}
            accessible
            accessibilityLabel={`${cell.environment}: ${t(language, envKey(cell.status))}`}
            style={[styles.env, { backgroundColor: GROUND[tone] }]}
          >
            <Text style={[styles.envName, { color: INK[tone] }]} numberOfLines={1}>
              {ltr(cell.environment)}
            </Text>
            <Text style={[styles.envState, { color: INK[tone] }]} numberOfLines={1}>
              {t(language, envKey(cell.status))}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

export const trackerStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  content: { padding: 16, gap: 10, paddingBottom: 40 },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  wrap: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing.sm },
  fill: { flex: 1, minWidth: 0 },
  title: { ...theme.type.rowTitle, color: theme.colors.text, textAlign: "auto" },
  body: { ...theme.type.body, color: theme.colors.textSecondary, textAlign: "auto" },
  meta: { ...theme.type.meta, color: theme.colors.textMuted, textAlign: "auto" },
  mono: { ...theme.type.mono, color: theme.colors.textMuted, textAlign: "auto" },
  warning: { ...theme.type.meta, color: theme.colors.warning, textAlign: "auto" },
  error: { ...theme.type.body, color: theme.colors.dangerText, textAlign: "auto" },
  input: {
    minHeight: 46,
    paddingHorizontal: 14,
    borderRadius: theme.radius.lg,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
    color: theme.colors.text,
    ...theme.type.body,
    textAlign: "auto",
  },
});

const styles = StyleSheet.create({
  button: {
    minHeight: 44,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surfaceAlt,
  },
  primary: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  danger: { backgroundColor: theme.colors.dangerSurface, borderColor: theme.colors.dangerSurface },
  grow: { flex: 1 },
  off: { opacity: 0.45 },
  buttonText: { ...theme.type.button, color: theme.colors.accentText, textAlign: "center" },
  primaryText: { color: theme.colors.primaryText },
  dangerText: { color: theme.colors.dangerText },
  chip: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: theme.spacing.md,
    borderRadius: theme.radius.pill,
    backgroundColor: theme.colors.surfaceAlt,
  },
  chipOn: { backgroundColor: theme.colors.accent },
  chipText: { ...theme.type.chip, color: theme.colors.textSecondary },
  chipTextOn: { ...theme.type.chipSelected, color: theme.colors.primaryText },
  tag: {
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: theme.radius.tiny,
    alignSelf: "flex-start",
  },
  tagText: { ...theme.type.micro, fontFamily: theme.font.bold },
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  cardWarn: {
    borderColor: theme.colors.warningBorder,
    backgroundColor: theme.colors.warningSurface,
  },
  label: { ...theme.type.sectionLabel, color: theme.colors.textMuted, marginTop: 6 },
  strip: { flexDirection: "row", gap: 4, alignSelf: "stretch" },
  env: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 6,
    paddingHorizontal: 4,
    borderRadius: theme.radius.tiny,
    alignItems: "center",
  },
  envName: { ...theme.type.micro, fontFamily: theme.font.bold },
  envState: { ...theme.type.micro },
});
