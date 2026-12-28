// The long-press sheet (design screen 3): six quick reactions and ＋ for the full emoji picker,
// then reply in thread, ask my agent, pin, copy, and (my own messages) edit and delete.
import { Pressable, StyleSheet, Text, View } from "react-native";
import { QUICK_REACTIONS, type MessageAction } from "@/lib/chat-model";
import { type Language, t } from "@/lib/i18n";
import type { IconName } from "@/lib/icon-paths";
import { theme } from "@/lib/theme";
import { Icon } from "../Icon";
import { afterSheet, Sheet } from "../Sheet";

const ROW: Record<
  Exclude<MessageAction, "react">,
  { icon: IconName; key: Parameters<typeof t>[1] }
> = {
  thread: { icon: "reply", key: "chat.sheet.thread" },
  askAgent: { icon: "robot", key: "chat.sheet.askAgent" },
  trackPr: { icon: "reply", key: "chat.sheet.trackPr" },
  pin: { icon: "pin", key: "chat.sheet.pin" },
  unpin: { icon: "pin", key: "chat.sheet.unpin" },
  copy: { icon: "copy", key: "chat.sheet.copy" },
  addTodo: { icon: "check", key: "task.addToTodos" },
  edit: { icon: "pencil", key: "chat.sheet.edit" },
  delete: { icon: "trash", key: "chat.sheet.delete" },
  markUnread: { icon: "history", key: "chat.sheet.markUnread" },
};

export function MessageSheet(props: {
  visible: boolean;
  language: Language;
  actions: readonly MessageAction[];
  /** The pressed message, lifted above the actions (design screen 3): its one-line text. */
  preview?: { text: string; mine: boolean };
  /** The emoji I already reacted with on this message. */
  mine: readonly string[];
  onReact(emoji: string): void;
  onMoreEmoji(): void;
  onAction(a: Exclude<MessageAction, "react">): void;
  onClose(): void;
}) {
  const { language } = props;
  return (
    <Sheet visible={props.visible} onClose={props.onClose}>
      {props.preview !== undefined && props.preview.text !== "" && (
        <View
          style={[styles.preview, props.preview.mine ? styles.previewMine : styles.previewTheirs]}
        >
          <Text style={styles.previewText} numberOfLines={3}>
            {props.preview.text}
          </Text>
        </View>
      )}
      {props.actions.includes("react") && (
        <View style={styles.emojiRow}>
          {QUICK_REACTIONS.map((e) => (
            <Pressable
              key={e}
              style={[styles.emoji, props.mine.includes(e) && styles.emojiOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: props.mine.includes(e) }}
              accessibilityLabel={t(language, "chat.sheet.react", { emoji: e })}
              onPress={() => {
                props.onClose();
                props.onReact(e);
              }}
            >
              <Text style={styles.emojiText}>{e}</Text>
            </Pressable>
          ))}
          <Pressable
            style={[styles.emoji, styles.more]}
            accessibilityRole="button"
            accessibilityLabel={t(language, "chat.sheet.moreEmoji")}
            onPress={() => {
              props.onClose();
              props.onMoreEmoji();
            }}
          >
            <Icon name="plus" size={18} color={theme.colors.textMuted} />
          </Pressable>
        </View>
      )}
      {props.actions
        .filter((a): a is Exclude<MessageAction, "react"> => a !== "react")
        .map((a) => {
          const row = ROW[a];
          const danger = a === "delete";
          return (
            <Pressable
              key={a}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
              accessibilityRole="button"
              onPress={() => {
                props.onClose();
                afterSheet(() => props.onAction(a));
              }}
            >
              <Icon
                name={row.icon}
                size={20}
                color={danger ? theme.colors.danger : theme.colors.textSecondary}
              />
              <Text style={[styles.label, danger && styles.danger]}>{t(language, row.key)}</Text>
            </Pressable>
          );
        })}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  preview: {
    borderRadius: 16,
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginBottom: 10,
    maxWidth: "86%",
  },
  previewMine: { alignSelf: "flex-end", backgroundColor: theme.colors.chatMine },
  previewTheirs: { alignSelf: "flex-start", backgroundColor: theme.colors.surfaceAlt },
  previewText: {
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 14,
    lineHeight: 20,
  },
  emojiRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingBottom: 10,
    marginBottom: 4,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  emoji: {
    width: 44,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  emojiOn: { backgroundColor: theme.colors.accentSoft },
  emojiText: { fontSize: 25 },
  more: { backgroundColor: theme.colors.surfaceAlt, width: 48, height: 48 },
  row: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    paddingHorizontal: 6,
    borderRadius: 10,
  },
  pressed: { backgroundColor: theme.colors.selected },
  label: { flex: 1, color: theme.colors.text, fontFamily: theme.font.body, fontSize: 15 },
  danger: { color: theme.colors.danger },
});
