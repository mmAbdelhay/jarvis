import { Pressable, StyleSheet, Text } from "react-native";
import { theme } from "@/lib/theme";

export function Button(props: {
  label: string;
  onPress(): void;
  tone?: "primary" | "danger";
  disabled?: boolean;
  selected?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true, selected: props.selected }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        copyStyles.button,
        (props.tone === "primary" || props.selected === true) && copyStyles.buttonPrimary,
        props.tone === "danger" && copyStyles.buttonDanger,
        props.disabled === true && copyStyles.disabled,
      ]}
    >
      <Text
        style={[
          copyStyles.buttonText,
          (props.tone === "primary" || props.selected === true) && copyStyles.buttonPrimaryText,
          props.tone === "danger" && copyStyles.buttonDangerText,
        ]}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

export const copyStyles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.gutter, gap: theme.spacing.md, paddingBottom: 40 },
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: theme.spacing.sm },
  title: { flex: 1, color: theme.colors.text, ...theme.type.rowTitle },
  tag: { color: theme.colors.textSecondary, ...theme.type.chip },
  section: { color: theme.colors.textMuted, ...theme.type.sectionLabel },
  meta: { color: theme.colors.textMuted, ...theme.type.meta },
  line: { color: theme.colors.text, ...theme.type.body },
  path: { color: theme.colors.textDim, ...theme.type.mono },
  error: { color: theme.colors.danger, ...theme.type.body },
  input: {
    minHeight: 48,
    color: theme.colors.text,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.control,
    paddingHorizontal: theme.spacing.md,
  },
  button: {
    minHeight: 48,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing.md,
  },
  buttonPrimary: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  buttonDanger: { borderColor: theme.colors.danger },
  buttonText: { color: theme.colors.textSecondary, ...theme.type.button },
  buttonPrimaryText: { color: theme.colors.primaryText },
  buttonDangerText: { color: theme.colors.danger },
  disabled: { opacity: 0.5 },
});
