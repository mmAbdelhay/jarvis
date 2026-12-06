// "My status" (design/collab/beta2/statuses.html on the phone): the laptop's status list
// (Available, Busy, Do not disturb, Be right back, Appear away, Appear offline, Out of office),
// a status message with an emoji and "clear after", and Out of office with its end date and an
// optional one-time automatic reply. Opened from my avatar on the People tab.

import { useEffect, useState } from "react";
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Avatar } from "@/components/Avatar";
import { AppSwitch } from "@/components/AppSwitch";
import { StatusIcon } from "@/components/StatusIcon";
import { Icon } from "@/components/Icon";
import { DateTimePicker } from "@/components/DateTimePicker";
import { tap } from "@/lib/haptics";
import { type Language, isRtl, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  AUTO_REPLY_MAX,
  buildSetInput,
  CLEAR_AFTER,
  type ChosenStatus,
  type ClearAfter,
  DRAFT_ERROR_KEY,
  draftFrom,
  STATUS_CHOICE_LABEL,
  STATUS_HINT,
  STATUS_LABEL,
  STATUS_LIST,
  STATUS_TEXT_MAX,
  type StatusDraft,
} from "@/lib/status-model";
import type { MessageKey } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { useReduceMotion } from "@/lib/use-reduce-motion";
import { useStatus } from "@/lib/use-status";

const EMOJIS = ["🌴", "🏠", "🤒", "🍽️", "📞", "🎧", "✈️", "🕌", "💻", "🎯"];

const CLEAR_KEY: Record<ClearAfter, MessageKey> = {
  hour: "status.hour",
  today: "status.today",
  week: "status.week",
  pick: "status.pick",
  never: "status.never",
};

/** "Sun 7 Dec" for the Out of office end. */
export function untilText(ms: number, language: Language): string {
  return new Date(ms).toLocaleDateString(language === "ar" ? "ar" : "en-US", {
    weekday: "short",
    day: "numeric",
    month: "short",
  });
}

