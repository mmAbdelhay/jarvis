// One move's progress and how it ended. When both sides changed, nothing has been touched yet and
// the choice is here.
import { useRouter } from "expo-router";
import { useState } from "react";
import { Text, View } from "react-native";
import { type MessageKey, t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineSessions } from "@/lib/machine-context";
import type { MoveResult } from "@/lib/move-work";
import { useMachineId } from "@/lib/rpc-context";
import { THIS_PHONE_ID, isThisPhone } from "@/lib/this-phone";
import { type QueueState, type QueuedMove, jobKey } from "@/lib/transfer-queue";
import type { AppTransfers } from "@/lib/transfers-app";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";
import { MoveArrow } from "@/components/MachineTag";
import { JobStatus, REASONS, failure } from "./JobStatus";
import { Button, copyStyles as styles } from "./parts";

const BOTH: Record<string, MessageKey> = {
  newer: "move.both.newer",
  "in-use": "move.both.in-use",
};

export function MoveStatus(props: { transfers: AppTransfers; state: QueueState; job: QueuedMove }) {
  const { transfers, state, job } = props;
  const language = useLanguage();
  const [hidden, setHidden] = useState<unknown>(undefined);
  const key = jobKey(job);
  if (state.queued.some((other) => jobKey(other) === key)) {
    const waits = state.waitingFor[key];
    return (
      <>
        <MoveArrow from={job.from} laptop={job.deviceName} />
        {waits !== undefined && (
          <Text style={styles.line}>{t(language, `move.waits.${waits}`)}</Text>
        )}
        <JobStatus transfers={transfers} state={state} job={job} />
      </>
    );
  }
  const outcome = state.outcomes[key];
  if (outcome === undefined || outcome === hidden) return null;
  if (outcome.ok) {
    return outcome.result.kind === "move" ? (
      <Done transfers={transfers} job={job} result={outcome.result} />
    ) : null;
  }
  const to = job.from === "laptop" ? "phone" : "laptop";
  const both =
    outcome.reason === "both"
      ? (BOTH[outcome.text] ?? (`move.both.dirty.${to}` as const))
      : undefined;
  if (both === undefined) {
    const known = REASONS[outcome.reason];
    return (
      <Text style={styles.error} selectable>
        {known === undefined ? failure(outcome, t(language, "copies.failed")) : t(language, known)}
      </Text>
    );
  }
  const again = state.moves[key];
  return (
    <View style={styles.card}>
      <Text style={styles.line}>{t(language, both)}</Text>
      <Button
        tone="primary"
        label={t(
          language,
          BOTH[outcome.text] === undefined ? `move.keepBoth.dirty.${to}` : "move.keepBoth",
        )}
        onPress={() => void transfers.queue.add([{ ...(again ?? job), beside: true }])}
      />
      <Button label={t(language, "move.notNow")} onPress={() => setHidden(outcome)} />
    </View>
  );
}

function Done(props: { transfers: AppTransfers; job: QueuedMove; result: MoveResult }) {
  const { transfers, job, result } = props;
  const language = useLanguage();
  const router = useRouter();
  const machines = useMachineSessions();
  const machineId = useMachineId();
  const to = job.from === "laptop" ? "phone" : "laptop";
  const { tabId } = result;

  async function open(tab: string) {
    const target = to === "phone" ? THIS_PHONE_ID : (job.laptopId as typeof THIS_PHONE_ID);
    const here =
      machineId !== null && (to === "phone" ? isThisPhone(machineId) : machineId === target);
    if (here) {
      openWorkspaceTab(router, terminalTargetFromElsewhere(tab));
      return;
    }
    transfers.pendingTerminal = { machineId: target, tabId: tab };
    await machines.switchTo(target);
  }

  const notes: string[] = [];
  if (result.saved) notes.push(t(language, "move.saved"));
  if (result.review.length > 0) {
    notes.push(t(language, "move.review", { branches: result.review.join(", ") }));
  }
  if (result.why === "changed" || result.why === "read-only") {
    notes.push(t(language, `move.why.${result.why}`));
  }
  if (result.chatsLeft.length > 0) {
    notes.push(t(language, "move.chatsLeft", { count: result.chatsLeft.length }));
    notes.push(...new Set(result.chatsLeft));
  }
  if (result.open.length > 0) notes.push(t(language, "move.stillOpen"));
  if (result.note !== undefined) notes.push(result.note);
  return (
    <>
      <Text style={styles.line} accessibilityLiveRegion="polite">
        {t(language, `move.done.${to}`, { branch: result.branch })}
      </Text>
      {notes.map((note) => (
        <Text key={note} style={styles.meta}>
          {note}
        </Text>
      ))}
      {tabId !== undefined && (
        <Button
          label={t(language, to === "phone" ? "move.open" : "move.openLaptop")}
          onPress={() => void open(tabId)}
        />
      )}
    </>
  );
}
