import { useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text } from "react-native";
import { ActionSheet } from "@/components/ActionSheet";
import { CLAUDE_MODES } from "@/lib/claude-controls";
import { meterWidth, modeKey } from "@/lib/claude-chat";
import { modelName } from "@/lib/claude-status";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import type { ClaudeMode } from "@jarvis/wire";

/** `/model`'s own names, which are the product's and not translated. */
const MODELS = ["default", "opus", "sonnet", "haiku"] as const;

/** The phone's one line above the text box: mode, model and context, each
 *  opening its picker, then session and week use. */
export function ClaudeControlsLine(props: {
  language: Language;
  mode: ClaudeMode | undefined;
  model: string | undefined;
  contextTokens: number | undefined;
  sessionUsed?: number;
  weekUsed?: number;
  disabled: boolean;
  /** Claude shows a question: the chips would type into its menu. */
  asking: boolean;
  onMode(mode: ClaudeMode): void;
  /** A slash command, sent as it is. */
  onCommand(command: string): void;
}) {
  const { language } = props;
  const [open, setOpen] = useState<"mode" | "model" | "context" | undefined>(undefined);
  const off = props.disabled || props.asking;
  // A picker left open must not outlive the question's arrival.
  useEffect(() => {
    if (props.asking) setOpen(undefined);
  }, [props.asking]);
  const chip = (text: string, label: string, onPress: () => void) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: off }}
      {...(props.asking ? { accessibilityHint: t(language, "claude.answerFirst") } : {})}
      disabled={off}
      onPress={onPress}
      style={[styles.chip, off && styles.disabled]}
    >
      <Text style={styles.text} numberOfLines={1}>
        {text}
      </Text>
    </Pressable>
  );
  const meters = [
    ["claude.sessionMeter", props.sessionUsed],
    ["claude.weekMeter", props.weekUsed],
  ] as const;
  const actions =
    open === "mode"
      ? CLAUDE_MODES.map((mode) => ({
          key: mode,
          label: t(language, modeKey(mode)),
          onPress: () => props.onMode(mode),
        }))
      : open === "model"
        ? MODELS.map((model) => ({
            key: model,
            label:
              model === "default"
                ? t(language, "chat.defaultModel")
                : `${model.charAt(0).toUpperCase()}${model.slice(1)}`,
            onPress: () => props.onCommand(`/model ${model}`),
          }))
        : (["compact", "clear"] as const).map((id) => ({
            key: id,
            label: t(language, `chat.${id}`),
            onPress: () => props.onCommand(`/${id}`),
          }));
  const mode = t(language, modeKey(props.mode));
  return (
    <>
      {props.asking && <Text style={styles.reason}>{t(language, "claude.answerFirst")}</Text>}
      {/* One line: it scrolls rather than wraps when a phone is narrow. */}
      <ScrollView
        horizontal
        style={styles.row}
        contentContainerStyle={styles.line}
        keyboardShouldPersistTaps="handled"
      >
        {chip(mode, t(language, "claude.modeHint", { mode }), () => setOpen("mode"))}
        {props.model !== undefined &&
          chip(
            modelName(props.model),
            `${t(language, "chat.modelTitle")} ${modelName(props.model)}`,
            () => setOpen("model"),
          )}
        {props.contextTokens !== undefined &&
          chip(
            t(language, "chat.context", { n: Math.round(props.contextTokens / 1000) }),
            t(language, "chat.contextTitle"),
            () => setOpen("context"),
          )}
        {meters.map(([letter, used]) =>
          used === undefined ? null : (
            <Text key={letter} style={styles.meter}>
              {t(language, letter)} {meterWidth(used)}%
            </Text>
          ),
        )}
      </ScrollView>
      <ActionSheet
        visible={open !== undefined && !props.asking}
        title={t(
          language,
          open === "model"
            ? "chat.modelTitle"
            : open === "context"
              ? "chat.contextTitle"
              : "chat.modeTitle",
        )}
        actions={actions}
        onClose={() => setOpen(undefined)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexGrow: 0 },
  line: { alignItems: "center", gap: 6 },
  chip: {
    minHeight: 44,
    minWidth: 44,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 10,
    borderRadius: theme.radius.full,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
  },
  disabled: { opacity: 0.5 },
  reason: { ...theme.type.meta, color: theme.colors.textMuted },
  text: { ...theme.type.chip, fontSize: 12, color: theme.colors.textSecondary },
  meter: { fontFamily: theme.font.monoSemibold, fontSize: 11, color: theme.colors.textMuted },
});