export function StatusSheet(props: { visible: boolean; login: string; onClose(): void }) {
  const language = useLanguage();
  const insets = useSafeAreaInsets();
  const reduce = useReduceMotion();
  const status = useStatus();
  const mine = status.mine;
  const [draft, setDraft] = useState<StatusDraft | undefined>(undefined);
  const [error, setError] = useState<MessageKey | undefined>(undefined);

  // The editor never survives a close.
  useEffect(() => {
    if (!props.visible) {
      setDraft(undefined);
      setError(undefined);
    }
  }, [props.visible]);

  const pickStatus = async (s: ChosenStatus) => {
    tap();
    if (s === "ooo") {
      setError(undefined);
      setDraft(draftFrom(mine, "ooo", Date.now()));
      return;
    }
    if (mine?.chosen === s) return;
    if (await status.store.set({ status: s })) props.onClose();
  };

  const save = async () => {
    if (draft === undefined) return;
    const built = buildSetInput(draft, Date.now());
    if (!built.ok) {
      setError(DRAFT_ERROR_KEY[built.error]);
      return;
    }
    setError(undefined);
    if (await status.store.set(built.input)) {
      tap();
      props.onClose();
    } else setError("status.err.save");
  };

  const shown = mine?.shown ?? "available";
  const rtl = isRtl(language);
  return (
    <Modal
      transparent
      visible={props.visible}
      animationType={reduce ? "none" : "slide"}
      onRequestClose={props.onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <KeyboardAvoidingView
        style={styles.fill}
        behavior={Platform.OS === "ios" ? "padding" : undefined}
      >
        <Pressable
          style={styles.backdrop}
          accessibilityRole="button"
          accessibilityLabel={t(language, "common.cancel")}
          onPress={props.onClose}
        />
        <View
          style={[
            styles.sheet,
            { paddingBottom: Math.max(insets.bottom, 12), direction: rtl ? "rtl" : "ltr" },
          ]}
        >
          <View style={styles.grabber} />
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
            <View style={styles.head}>
              <Avatar login={props.login} size={44} />
              <View style={styles.headText}>
                <Text style={styles.title} accessibilityRole="header">
                  {draft === undefined
                    ? t(language, "status.myStatus")
                    : t(language, "status.messageTitle")}
                </Text>
                <Text style={styles.sub} numberOfLines={2}>
                  {`@${props.login} · ${t(language, STATUS_LABEL[shown])}`}
                </Text>
              </View>
            </View>

            {draft === undefined && mine?.message !== undefined && (
              <View style={styles.msgChip}>
                <Text style={styles.msgChipText} numberOfLines={2}>
                  {`${mine.message.emoji ?? ""} ${mine.message.text}`.trim()}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t(language, "status.clearMessage")}
                  disabled={status.saving}
                  hitSlop={4}
                  style={styles.msgChipX}
                  onPress={() => {
                    tap();
                    void status.store.set({ status: mine.chosen, message: null, until: null });
                  }}
                >
                  <Icon name="close" size={16} color={theme.colors.textMuted} />
                </Pressable>
              </View>
            )}

            {status.phase === "loading" && mine === undefined && (
              <Text style={styles.note}>{t(language, "status.loading")}</Text>
            )}
            {status.phase === "error" && mine === undefined && (
              <View style={styles.errorBox}>
                <Text style={styles.errorText}>{t(language, "status.err.load")}</Text>
                <Pressable
                  accessibilityRole="button"
                  style={styles.retry}
                  onPress={() => status.store.refresh()}
                >
                  <Text style={styles.retryText}>{t(language, "common.retry")}</Text>
                </Pressable>
              </View>
            )}

            {draft === undefined && mine !== undefined && (
              <View accessibilityRole="radiogroup">
                {STATUS_LIST.map((s) => {
                  const hint = STATUS_HINT[s];
                  const selected = mine.chosen === s;
                  const labelKey = STATUS_CHOICE_LABEL[s];
                  return (
                    <Pressable
                      key={s}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, disabled: status.saving }}
                      accessibilityLabel={`${t(language, labelKey)}${
                        hint === undefined ? "" : `, ${t(language, hint)}`
                      }`}
                      disabled={status.saving}
                      onPress={() => void pickStatus(s)}
                      style={[styles.row, selected && styles.rowOn]}
                    >
                      <StatusIcon status={s} size={18} ring={theme.colors.ground} />
                      <View style={styles.rowText}>
                        <Text style={styles.rowTitle}>{t(language, labelKey)}</Text>
                        {hint !== undefined && (
                          <Text style={styles.rowHint}>{t(language, hint)}</Text>
                        )}
                        {s === "ooo" && selected && mine.until !== undefined && (
                          <Text style={styles.rowHint}>
                            {t(language, "status.until", { date: untilText(mine.until, language) })}
                          </Text>
                        )}
                      </View>
                      {selected && <Text style={styles.check}>✓</Text>}
                    </Pressable>
                  );
                })}
                <Pressable
                  accessibilityRole="button"
                  style={styles.row}
                  onPress={() => {
                    tap();
                    setDraft(draftFrom(mine, mine.chosen, Date.now()));
                  }}
                >
                  <Text style={styles.rowAction}>{t(language, "status.setMessage")}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  style={styles.row}
                  disabled={status.saving}
                  onPress={() => void status.store.reset().then((ok) => ok && props.onClose())}
                >
                  <Text style={styles.rowAction}>{t(language, "status.reset")}</Text>
                </Pressable>
                {status.error !== undefined && (
                  <Text style={styles.errorText} accessibilityLiveRegion="polite">
                    {t(language, status.error)}
                  </Text>
                )}
              </View>
            )}

            {draft !== undefined && (
              <Editor
                language={language}
                draft={draft}
                onChange={(patch) => {
                  setError(undefined);
                  setDraft({ ...draft, ...patch });
                }}
                error={error}
                saving={status.saving}
                onCancel={() => setDraft(undefined)}
                onSave={() => void save()}
              />
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function Editor(props: {
  language: Language;
  draft: StatusDraft;
  onChange(patch: Partial<StatusDraft>): void;
  error: MessageKey | undefined;
  saving: boolean;
  onCancel(): void;
  onSave(): void;
}) {
  const { language, draft } = props;
  const ooo = draft.status === "ooo";
  const left = STATUS_TEXT_MAX - [...draft.text].length;
  const choices = ooo ? CLEAR_AFTER.filter((c) => c !== "never") : CLEAR_AFTER;
  return (
    <View style={styles.editor}>
      <Text style={styles.sectionLabel}>{t(language, STATUS_LABEL[draft.status])}</Text>
      <View style={styles.msgRow}>
        <TextInput
          style={styles.emojiInput}
          value={draft.emoji}
          maxLength={16}
          onChangeText={(emoji) => props.onChange({ emoji })}
          accessibilityLabel={t(language, "status.emoji")}
          placeholder="🙂"
          placeholderTextColor={theme.colors.textDim}
        />
        <TextInput
          style={styles.textInput}
          value={draft.text}
          onChangeText={(text) => props.onChange({ text })}
          accessibilityLabel={t(language, "status.message")}
          placeholder={t(language, "status.messagePlaceholder")}
          placeholderTextColor={theme.colors.textDim}
          maxLength={STATUS_TEXT_MAX * 2}
        />
      </View>
      <View style={styles.emojis}>
        {EMOJIS.map((e) => (
          <Pressable
            key={e}
            accessibilityRole="button"
            accessibilityLabel={`${t(language, "status.emoji")} ${e}`}
            style={styles.emojiChip}
            onPress={() => {
              tap();
              props.onChange({ emoji: e });
            }}
          >
            <Text style={styles.emojiChipText}>{e}</Text>
          </Pressable>
        ))}
      </View>
      <Text style={[styles.counter, left < 0 && styles.counterBad]}>{String(left)}</Text>

      <Text style={styles.sectionLabel}>
        {ooo ? t(language, "status.endsAt") : t(language, "status.clearAfter")}
      </Text>
      <View accessibilityRole="radiogroup">
        {choices.map((c) => (
          <Pressable
            key={c}
            accessibilityRole="radio"
            accessibilityState={{ selected: draft.clearAfter === c }}
            style={[styles.row, draft.clearAfter === c && styles.rowOn]}
            onPress={() => {
              tap();
              props.onChange({ clearAfter: c });
            }}
          >
            <Text style={styles.rowTitle}>{t(language, CLEAR_KEY[c])}</Text>
            {draft.clearAfter === c && <Text style={styles.check}>✓</Text>}
          </Pressable>
        ))}
      </View>
      {draft.clearAfter === "pick" && (
        <DateTimePicker
          language={language}
          value={draft.picked ?? Date.now() + 86_400_000}
          onChange={(picked) => props.onChange({ picked })}
        />
      )}

      {ooo && (
        <View style={styles.reply}>
          <View style={styles.switchRow}>
            <Text style={styles.switchText}>{t(language, "status.autoReplySwitch")}</Text>
            <AppSwitch
              value={draft.autoReplyOn}
              onValueChange={(autoReplyOn) => props.onChange({ autoReplyOn })}
              accessibilityLabel={t(language, "status.autoReply")}
            />
          </View>
          {draft.autoReplyOn && (
            <>
              <Text style={styles.sectionLabel}>{t(language, "status.autoReply")}</Text>
              <TextInput
                style={[styles.textInput, styles.replyInput]}
                value={draft.autoReply}
                onChangeText={(autoReply) => props.onChange({ autoReply })}
                multiline
                maxLength={AUTO_REPLY_MAX * 2}
                accessibilityLabel={t(language, "status.autoReply")}
                placeholder={t(language, "status.autoReplyPlaceholder")}
                placeholderTextColor={theme.colors.textDim}
              />
            </>
          )}
        </View>
      )}

      {props.error !== undefined && (
        <Text style={styles.errorText} accessibilityLiveRegion="polite">
          {t(language, props.error)}
        </Text>
      )}
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" style={styles.cancel} onPress={props.onCancel}>
          <Text style={styles.cancelText}>{t(language, "common.cancel")}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: props.saving }}
          disabled={props.saving}
          style={[styles.save, props.saving && styles.saveBusy]}
          onPress={props.onSave}
        >
          <Text style={styles.saveText}>{t(language, "status.save")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, justifyContent: "flex-end" },
  backdrop: { ...StyleSheet.absoluteFill, backgroundColor: "rgba(0,0,0,0.55)" },
  sheet: {
    maxHeight: "92%",
    backgroundColor: theme.colors.ground,
    borderTopStartRadius: 22,
    borderTopEndRadius: 22,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
  },
  grabber: {
    width: 40,
    height: 5,
    alignSelf: "center",
    marginTop: 8,
    borderRadius: 3,
    backgroundColor: theme.colors.handle,
  },
  body: { padding: 16, gap: 6 },
  head: { flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 8 },
  headText: { flex: 1, minWidth: 0 },
  title: { color: theme.colors.text, fontFamily: theme.font.bold, fontSize: 18 },
  sub: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 13 },
  note: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 14, padding: 8 },
  errorBox: { gap: 8, padding: 8 },
  errorText: { color: theme.colors.dangerText, fontFamily: theme.font.body, fontSize: 13 },
  retry: {
    minHeight: 48,
    alignSelf: "flex-start",
    justifyContent: "center",
    paddingHorizontal: 16,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
  },
  retryText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 14 },
  row: {
    minHeight: 52,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  rowOn: { backgroundColor: theme.colors.selected },
  msgChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingStart: 12,
    borderRadius: 10,
    backgroundColor: theme.colors.surface,
    borderWidth: 1,
    borderColor: theme.colors.border,
  },
  msgChipText: {
    flex: 1,
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 13,
  },
  msgChipX: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  rowText: { flex: 1, minWidth: 0 },
  rowTitle: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 15, flex: 1 },
  rowHint: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12 },
  rowAction: { color: theme.colors.accentText, fontFamily: theme.font.semibold, fontSize: 15 },
  check: { color: theme.colors.accentText, fontSize: 18, fontFamily: theme.font.bold },
  editor: { gap: 8 },
  sectionLabel: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.bold,
    fontSize: 12,
    letterSpacing: 0.6,
    paddingTop: 6,
  },
  msgRow: { flexDirection: "row", gap: 8 },
  emojiInput: {
    width: 56,
    minHeight: 48,
    textAlign: "center",
    fontSize: 22,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
  },
  textInput: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 12,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
  },
  replyInput: { minHeight: 96, textAlignVertical: "top", paddingTop: 12 },
  emojis: { flexDirection: "row", flexWrap: "wrap", gap: 4 },
  emojiChip: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  emojiChipText: { fontSize: 24 },
  counter: {
    alignSelf: "flex-end",
    color: theme.colors.textMuted,
    fontFamily: theme.font.mono,
    fontSize: 12,
  },
  counterBad: { color: theme.colors.dangerText },
  reply: { gap: 8, paddingTop: 8 },
  switchRow: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 48 },
  switchText: {
    flex: 1,
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 14,
  },
  actions: { flexDirection: "row", gap: 10, paddingTop: 10 },
  cancel: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  cancelText: { color: theme.colors.text, fontFamily: theme.font.semibold, fontSize: 15 },
  save: {
    flex: 1,
    minHeight: 48,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.accent,
  },
  saveBusy: { opacity: 0.6 },
  saveText: { color: theme.colors.primaryText, fontFamily: theme.font.bold, fontSize: 15 },
});
