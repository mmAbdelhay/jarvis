// What a screen needs of where.ts: the machine on screen, the other one, and what runs there.
// Undefined on a phone with no Linux of its own, where every screen stays as it was.
import { useEffect, useState } from "react";
import type { RpcClient } from "./rpc-client";
import type { SessionRowView } from "./sessions-store";
import type { TerminalOpenOutcome } from "./terminal-open";
import { type Language, t } from "./i18n";
import { paneRoute } from "./pane-attention";
import { useMachineId } from "./rpc-context";
import { isThisPhone } from "./this-phone";
import { useThisPhoneState } from "./this-phone-context";
import type { Side } from "./transfer";
import type { AppTransfers } from "./transfers-app";
import { useTransfers } from "./transfers-context";
import { type SideWork, type WhereView, sidesOf } from "./where";

export type WhereHere = {
  here: Side;
  there: Side;
  view: WhereView;
  /** The other machine's last word; undefined before it has answered once. */
  other: SideWork | undefined;
  /** Its agents and tabs may no longer be so. */
  old: boolean;
  transfers: AppTransfers;
  sidesOf(project: string): Side[];
  /** Switches to the other machine and shows that session or terminal. */
  open(row: Pick<SessionRowView, "id" | "origin" | "terminalPaneKey">): void;
  openTab(tabId: string): void;
  openProject(project: string): void;
  /** A new terminal in a project of the other machine, then shown there. */
  start(project: string): Promise<TerminalOpenOutcome>;
  /** For a small request to the other machine. */
  client: Pick<RpcClient, "call">;
};

export function useWhere(): WhereHere | undefined {
  const transfers = useTransfers();
  const phone = useThisPhoneState();
  const machineId = useMachineId();
  const on = transfers !== undefined && phone?.paired === true && machineId !== null;
  const [view, setView] = useState<WhereView>(() => transfers?.where.get() ?? { sides: {} });
  useEffect(() => {
    if (!on || transfers === undefined) return;
    setView(transfers.where.get());
    return transfers.where.subscribe(setView);
  }, [on, transfers]);
  if (!on || transfers === undefined) return undefined;
  const here: Side = isThisPhone(machineId) ? "phone" : "laptop";
  const there: Side = here === "phone" ? "laptop" : "phone";
  // A laptop just switched to may not be the one read last.
  const known = here === "phone" || view.laptop?.id === machineId || view.laptop === undefined;
  const shown = known ? view : { sides: { phone: view.sides.phone } as WhereView["sides"] };
  const go = (href: Parameters<AppTransfers["openThere"]>[1]): void => {
    const target = transfers.machineOn(there);
    if (target !== undefined) void transfers.openThere(target, href);
  };
  const openTab = (tabId: string): void =>
    go({ pathname: "/terminal/[paneKey]", params: { paneKey: tabId, tabId } });
  return {
    here,
    there,
    view: shown,
    other: shown.sides[there],
    old: shown.sides[there]?.reachable === false,
    transfers,
    sidesOf: (project) => sidesOf(shown, project),
    open(row) {
      if (row.terminalPaneKey !== undefined) go(paneRoute(row.terminalPaneKey));
      else if (row.origin !== "external") {
        go({ pathname: "/session/[id]", params: { id: row.id } });
      }
    },
    openTab,
    openProject: (project) => go({ pathname: "/workspace", params: { project } }),
    async start(project) {
      const outcome = await transfers.openTerminalOn(there, project);
      if (outcome.ok) openTab(outcome.tabId);
      return outcome;
    },
    client: transfers.clientOn(there),
  };
}

/** "as of 14:05", for a machine that no longer answers. */
export function asOf(language: Language, where: WhereHere): string | undefined {
  if (!where.old || where.other === undefined) return undefined;
  const when = new Date(where.other.seenAt).toLocaleTimeString(language, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return t(language, "where.lastSeen", { when });
}
