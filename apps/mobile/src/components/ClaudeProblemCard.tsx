import { Pressable, StyleSheet, Text, View } from "react-native";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";

export type ProblemKind = "signin" | "offline" | "code";

/** Why Claude is stopped and the one thing to do about it. */
export function ClaudeProblemCard(props: {
  language: Language;
  problem: ProblemKind;
  disabled: boolean;
  /** Claude shows a question: the button would type into its menu. */
  asking: boolean;
  onPress(): void;
}) {
  const [title, button] = (
    {
      signin: ["problem.signin", "problem.signinButton"],
      offline: ["problem.offline", "problem.retry"],
      code: ["term.codeWaiting", "term.pasteCode"],
    } as const
  )[props.problem];
  const off = props.disabled || props.asking;
  return (
    <View style={styles.card} accessibilityRole="alert">
      <Text style={styles.title}>{t(props.language, title)}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: off }}
        {...(props.asking ? { accessibilityHint: t(props.language, "claude.answerFirst") } : {})}
        disabled={off}
        onPress={props.onPress}
        style={[styles.button, off && styles.disabled]}
      >
        <Text style={styles.buttonText}>{t(props.language, button)}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: theme.colors.accentBorder,
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.surface,
  },
  title: { flex: 1, fontFamily: theme.font.semibold, fontSize: 14, color: theme.colors.text },
  button: {
    minHeight: 44,
    paddingHorizontal: 16,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: theme.radius.md,
    backgroundColor: theme.colors.accent,
  },
  buttonText: { fontFamily: theme.font.bold, fontSize: 14, color: theme.colors.primaryText },
  disabled: { opacity: 0.5 },
});
