// "This phone": the phone's own Linux, from installing it
// to removing it. Decisions live in this-phone-controller.ts and this-phone-view.ts; this file is
// layout and wiring.
import { useFocusEffect, useRouter } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { ActionSheet } from "@/components/ActionSheet";
import { AppSwitch } from "@/components/AppSwitch";
import { CableSetupCard } from "@/components/CableSetupCard";
import { DatabaseLogin } from "@/components/DatabaseLogin";
import { ScreenHeader } from "@/components/ScreenHeader";
import { afterSheet } from "@/components/Sheet";
import { ThisPhoneParts } from "@/components/ThisPhoneParts";
import { ThisPhonePacks } from "@/components/ThisPhonePacks";
import { PhoneProjectsLink } from "@/components/WorkTransfers";
import { WidePanel } from "@/components/WidePanel";
import { WideShell } from "@/components/WideShell";
import { useCableSetup } from "@/lib/cable-setup-context";
import { dialogs } from "@/lib/dialog";
import { type MessageKey, t } from "@/lib/i18n";
import type { ImageSpec, PhoneService, PhoneUsage } from "@/lib/jarvis-phone";
import { useLanguage } from "@/lib/language-context";
import { useMachineSessions } from "@/lib/machine-context";
import { useAuthSession, useConnectionStore, useMachineId } from "@/lib/rpc-context";
import { theme } from "@/lib/theme";
import { THIS_PHONE_ID, isThisPhone } from "@/lib/this-phone";
import { type PickedManifest, fetchImage, pickImage, pickManifest } from "@/lib/this-phone-app";
import { useThisPhone, useThisPhoneState } from "@/lib/this-phone-context";
import type { ThisPhoneController, ThisPhoneState } from "@/lib/this-phone-controller";
import { subscribeDevInstall, takeDevInstall } from "@/lib/this-phone-dev";
import { gigabytes, primaryAction, serviceLabel, statusKey } from "@/lib/this-phone-view";
import { servicesUnlocked } from "@/lib/unlock-screen";
import { useLayoutClass } from "@/lib/use-layout-class";

export default function ThisPhoneRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "thisPhone.screenTitle")}>
        <ThisPhoneScreen />
      </WidePanel>
    </WideShell>
  );
}

function ThisPhoneScreen() {
  const language = useLanguage();
  const router = useRouter();
  const wide = useLayoutClass().kind === "wide";
  const controller = useThisPhone();
  const state = useThisPhoneState();
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/");
  }, [router]);

  // The test build's install link, whether it opened this screen or found it open.
  useEffect(() => {
    if (controller === undefined) return;
    const take = () => {
      const install = takeDevInstall();
      if (install === undefined) return;
      const how = { unattended: true };
      if (install.pack === undefined) void controller.setUp(install.image, how);
      else void controller.addPack(install.pack, install.image, how);
    };
    take();
    return subscribeDevInstall(take);
  }, [controller]);

  return (
    <View style={styles.root}>
      {!wide && <ScreenHeader title={t(language, "thisPhone.screenTitle")} onBack={leave} />}
      {controller !== undefined && state !== undefined && (
        <Body controller={controller} state={state} />
      )}
    </View>
  );
}

