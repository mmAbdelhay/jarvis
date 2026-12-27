// The two buttons of a pull request with failing checks: hand them to Claude,
// or run them again on GitHub as the repository's account.
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { Button, trackerStyles as styles } from "@/components/tracker/parts";
import { askClaude, type CheckInfo, fixMessage } from "@/lib/ask-claude";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { actTracker, failureText } from "@/lib/tracker-client";

export function FailingChecks(props: {
  repositoryId: string;
  /** owner/name */
  repository: string;
  number: number;
  branch: string;
  onRerun(): void;
}) {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | undefined>(undefined);

  const fix = async () => {
    setBusy(true);
    setNote(undefined);
    const checks = await actTracker<CheckInfo[]>(client, "failingChecks", [
      props.repositoryId,
      props.number,
    ]);
    if (!checks.ok) {
      setBusy(false);
      setNote(failureText(language, checks));
      return;
    }
    const asked = await askClaude(
      client,
      props.repository,
      fixMessage(t(language, "claude.fixIntro"), props, checks.value),
    );
    setBusy(false);
    if (asked.ok) {
      router.push({
        pathname: "/terminal/[paneKey]",
        params: { paneKey: asked.paneKey, tabId: asked.tabId },
      });
    } else {
      setNote(t(language, `claude.no.${asked.reason}`));
    }
  };

  const rerun = async () => {
    setBusy(true);
    setNote(undefined);
    const done = await actTracker<number>(client, "rerunFailedChecks", [
      props.repositoryId,
      props.number,
    ]);
    setBusy(false);
    if (!done.ok) {
      setNote(failureText(language, done));
      return;
    }
    setNote(t(language, "tracker.rerunStarted"));
    props.onRerun();
  };

  return (
    <View style={{ gap: 8 }}>
      <View style={styles.row}>
        <Button
          grow
          tone="primary"
          label={t(language, "tracker.fixWithClaude")}
          accessibilityLabel={`${t(language, "tracker.fixWithClaude")} ${ltr(`#${props.number}`)}`}
          disabled={busy}
          onPress={() => void fix()}
        />
        <Button
          grow
          label={t(language, "tracker.rerun")}
          accessibilityLabel={`${t(language, "tracker.rerun")} ${ltr(`#${props.number}`)}`}
          disabled={busy}
          onPress={() => void rerun()}
        />
      </View>
      {note !== undefined && <Text style={styles.meta}>{note}</Text>}
    </View>
  );
}
