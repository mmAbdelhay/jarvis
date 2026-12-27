// The rest of a project that is on this phone: the other side's conversations, its GitHub account,
// signing in, and removing the copy.
import { useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Text, TextInput, View } from "react-native";
import {
  type PhoneAgent,
  type SessionRow,
  type GithubAccounts,
  readAccounts,
  readDone,
  readPhoneAgents,
  readSessions,
} from "@/lib/copy-replies";
import { ltr } from "@/lib/bidi";
import { dialogs } from "@/lib/dialog";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { noticeText, resumeSession } from "@/lib/laptop-actions";
import type { MachineId } from "@/lib/machine-index";
import { useMachineSessions } from "@/lib/machine-context";
import { githubSignIn } from "@/lib/phone-accounts";
import { type ProjectRow, type Removal, removeCopy } from "@/lib/phone-projects";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { typeInTerminal } from "@/lib/phone-terminal";
import { theme } from "@/lib/theme";
import { THIS_PHONE_ID, isThisPhone } from "@/lib/this-phone";
import { type Side, askCore } from "@/lib/transfer";
import { type QueueState, type QueuedJob, jobKey } from "@/lib/transfer-queue";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";
import { JobStatus } from "./JobStatus";
import { Button, copyStyles as styles } from "./parts";

type Props = {
  transfers: AppTransfers;
  state: QueueState;
  laptop: Laptop;
  row: ProjectRow;
  reload(): void;
};

export function CopyDetails(props: Props) {
  return (
    <>
      {props.row.level !== "live" && (
        <>
          <Conversations {...props} />
          <Github {...props} />
        </>
      )}
      <Remove {...props} />
    </>
  );
}