function Button(props: {
  label: string;
  onPress(): void;
  tone?: "primary" | "danger";
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: props.disabled === true }}
      disabled={props.disabled}
      onPress={props.onPress}
      style={[
        styles.button,
        props.tone === "primary" && styles.buttonPrimary,
        props.tone === "danger" && styles.buttonDanger,
        props.disabled === true && styles.disabled,
      ]}
    >
      <Text
        style={[
          styles.buttonText,
          props.tone === "primary" && styles.buttonPrimaryText,
          props.tone === "danger" && styles.buttonDangerText,
        ]}
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function Body({ controller, state }: { controller: ThisPhoneController; state: ThisPhoneState }) {
  const language = useLanguage();
  const router = useRouter();
  const sessions = useMachineSessions();
  const onThisPhone = isThisPhone(useMachineId());
  const { linux, busy } = state;
  const action = primaryAction(state);
  const running = linux.status === "running";
  const addingPack = linux.status === "installing" && linux.pack !== undefined;
  const installed =
    linux.status !== "not-installed" && (linux.status !== "installing" || addingPack);
  const [updating, setUpdating] = useState(false);
  const [removing, setRemoving] = useState(false);
  const { setup: cable, state: cabled } = useCableSetup();
  const [byHand, setByHand] = useState(false);

  // What is paired and saved can change while another screen is up.
  useFocusEffect(
    useCallback(() => {
      void controller.load();
    }, [controller]),
  );

  const remove = (deleteWork: boolean) =>
    dialogs.confirm({
      title: t(language, deleteWork ? "thisPhone.removeDelete" : "thisPhone.removeKeep"),
      message: t(language, deleteWork ? "thisPhone.removeDeleteBody" : "thisPhone.removeKeepBody"),
      cancelText: t(language, "common.cancel"),
      confirmText: t(language, "common.ok"),
      destructive: true,
      onConfirm: () => void controller.remove({ deleteWork }),
    });

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
    >
      <View style={styles.card}>
        <View style={styles.row}>
          <View
            style={[
              styles.dot,
              { backgroundColor: running ? theme.colors.success : theme.colors.disabledDot },
            ]}
          />
          <Text style={styles.cardTitle}>Debian · arm64</Text>
          <Text style={styles.tag}>{t(language, statusKey(state))}</Text>
          {busy !== undefined && busy !== "installing" && (
            <ActivityIndicator color={theme.colors.accentText} />
          )}
        </View>
        {linux.status !== "not-installed" &&
          linux.status !== "unsupported" &&
          linux.version !== null && (
            <Text style={styles.meta}>
              {t(language, "thisPhone.installed", { version: linux.version })}
            </Text>
          )}
        <Text style={styles.meta}>
          {t(language, installed ? "thisPhone.battery" : "thisPhone.intro")}
        </Text>
        <Text style={styles.meta}>{t(language, "thisPhone.protection")}</Text>
        {(busy === "waking" || busy === "preparing") && (
          <Text style={styles.meta} accessibilityLiveRegion="polite">
            {t(language, busy === "waking" ? "thisPhone.wakeHint" : "thisPhone.prepareHint")}
          </Text>
        )}
      </View>

      {state.failure !== undefined && (
        <View style={[styles.card, styles.failed]}>
          <Text style={styles.error}>{t(language, state.failure.key)}</Text>
          {state.failure.detail !== undefined && state.failure.detail !== "" && (
            <Text style={styles.detail} selectable>
              {state.failure.detail}
            </Text>
          )}
          <Button label={t(language, "common.retry")} onPress={() => void controller.retry()} />
        </View>
      )}

      {/* Android stopped or crashed it, with no step of ours to say so. */}
      {state.failure === undefined && linux.status === "failed" && linux.reason !== "" && (
        <Text style={styles.detail} selectable>
          {linux.reason}
        </Text>
      )}

      {linux.status === "installing" && !addingPack && (
        <Progress controller={controller} state={linux} />
      )}

      {cable !== undefined && (
        <CableSetupCard setup={cable} state={cabled} fresh={action === "install"} />
      )}
      {action === "install" && cable !== undefined && !byHand && cabled.step === "none" && (
        <Button label={t(language, "cable.byHand")} onPress={() => setByHand(true)} />
      )}
      {action === "install" && (cable === undefined || byHand) && (
        <ImagePicker
          label={t(language, "thisPhone.install")}
          saved={state.image}
          onInstall={(image) => void controller.setUp(image)}
        />
      )}
      {action === "continue" && (
        <Button
          tone="primary"
          label={t(language, "thisPhone.continue")}
          onPress={() => void controller.setUp()}
        />
      )}
      {action === "start" && (
        <Button
          tone="primary"
          label={t(
            language,
            linux.status === "stopped" && linux.saved === true
              ? "thisPhone.goOn"
              : "thisPhone.start",
          )}
          onPress={() => void controller.start()}
        />
      )}
      {state.paired && running && !onThisPhone && (
        <Button
          tone="primary"
          label={t(language, "thisPhone.open")}
          onPress={() => void sessions.switchTo(THIS_PHONE_ID)}
        />
      )}
      {action === "stop" && (
        <Button label={t(language, "thisPhone.stop")} onPress={() => void controller.stop()} />
      )}

      {state.paired && running && (
        <ThisPhoneParts
          controller={controller}
          state={state}
          progress={addingPack && <Progress controller={controller} state={linux} />}
        />
      )}

      <PhoneProjectsLink />
      {installed && (
        <Button label={t(language, "accounts.title")} onPress={() => router.push("/accounts")} />
      )}

      {installed && (
        <Services
          controller={controller}
          running={running}
          hasPacks={state.packs.installed.some((name) => name !== "browser")}
        />
      )}
      {installed && (
        <ThisPhonePacks
          controller={controller}
          state={state}
          progress={
            linux.status === "installing" && <Progress controller={controller} state={linux} />
          }
        />
      )}
      {installed && <Usage controller={controller} running={running} />}

      {busy === undefined && linux.status !== "installing" && (installed || state.paired) && (
        <View style={styles.card}>
          <Text style={styles.sectionTitle}>{t(language, "thisPhone.maintenance")}</Text>
          {installed && (
            <Button
              label={t(language, "thisPhone.update")}
              onPress={() => setUpdating((open) => !open)}
            />
          )}
          {installed && updating && (
            <ImagePicker
              label={t(language, "thisPhone.update")}
              onInstall={(image) => {
                setUpdating(false);
                void controller.update(image);
              }}
            />
          )}
          {installed && state.paired && (
            <Button
              label={t(language, "thisPhone.pairAgain")}
              onPress={() => void controller.repair()}
            />
          )}
          <Button
            tone="danger"
            label={t(language, "thisPhone.remove")}
            onPress={() => setRemoving(true)}
          />
        </View>
      )}
      <ActionSheet
        visible={removing}
        title={t(language, "thisPhone.remove")}
        onClose={() => setRemoving(false)}
        actions={[
          ...(installed
            ? [
                {
                  key: "keep",
                  label: t(language, "thisPhone.removeKeep"),
                  onPress: () => afterSheet(() => remove(false)),
                },
              ]
            : []),
          {
            key: "delete",
            label: t(language, "thisPhone.removeDelete"),
            onPress: () => afterSheet(() => remove(true)),
          },
        ]}
      />
    </ScrollView>
  );
}

