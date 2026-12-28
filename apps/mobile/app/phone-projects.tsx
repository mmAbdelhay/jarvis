// "Projects on this phone": each of the laptop's projects beside this phone's copy of it. Decisions
// live in lib/phone-projects.ts and lib/transfer*.ts; this file is layout and wiring.
import { useRouter } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { ActivityIndicator, ScrollView, Text, View } from "react-native";
import { MoveSheet } from "@/components/copies/MoveSheet";
import { ProjectCard, projectJob } from "@/components/copies/ProjectCard";
import { Button, copyStyles as styles } from "@/components/copies/parts";
import { MoveArrow } from "@/components/MachineTag";
import { ScreenHeader } from "@/components/ScreenHeader";
import { SecretsSection } from "@/components/SecretsSection";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { type ProjectRow, loadPhoneProjects, movable, unsentWork } from "@/lib/phone-projects";
import type { Side } from "@/lib/transfer";
import { useMachineId } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { isThisPhone } from "@/lib/this-phone";
import { useThisPhoneState } from "@/lib/this-phone-context";
import type { AppTransfers, Laptop } from "@/lib/transfers-app";
import { useQueueState, useTransfers } from "@/lib/transfers-context";
import { useLayoutClass } from "@/lib/use-layout-class";

export default function PhoneProjectsRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "copies.title")}>
        <Screen />
      </WidePanel>
    </WideShell>
  );
}

function Screen() {
  const language = useLanguage();
  const router = useRouter();
  const wide = useLayoutClass().kind === "wide";
  const transfers = useTransfers();
  const phone = useThisPhoneState();
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);
  return (
    <View style={styles.root}>
      {!wide && <ScreenHeader title={t(language, "copies.title")} onBack={leave} />}
      {transfers !== undefined && phone?.paired === true ? (
        <Body transfers={transfers} />
      ) : (
        <View style={styles.content}>
          <Text style={styles.line}>{t(language, "copies.needPhone")}</Text>
          <Button label={t(language, "copies.setUp")} onPress={() => router.push("/this-phone")} />
        </View>
      )}
    </View>
  );
}

function Body({ transfers }: { transfers: AppTransfers }) {
  const language = useLanguage();
  const router = useRouter();
  const machineId = useMachineId();
  const state = useQueueState(transfers);
  const [laptops, setLaptops] = useState<Laptop[] | undefined>(undefined);
  const [chosen, setChosen] = useState<string | undefined>(undefined);
  const [rows, setRows] = useState<ProjectRow[] | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [visit, setVisit] = useState(0);
  const [moving, setMoving] = useState<Side | undefined>(undefined);
  const reload = useCallback(() => setVisit((n) => n + 1), []);

  useEffect(() => {
    void transfers.laptops().then(setLaptops, () => setLaptops([]));
    return () => transfers.done();
  }, [transfers]);

  const onScreen = machineId !== null && !isThisPhone(machineId) ? machineId : undefined;
  // The one that answers, when this phone is paired with several.
  const [answering] = useState(() => transfers.where.get().laptop?.id);
  const laptop =
    laptops?.find((entry) => entry.id === (chosen ?? onScreen ?? answering)) ?? laptops?.[0];
  // Counts what has finished: both sides have changed by then.
  const settled = Object.keys(state.outcomes).length;

  // biome-ignore lint/correctness/useExhaustiveDependencies: `visit` and `settled` read again.
  useEffect(() => {
    if (laptop === undefined) return;
    let cancelled = false;
    setFailed(false);
    loadPhoneProjects(transfers.deps(laptop.id)).then(
      (next) => {
        if (!cancelled) setRows(next);
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [transfers, laptop?.id, visit, settled]);

  const unsent = rows === undefined ? [] : unsentWork(rows);
  const canMove = rows?.some((row) => row.canMove) === true;
  // An older laptop knows only copying.
  const old = !canMove && rows?.some((row) => row.level !== "live") === true;

  return (
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {laptop !== undefined && <MoveArrow from="laptop" laptop={laptop.name} />}
      <Text style={styles.meta}>{t(language, "copies.background")}</Text>
      {laptops?.length === 0 && <Text style={styles.line}>{t(language, "copies.needLaptop")}</Text>}
      {laptops !== undefined && laptops.length > 1 && (
        <View style={styles.row}>
          {laptops.map((entry) => (
            <Button
              key={entry.id}
              label={entry.name}
              selected={entry.id === laptop?.id}
              onPress={() => {
                setRows(undefined);
                setChosen(entry.id);
              }}
            />
          ))}
        </View>
      )}
      {laptop !== undefined && rows === undefined && !failed && (
        <View style={styles.row}>
          <ActivityIndicator color={theme.colors.accentText} />
          <Text style={styles.meta}>{t(language, "copies.loading")}</Text>
        </View>
      )}
      {failed && <Text style={styles.error}>{t(language, "copies.unreachable")}</Text>}
      {laptop !== undefined && (rows !== undefined || failed) && (
        <Button label={t(language, "copies.refresh")} onPress={reload} />
      )}
      {rows?.length === 0 && <Text style={styles.line}>{t(language, "copies.none")}</Text>}
      {old && <Text style={styles.meta}>{t(language, "move.oldLaptop")}</Text>}
      {rows !== undefined &&
        (["phone", "laptop"] as const).map(
          (to) =>
            movable(rows, to).length > 1 && (
              <Button
                key={to}
                label={t(language, to === "phone" ? "move.allToPhone" : "move.allToLaptop")}
                onPress={() => setMoving(to)}
              />
            ),
        )}
      {laptop !== undefined && rows !== undefined && moving !== undefined && (
        <MoveSheet
          transfers={transfers}
          laptop={laptop}
          projects={movable(rows, moving).map((row) => row.project)}
          to={moving}
          onClose={() => setMoving(undefined)}
        />
      )}
      {laptop !== undefined && !canMove && unsent.length > 0 && (
        <Button
          tone="primary"
          label={t(language, "copies.sendAll")}
          onPress={() =>
            void transfers.queue.add(unsent.map((row) => projectJob(laptop, row.project, "phone")))
          }
        />
      )}
      {laptop !== undefined &&
        rows?.map((row) => (
          <ProjectCard
            key={`${laptop.id}/${row.project}`}
            transfers={transfers}
            state={state}
            laptop={laptop}
            row={row}
            reload={reload}
          />
        ))}
      {machineId !== null && isThisPhone(machineId) && (
        <Button label={t(language, "github.add")} onPress={() => router.push("/add-github")} />
      )}
      {laptop !== undefined && (
        <SecretsSection key={laptop.id} secrets={transfers.secrets} laptopId={laptop.id} />
      )}
    </ScrollView>
  );
}
