import type { Message } from "./room-log.js";
import type { WebAssets } from "./web.js";

// biome-ignore lint/suspicious/noExplicitAny: the Rooms interface is implemented by pass-through.
export type Rooms = Record<string, (...args: any[]) => Promise<any>>;
export function handleRequest(
  request: Request,
  rooms: Rooms,
  teamsJson: string | undefined,
  origin: string,
  assets: WebAssets,
): Promise<Response | null>;
export function matchSocketPath(
  url: URL,
): { team: string; roomId: string; since: number | null } | null;
export function roomKey(team: string, roomId: string): string;
export function formatPush(roomId: string, message: Message): string;
export function formatCatchUp(roomId: string, since: number | null, lastSeq: number): string | null;
export function formatClosed(roomId: string): string;
// biome-ignore lint/suspicious/noExplicitAny: pass-through helpers.
export function listTeamRooms(log: any, team: string, expiryDays: number): unknown;
// biome-ignore lint/suspicious/noExplicitAny: pass-through helpers.
export function describeRoom(log: any, key: string, expiryDays: number, listeners: number): unknown;
