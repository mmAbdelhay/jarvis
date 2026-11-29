import type { Message, RoomLog } from "./room-log.js";
import type { WebAssets } from "./web.js";

// Opaque stand-ins for partyline's task and room types, which this package only passes through.
type Opaque = Record<string, unknown>;
export type NewTask = Opaque;
export type Task = Opaque;
export type TaskChange = Opaque;
export type TaskEvent = Opaque;
export type RoomEntry = Opaque;
export type RoomDetail = Opaque;

// Mirrors `interface Rooms` in partyline src/core/app.ts. Diff it against the source on every SHA bump.
export interface Rooms {
  open(team: string, roomId: string): Promise<void>;
  post(team: string, roomId: string, sender: string, text: string): Promise<Message>;
  read(team: string, roomId: string, since: number, limit: number): Promise<Message[]>;
  lastSeq(team: string, roomId: string): Promise<number>;
  close(team: string, roomId: string): Promise<{ expiresAt: string; alreadyClosed: boolean }>;
  isClosed(team: string, roomId: string): Promise<boolean>;
  addTask(team: string, roomId: string, actor: string, task: NewTask): Promise<Task>;
  updateTask(
    team: string,
    roomId: string,
    actor: string,
    number: number,
    change: TaskChange,
  ): Promise<Task>;
  listTasks(team: string, roomId: string, includeConfirmed: boolean): Promise<Task[]>;
  getTask(
    team: string,
    roomId: string,
    number: number,
  ): Promise<{ task: Task; events: TaskEvent[]; earlier: number }>;
  listRooms(team: string): Promise<RoomEntry[]>;
  describeRoom(team: string, roomId: string): Promise<RoomDetail | null>;
}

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
export function listTeamRooms(log: RoomLog, team: string, expiryDays: number): RoomEntry[];
export function describeRoom(
  log: RoomLog,
  key: string,
  expiryDays: number,
  listeners: number,
): RoomDetail | null;
