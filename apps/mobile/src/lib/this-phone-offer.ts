// When to offer This phone in place of a laptop that does not answer, and the laptop again once
// it does. Only ever an offer: nothing here switches.

import type { MachineId } from "./machine-index";
import type { ClientState } from "./rpc-client";
import { isThisPhone } from "./this-phone";

/** Long enough to ride out a lift or a change of network. */
export const OFFER_AFTER_MS = 30_000;

/** When the current outage began. A retry's own states do not restart the count. */
export function downSince(
  since: number | undefined,
  state: ClientState,
  now: number,
): number | undefined {
  if (state === "reconnecting" || state === "closed") return since ?? now;
  if (state === "connecting" || state === "authenticating") return since;
  return undefined;
}

export function offerFor(input: {
  activeId: MachineId | null;
  now: number;
  since: number | undefined;
  phoneReady: boolean;
  /** The laptop left through the offer. */
  returnTo: MachineId | undefined;
  returnOnline: boolean;
  dismissed: boolean;
}): "switch" | "back" | undefined {
  if (input.dismissed || input.activeId === null) return undefined;
  if (isThisPhone(input.activeId)) {
    return input.returnTo !== undefined && input.returnOnline ? "back" : undefined;
  }
  const long = input.since !== undefined && input.now - input.since >= OFFER_AFTER_MS;
  return long && input.phoneReady ? "switch" : undefined;
}

export type OfferMemory = { returnTo?: MachineId; dismissed: boolean };

/** Lives above the machines' trees, as a switch remounts everything under them. */
export const offerMemory: OfferMemory = { dismissed: false };
