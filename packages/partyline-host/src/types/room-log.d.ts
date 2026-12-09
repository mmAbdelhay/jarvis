// Partyline ships TypeScript sources with no package entry point or types. tsconfig `paths` points
// the core imports here, so tsc never type-checks partyline's own files; esbuild and vitest read the
// real .ts. Only what this package touches is declared.
export type SqlValue = string | number | null;
export type Message = { seq: number; at: string; sender: string; text: string };
export class RoomLog {
  constructor(sql: { all: <Row>(query: string, ...params: SqlValue[]) => Row[] });
  open(key: string): void;
  exists(key: string): boolean;
  isClosed(key: string): boolean;
  lastSeq(key: string): number;
  rooms(): string[];
  expired(now: Date, days: number): string[];
  delete(key: string): void;
  close(key: string): { alreadyClosed: boolean };
  expiresAt(key: string, days: number): Date;
  post(key: string, sender: string, text: string): Message;
  read(key: string, since: number, limit: number): Message[];
  noticeOverdue(key: string): Message[];
  // The task methods are passed straight through to the Rooms interface.
  // biome-ignore lint/suspicious/noExplicitAny: partyline's own task types are not mirrored.
  [method: string]: any;
}