function Progress({
  controller,
  state,
}: {
  controller: ThisPhoneController;
  state: Extract<ThisPhoneState["linux"], { status: "installing" }>;
}) {
  const language = useLanguage();
  const part = state.total === null ? undefined : Math.min(1, state.done / state.total);
  const percent = part === undefined ? undefined : Math.round(part * 100);
  return (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>
        {t(language, `thisPhone.phase.${state.phase}`)}
        {percent === undefined ? "" : ` · ${percent}%`}
      </Text>
      <View
        style={styles.track}
        accessibilityRole="progressbar"
        accessibilityValue={{ min: 0, max: 100, now: percent }}
      >
        <View style={[styles.fill, { flex: part ?? 0 }]} />
        <View style={{ flex: 1 - (part ?? 0) }} />
      </View>
      <Button
        label={t(language, "thisPhone.cancelInstall")}
        onPress={() => controller.cancelInstall()}
      />
    </View>
  );
}

/** An image comes from a manifest at an address, or from a manifest file and an image file. */
function ImagePicker(props: {
  label: string;
  saved?: ImageSpec;
  onInstall(image: ImageSpec): void;
}) {
  const language = useLanguage();
  const [address, setAddress] = useState("");
  const [manifest, setManifest] = useState<PickedManifest | undefined>(undefined);
  const [image, setImage] = useState<ImageSpec | undefined>(props.saved);
  const [problem, setProblem] = useState<MessageKey | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (props.saved !== undefined) setImage((current) => current ?? props.saved);
  }, [props.saved]);

  function answered(next: ImageSpec | "bad"): void {
    if (!mounted.current) return;
    setProblem(next === "bad" ? "thisPhone.badManifest" : undefined);
    if (next !== "bad") setImage(next);
  }

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t(language, "thisPhone.imageTitle")}</Text>
      <TextInput
        style={styles.input}
        value={address}
        onChangeText={setAddress}
        accessibilityLabel={t(language, "thisPhone.imageAddress")}
        placeholder={t(language, "thisPhone.imageAddress")}
        placeholderTextColor={theme.colors.textMuted}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
      />
      <Button
        label={t(language, "thisPhone.useAddress")}
        disabled={address.trim() === ""}
        onPress={() => void fetchImage(address).then(answered)}
      />
      <Button
        label={t(language, "thisPhone.pickManifest")}
        onPress={() =>
          void pickManifest().then((picked) => {
            if (!mounted.current || picked === undefined) return;
            setProblem(picked === "bad" ? "thisPhone.badManifest" : undefined);
            setManifest(picked === "bad" ? undefined : picked);
          })
        }
      />
      {manifest !== undefined && (
        <Button
          label={t(language, "thisPhone.pickImage")}
          onPress={() =>
            void pickImage(manifest).then((picked) => {
              if (picked !== undefined) answered(picked);
            })
          }
        />
      )}
      {problem !== undefined && <Text style={styles.error}>{t(language, problem)}</Text>}
      {(image ?? manifest) !== undefined && (
        <Text style={styles.meta}>
          {t(language, "thisPhone.chosen", { version: (image ?? manifest)?.version ?? "" })}
        </Text>
      )}
      <Button
        tone="primary"
        label={props.label}
        disabled={image === undefined}
        onPress={() => {
          if (image !== undefined) props.onInstall(image);
        }}
      />
    </View>
  );
}

