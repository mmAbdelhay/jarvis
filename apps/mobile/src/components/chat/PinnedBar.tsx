// The pinned-messages bar under the header (only when something is pinned) and the list it opens.
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { oneLine } from "@/lib/chat-model";
import type { ChatMessage } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Icon } from "../Icon";
import { Sheet } from "./Sheet";

export function PinnedBar(props: {
  language: Language;
  pinned: readonly ChatMessage[];
  onOpen(): void;
}) {
  const last = props.pinned[props.pinned.length - 1];
  if (last === undefined) return null;
  return (
    <Pressable
      style={styles.bar}
      accessibilityRole="button"
      accessibilityLabel={`${t(props.language, "chat.pinned.bar", { count: String(props.pinned.length) })}. ${oneLine(last.text, 60)}`}
      onPress={props.onOpen}
    >
      <Icon name="pin" size={15} color={theme.colors.warning} />
      <Text style={styles.count}>
        {t(props.language, "chat.pinned.bar", { count: String(props.pinned.length) })}
      </Text>
      <Text style={styles.snippet} numberOfLines={1}>
        {oneLine(last.text, 80)}
      </Text>
    </Pressable>
  );
}

export function PinnedSheet(props: {
  visible: boolean;
  language: Language;
  pinned: readonly ChatMessage[];
  onJump(id: string): void;
  onClose(): void;
}) {
  const { language } = props;
  return (
    <Sheet visible={props.visible} onClose={props.onClose} tall>
      <Text style={styles.title} accessibilityRole="header">
        {t(language, "chat.pinned.title")}
      </Text>
      {props.pinned.length === 0 ? (
        <Text style={styles.empty}>{t(language, "chat.pinned.empty")}</Text>
      ) : (
        <ScrollView>
          {[...props.pinned].reverse().map((m) => (
            <Pressable
              key={m.id}
              style={styles.item}
              accessibilityRole="button"
              accessibilityLabel={`${t(language, "chat.pinned.jump")}: ${oneLine(m.text, 60)}`}
              onPress={() => {
                props.onClose();
                props.onJump(m.id);
              }}
            >
              <View style={styles.itemHead}>
                <Text style={styles.from}>@{m.from}</Text>
                <Text style={styles.time}>{hhmm(m.at)}</Text>
              </View>
              <Text style={styles.itemText} numberOfLines={3}>
                {oneLine(m.text, 240)}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    backgroundColor: theme.colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  count: { color: theme.colors.warning, fontFamily: theme.font.bold, fontSize: 12 },
  snippet: {
    flex: 1,
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 12.5,
  },
  title: {
    color: theme.colors.text,
    fontFamily: theme.font.extrabold,
    fontSize: 17,
    paddingBottom: 8,
  },
  empty: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    padding: 24,
    textAlign: "center",
  },
  item: {
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairline,
    gap: 3,
  },
  itemHead: { flexDirection: "row", justifyContent: "space-between" },
  from: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  itemText: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 14, lineHeight: 20 },
});
