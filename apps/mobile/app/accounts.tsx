// "Accounts" on This phone: each agent signed in or not, and one tap that opens a terminal running
// that account's own sign-in. Which accounts there are comes from the laptop's "Terminal setup".
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import { ScreenHeader } from "@/components/ScreenHeader";
import { EverythingCard } from "@/components/SecretsSection";
import { ThisPhoneParts } from "@/components/ThisPhoneParts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { ltr } from "@/lib/bidi";
import { type GithubAccounts, readAccounts } from "@/lib/copy-replies";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineSessions } from "@/lib/machine-context";
import {
  type PhoneAccount,
  accountState,
  githubSignIn,
  pluginsLine,
  readPhoneAccounts,
  signInAll,
  stepsToSignIn,
} from "@/lib/phone-accounts";
import { typeInTerminal } from "@/lib/phone-terminal";
import { useMachineId } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { THIS_PHONE_ID, isThisPhone } from "@/lib/this-phone";
import { useThisPhone, useThisPhoneState } from "@/lib/this-phone-context";
import { askCore } from "@/lib/transfer";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { useTransfers } from "@/lib/transfers-context";
import { useLayoutClass } from "@/lib/use-layout-class";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";

export default function AccountsRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "accounts.title")}>
        <Screen />
      </WidePanel>
    </WideShell>
  );
}

const CLI_NAMES = { claude: "Claude Code", codex: "Codex CLI", copilot: "Copilot CLI" };

function Screen() {
  const language = useLanguage();
  const router = useRouter();
  const wide = useLayoutClass().kind === "wide";
  const transfers = useTransfers();
  return (
    <View style={styles.root}>
      {!wide && (
        <ScreenHeader
          title={t(language, "accounts.title")}
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
      )}
      {transfers !== undefined && <Body transfers={transfers} />}
    </View>
  );
}

