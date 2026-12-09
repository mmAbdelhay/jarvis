// "In a call with Gaber on your laptop · Join here": one line above every screen while my laptop
// holds a live call (call-elsewhere.ts). It only navigates to the call screen, where "Join here"
// is a tap on a card; nothing joins from the banner itself. 48 dp target, read as one button.
import { useRouter } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, Text, TouchableOpacity } from "react-native";
import { createElsewhereStore, type ElsewhereBanner } from "@/lib/call-elsewhere";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";

/** The live "my other device holds a call" banner (also tells TopBanners whether one shows). */
export function useCallElsewhere(): ElsewhereBanner | undefined {
  const client = useRpcClient();
  const store = useMemo(() => createElsewhereStore({ client }), [client]);
  const [banner, setBanner] = useState<ElsewhereBanner | undefined>(store.get());

  useEffect(() => {
    const off = store.subscribe(setBanner);
    store.start();
    return () => {
      off();
      store.stop();
    };
  }, [store]);
  return banner;
}

export function CallElsewhereBanner({
  banner,
  topInset = 0,
}: {
  banner: ElsewhereBanner;
  /** The status-bar height, when this is the first banner under it. */
  topInset?: number;
}) {
  const language = useLanguage();
  const router = useRouter();
  const names = banner.members.map((m) => `@${m}`).join(", ");
  const text = t(language, "call.handoff.laptop", { names });
  const join = t(language, "call.handoff.join");
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`${text}. ${join}`}
      style={[styles.bar, { paddingTop: topInset }]}
      onPress={() => router.push("/call")}
    >
      <Text style={styles.text} numberOfLines={1}>
        {text}
      </Text>
      <Text style={styles.join}>{join}</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    paddingHorizontal: 16,
    backgroundColor: theme.colors.successSurface,
  },
  text: { flex: 1, color: theme.colors.successText, fontFamily: theme.font.bold },
  join: {
    color: theme.colors.successText,
    fontFamily: theme.font.extrabold,
    textDecorationLine: "underline",
  },
});