function Usage({ controller, running }: { controller: ThisPhoneController; running: boolean }) {
  const language = useLanguage();
  const [usage, setUsage] = useState<PhoneUsage | undefined>(undefined);
  const [measuring, setMeasuring] = useState(false);
  const measure = useCallback(() => {
    setMeasuring(true);
    void controller.usage().then((next) => {
      setUsage(next);
      setMeasuring(false);
    });
  }, [controller]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: measures again on start and stop, as the memory in use is what changes.
  useEffect(() => measure(), [measure, running]);

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t(language, "thisPhone.usageTitle")}</Text>
      {measuring && <Text style={styles.meta}>{t(language, "thisPhone.measuring")}</Text>}
      <Text style={styles.line}>
        {t(language, "thisPhone.storage", { used: gigabytes(usage?.usedKb) })}
      </Text>
      <Text style={styles.line}>
        {t(language, "thisPhone.storageFree", { free: gigabytes(usage?.freeKb) })}
      </Text>
      <Text style={styles.line}>
        {t(language, "thisPhone.memory", {
          used: gigabytes(usage?.memoryKb),
          total: gigabytes(usage?.totalKb),
        })}
      </Text>
      <Button label={t(language, "thisPhone.measure")} disabled={measuring} onPress={measure} />
    </View>
  );
}

/** False while the app is locked, which this screen itself is not (unlock-screen.ts). */
function useServicesUnlocked(): boolean {
  const connection = useConnectionStore();
  const auth = useAuthSession();
  const read = useCallback(
    () => servicesUnlocked(connection.get().state, auth.get()),
    [connection, auth],
  );
  const [unlocked, setUnlocked] = useState(read);
  useEffect(() => {
    const update = () => setUnlocked(read());
    update();
    const offConnection = connection.subscribe(update);
    const offAuth = auth.subscribe(update);
    return () => {
      offConnection();
      offAuth();
    };
  }, [connection, auth, read]);
  return unlocked;
}

