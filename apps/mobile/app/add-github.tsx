// "Add from GitHub" on This phone: which repository, and a terminal with the clone typed. The
// image's `jarvis-phone project clone` does the work, with this phone's own gh sign-in.
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import { ScreenHeader } from "@/components/ScreenHeader";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { readAccounts } from "@/lib/copy-replies";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { cloneCommand, typeInTerminal } from "@/lib/phone-terminal";
import { useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { useLayoutClass } from "@/lib/use-layout-class";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";

export default function AddGithubRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "github.add")}>
        <Screen />
      </WidePanel>
    </WideShell>
  );
}

function Screen() {
  const language = useLanguage();
  const router = useRouter();
  const client = useRpcClient();
  const wide = useLayoutClass().kind === "wide";
  const [repo, setRepo] = useState("");
  const [name, setName] = useState("");
  const [accounts, setAccounts] = useState<{ login: string; active: boolean }[]>([]);
  const [account, setAccount] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"badRepo" | "badName" | "failed" | undefined>(undefined);

  useEffect(() => {
    void client.call("copy:accounts", [], { whenNotOpen: "reject" }).then((result) => {
      const found = result.ok ? readAccounts(result.value) : undefined;
      if (found?.ok !== true) return;
      setAccounts(found.accounts);
      setAccount(found.accounts.find((entry) => entry.active)?.login);
    });
  }, [client]);

  async function clone() {
    const command = cloneCommand(repo, name, account);
    if (command === undefined) {
      setError(
        cloneCommand(repo, "") === undefined
          ? "badRepo"
          : cloneCommand(repo, name) === undefined
            ? "badName"
            : "failed",
      );
      return;
    }
    setError(undefined);
    // Tapping Clone is the request, so Enter is pressed for them.
    setBusy(true);
    const opened = await typeInTerminal(client, `${command}\r`);
    setBusy(false);
    if (opened.ok) openWorkspaceTab(router, terminalTargetFromElsewhere(opened.tabId));
    else setError("failed");
  }

  const field = (
    value: string,
    onChange: (text: string) => void,
    label: string,
    example: string,
  ) => (
    <>
      <Text style={styles.meta}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        autoCapitalize="none"
        autoCorrect={false}
        accessibilityLabel={label}
        placeholder={example}
        placeholderTextColor={theme.colors.textMuted}
        style={styles.input}
      />
    </>
  );

  return (
    <View style={styles.root}>
      {!wide && (
        <ScreenHeader
          title={t(language, "github.add")}
          onBack={() => (router.canGoBack() ? router.back() : router.replace("/"))}
        />
      )}
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
      >
        {field(repo, setRepo, t(language, "github.repo"), t(language, "github.repoExample"))}
        {field(name, setName, t(language, "github.name"), t(language, "github.nameExample"))}
        {accounts.length > 1 && (
          <>
            <Text style={styles.meta}>{t(language, "github.account")}</Text>
            <View style={styles.row}>
              {accounts.map((entry) => (
                <Button
                  key={entry.login}
                  label={entry.login}
                  selected={entry.login === account}
                  onPress={() => setAccount(entry.login)}
                />
              ))}
            </View>
          </>
        )}
        <Button
          tone="primary"
          label={t(language, "github.clone")}
          disabled={busy}
          onPress={() => void clone()}
        />
        <Text style={styles.meta}>{t(language, "github.hint")}</Text>
        {error !== undefined && <Text style={styles.error}>{t(language, `github.${error}`)}</Text>}
      </ScrollView>
    </View>
  );
}
