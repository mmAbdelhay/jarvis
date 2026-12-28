// The small line at the top of People: which device People runs on now, what is waiting to be
// sent, "Use on this phone", and the way back to the laptop (people-sync.ts).
import { useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineSessions } from "@/lib/machine-context";
import type { PeopleController } from "@/lib/people-sync";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { useTransfers } from "@/lib/transfers-context";

export function PeopleDevice() {
  const transfers = useTransfers();
  return transfers === undefined ? null : <Line people={transfers.people} />;
}

function Line({ people }: { people: PeopleController }) {
  const language = useLanguage();
  const sessions = useMachineSessions();
  const [view, setView] = useState(people.get());

  useEffect(() => {
    setView(people.get());
    const unsubscribe = people.subscribe(setView);
    void people.glance();
    return unsubscribe;
  }, [people]);

  const { state, refused } = view;
  const why =
    refused === "other-phone"
      ? "peoplePhone.otherPhone"
      : refused === "own-identity"
        ? "peoplePhone.ownIdentity"
        : refused === "handback"
          ? "peoplePhone.handback"
          : refused === "handback-version"
            ? "peoplePhone.handbackVersion"
            : undefined;
  if (!state?.held) {
    return why === undefined ? null : (
      <View style={styles.box}>
        <Text style={styles.warn}>{t(language, why)}</Text>
      </View>
    );
  }
  const where = state.handedBack
    ? "peoplePhone.handedBack"
    : state.active
      ? "peoplePhone.onPhone"
      : state.laptop === "offline"
        ? "peoplePhone.nowhere"
        : "peoplePhone.onLaptop";
  const source = state.source;
  const onThisPhone = isThisPhone(sessions.current().id);
  const offerLaptop =
    onThisPhone && !state.active && state.laptop === "online" && source !== undefined;

  return (
    <View style={styles.box}>
      <View style={styles.row}>
        <Text style={styles.text}>{t(language, where)}</Text>
        {state.waiting > 0 && (
          <Text style={styles.meta}>
            {t(language, "peoplePhone.waiting", { n: state.waiting })}
          </Text>
        )}
        {!state.active && !state.handedBack && (
          <Pressable
            accessibilityRole="button"
            disabled={view.busy}
            onPress={() => void people.take()}
            style={styles.button}
          >
            <Text style={styles.link}>{t(language, "peoplePhone.take")}</Text>
          </Pressable>
        )}
        {offerLaptop && (
          <Pressable
            accessibilityRole="button"
            onPress={() => void sessions.switchTo(source as never)}
            style={styles.button}
          >
            <Text style={styles.link}>{t(language, "peoplePhone.switch")}</Text>
          </Pressable>
        )}
      </View>
      {view.behind === true &&
        !state.active &&
        state.laptop === "online" &&
        source !== undefined && (
          <View style={styles.row}>
            <Text style={styles.warn}>{t(language, "peoplePhone.behind")}</Text>
            <Pressable
              accessibilityRole="button"
              disabled={view.busy}
              onPress={() => void people.sync(source, "asking")}
              style={styles.button}
            >
              <Text style={styles.link}>{t(language, "peoplePhone.syncNow")}</Text>
            </Pressable>
          </View>
        )}
      {state.relayLocal && <Text style={styles.warn}>{t(language, "peoplePhone.local")}</Text>}
      {state.active && <Text style={styles.meta}>{t(language, "peoplePhone.background")}</Text>}
      {why !== undefined && <Text style={styles.warn}>{t(language, why)}</Text>}
      {view.failed && <Text style={styles.warn}>{t(language, "peoplePhone.failed")}</Text>}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
    gap: 4,
  },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 10 },
  text: { color: theme.colors.textSecondary, fontSize: 13, fontWeight: "600" },
  meta: { color: theme.colors.textMuted, fontSize: 12 },
  warn: { color: theme.colors.warning, fontSize: 12 },
  button: { minHeight: 32, justifyContent: "center" },
  link: { color: theme.colors.accentText, fontSize: 13, fontWeight: "600" },
});
