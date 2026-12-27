// The Tracker's first run. On This phone: the GitHub sign-in, this phone's SSH
// key, the laptop's workspace definitions or a project of this phone, then each
// repository's access check and environment branches. On a laptop the settings
// stay there.
import type {
  AccountProfile,
  Environment,
  GhAccount,
  Repository,
  RepositoryAccessCheck,
} from "@jarvis/core/tracker";
import { useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { ScrollView, Text, TextInput, View } from "react-native";
import { OfflineGate } from "@/components/OfflineGate";
import { ScreenHeader } from "@/components/ScreenHeader";
import {
  Button,
  Card,
  Chip,
  Label,
  Tag,
  trackerStyles as styles,
} from "@/components/tracker/parts";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { ltr } from "@/lib/bidi";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useMachineId, useRpcClient } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { actTracker, askTracker, failureText, readAnswer } from "@/lib/tracker-client";
import type { Laptop } from "@/lib/transfers-app";
import { useTransfers } from "@/lib/transfers-context";
import { useKeyboardHeight } from "@/lib/use-keyboard-height";
import { useTracker } from "@/lib/use-tracker";

type Project = { name: string; key: string | null };

export default function TrackerSetupRoute() {
  const language = useLanguage();
  return (
    <OfflineGate title={t(language, "tracker.setup.title")}>
      <Setup />
    </OfflineGate>
  );
}

function Setup() {
  const language = useLanguage();
  const router = useRouter();
  const onPhone = isThisPhone(useMachineId());
  const keyboard = useKeyboardHeight();
  const title = t(language, "tracker.setup.title");
  return (
    <WideShell>
      <WidePanel title={title}>
        <View style={styles.root}>
          <ScreenHeader
            title={title}
            onBack={router.canGoBack() ? router.back : () => router.replace("/tracker")}
          />
          {/* Room for the keyboard: a field under it can be scrolled into view. */}
          <ScrollView
            contentContainerStyle={[
              styles.content,
              keyboard > 0 && { paddingBottom: keyboard + 24 },
            ]}
            keyboardShouldPersistTaps="handled"
          >
            {onPhone ? (
              <PhoneSetup />
            ) : (
              <Card>
                <Text style={styles.body}>{t(language, "tracker.setup.laptopLead")}</Text>
              </Card>
            )}
          </ScrollView>
        </View>
      </WidePanel>
    </WideShell>
  );
}

