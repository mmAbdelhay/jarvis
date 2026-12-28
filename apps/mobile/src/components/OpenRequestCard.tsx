// The card for what a program on This phone asked: open a page in the phone's browser, or copy a
// text. Nothing happens without a tap.
import * as Clipboard from "expo-clipboard";
import { useEffect, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/copies/parts";
import { IconButton } from "@/components/IconButton";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { type OpenRequest, readOpenRequest } from "@/lib/open-request";
import type { RpcClient } from "@/lib/rpc-client";
import { theme } from "@/lib/theme";

const CHANNEL = "phone:openRequest";

export function OpenRequestCard({ client }: { client: RpcClient }) {
  const language = useLanguage();
  const insets = useSafeAreaInsets();
  // One of each: a sign-in gives a code and then a page.
  const [link, setLink] = useState<Extract<OpenRequest, { kind: "link" }>>();
  const [text, setText] = useState<string>();

  useEffect(() => {
    const off = client.onPush(CHANNEL, (payload) => {
      const asked = readOpenRequest(payload);
      if (asked?.kind === "link") setLink(asked);
      else if (asked?.kind === "text") setText(asked.text);
    });
    client.subscribe(CHANNEL);
    return () => {
      client.unsubscribe(CHANNEL);
      off();
    };
  }, [client]);

  if (link === undefined && text === undefined) return null;
  const close = () => {
    setLink(undefined);
    setText(undefined);
  };
  return (
    <View style={[styles.card, { top: insets.top + 8 }]} accessibilityLiveRegion="polite">
      <View style={styles.row}>
        <Text style={styles.title} numberOfLines={2}>
          {link === undefined
            ? t(language, "openRequest.copyTitle")
            : t(language, "openRequest.openTitle", { host: link.host })}
        </Text>
        <IconButton
          icon="close"
          size={40}
          label={t(language, "openRequest.close")}
          onPress={close}
        />
      </View>
      {text !== undefined && (
        <>
          <Text style={styles.code} selectable numberOfLines={4}>
            {text}
          </Text>
          <Button
            label={t(language, "openRequest.copyText")}
            onPress={() => void Clipboard.setStringAsync(text)}
          />
        </>
      )}
      {link !== undefined && (
        <>
          <Button
            tone="primary"
            label={t(language, "openRequest.open")}
            onPress={() => void Linking.openURL(link.url).catch(() => {})}
          />
          <Button
            label={t(language, "openRequest.copyLink")}
            onPress={() => void Clipboard.setStringAsync(link.url)}
          />
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    position: "absolute",
    start: 12,
    end: 12,
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.accentBorder,
    backgroundColor: theme.colors.surface,
    elevation: 8,
  },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  title: { flex: 1, color: theme.colors.text, ...theme.type.rowTitle },
  code: { color: theme.colors.text, ...theme.type.mono, fontSize: 18, textAlign: "center" },
});
