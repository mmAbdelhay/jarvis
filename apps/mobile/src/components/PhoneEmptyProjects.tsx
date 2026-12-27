// What This phone offers before it is ready for work: one "Get started" card with the steps still
// open, and the GitHub sign-in in a terminal.
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { type GithubAccounts, readAccounts, readPhoneAgents } from "@/lib/copy-replies";
import { openSteps, type StartStep } from "@/lib/get-started";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { typeInTerminal } from "@/lib/phone-terminal";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";
import { Button } from "./copies/parts";

/** A terminal with `command` typed. Only on a screen whose machine is this phone. */
function useTyped(command: string) {
  const client = useRpcClient();
  const router = useRouter();
  const [failed, setFailed] = useState(false);
  return {
    failed,
    open() {
      setFailed(false);
      void typeInTerminal(client, command).then((opened) => {
        if (opened.ok) openWorkspaceTab(router, terminalTargetFromElsewhere(opened.tabId));
        else setFailed(true);
      });
    },
  };
}

export const useGithubSignIn = () => useTyped("gh auth login");

/** The steps still open, read again each time the screen comes back. None off This phone. */
export function useStartSteps(
  onPhone: boolean,
  projects: readonly { name: string }[] | undefined,
): StartStep[] {
  const client = useRpcClient();
  const [github, setGithub] = useState<GithubAccounts>();
  const [agents, setAgents] = useState<readonly { command: string; signedIn: boolean }[]>();
  useFocusEffect(
    useCallback(() => {
      if (!onPhone) return;
      let live = true;
      void client.call("copy:accounts", [], { whenNotOpen: "reject" }).then((result) => {
        const found = result.ok ? readAccounts(result.value) : undefined;
        if (live && found?.ok === true) setGithub(found);
      });
      void client.call("copy:agents", [], { whenNotOpen: "reject" }).then((result) => {
        const found = result.ok ? readPhoneAgents(result.value) : undefined;
        if (live && found?.ok === true) setAgents(found.agents);
      });
      return () => {
        live = false;
      };
    }, [client, onPhone]),
  );
  return onPhone ? openSteps({ ...github, accounts: github?.accounts, agents, projects }) : [];
}

export function GetStarted({ steps }: { steps: readonly StartStep[] }) {
  const language = useLanguage();
  const router = useRouter();
  const github = useGithubSignIn();
  const claude = useTyped("claude auth login");
  if (steps.length === 0) return null;
  return (
    <View style={styles.card}>
      <Text style={styles.title}>{t(language, "start.title")}</Text>
      {steps.includes("accounts") && (
        <Button
          tone="primary"
          label={t(language, "start.accounts")}
          onPress={() => router.push("/accounts")}
        />
      )}
      {steps.includes("github") && (
        <Button tone="primary" label={t(language, "start.github")} onPress={github.open} />
      )}
      {steps.includes("claude") && (
        <Button label={t(language, "start.claude")} onPress={claude.open} />
      )}
      {steps.includes("project") && (
        <>
          <Text style={styles.meta}>{t(language, "start.project")}</Text>
          <Button
            label={t(language, "copies.fromLaptop")}
            onPress={() => router.push("/phone-projects")}
          />
          <Button label={t(language, "github.add")} onPress={() => router.push("/add-github")} />
        </>
      )}
      {(github.failed || claude.failed) && (
        <Text style={styles.error}>{t(language, "github.failed")}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  title: { color: theme.colors.text, ...theme.type.rowTitle },
  meta: { color: theme.colors.textMuted, ...theme.type.meta },
  error: { color: theme.colors.danger, ...theme.type.meta },
});

/** Shown under an error that asks for \`gh auth login\`: a terminal with it typed. */
export function GithubSignInAgain() {
  const language = useLanguage();
  const signIn = useGithubSignIn();
  return <Button label={t(language, "problem.signinButton")} onPress={signIn.open} />;
}
