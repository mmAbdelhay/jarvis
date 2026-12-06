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

export function CallElsewhereBanner() {
  const language = useLanguage();
  const router = useRouter();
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

  if (banner === undefined) return null;
  const names = banner.members.map((m) => `@${m}`).join(", ");
  const text = t(language, "call.handoff.laptop", { names });
  const join = t(language, "call.handoff.join");
  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityLabel={`${text}. ${join}`}
      style={styles.bar}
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
  text: { flex: 1, color: theme.colors.successText, fontWeight: "700" },
  join: { color: theme.colors.successText, fontWeight: "800", textDecorationLine: "underline" },
});
