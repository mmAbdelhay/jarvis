// The GIF picker: searches GIPHY through the paired laptop (it holds the key; the phone never
// does) and sends the chosen GIF as a message. Without a key it says where to add one.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  Image,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import type { ChatStore, GifPick } from "@/lib/chat-store";
import { type Language, t } from "@/lib/i18n";
import { theme } from "@/lib/theme";
import { Sheet } from "../Sheet";

type Phase =
  | { kind: "loading" }
  | { kind: "ready"; results: GifPick[] }
  | { kind: "no-key" | "invalid-key" | "failed" };

export function GifSheet(props: {
  visible: boolean;
  language: Language;
  store: Pick<ChatStore, "gifStatus" | "gifSearch">;
  onPick(g: GifPick): void;
  onClose(): void;
}) {
  const { language, store } = props;
  const [query, setQuery] = useState("");
  const [phase, setPhase] = useState<Phase>({ kind: "loading" });
  const seq = useRef(0);

  const run = useCallback(
    async (q: string) => {
      const mine = ++seq.current;
      setPhase({ kind: "loading" });
      if (!(await store.gifStatus())) {
        if (mine === seq.current) setPhase({ kind: "no-key" });
        return;
      }
      const r = await store.gifSearch(q.trim());
      if (mine !== seq.current) return;
      setPhase(r.ok ? { kind: "ready", results: r.results } : { kind: r.reason });
    },
    [store],
  );

  useEffect(() => {
    if (!props.visible) return;
    const timer = setTimeout(() => void run(query), query === "" ? 0 : 350);
    return () => clearTimeout(timer);
  }, [props.visible, query, run]);

  return (
    <Sheet visible={props.visible} onClose={props.onClose} tall>
      <TextInput
        style={styles.search}
        value={query}
        onChangeText={setQuery}
        placeholder={t(language, "chat.gif.search")}
        placeholderTextColor={theme.colors.textMuted}
        accessibilityLabel={t(language, "chat.gif.search")}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
      />
      {phase.kind === "loading" && (
        <ActivityIndicator style={styles.pad} color={theme.colors.primary} />
      )}
      {(phase.kind === "no-key" || phase.kind === "invalid-key" || phase.kind === "failed") && (
        <View style={styles.pad}>
          <Text style={styles.msg} accessibilityLiveRegion="polite">
            {t(
              language,
              phase.kind === "no-key"
                ? "chat.gif.noKey"
                : phase.kind === "invalid-key"
                  ? "chat.gif.invalidKey"
                  : "chat.gif.failed",
            )}
          </Text>
          {phase.kind === "failed" && (
            <Pressable
              style={styles.retry}
              accessibilityRole="button"
              onPress={() => void run(query)}
            >
              <Text style={styles.retryText}>{t(language, "chat.retry")}</Text>
            </Pressable>
          )}
        </View>
      )}
      {phase.kind === "ready" &&
        (phase.results.length === 0 ? (
          <Text style={[styles.msg, styles.pad]}>{t(language, "chat.gif.empty")}</Text>
        ) : (
          <FlatList
            data={phase.results}
            numColumns={2}
            keyExtractor={(g) => g.id}
            columnWrapperStyle={styles.cols}
            keyboardShouldPersistTaps="handled"
            ListFooterComponent={
              <Text style={styles.credit}>{t(language, "chat.gif.credit")}</Text>
            }
            renderItem={({ item }) => (
              <Pressable
                style={styles.cell}
                accessibilityRole="button"
                accessibilityLabel={t(language, "chat.gif.send", { title: item.title })}
                onPress={() => props.onPick(item)}
              >
                <Image
                  source={{ uri: item.preview }}
                  style={[styles.gif, { aspectRatio: item.width / item.height }]}
                  resizeMode="cover"
                />
              </Pressable>
            )}
          />
        ))}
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
  pad: { padding: 24, alignItems: "center", gap: 12 },
  msg: {
    color: theme.colors.textSecondary,
    fontFamily: theme.font.body,
    fontSize: 14,
    lineHeight: 21,
    textAlign: "center",
  },
  retry: {
    minHeight: 48,
    paddingHorizontal: 18,
    borderRadius: 12,
    justifyContent: "center",
    backgroundColor: theme.colors.surfaceAlt,
  },
  retryText: { color: theme.colors.text, fontFamily: theme.font.bold },
  cols: { gap: 6 },
  cell: { flex: 1, marginBottom: 6 },
  gif: { width: "100%", borderRadius: 10, backgroundColor: theme.colors.surface },
  credit: {
    color: theme.colors.textMuted,
    fontFamily: theme.font.body,
    fontSize: 11,
    textAlign: "center",
    padding: 8,
  },
});
