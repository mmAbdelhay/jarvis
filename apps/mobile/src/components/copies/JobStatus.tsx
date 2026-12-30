// One transfer's progress, pause or end, under the thing it belongs to.
import { Text, View } from "react-native";
import { type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { formatSize } from "@/lib/copy-format";
import { type Outcome, type QueueState, type QueuedJob, jobKey } from "@/lib/transfer-queue";
import type { AppTransfers } from "@/lib/transfers-app";
import { Button, copyStyles as styles } from "./parts";

export const REASONS: Record<string, MessageKey> = {
  "sign-in": "copies.signInFirst",
  unpaired: "copies.unpaired",
};

export function failure(outcome: Extract<Outcome, { ok: false }>, fallback: string): string {
  return outcome.text === "" ? fallback : outcome.text;
}

export function JobStatus(props: { transfers: AppTransfers; state: QueueState; job: QueuedJob }) {
  const { transfers, state, job } = props;
  const language = useLanguage();
  const key = jobKey(job);
  const queued = state.queued.some((other) => jobKey(other) === key);
  const running =
    state.running !== undefined && jobKey(state.running.job) === key ? state.running : undefined;
  const outcome = state.outcomes[key];

  if (queued) {
    const label = state.paused
      ? t(language, "copies.paused")
      : running === undefined
        ? t(language, "copies.waiting")
        : running.total === 0
          ? t(language, "copies.preparing")
          : job.kind === "move" && running.done >= running.total
            ? t(language, "move.finishing")
            : t(language, "copies.copying", {
                done: formatSize(running.done),
                total: formatSize(running.total),
              });
    return (
      <View style={styles.row}>
        <Text style={[styles.meta, { flex: 1 }]} accessibilityLiveRegion="polite">
          {label}
        </Text>
        {state.paused && (
          <Button
            label={t(language, "copies.resume")}
            onPress={() => void transfers.queue.resume()}
          />
        )}
        <Button label={t(language, "copies.cancel")} onPress={() => transfers.queue.cancel(key)} />
      </View>
    );
  }
  if (outcome === undefined) return null;
  if (!outcome.ok) {
    const known = REASONS[outcome.reason];
    return (
      <Text style={styles.error} selectable>
        {known !== undefined ? t(language, known) : failure(outcome, t(language, "copies.failed"))}
      </Text>
    );
  }
  if (outcome.result.kind === "move") return null;
  if (outcome.result.kind === "session") {
    return outcome.result.keptBoth ? (
      <Text style={styles.meta}>{outcome.result.text || t(language, "copies.keptBoth")}</Text>
    ) : null;
  }
  return (
    <>
      <Text style={styles.line}>
        {t(language, job.from === "phone" ? "copies.sent" : "copies.copied")}
      </Text>
      {outcome.result.note !== undefined && <Text style={styles.meta}>{outcome.result.note}</Text>}
    </>
  );
}