function PhoneSetup() {
  const language = useLanguage();
  const client = useRpcClient();
  const transfers = useTransfers();
  const [laptops, setLaptops] = useState<Laptop[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [error, setError] = useState<string | undefined>(undefined);
  const [login, setLogin] = useState<string | undefined>(undefined);
  const [commitName, setCommitName] = useState("");
  const [commitEmail, setCommitEmail] = useState("");

  const { data, failure, reload } = useTracker(async (rpc) => {
    const [accounts, profiles, repositories, projects, workspaces] = await Promise.all([
      askTracker<GhAccount[]>(rpc, "listGhAccounts"),
      askTracker<AccountProfile[]>(rpc, "listAccountProfiles"),
      askTracker<Repository[]>(rpc, "listRepositories"),
      askTracker<Project[]>(rpc, "aiFillProjects"),
      askTracker<{ id: string }[]>(rpc, "listWorkspaces"),
    ]);
    if (!profiles.ok) return profiles;
    if (!repositories.ok) return repositories;
    const environments: Record<string, Environment[]> = {};
    for (const workspace of workspaces.ok ? workspaces.value : []) {
      const list = await askTracker<Environment[]>(rpc, "listEnvironments", [workspace.id]);
      if (list.ok) environments[workspace.id] = list.value;
    }
    return {
      ok: true,
      value: {
        accounts: accounts.ok ? accounts.value : [],
        profiles: profiles.value,
        repositories: repositories.value,
        projects: projects.ok ? projects.value : [],
        environments,
      },
    };
  }, "setup");

  useEffect(() => {
    let live = true;
    void transfers?.laptops().then((found) => {
      if (live) setLaptops(found);
    });
    return () => {
      live = false;
      transfers?.done();
    };
  }, [transfers]);

  const failed = (message: string) => setError(message || t(language, "tracker.loadFailed"));

  // The laptop's definitions, carried by the app to this phone's core. No token is in them.
  const copyFrom = async (laptop: Laptop) => {
    if (transfers === undefined) return;
    setBusy("copy");
    setError(undefined);
    setNotes([]);
    try {
      const core = await transfers.deps(laptop.id).core("laptop");
      const reply = await core.call("tracker:exportDefinitions", [], { whenNotOpen: "reject" });
      const exported = readAnswer<{ workspaces: unknown[]; keptBack: number }>(
        reply.ok ? reply.value : undefined,
      );
      if (!exported.ok) {
        failed(exported.message);
        return;
      }
      const said: string[] = [];
      if (exported.value.workspaces.length === 0) {
        said.push(t(language, "tracker.setup.nothing"));
      } else {
        const added = await actTracker<{
          workspaces: number;
          repositories: number;
          problems: string[];
        }>(client, "importDefinitions", [exported.value]);
        if (!added.ok) {
          failed(failureText(language, added));
          return;
        }
        said.push(
          t(language, "tracker.setup.copiedSome", {
            w: added.value.workspaces,
            r: added.value.repositories,
          }),
          ...added.value.problems,
        );
      }
      if (exported.value.keptBack > 0) {
        said.push(t(language, "tracker.setup.keptBack", { n: exported.value.keptBack }));
      }
      setNotes(said);
      await reload();
    } catch {
      setError(t(language, "tracker.setup.noLaptop"));
    } finally {
      setBusy(undefined);
    }
  };

  const addProject = async (project: Project) => {
    if (data === undefined || project.key === null) return;
    setBusy(project.name);
    setError(undefined);
    const account = login ?? data.accounts[0]?.login;
    let profile = data.profiles.find((one) => one.githubLogin === account);
    if (profile === undefined && account !== undefined) {
      const added = await actTracker<AccountProfile>(client, "addAccountProfile", [
        {
          label: account,
          githubLogin: account,
          tokenSource: "gh",
          sshHost: "github.com",
          commitName: commitName.trim(),
          commitEmail: commitEmail.trim(),
        },
      ]);
      if (!added.ok) {
        failed(failureText(language, added));
        setBusy(undefined);
        return;
      }
      profile = added.value;
    }
    const set = await actTracker(client, "setUpProjectTracker", [
      {
        projectKey: project.key,
        projectName: project.name,
        ...(profile === undefined ? {} : { profileId: profile.id }),
      },
    ]);
    if (!set.ok) failed(failureText(language, set));
    // A lost connection reloads by itself; waiting for it here would keep the buttons off.
    if (set.ok || set.key === undefined) await reload();
    setBusy(undefined);
  };

  const check = async (repository: Repository) => {
    setBusy(repository.id);
    setError(undefined);
    const answer = await actTracker<RepositoryAccessCheck>(client, "checkRepositoryAccess", [
      repository.id,
    ]);
    if (!answer.ok) failed(failureText(language, answer));
    // A failed check is an answer too, with its reason.
    else if (!answer.value.passed) failed(answer.value.message);
    if (answer.ok || answer.key === undefined) await reload();
    setBusy(undefined);
  };

  const needsProfile =
    data !== undefined &&
    !data.profiles.some((one) => one.githubLogin === (login ?? data.accounts[0]?.login));

  return (
    <>
      <Text style={styles.body}>{t(language, "tracker.setup.lead")}</Text>
      {failure !== undefined && (
        <Text style={styles.error}>{failure.message || t(language, "tracker.loadFailed")}</Text>
      )}
      {error !== undefined && <Text style={styles.error}>{error}</Text>}

      <Card>
        <Text style={styles.title}>{t(language, "tracker.setup.github")}</Text>
        {data?.accounts.length === 0 && (
          <Text style={styles.warning}>{t(language, "tracker.setup.noGithub")}</Text>
        )}
        <View style={styles.wrap}>
          {data?.accounts.map((account) => (
            <Chip
              key={account.login}
              label={ltr(account.login)}
              on={(login ?? data.accounts[0]?.login) === account.login}
              onPress={() => setLogin(account.login)}
            />
          ))}
        </View>
      </Card>

      <Card>
        <Text style={styles.title}>{t(language, "tracker.setup.copy")}</Text>
        <Text style={styles.meta}>{t(language, "tracker.setup.copyHelp")}</Text>
        {laptops.length === 0 && (
          <Text style={styles.meta}>{t(language, "tracker.setup.noLaptop")}</Text>
        )}
        {laptops.map((laptop) => (
          <Button
            key={laptop.id}
            tone="primary"
            label={t(language, "tracker.setup.copyFrom", { name: ltr(laptop.name) })}
            disabled={busy !== undefined}
            onPress={() => void copyFrom(laptop)}
          />
        ))}
        {notes.map((note, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a fixed list from the core, never reordered.
          <Text key={index} style={styles.meta}>
            {note}
          </Text>
        ))}
        <Label text={t(language, "tracker.setup.project")} />
        {needsProfile && (
          <>
            <TextInput
              value={commitName}
              onChangeText={setCommitName}
              placeholder={t(language, "tracker.setup.commitName")}
              accessibilityLabel={t(language, "tracker.setup.commitName")}
              placeholderTextColor={theme.colors.textDim}
              style={styles.input}
            />
            <TextInput
              value={commitEmail}
              onChangeText={setCommitEmail}
              placeholder={t(language, "tracker.setup.commitEmail")}
              accessibilityLabel={t(language, "tracker.setup.commitEmail")}
              placeholderTextColor={theme.colors.textDim}
              autoCapitalize="none"
              keyboardType="email-address"
              style={styles.input}
            />
          </>
        )}
        {data?.projects
          .filter((project) => project.key !== null)
          .map((project) => (
            <Button
              key={project.name}
              label={t(language, "tracker.setup.add", { name: ltr(project.name) })}
              disabled={
                busy !== undefined ||
                data.accounts.length === 0 ||
                (needsProfile && (commitName.trim() === "" || commitEmail.trim() === ""))
              }
              onPress={() => void addProject(project)}
            />
          ))}
      </Card>

      {data !== undefined && data.repositories.length > 0 && (
        <>
          <Label text={t(language, "tracker.setup.repos")} />
          {data.repositories.map((repository) => (
            <RepositoryCard
              key={repository.id}
              repository={repository}
              environments={data.environments[repository.workspaceId] ?? []}
              busy={busy !== undefined}
              onCheck={() => void check(repository)}
              onSaved={reload}
              onError={failed}
            />
          ))}
        </>
      )}
    </>
  );
}

function RepositoryCard(props: {
  repository: Repository;
  environments: Environment[];
  busy: boolean;
  onCheck(): void;
  onSaved(): Promise<void>;
  onError(message: string): void;
}) {
  const language = useLanguage();
  const client = useRpcClient();
  const { repository } = props;
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [saved, setSaved] = useState(false);
  const branchOf = (environment: string) =>
    edits[environment] ??
    repository.environments.find((one) => one.environment === environment)?.branch ??
    "";
  const save = async () => {
    const mapping = props.environments.flatMap(({ name }) => {
      const branch = branchOf(name).trim();
      return branch === "" ? [] : [{ environment: name, branch }];
    });
    const answer = await actTracker(client, "setRepositoryEnvironments", [repository.id, mapping]);
    if (!answer.ok) {
      props.onError(failureText(language, answer));
      return;
    }
    setSaved(true);
    setEdits({});
    await props.onSaved();
  };
  return (
    <Card>
      <View style={styles.row}>
        <Text style={[styles.title, styles.fill]}>
          {ltr(`${repository.owner}/${repository.name}`)}
        </Text>
        <Tag
          label={t(language, repository.enabled ? "tracker.setup.on" : "tracker.setup.off")}
          tone={repository.enabled ? "good" : "warn"}
        />
      </View>
      <Button
        label={t(language, "tracker.setup.check")}
        disabled={props.busy}
        onPress={props.onCheck}
      />
      <Text style={styles.meta}>{t(language, "tracker.setup.branches")}</Text>
      {props.environments.map(({ name }) => (
        <View key={name} style={styles.row}>
          <Text style={[styles.body, { width: 72 }]} numberOfLines={1}>
            {ltr(name)}
          </Text>
          <TextInput
            value={branchOf(name)}
            onChangeText={(text) => {
              setSaved(false);
              setEdits((current) => ({ ...current, [name]: text }));
            }}
            accessibilityLabel={`${t(language, "tracker.setup.branches")} ${name}`}
            autoCapitalize="none"
            autoCorrect={false}
            style={[styles.input, styles.fill, { writingDirection: "ltr" }]}
          />
        </View>
      ))}
      <Button
        label={t(language, saved ? "tracker.setup.saved" : "tracker.setup.save")}
        disabled={props.busy || Object.keys(edits).length === 0}
        onPress={() => void save()}
      />
    </Card>
  );
}
