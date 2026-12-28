// What the copies between laptop and phone need from each machine's tree: carrying on after a
// restart or a lost connection, showing a sign-in terminal once This phone is on screen, the one
// quiet offer, and the way into "Projects on this phone".
import { type Href, useRouter } from "expo-router";
import { useEffect, useState } from "react";
import { NavRow } from "@/components/NavRow";
import type { Offer } from "@/components/ThisPhoneOffer";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import type { MachineId } from "@/lib/machine-index";
import { unsentWork } from "@/lib/phone-projects";
import type { RpcClient } from "@/lib/rpc-client";
import { isThisPhone } from "@/lib/this-phone";
import { useThisPhoneState } from "@/lib/this-phone-context";
import { useTransfers } from "@/lib/transfers-context";
import { openWorkspaceTab, terminalTargetFromElsewhere } from "@/lib/workspace-tabs";

function useOpen(client: RpcClient): boolean {
  const [open, setOpen] = useState(client.state() === "open");
  useEffect(() => {
    setOpen(client.state() === "open");
    return client.onState((state) => setOpen(state === "open"));
  }, [client]);
  return open;
}

/** Rendered after `Stack` (see ScopeRouteEffects): it navigates. */
export function WorkTransferEffects(props: { client: RpcClient; machineId: MachineId | null }) {
  const { client, machineId } = props;
  const transfers = useTransfers();
  const router = useRouter();
  const open = useOpen(client);
  useEffect(() => {
    if (transfers === undefined || !open) return;
    void transfers.queue.resume();
    const route = machineId === null ? undefined : transfers.takeRoute(machineId);
    if (route !== undefined) router.push(route as Href);
    const pending = transfers.pendingTerminal;
    if (pending === undefined || pending.machineId !== machineId) return;
    transfers.pendingTerminal = undefined;
    openWorkspaceTab(router, terminalTargetFromElsewhere(pending.tabId));
  }, [transfers, open, machineId, router]);
  // The laptop's own "Move work" button: carried at once while it is on screen here.
  useEffect(() => {
    if (transfers === undefined || !open || machineId === null || isThisPhone(machineId)) return;
    void transfers.carryAsks(machineId);
    const stop = client.onPush("move:changed", () => void transfers.carryAsks(machineId));
    client.subscribe("move:changed");
    return () => {
      client.unsubscribe("move:changed");
      stop();
    };
  }, [transfers, client, open, machineId]);
  return null;
}

// Once per app run, and gone for good once dismissed.
const glanced = new Set<MachineId>();

export function useWorkOffer(client: RpcClient, machineId: MachineId | null): Offer | undefined {
  const transfers = useTransfers();
  const phone = useThisPhoneState();
  const language = useLanguage();
  const router = useRouter();
  const open = useOpen(client);
  const [text, setText] = useState<string | undefined>(undefined);
  const ready = phone?.paired === true && phone.linux.status === "running";

  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, when both can answer.
  useEffect(() => {
    if (transfers === undefined || !ready || !open || machineId === null) return;
    void (async () => {
      const laptop = isThisPhone(machineId) ? (await transfers.laptops())[0]?.id : machineId;
      if (laptop === undefined || glanced.has(laptop)) return;
      const rows = await transfers.glance(laptop);
      if (rows === undefined) return;
      glanced.add(laptop);
      const live = rows.find((row) => row.level === "live" && row.onPhone);
      const unsent = unsentWork(rows).length;
      if (live !== undefined) {
        setText(t(language, "copies.offerLive", { project: live.project }));
      } else if (unsent > 0) {
        setText(t(language, "copies.offerUnsent", { count: unsent }));
      }
    })();
  }, [transfers, ready, open, machineId]);

  if (text === undefined) return undefined;
  return {
    text,
    action: t(language, "copies.offerAction"),
    onAction() {
      setText(undefined);
      router.push("/phone-projects");
    },
    onDismiss: () => setText(undefined),
  };
}

export function PhoneProjectsLink() {
  const transfers = useTransfers();
  const phone = useThisPhoneState();
  const language = useLanguage();
  const router = useRouter();
  if (transfers === undefined || phone?.paired !== true) return null;
  return (
    <NavRow
      icon="smartphone"
      title={t(language, "copies.title")}
      description={t(language, "copies.linkDescription")}
      onPress={() => router.push("/phone-projects")}
    />
  );
}

/** On Home, under Projects: the way to "Move work" that is used every day. */
export function MoveWorkLink() {
  const transfers = useTransfers();
  const phone = useThisPhoneState();
  const language = useLanguage();
  const router = useRouter();
  if (transfers === undefined || phone?.paired !== true) return null;
  return (
    <NavRow
      icon="smartphone"
      title={t(language, "move.link")}
      description={t(language, "move.linkDescription")}
      onPress={() => router.push("/phone-projects")}
    />
  );
}
