// The full emoji picker as a bottom sheet: search, recents first, category tabs, a 7-column grid
// of 48dp cells. Bundled data (emoji-data.ts, the laptop's), so picking never touches a network.
import { useEffect, useMemo, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { chatLocal } from "@/lib/chat-local-file";
import type { ChatLocal } from "@/lib/chat-local";
import {
  DEFAULT_FREQUENT,
  EMOJI_CATEGORIES,
  EMOJIS,
  type EmojiCategory,
  searchEmoji,
} from "@/lib/emoji-data";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Sheet } from "../Sheet";

const COLS = 7;

export function EmojiSheet(props: {
  visible: boolean;
  language: Language;
  onPick(emoji: string): void;
  onClose(): void;
}) {
  const { language } = props;
  const [query, setQuery] = useState("");
  const [cat, setCat] = useState<EmojiCategory | "recent">("recent");
  const [local, setLocal] = useState<ChatLocal>(chatLocal.get());
  useEffect(() => {
    const off = chatLocal.subscribe(setLocal);
    void chatLocal.load();
    return off;
  }, []);
  useEffect(() => {
    if (props.visible) setQuery("");
  }, [props.visible]);

  const recents = useMemo(
    () => [...new Set([...local.recent, ...DEFAULT_FREQUENT])].slice(0, 28),
    [local.recent],
  );
  const q = query.trim();
  const data = useMemo(() => {
    if (q !== "") return searchEmoji(q).map((e) => e.e);
    if (cat === "recent") return recents;
    return EMOJIS.filter((e) => e.cat === cat).map((e) => e.e);
  }, [q, cat, recents]);

  const tabs: (EmojiCategory | "recent")[] = ["recent", ...EMOJI_CATEGORIES];
  const tabLabel = (c: EmojiCategory | "recent"): string =>
    c === "recent" ? t(language, "chat.emoji.recent") : t(language, `chat.emoji.cat.${c}`);

  return (
    <Sheet visible={props.visible} onClose={props.onClose} tall>
      <TextInput
        style={styles.search}
        value={query}
        onChangeText={setQuery}
        placeholder={t(language, "chat.emoji.search")}
        placeholderTextColor={theme.colors.textMuted}
        accessibilityLabel={t(language, "chat.emoji.search")}
        autoCorrect={false}
        returnKeyType="search"
      />
      {q === "" && (
        <View style={styles.tabs}>
          {tabs.map((c) => (
            <Pressable
              key={c}
              style={[styles.tab, cat === c && styles.tabOn]}
              accessibilityRole="tab"
              accessibilityState={{ selected: cat === c }}
              onPress={() => setCat(c)}
            >
              <Text style={[styles.tabText, cat === c && styles.tabTextOn]} numberOfLines={1}>
                {tabLabel(c)}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      {data.length === 0 ? (
        <Text style={styles.empty}>{t(language, "chat.emoji.none")}</Text>
      ) : (
        <FlatList
          data={data}
          numColumns={COLS}
          keyExtractor={(e) => e}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Pressable
              style={styles.cell}
              accessibilityRole="button"
              accessibilityLabel={t(language, "chat.emoji.pick", { emoji: item })}
              onPress={() => {
                chatLocal.noteRecent(item);
                props.onPick(item);
              }}
            >
              <Text style={styles.emoji}>{item}</Text>
            </Pressable>
          )}
        />
      )}
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: {
    minHeight: 48,
    borderRadius: 12,
    backgroundColor: theme.colors.surfaceAlt,
    borderWidth: 1,
    borderColor: theme.colors.border,
    color: theme.colors.text,
    fontFamily: theme.font.body,
    fontSize: 15,
    paddingHorizontal: 14,
    marginBottom: 8,
  },
  tabs: { flexDirection: "row", marginBottom: 6 },
  tab: {
    flex: 1,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderBottomWidth: 2,
    borderBottomColor: "transparent",
  },
  tabOn: { borderBottomColor: theme.colors.accent },
  tabText: { color: theme.colors.textMuted, fontFamily: theme.font.semibold, fontSize: 11 },
  tabTextOn: { color: theme.colors.accentText },
  cell: { flex: 1 / COLS, height: 48, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: 26 },
  empty: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    padding: 24,
    textAlign: "center",
  },
});