function Body({ transfers }: { transfers: AppTransfers }) {
  const language = useLanguage();
  const router = useRouter();
  const machines = useMachineSessions();
  const machineId = useMachineId();
  const [accounts, setAccounts] = useState<PhoneAccount[] | undefined>(undefined);
  const [github, setGithub] = useState<GithubAccounts | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const linux = useThisPhone();
  const linuxState = useThisPhoneState();
  // A sync can bring a new list to say yes to.
  const [synced, setSynced] = useState(0);
  const [laptop, setLaptop] = useState<Laptop | undefined>(undefined);

  // Only This phone's side is ever asked, so no laptop is named.
  const phone = useCallback(() => transfers.deps(THIS_PHONE_ID), [transfers]);

  const reading = useRef(false);
  // What is on screen stays while it is asked again.
  const read = useCallback(async () => {
    if (reading.current) return;
    reading.current = true;
    setFailed(false);
    try {
      const [found, onGithub] = await Promise.all([
        askCore(phone(), "phone", "secrets:accounts", [], readPhoneAccounts),
        // Its own failure leaves the other accounts on screen.
        askCore(phone(), "phone", "copy:accounts", [], readAccounts).catch(() => undefined),
      ]);
      setAccounts(found.accounts);
      setGithub(onGithub);
    } catch {
      setFailed(true);
    } finally {
      reading.current = false;
    }
  }, [phone]);

  // A sign-in happens in a terminal or a browser: ask again when the user comes back to here.
  useFocusEffect(
    useCallback(() => {
      void read();
      const listener = AppState.addEventListener("change", (next) => {
        if (next === "active") void read();
      });
      return () => listener.remove();
    }, [read]),
  );

  useEffect(() => {
    void transfers.laptops().then(
      (found) => setLaptop(found.length === 1 ? found[0] : undefined),
      () => undefined,
    );
    return () => transfers.done();
  }, [transfers]);

  // What just arrived can add an account, or plugins to install.
  useEffect(() => {
    let busy = transfers.secrets.get().busy;
    return transfers.secrets.subscribe((next) => {
      if (busy && !next.busy) {
        void read();
        setSynced((n) => n + 1);
      }
      busy = next.busy;
    });
  }, [transfers, read]);

  async function run(command: string) {
    setFailed(false);
    try {
      const core = await phone().core("phone");
      // The tap is the request, so Enter is pressed for them.
      const opened = await typeInTerminal(core, `${command}\r`);
      if (!opened.ok) {
        setFailed(true);
        return;
      }
      if (machineId !== null && isThisPhone(machineId)) {
        openWorkspaceTab(router, terminalTargetFromElsewhere(opened.tabId));
        return;
      }
      transfers.pendingTerminal = { machineId: THIS_PHONE_ID, tabId: opened.tabId };
      await machines.switchTo(THIS_PHONE_ID);
    } catch {
      setFailed(true);
    }
  }

  const steps = accounts === undefined ? [] : stepsToSignIn(accounts, github);

  return (
    <ScrollView contentContainerStyle={styles.content}>
      {laptop !== undefined && (
        <EverythingCard key={laptop.id} secrets={transfers.secrets} laptopId={laptop.id} />
      )}
      {linux !== undefined && linuxState !== undefined && (
        <ThisPhoneParts key={synced} controller={linux} state={linuxState} />
      )}
      <Text style={styles.meta}>{t(language, "accounts.explain")}</Text>
      {accounts === undefined && !failed && <ActivityIndicator color={theme.colors.accentText} />}
      {failed && <Text style={styles.error}>{t(language, "accounts.failed")}</Text>}
      {steps.length > 1 && (
        <View style={styles.card}>
          <Button
            tone="primary"
            label={t(language, "accounts.signInAll", { count: String(steps.length) })}
            onPress={() => void run(signInAll(steps))}
          />
          <Text style={styles.meta}>{t(language, "accounts.signInAllNote")}</Text>
        </View>
      )}
      {github !== undefined && (
        <View style={styles.card}>
          <Text style={[styles.section, local.start]}>GitHub</Text>
          {github.accounts.map(({ login, active }) => (
            <View key={login}>
              <Text style={[styles.line, local.start]}>{ltr(login)}</Text>
              <Text style={styles.meta}>
                {t(language, active ? "accounts.githubDefault" : "accounts.in")}
              </Text>
            </View>
          ))}
          {github.needed.map((login) => (
            <View key={login}>
              <Text style={[styles.line, local.start]}>{ltr(login)}</Text>
              <Text style={styles.error}>{t(language, "accounts.githubNeeded")}</Text>
            </View>
          ))}
          <Button
            tone={github.accounts.length === 0 || github.needed.length > 0 ? "primary" : undefined}
            label={t(
              language,
              github.accounts.length === 0 ? "accounts.signIn" : "accounts.githubAdd",
            )}
            onPress={() => void run(githubSignIn(github))}
          />
        </View>
      )}
      {accounts?.map((entry) => (
        <View key={`${entry.cli}/${entry.id}`} style={styles.card}>
          {/* A Latin name aligns left by itself: a box its own width puts it on the start side. */}
          <Text style={[styles.section, local.start]}>{ltr(entry.id)}</Text>
          <Text style={[styles.meta, local.start]}>{ltr(CLI_NAMES[entry.cli])}</Text>
          <Text style={entry.signedIn === false ? styles.error : styles.line}>
            {t(language, accountState(entry))}
          </Text>
          {entry.installed && entry.signedIn !== true && (
            <Button
              tone="primary"
              label={t(language, "accounts.signIn")}
              onPress={() => void run(entry.signInCommand)}
            />
          )}
          {entry.plugins !== undefined && (
            <Text style={entry.plugins === "failed" ? styles.error : styles.meta}>
              {t(language, pluginsLine[entry.plugins])}
            </Text>
          )}
          {entry.installed &&
            entry.pluginsCommand !== undefined &&
            entry.plugins !== "installed" && (
              <Button
                label={t(language, "accounts.plugins")}
                onPress={() => void run(entry.pluginsCommand as string)}
              />
            )}
        </View>
      ))}
      <Button label={t(language, "accounts.refresh")} onPress={() => void read()} />
    </ScrollView>
  );
}

const local = StyleSheet.create({ start: { alignSelf: "flex-start" } });
