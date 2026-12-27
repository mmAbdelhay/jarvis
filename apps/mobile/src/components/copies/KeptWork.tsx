// Unfinished changes this phone holds aside: its own, when the laptop's came, and what moved away.
import { useState } from "react";
import { Text, View } from "react-native";
import { readDone } from "@/lib/copy-replies";
import { dialogs } from "@/lib/dialog";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { readRestored } from "@/lib/move-replies";
import type { ProjectRow } from "@/lib/phone-projects";
import { TransferFailed, askCore } from "@/lib/transfer";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { Button, copyStyles as styles } from "./parts";

export function KeptWork(props: {
  transfers: AppTransfers;
  laptop: Laptop;
  row: ProjectRow;
  reload(): void;
}) {
  const { transfers, laptop, row, reload } = props;
  const language = useLanguage();
  const [said, setSaid] = useState<{ text: string; failed: boolean } | undefined>(undefined);
  if (row.kept.length === 0 && said === undefined) return null;

  async function act(channel: "move:restore" | "move:drop", id: string) {
    setSaid(undefined);
    try {
      const deps = transfers.deps(laptop.id);
      if (channel === "move:drop") {
        await askCore(deps, "phone", channel, [row.project, id], readDone);
      } else {
        const { branch } = await askCore(deps, "phone", channel, [row.project, id], readRestored);
        setSaid({ text: t(language, "move.putBackDone", { branch }), failed: false });
      }
      reload();
    } catch (error) {
      const text = error instanceof TransferFailed ? error.text : "";
      setSaid({ text: text || t(language, "copies.unreachable"), failed: true });
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.section}>{t(language, "move.kept")}</Text>
      {said !== undefined && (
        <Text style={said.failed ? styles.error : styles.line}>{said.text}</Text>
      )}
      {row.kept.map((entry) => (
        <View key={entry.id} style={styles.row}>
          <Text style={[styles.line, { flexBasis: "100%" }]}>
            {t(language, `move.kept.${entry.kind}`, { branch: entry.branch, count: entry.files })}
          </Text>
          <Button
            label={t(language, "move.putBack")}
            onPress={() => void act("move:restore", entry.id)}
          />
          <Button
            tone="danger"
            label={t(language, "move.delete")}
            onPress={() =>
              dialogs.confirm({
                title: t(language, "move.delete"),
                message: t(language, "move.deleteBody"),
                cancelText: t(language, "common.cancel"),
                confirmText: t(language, "common.ok"),
                destructive: true,
                onConfirm: () => void act("move:drop", entry.id),
              })
            }
          />
        </View>
      ))}
    </View>
  );
}
