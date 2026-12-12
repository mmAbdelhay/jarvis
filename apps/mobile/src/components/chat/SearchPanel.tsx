// Search in this chat: a field under the header and the matches (newest first); tapping one
// jumps to the message in the feed and highlights it.
import { useTimeFormat } from "@/lib/use-time-format";
import { useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { oneLine, searchMessages } from "@/lib/chat-model";
import type { ChatMessage } from "@/lib/chat-store";
import { hhmm } from "@/lib/collab-ui";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Icon } from "../Icon";

export function SearchPanel(props: {
  language: Language;
  messages: readonly ChatMessage[];
  onJump(id: string): void;
  onClose(): void;
}) {
  const { language } = props;
  useTimeFormat();
  const [query, setQuery] = useState("");
  const results = useMemo(() => searchMessages(props.messages, query), [props.messages, query]);
  const q = query.trim();
  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <Icon name="search" size={18} color={theme.colors.textMuted} />
        <TextInput
          style={styles.input}
          value={query}
          onChangeText={setQuery}
          autoFocus
          placeholder={t(language, "chat.search.placeholder")}
          placeholderTextColor={theme.colors.textMuted}
          accessibilityLabel={t(language, "chat.search.placeholder")}
          returnKeyType="search"
          autoCorrect={false}
        />
        <Pressable
          style={styles.close}
          accessibilityRole="button"
          accessibilityLabel={t(language, "chat.search.close")}
          onPress={props.onClose}
        >
          <Icon name="close" size={18} color={theme.colors.text} />
        </Pressable>
      </View>
      <Text style={styles.count} accessibilityLiveRegion="polite">
        {q === ""
          ? t(language, "chat.search.hint")
          : results.length === 0
            ? t(language, "chat.search.empty")
            : results.length === 1
              ? t(language, "chat.search.one")
              : t(language, "chat.search.count", { count: String(results.length) })}
      </Text>
      <FlatList
        data={results}
        keyExtractor={(m) => m.id}
        keyboardShouldPersistTaps="handled"
        renderItem={({ item }) => (
          <Pressable
            style={styles.item}
            accessibilityRole="button"
            onPress={() => props.onJump(item.id)}
          >
            <View style={styles.itemHead}>
              <Text style={styles.from}>@{item.from}</Text>
              <Text style={styles.time}>{hhmm(item.at)}</Text>
            </View>
            <Text style={styles.text} numberOfLines={2}>
              {oneLine(item.text, 160)}
            </Text>
          </Pressable>
        )}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.ground },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingStart: 14,
    paddingEnd: 2,
    minHeight: 52,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
  },
  input: {
    flex: 1,
    minHeight: 48,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
  },
  close: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  count: { color: theme.colors.textMuted, fontFamily: theme.font.body, fontSize: 12, padding: 12 },
  item: {
    minHeight: 56,
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.hairline,
    gap: 3,
  },
  itemHead: { flexDirection: "row", justifyContent: "space-between" },
  from: { color: theme.colors.accentText, fontFamily: theme.font.bold, fontSize: 12 },
  time: { color: theme.colors.textDim, fontFamily: theme.font.mono, fontSize: 11 },
  text: { color: theme.colors.text, fontFamily: theme.font.body, fontSize: 14, lineHeight: 20 },
});