function Conversations({ transfers, state, laptop, row }: Props) {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const machineId = useMachineId();
  // "Here" is the machine on screen, so the conversations listed are the other one's.
  const here: Side = machineId !== null && isThisPhone(machineId) ? "phone" : "laptop";
  const there: Side = here === "phone" ? "laptop" : "phone";
  const [sessions, setSessions] = useState<SessionRow[] | undefined>(undefined);
  const [unread, setUnread] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState<string | undefined>(undefined);
  /** The one asked for from here, opened when it arrives. */
  const asked = useRef<string | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` is Retry asking again.
  useEffect(() => {
    let cancelled = false;
    setUnread(false);
    askCore(transfers.deps(laptop.id), there, "sessionCopy:list", [row.project], readSessions).then(
      (answer) => {
        if (!cancelled) setSessions(answer.sessions);
      },
      () => {
        if (!cancelled) setUnread(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [transfers, laptop.id, there, row.project, attempt]);

  const job = (sessionId: string, targetAgentId?: string): QueuedJob => ({
    kind: "session",
    project: row.project,
    sessionId,
    from: there,
    deviceName: laptop.name,
    laptopId: laptop.id,
    ...(targetAgentId === undefined ? {} : { targetAgentId }),
  });

  const start = (sessionId: string, targetAgentId?: string) => {
    setError(undefined);
    asked.current = jobKey(job(sessionId, targetAgentId));
    void transfers.queue.add([job(sessionId, targetAgentId)]);
  };

  useEffect(() => {
    const key = asked.current;
    const outcome = key === undefined ? undefined : state.outcomes[key];
    if (outcome?.ok !== true || outcome.result.kind !== "session") return;
    asked.current = undefined;
    void resumeSession(client, outcome.result.sessionId, row.project).then((opened) => {
      if (opened.ok) openWorkspaceTab(router, terminalTargetFromElsewhere(opened.tabId));
      else setError(noticeText(language, opened.text));
    });
  }, [state.outcomes, client, router, row.project, language]);

  return (
    <View style={styles.card}>
      <Text style={styles.section}>{t(language, `copies.conversations.${there}`)}</Text>
      {unread && (
        <>
          <Text style={styles.error}>{t(language, "copies.conversationsFailed")}</Text>
          <Button label={t(language, "common.retry")} onPress={() => setAttempt((n) => n + 1)} />
        </>
      )}
      {sessions?.length === 0 && (
        <Text style={styles.meta}>{t(language, "copies.noConversations")}</Text>
      )}
      {sessions?.map((session) => {
        const outcome = state.outcomes[jobKey(job(session.sessionId))];
        const agents = outcome?.ok === false ? outcome.agents : undefined;
        return (
          <View key={session.sessionId} style={{ gap: theme.spacing.xs }}>
            <Text style={styles.line} numberOfLines={2}>
              {session.summary || session.sessionId}
            </Text>
            <Text style={styles.meta}>{new Date(session.updatedAt).toLocaleString(language)}</Text>
            {session.running ? (
              <Text style={styles.meta}>{t(language, "copies.running")}</Text>
            ) : (
              <Button
                label={t(language, "copies.continue")}
                onPress={() => start(session.sessionId)}
              />
            )}
            <JobStatus transfers={transfers} state={state} job={job(session.sessionId)} />
            {agents !== undefined && (
              <View style={styles.row}>
                <Text style={styles.meta}>{t(language, "copies.chooseAgent")}</Text>
                {agents.map((agent) => (
                  <Button
                    key={agent}
                    label={agent}
                    onPress={() => start(session.sessionId, agent)}
                  />
                ))}
              </View>
            )}
          </View>
        );
      })}
      {error !== undefined && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function Github({ transfers, laptop, row, reload }: Props) {
  const language = useLanguage();
  const router = useRouter();
  const machines = useMachineSessions();
  const machineId: MachineId | null = useMachineId();
  const [github, setGithub] = useState<GithubAccounts | undefined>(undefined);
  const accounts = github?.accounts.map((account) => account.login) ?? [];
  const [agents, setAgents] = useState<PhoneAgent[]>([]);
  const [error, setError] = useState<string | undefined>(undefined);

  const read = useCallback(async () => {
    const deps = transfers.deps(laptop.id);
    const quietly = <T,>(work: Promise<T>) => work.catch(() => undefined);
    const found = await quietly(askCore(deps, "phone", "copy:accounts", [], readAccounts));
    const claude = await quietly(askCore(deps, "phone", "copy:agents", [], readPhoneAgents));
    setGithub(found);
    setAgents(claude?.agents ?? []);
  }, [transfers, laptop.id]);

  useEffect(() => {
    void read();
  }, [read]);

  async function choose(login: string | null) {
    setError(undefined);
    try {
      await askCore(
        transfers.deps(laptop.id),
        "phone",
        "copy:setAccount",
        [row.project, login],
        readDone,
      );
      reload();
    } catch (failed) {
      setError((failed as { text?: string }).text || t(language, "copies.unreachable"));
    }
  }

  /** A terminal on This phone with the command typed, not run: the owner presses enter. */
  async function terminal(command: string) {
    setError(undefined);
    try {
      const core = await transfers.deps(laptop.id).core("phone");
      const opened = await typeInTerminal(core, command, row.project);
      if (!opened.ok) {
        setError(noticeText(language, opened.text));
        return;
      }
      if (machineId !== null && isThisPhone(machineId)) {
        openWorkspaceTab(router, terminalTargetFromElsewhere(opened.tabId));
        return;
      }
      transfers.pendingTerminal = { machineId: THIS_PHONE_ID, tabId: opened.tabId };
      await machines.switchTo(THIS_PHONE_ID);
    } catch {
      setError(t(language, "copies.unreachable"));
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.section}>{t(language, "copies.github")}</Text>
      <View style={styles.row}>
        <Button
          label={t(language, "copies.noAccount")}
          selected={row.githubUser === null}
          onPress={() => void choose(null)}
        />
        {accounts.map((login) => (
          <Button
            key={login}
            label={login}
            selected={row.githubUser === login}
            onPress={() => void choose(login)}
          />
        ))}
      </View>
      {github !== undefined && row.githubUser !== null && !accounts.includes(row.githubUser) && (
        <Text style={styles.error}>
          {ltr(row.githubUser)}: {t(language, "accounts.out")}
        </Text>
      )}
      <Button
        label={t(language, "copies.signInGithub")}
        onPress={() => void terminal(githubSignIn(github))}
      />
      {agents.map((agent) =>
        agent.signedIn ? (
          <Text key={agent.id} style={styles.meta}>
            {t(language, "copies.claudeReady", { name: agent.name })}
          </Text>
        ) : (
          <Button
            key={agent.id}
            label={t(language, "copies.signInClaude", { name: agent.name })}
            onPress={() => void terminal(agent.command)}
          />
        ),
      )}
      <Text style={styles.meta}>{t(language, "copies.terminalHint")}</Text>
      {error !== undefined && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function Remove({ transfers, laptop, row, reload }: Props) {
  const language = useLanguage();
  const [refused, setRefused] = useState<Extract<Removal, { removed: false }> | undefined>(
    undefined,
  );
  const [typed, setTyped] = useState("");

  async function remove(name?: string) {
    try {
      const result = await removeCopy(transfers.deps(laptop.id), row.project, name);
      if (result.removed) {
        setRefused(undefined);
        reload();
      } else setRefused(result);
    } catch {
      setRefused({ removed: false, needsName: false, text: "", unsent: 0, uncommitted: 0 });
    }
  }

  return (
    <View style={styles.card}>
      <Button
        tone="danger"
        label={t(language, "copies.remove")}
        onPress={() =>
          dialogs.confirm({
            title: t(language, "copies.remove"),
            message: t(language, "copies.removeBody", { project: row.project }),
            cancelText: t(language, "common.cancel"),
            confirmText: t(language, "common.ok"),
            destructive: true,
            onConfirm: () => void remove(),
          })
        }
      />
      {refused?.needsName === true ? (
        <>
          <Text style={styles.error}>
            {t(language, "copies.wouldLose", {
              unsent: refused.unsent,
              uncommitted: refused.uncommitted,
            })}
          </Text>
          <Text style={styles.meta}>
            {t(language, "copies.typeName", { project: row.project })}
          </Text>
          <TextInput
            value={typed}
            onChangeText={setTyped}
            autoCapitalize="none"
            autoCorrect={false}
            accessibilityLabel={t(language, "copies.typeName", { project: row.project })}
            style={styles.input}
          />
          <Button
            tone="danger"
            label={t(language, "copies.remove")}
            disabled={typed !== row.project}
            onPress={() => void remove(typed)}
          />
        </>
      ) : (
        refused !== undefined && (
          <Text style={styles.error}>{refused.text || t(language, "copies.unreachable")}</Text>
        )
      )}
    </View>
  );
}
