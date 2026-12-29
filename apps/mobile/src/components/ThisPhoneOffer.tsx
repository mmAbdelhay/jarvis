// The one unobtrusive offer under the status bar: This phone while the laptop does not answer,
// and the laptop again once it does (this-phone-offer.ts).
import { useEffect, useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { clientPlatformFor } from "@/lib/client-platform";
import { realClock } from "@/lib/clock";
import type { ConnectionStore } from "@/lib/connection-store";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import type { MachineId } from "@/lib/machine-index";
import { probeMachine } from "@/lib/machine-probe";
import type { MachineSessions } from "@/lib/machine-sessions";
import { machineStore } from "@/lib/machine-store-instance";
import { iosNamedTransport, nativeTransport } from "@/lib/native-transport";
import { systemTransportFor } from "@/lib/system-transport";
import { theme } from "@/lib/theme";
import { THIS_PHONE_ID, isThisPhone } from "@/lib/this-phone";
import { useThisPhoneState } from "@/lib/this-phone-context";
import { downSince, offerFor, offerMemory } from "@/lib/this-phone-offer";
import { createAppTransport } from "@/lib/trust-routing-transport";

const TICK_MS = 5_000;
const RETURN_PROBE_MS = 30_000;

const PLATFORM = clientPlatformFor(Platform.OS);
const transport = createAppTransport(PLATFORM, {
  pin: nativeTransport,
  system: Platform.OS === "ios" ? iosNamedTransport : systemTransportFor(PLATFORM),
});

export type Offer = { text: string; action: string; onAction(): void; onDismiss(): void };

export function useThisPhoneOffer(input: {
  store: ConnectionStore;
  machineId: MachineId | null;
  sessions: Pick<MachineSessions, "switchTo">;
}): Offer | undefined {
  const { store, machineId, sessions } = input;
  const language = useLanguage();
  const phone = useThisPhoneState();
  const [connection, setConnection] = useState(store.get().state);
  const [since, setSince] = useState<number | undefined>(undefined);
  const [now, setNow] = useState(Date.now());
  const [returnOnline, setReturnOnline] = useState(false);
  const [, setDismissals] = useState(0);
  const supported = phone !== undefined;

  useEffect(() => {
    setConnection(store.get().state);
    return store.subscribe((view) => setConnection(view.state));
  }, [store]);

  useEffect(() => {
    if (!supported) return;
    setSince((current) => downSince(current, connection, Date.now()));
    if (connection === "open" && !isThisPhone(machineId)) offerMemory.dismissed = false;
  }, [supported, connection, machineId]);

  useEffect(() => {
    if (!supported || since === undefined) return;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [supported, since]);

  const returnTo = offerMemory.returnTo;
  // biome-ignore lint/correctness/useExhaustiveDependencies: offerMemory outlives the trees, and the probing follows what it holds.
  useEffect(() => {
    if (returnTo !== undefined && returnTo === machineId) offerMemory.returnTo = undefined;
    if (!supported || !isThisPhone(machineId) || returnTo === undefined) return;
    let cancelled = false;
    const probe = async () => {
      const record = (await machineStore.load(returnTo).catch(() => undefined))?.record;
      if (record === undefined) return;
      const answer = await probeMachine({ transport, clock: realClock }, record);
      if (!cancelled) setReturnOnline(answer === "online");
    };
    void probe();
    const timer = setInterval(() => void probe(), RETURN_PROBE_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [supported, machineId, returnTo]);

  if (phone === undefined) return undefined;
  const offer = offerFor({
    activeId: machineId,
    now,
    since,
    phoneReady: phone.paired && phone.linux.status === "running",
    returnTo,
    returnOnline,
    dismissed: offerMemory.dismissed,
  });
  if (offer === undefined) return undefined;
  return {
    text: t(language, offer === "switch" ? "thisPhone.offerSwitch" : "thisPhone.offerBack"),
    action: t(
      language,
      offer === "switch" ? "thisPhone.offerSwitchAction" : "thisPhone.offerBackAction",
    ),
    onAction() {
      if (offer === "switch") {
        offerMemory.returnTo = machineId ?? undefined;
        void sessions.switchTo(THIS_PHONE_ID);
      } else if (returnTo !== undefined) {
        offerMemory.returnTo = undefined;
        void sessions.switchTo(returnTo);
      }
    },
    onDismiss() {
      offerMemory.dismissed = true;
      setDismissals((n) => n + 1);
    },
  };
}

export function ThisPhoneOfferBanner({ offer, topInset }: { offer: Offer; topInset: number }) {
  const language = useLanguage();
  return (
    <View style={[styles.banner, { paddingTop: topInset + theme.spacing.xs }]}>
      <Text style={styles.text}>{offer.text}</Text>
      <Pressable accessibilityRole="button" onPress={offer.onAction} style={styles.button}>
        <Text style={styles.action}>{offer.action}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={offer.onDismiss} style={styles.button}>
        <Text style={styles.dismiss}>{t(language, "thisPhone.offerDismiss")}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    columnGap: theme.spacing.md,
    paddingBottom: theme.spacing.xs,
    paddingHorizontal: theme.spacing.md,
    backgroundColor: theme.colors.surfaceAlt,
    borderBottomWidth: 1,
    borderBottomColor: theme.colors.border,
  },
  text: { color: theme.colors.text, ...theme.type.meta },
  button: { minHeight: 44, justifyContent: "center" },
  action: { color: theme.colors.primary, ...theme.type.button },
  dismiss: { color: theme.colors.textMuted, ...theme.type.button },
});
