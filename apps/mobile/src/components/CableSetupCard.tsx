// Setting this phone up from the laptop, over the USB cable: the question, how far it is, and what
// to do when the cable comes out. The decisions are in src/lib/cable-setup.ts.
import { useRouter } from "expo-router";
import { StyleSheet, Text, View } from "react-native";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import type { CableSetup, CableSetupState } from "@/lib/cable-setup";
import { type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { theme } from "@/lib/theme";
import { gigabytes } from "@/lib/this-phone-view";

export function CableSetupCard({
  setup,
  state,
  fresh,
}: {
  setup: CableSetup;
  state: CableSetupState;
  /** Nothing is installed yet: says how to begin. */
  fresh: boolean;
}) {
  const language = useLanguage();
  const router = useRouter();
  const nameOf = (part: string) =>
    t(language, part === "base" ? "cable.base" : (`thisPhone.pack.${part}` as MessageKey));

  if (state.step === "none") {
    return fresh ? (
      <Card title={t(language, "cable.title")} note={t(language, "cable.hint")} />
    ) : null;
  }
  const { laptop } = state;
  switch (state.step) {
    case "connected":
      return (
        <Card
          title={t(language, "cable.connected", { laptop })}
          note={t(language, "cable.connectedNote")}
        />
      );
    case "asking":
      return (
        <Card
          title={t(language, "cable.ask")}
          note={t(language, "cable.askNote", { laptop, size: gigabytes(state.bytes / 1024) })}
        >
          {state.parts.map((part) => (
            <Text key={part.name} style={styles.line}>
              {nameOf(part.name)}
            </Text>
          ))}
          {state.removes.length > 0 && (
            <Text style={styles.error}>
              {t(language, "cable.removes", { parts: state.removes.map(nameOf).join(", ") })}
            </Text>
          )}
          <Button
            tone="primary"
            label={t(language, "cable.install")}
            onPress={() => setup.accept()}
          />
          <Button label={t(language, "cable.notNow")} onPress={() => setup.refuse()} />
        </Card>
      );
    case "copying": {
      const part = state.total === 0 ? 0 : Math.min(1, state.done / state.total);
      const now = Math.round(part * 100);
      return (
        <Card
          title={`${t(language, "cable.copying")} · ${now}%`}
          note={t(language, "cable.leaveIn")}
        >
          <View
            style={bar.track}
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now }}
          >
            <View style={[bar.fill, { flex: part }]} />
            <View style={{ flex: 1 - part }} />
          </View>
        </Card>
      );
    }
    case "installing":
      return (
        <Card
          title={t(language, "cable.installing", { part: nameOf(state.part) })}
          note={t(language, "cable.leaveIn")}
        />
      );
    case "waiting":
      return <Card title={t(language, "cable.waiting")} note={t(language, "cable.waitingNote")} />;
    case "done":
      return (
        <Card title={t(language, "cable.done")} note={t(language, "cable.doneNote")}>
          <Button
            tone="primary"
            label={t(language, "accounts.title")}
            onPress={() => {
              setup.dismiss();
              router.push("/accounts");
            }}
          />
        </Card>
      );
    case "failed":
      return (
        <Card title={t(language, "cable.failed")} note={t(language, "cable.failedNote")}>
          {state.reason !== "" && <Text style={styles.error}>{state.reason}</Text>}
          <Button label={t(language, "common.ok")} onPress={() => setup.dismiss()} />
        </Card>
      );
  }
}

function Card(props: { title: string; note: string; children?: React.ReactNode }) {
  return (
    <View style={styles.card} accessibilityLiveRegion="polite">
      <Text style={bar.title}>{props.title}</Text>
      <Text style={styles.meta}>{props.note}</Text>
      {props.children}
    </View>
  );
}

const bar = StyleSheet.create({
  title: { color: theme.colors.text, ...theme.type.rowTitle },
  track: {
    flexDirection: "row",
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
    backgroundColor: theme.colors.hairline,
  },
  fill: { backgroundColor: theme.colors.primary },
});