function Services({
  controller,
  running,
  hasPacks,
}: {
  controller: ThisPhoneController;
  running: boolean;
  hasPacks: boolean;
}) {
  const language = useLanguage();
  const router = useRouter();
  const sessions = useMachineSessions();
  const onThisPhone = isThisPhone(useMachineId());
  const connection = useConnectionStore();
  const unlocked = useServicesUnlocked();
  const [services, setServices] = useState<PhoneService[] | undefined>(undefined);
  const [changing, setChanging] = useState<{ name: string; on: boolean } | undefined>(undefined);
  const read = useCallback(async () => {
    setServices(await controller.services());
  }, [controller]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a start or stop changes what each service reports.
  useEffect(() => {
    void read();
  }, [read, running]);

  return (
    <View style={styles.card}>
      <Text style={styles.sectionTitle}>{t(language, "thisPhone.services")}</Text>
      {!hasPacks && !services?.length ? (
        <Text style={styles.meta}>{t(language, "thisPhone.noServices")}</Text>
      ) : (
        !running && <Text style={styles.meta}>{t(language, "thisPhone.servicesStopped")}</Text>
      )}
      {running && !unlocked && services !== undefined && services.length > 0 && (
        <>
          <Text style={styles.meta}>{t(language, "thisPhone.servicesLocked")}</Text>
          <Button
            label={t(language, "thisPhone.unlock")}
            onPress={() => {
              // A laptop that cannot be reached cannot unlock anything: This phone can.
              if (onThisPhone || connection.get().state === "locked") router.push("/unlock");
              else void sessions.switchTo(THIS_PHONE_ID);
            }}
          />
        </>
      )}
      {services?.map((service) => {
        const label = serviceLabel(service.name);
        const use = label.use === undefined ? [] : [t(language, label.use)];
        const memory = service.memoryKb === undefined ? [] : [gigabytes(service.memoryKb)];
        const about =
          changing?.name === service.name
            ? t(language, changing.on ? "thisPhone.starting" : "thisPhone.stopping")
            : [...use, String(service.port), ...memory].join(" · ");
        return (
          <View key={service.name}>
            <View style={styles.row}>
              <View style={styles.serviceText}>
                <Text style={styles.service}>{label.title}</Text>
                <Text style={styles.meta}>{about}</Text>
              </View>
              {changing?.name === service.name && (
                <ActivityIndicator color={theme.colors.accentText} />
              )}
              <AppSwitch
                accessibilityLabel={label.title}
                value={changing?.name === service.name ? changing.on : service.running}
                disabled={!running || !unlocked || changing !== undefined}
                onValueChange={(on) => {
                  setChanging({ name: service.name, on });
                  void controller.setService(service.name, on).then(async () => {
                    await read();
                    setChanging(undefined);
                  });
                }}
              />
            </View>
            {unlocked && <DatabaseLogin service={service} />}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: theme.colors.background },
  content: { padding: theme.spacing.gutter, gap: theme.spacing.md, paddingBottom: 40 },
  card: {
    gap: theme.spacing.sm,
    padding: theme.spacing.md,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.hairline,
    backgroundColor: theme.colors.surface,
  },
  failed: { borderColor: theme.colors.danger },
  row: { flexDirection: "row", alignItems: "center", gap: theme.spacing.sm, minHeight: 40 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  cardTitle: { flex: 1, color: theme.colors.text, ...theme.type.rowTitle },
  tag: { color: theme.colors.textSecondary, ...theme.type.chip },
  sectionTitle: { color: theme.colors.textMuted, ...theme.type.sectionLabel },
  meta: { color: theme.colors.textMuted, ...theme.type.meta },
  line: { color: theme.colors.text, ...theme.type.body },
  serviceText: { flex: 1, minWidth: 0 },
  service: { color: theme.colors.text, ...theme.type.rowTitle },
  detail: { color: theme.colors.textDim, ...theme.type.mono },
  error: { color: theme.colors.danger, ...theme.type.body },
  input: {
    minHeight: 48,
    color: theme.colors.text,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: theme.radius.control,
    paddingHorizontal: theme.spacing.md,
  },
  button: {
    minHeight: 48,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing.md,
  },
  buttonPrimary: { backgroundColor: theme.colors.primary, borderColor: theme.colors.primary },
  buttonDanger: { borderColor: theme.colors.danger },
  buttonText: { color: theme.colors.textSecondary, ...theme.type.button },
  buttonPrimaryText: { color: theme.colors.primaryText },
  buttonDangerText: { color: theme.colors.danger },
  disabled: { opacity: 0.5 },
  track: {
    flexDirection: "row",
    height: 8,
    borderRadius: 4,
    overflow: "hidden",
    backgroundColor: theme.colors.surfaceAlt,
  },
  fill: { backgroundColor: theme.colors.accent },
});
