// What the laptop's "Build your phone" chose: the whole list, one yes, and how far it is. Nothing
// is drawn when nothing was chosen.
import { useFocusEffect } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import { ltr } from "@/lib/bidi";
import { type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import {
  type PhoneParts,
  ownBusy,
  partRows,
  partsStep,
  readAccepted,
  readPhoneParts,
} from "@/lib/phone-parts";
import { theme } from "@/lib/theme";
import { THIS_PHONE_ID } from "@/lib/this-phone";
import { findPack } from "@/lib/this-phone-app";
import type { NamedPack, ThisPhoneController, ThisPhoneState } from "@/lib/this-phone-controller";
import { askCore } from "@/lib/transfer";
import { useTransfers } from "@/lib/transfers-context";

const EVERY_MS = 4_000;

export function ThisPhoneParts({
  controller,
  state,
  progress,
}: {
  controller: ThisPhoneController;
  state: ThisPhoneState;
  progress?: React.ReactNode;
}) {
  const language = useLanguage();
  const transfers = useTransfers();
  const [parts, setParts] = useState<PhoneParts | undefined>(undefined);
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const [pressed, setPressed] = useState(false);

  const reading = useRef(false);
  const read = useCallback(async () => {
    if (transfers === undefined || reading.current) return;
    reading.current = true;
    try {
      const deps = transfers.deps(THIS_PHONE_ID);
      setParts((await askCore(deps, "phone", "parts:state", [], readPhoneParts)).parts);
    } catch {
      // Linux is restarting, or is older than this list: asked again.
    } finally {
      reading.current = false;
    }
  }, [transfers]);

  useFocusEffect(
    useCallback(() => {
      void read();
    }, [read]),
  );

  const { linux } = state;
  const adding = linux.status === "installing" ? (linux.pack ?? undefined) : undefined;
  const rows =
    parts === undefined ? [] : partRows(parts, { installed: state.packs.installed, adding });
  const step = parts === undefined ? "none" : partsStep(parts, rows);
  const busy = parts !== undefined && ownBusy(parts);

  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void read(), EVERY_MS);
    return () => clearInterval(timer);
  }, [busy, read]);

  async function install(shown: PhoneParts) {
    if (transfers === undefined || !("version" in linux) || linux.version === null) return;
    setPressed(true);
    setProblem(undefined);
    try {
      const { version } = linux;
      const missing = shown.packs.filter((name) => !state.packs.installed.includes(name));
      const found = await Promise.all(
        missing.map(async (name) => ({ name, pack: await findPack(state.image, name, version) })),
      );
      const ready = found.filter((entry): entry is NamedPack => entry.pack !== undefined);
      // The packs first: they stop Linux, which would cut the phone's own installs short.
      if (ready.length > 0 && !(await controller.addPacks(ready))) return;
      const answer = await askCore(
        transfers.deps(THIS_PHONE_ID),
        "phone",
        "parts:accept",
        [shown.key],
        readAccepted,
      );
      if (!answer.accepted) setProblem("parts.changed");
      else if (ready.length < missing.length) setProblem("parts.byHand");
    } catch {
      setProblem("secrets.failed");
    } finally {
      setPressed(false);
      void read();
    }
  }

  if (parts === undefined || step === "none") return null;
  return (
    <View style={styles.card}>
      <Text style={styles.section}>{t(language, "parts.title")}</Text>
      {step !== "failed" && (
        <Text style={styles.line} accessibilityLiveRegion="polite">
          {t(language, step === "working" ? "parts.working" : (`parts.${step}` as const), {
            done: rows.filter((row) => row.state === "installed").length,
            all: rows.length,
          })}
        </Text>
      )}
      {rows.map((row) => (
        <View key={row.id} style={local.row}>
          <Text style={[styles.line, local.name]}>
            {row.pack === undefined
              ? ltr(row.name as string)
              : t(language, `thisPhone.pack.${row.pack}`)}
          </Text>
          <Text style={row.state === "failed" ? styles.error : styles.tag}>
            {t(language, `parts.${row.state}`)}
          </Text>
        </View>
      ))}
      {progress}
      {(step === "ask" || step === "packs" || step === "failed") && (
        <Button
          tone="primary"
          label={t(
            language,
            step === "ask" ? "parts.install" : step === "packs" ? "thisPhone.add" : "parts.again",
          )}
          disabled={pressed || state.busy !== undefined}
          onPress={() => void install(parts)}
        />
      )}
      {problem !== undefined && <Text style={styles.error}>{t(language, problem)}</Text>}
    </View>
  );
}

const local = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm },
  name: { flex: 1 },
});
