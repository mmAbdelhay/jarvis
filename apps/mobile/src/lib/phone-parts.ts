// What "Build your phone" on the laptop chose, as this phone's core tells it, beside the packs the
// app itself puts in.
import {
  type OwnPackage,
  type OwnPartState,
  PHONE_PACKS,
  type PhonePack,
  isOwnPackage,
} from "@jarvis/wire";
import type { Read } from "./copy-replies";

export type PhoneParts = {
  key: string;
  accepted: boolean;
  packs: PhonePack[];
  own: { package: OwnPackage; state: OwnPartState }[];
};

const STATES: readonly unknown[] = ["waiting", "installing", "installed", "failed"];
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};

export const readPhoneParts: Read<{ parts: PhoneParts }> = (value) => {
  const { key, accepted, list, own } = record(value);
  if (typeof key !== "string") return { ok: false, reason: "failed", text: "" };
  const { packs } = record(list);
  return {
    ok: true,
    parts: {
      key,
      accepted: accepted === true,
      packs: PHONE_PACKS.filter((pack) => Array.isArray(packs) && packs.includes(pack)),
      own: (Array.isArray(own) ? own : []).flatMap((entry) => {
        const { package: name, state } = record(entry);
        return isOwnPackage(name) && STATES.includes(state)
          ? [{ package: name, state: state as OwnPartState }]
          : [];
      }),
    },
  };
};

export const readAccepted: Read<{ accepted: boolean }> = (value) => ({
  ok: true,
  accepted: record(value).ok === true,
});

export type PartRow = { id: string; pack?: PhonePack; name?: string; state: OwnPartState };

export function partRows(
  parts: PhoneParts,
  packs: { installed: readonly string[]; adding?: string },
): PartRow[] {
  return [
    ...parts.packs.map((pack) => ({
      id: `pack:${pack}`,
      pack,
      state: packs.installed.includes(pack)
        ? ("installed" as const)
        : packs.adding === pack
          ? ("installing" as const)
          : ("waiting" as const),
    })),
    ...parts.own.map(({ package: { from, name }, state }) => ({
      id: `${from}:${name}`,
      name,
      state,
    })),
  ];
}

/** The phone's own installs go on by themselves, whatever the packs still need. */
export const ownBusy = (parts: PhoneParts) =>
  parts.accepted && parts.own.some(({ state }) => state === "installing" || state === "waiting");

/** "packs": said yes to, but not in this image, as after an update. Only the app adds those. */
export function partsStep(parts: PhoneParts, rows: readonly PartRow[]) {
  if (rows.length === 0) return "none" as const;
  if (!parts.accepted) return "ask" as const;
  if (rows.some((row) => row.pack !== undefined && row.state === "waiting")) {
    return "packs" as const;
  }
  if (rows.some((row) => row.state === "installing" || row.state === "waiting")) {
    return "working" as const;
  }
  return rows.some((row) => row.state === "failed") ? ("failed" as const) : ("done" as const);
}
