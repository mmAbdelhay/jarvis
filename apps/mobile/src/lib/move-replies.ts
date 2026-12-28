// The `move:*` answers (packages/wire/src/work-move.ts), read field by field like copy-replies.ts.
import { body, count, reader, string, strings, time } from "./copy-replies";
import type { Side } from "./transfer";

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const STATES = ["idle", "busy", "question"] as const;
export type AgentState = (typeof STATES)[number];

const list = (value: unknown) => (Array.isArray(value) ? value.map(body) : []);

export type Held = { id: string; branch: string; head: string; work: string | null };

export const readHeld = reader<Held>((raw) => {
  const { id, branch, head, work } = raw;
  if (typeof id !== "string" || typeof branch !== "string") return undefined;
  if (typeof head !== "string" || !SHA.test(head)) return undefined;
  if (work !== null && (typeof work !== "string" || !SHA.test(work))) return undefined;
  return { id, branch, head, work };
});

export type Landed =
  | { result: "landed"; branch: string; saved: boolean; review: string[] }
  | { result: "both"; why: string };

export const readLanded = reader<Landed>((raw) => {
  if (raw.result === "both") return { result: "both", why: string(raw.why) };
  if (raw.result !== "landed") return undefined;
  return {
    result: "landed",
    branch: string(raw.branch),
    saved: typeof raw.saved === "string",
    review: strings(raw.review),
  };
});

export const readSettled = reader<{ cleared: boolean; why?: string; open: string[] }>((raw) => ({
  cleared: raw.cleared === true,
  ...(typeof raw.why === "string" ? { why: raw.why } : {}),
  open: strings(raw.open),
}));

export type Place = { here: boolean; device: string; at: number };
export type Kept = {
  id: string;
  branch: string;
  kind: "saved" | "moved";
  files: number;
  at: number;
};

function place(value: unknown): Place | null {
  const raw = body(value);
  return typeof raw.here === "boolean"
    ? { here: raw.here, device: string(raw.device), at: count(raw.at) }
    : null;
}

const kept = (value: unknown): Kept[] =>
  list(value).flatMap((raw) =>
    typeof raw.id === "string"
      ? [
          {
            id: raw.id,
            branch: string(raw.branch),
            kind: raw.kind === "saved" ? ("saved" as const) : ("moved" as const),
            files: count(raw.files),
            at: count(raw.at),
          },
        ]
      : [],
  );

export type MoveChat = { sessionId: string; summary: string; updatedAt: number };

export type Preview = {
  exists: boolean;
  branch: string | null;
  files: string[];
  /** Everything that stays: settings files, by name. */
  stays: string[];
  chats: MoveChat[];
  agent: AgentState;
  elsewhere: number;
};

export const readPreview = reader<Preview>((raw) => ({
  exists: raw.exists === true,
  branch: typeof raw.branch === "string" ? raw.branch : null,
  files: strings(raw.files),
  stays: [...new Set([...strings(raw.left), ...strings(raw.ignoredFiles)])],
  chats: list(raw.chats).flatMap((chat) =>
    typeof chat.sessionId === "string"
      ? [
          {
            sessionId: chat.sessionId,
            summary: string(chat.summary),
            updatedAt: time(chat.updatedAt),
          },
        ]
      : [],
  ),
  agent: STATES.find((state) => state === raw.agent) ?? "idle",
  elsewhere: count(raw.elsewhere),
}));

export type OverviewRow = { project: string; place: Place | null; kept: Kept[] };

/** `name`: what the machine calls itself; empty from an older Jarvis. */
export const readOverview = reader<{ name: string; projects: OverviewRow[] }>((raw) => ({
  name: string(raw.name).trim(),
  projects: list(raw.projects).flatMap((row) =>
    typeof row.project === "string"
      ? [{ project: row.project, place: place(row.place), kept: kept(row.kept) }]
      : [],
  ),
}));

export const readRestored = reader<{ branch: string }>((raw) => ({ branch: string(raw.branch) }));

export type Ask = {
  id: string;
  project: string;
  to: Side;
  chats: string[] | undefined;
  beside: boolean;
};

export const readAsks = reader<{ asks: Ask[] }>((raw) => ({
  asks: list(raw.asks).flatMap((ask) =>
    typeof ask.id === "string" &&
    typeof ask.project === "string" &&
    (ask.to === "phone" || ask.to === "laptop")
      ? [
          {
            id: ask.id,
            project: ask.project,
            to: ask.to,
            chats: Array.isArray(ask.chats) ? strings(ask.chats) : undefined,
            beside: ask.beside === true,
          },
        ]
      : [],
  ),
}));
