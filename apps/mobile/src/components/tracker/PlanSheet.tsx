// Send to an environment: the core makes a plan, the plan is shown, and nothing
// runs until it is confirmed. Confirm is the only way on; the core refuses an
// expired or refused plan and holds anything that needs an approval.
import type { Action, ActionPlan, Repository } from "@jarvis/core/tracker";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Text, View } from "react-native";
import { Sheet } from "@/components/Sheet";
import { Button, Card, Tag, trackerStyles as styles } from "@/components/tracker/parts";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { actTracker, type Answer, askTracker, failureText } from "@/lib/tracker-client";
import { stateKey, stillRunning } from "@/lib/tracker-view";

/** The plan's steps, who they run as, and what stands against them. */
export function PlanDetails(props: { plan: ActionPlan; repositories: readonly Repository[] }) {
  const language = useLanguage();
  const { plan } = props;
  const label = (id: string | undefined): string =>
    ltr(props.repositories.find((one) => one.id === id)?.label ?? "");
  const teammate = plan.needsGuardOverride;
  return (
    <View style={{ gap: theme.spacing.sm }}>
      {plan.steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list from the core, never reordered.
        <View key={`${step.kind}-${index}`} style={styles.row}>
          <Text style={styles.meta}>{index + 1}.</Text>
          <View style={styles.fill}>
            {step.repositoryId !== undefined && (
              <Text style={styles.meta}>{label(step.repositoryId)}</Text>
            )}
            <Text style={step.note === "warning" ? styles.warning : styles.body}>
              {step.detail}
            </Text>
          </View>
        </View>
      ))}
      {[...new Set(plan.accounts.map((account) => account.githubLogin))].map((login) => (
        <Text key={login} style={styles.meta}>
          {t(language, "tracker.runsAs", { login: ltr(login) })}
        </Text>
      ))}
      {plan.expectedConflicts.length > 0 && (
        <Card warn>
          <Text style={styles.title}>{t(language, "tracker.conflictsExpected")}</Text>
          {plan.expectedConflicts.map((conflict, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list from the core, never reordered.
            <Text key={index} style={styles.warning}>
              {conflict.detail}
            </Text>
          ))}
        </Card>
      )}
      {plan.refused && <Text style={styles.error}>{t(language, "tracker.refused")}</Text>}
      {teammate && !plan.refused && (
        <Text style={styles.warning}>{t(language, "tracker.teammate")}</Text>
      )}
    </View>
  );
}

/** What became of a confirmed or approved action, with a way out of a conflict. */
export function ActionResult(props: { action: Action; onAbort(): void; busy: boolean }) {
  const language = useLanguage();
  const { action } = props;
  return (
    <View style={{ gap: theme.spacing.sm }} accessibilityLiveRegion="polite">
      <Tag
        label={t(language, stateKey(action.state))}
        tone={action.state === "succeeded" ? "good" : action.state === "failed" ? "bad" : "info"}
      />
      {action.outcome !== null && <Text style={styles.body}>{action.outcome.summary}</Text>}
      {action.outcome?.details.map((line, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list from the core, never reordered.
        <Text key={index} style={styles.meta}>
          {line}
        </Text>
      ))}
      {action.error !== null && <Text style={styles.error}>{action.error}</Text>}
      {action.state === "conflict" && (
        <>
          <Text style={styles.warning}>{t(language, "tracker.resolveOnLaptop")}</Text>
          <Button
            label={t(language, "tracker.abort")}
            tone="danger"
            disabled={props.busy}
            onPress={props.onAbort}
          />
        </>
      )}
    </View>
  );
}

export function PlanSheet(props: {
  featureId: string;
  /** The environment to send to; undefined closes the sheet. */
  environment: string | undefined;
  /** Shown over the plan: what the core allows but the user should know. */
  warning?: string | undefined;
  repositories: readonly Repository[];
  onClose(): void;
}) {
  const language = useLanguage();
  const client = useRpcClient();
  const [plan, setPlan] = useState<ActionPlan | undefined>(undefined);
  const [action, setAction] = useState<Action | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  // Every answer for a sheet that was closed or re-opened is dropped.
  const opening = useRef(0);
  const { environment, featureId } = props;

  const failed = useCallback(
    (answer: Extract<Answer<unknown>, { ok: false }>) => setError(failureText(language, answer)),
    [language],
  );

  useEffect(() => {
    opening.current += 1;
    const mine = opening.current;
    setPlan(undefined);
    setAction(undefined);
    setError(undefined);
    setBusy(false);
    if (environment === undefined) return;
    void actTracker<ActionPlan>(client, "planAction", [
      "send-to-environment",
      { feature: featureId, environment },
    ]).then((answer) => {
      if (mine !== opening.current) return;
      if (answer.ok) setPlan(answer.value);
      else failed(answer);
    });
  }, [client, environment, featureId, failed]);

  // A running action finishes later.
  const actionId = action?.actionId;
  const running = action !== undefined && stillRunning(action.state);
  useEffect(() => {
    if (actionId === undefined || !running) return;
    const mine = opening.current;
    const read = () =>
      void askTracker<Action>(client, "getAction", [actionId]).then((answer) => {
        if (mine === opening.current && answer.ok) setAction(answer.value);
      });
    const stop = client.onPush("tracker:actionChanged", read);
    client.subscribe("tracker:actionChanged");
    const timer = setInterval(read, 3000);
    return () => {
      stop();
      clearInterval(timer);
    };
  }, [client, actionId, running]);

  const run = async (method: string, args: unknown[]): Promise<void> => {
    const mine = opening.current;
    setBusy(true);
    setError(undefined);
    const answer = await actTracker<Action>(client, method, args);
    if (mine !== opening.current) return;
    setBusy(false);
    if (answer.ok) setAction(answer.value);
    else failed(answer);
  };

  const expired = plan !== undefined && Date.parse(plan.expiresAt) <= Date.now();
  return (
    <Sheet
      visible={environment !== undefined}
      onClose={props.onClose}
      title={t(language, "tracker.plan", { env: ltr(environment ?? "") })}
      tall
    >
      <View style={{ gap: theme.spacing.md }}>
        {plan === undefined && error === undefined && (
          <View style={styles.row}>
            <ActivityIndicator color={theme.colors.accent} />
            <Text style={styles.meta}>{t(language, "tracker.planning")}</Text>
          </View>
        )}
        {props.warning !== undefined && <Text style={styles.warning}>{props.warning}</Text>}
        {plan !== undefined && <PlanDetails plan={plan} repositories={props.repositories} />}
        {expired && action === undefined && (
          <Text style={styles.warning}>{t(language, "tracker.expired")}</Text>
        )}
        {error !== undefined && <Text style={styles.error}>{error}</Text>}
        {action !== undefined && (
          <ActionResult
            action={action}
            busy={busy}
            onAbort={() => void run("abortConflict", [action.actionId])}
          />
        )}
        <View style={styles.row}>
          <Button
            grow
            label={t(language, action === undefined ? "tracker.cancel" : "tracker.close")}
            onPress={props.onClose}
          />
          {action === undefined && plan !== undefined && (
            <Button
              grow
              tone="primary"
              label={t(language, busy ? "tracker.confirming" : "tracker.confirmSend")}
              disabled={busy || plan.refused || expired || plan.state !== "planned"}
              onPress={() => void run("confirmPlan", [plan.planId])}
            />
          )}
        </View>
      </View>
    </Sheet>
  );
}
