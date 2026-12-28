// What copy:* and sessionCopy:* share: refusals as data, who may do what, and
// the argument checks. Both services run in the laptop's core and the phone's.
import {
  COPY_CHUNK_BASE64,
  type CopyFailure,
  type CopyRefusal,
  type CopyResult,
} from "@jarvis/wire";
import type { JarvisConfig } from "./config.js";
import type { Origin } from "./dispatch.js";
import { MESSAGES } from "./messages.js";
import { projectAccess } from "./project-access.js";

export type CopyContext = {
  language: "ar" | "en";
  /** True in the jarvisd of the phone's own Linux (JARVIS_PHONE=1). */
  isPhone: boolean;
  config(): Pick<JarvisConfig, "projects" | "access" | "registry">;
};

export class Refused extends Error {
  constructor(
    readonly reason: CopyRefusal,
    readonly extra: Partial<CopyFailure> = {},
  ) {
    super(reason);
  }
}

export function refuse(reason: CopyRefusal, extra?: Partial<CopyFailure>): never {
  throw new Refused(reason, extra);
}

/** Every answer is a CopyResult: the bridge would turn a throw into "internal". */
export async function answer<T extends object>(
  language: "ar" | "en",
  work: () => Promise<T>,
): Promise<CopyResult<T>> {
  try {
    return { ok: true, ...(await work()) };
  } catch (error) {
    const refused =
      error instanceof Refused
        ? error
        : new Refused("failed", { detail: error instanceof Error ? error.message : String(error) });
    return {
      ...refused.extra,
      ok: false,
      reason: refused.reason,
      text: MESSAGES.copyRefused(language, refused.reason),
      language,
    };
  }
}

export type Exclusive = <T>(project: string, work: () => Promise<T>) => Promise<T>;

/** One change to a project at a time. */
export function createExclusive(): Exclusive {
  const chains = new Map<string, Promise<unknown>>();
  return <T>(project: string, work: () => Promise<T>): Promise<T> => {
    const run = (chains.get(project) ?? Promise.resolve()).then(work, work);
    chains.set(
      project,
      run.catch(() => undefined),
    );
    return run;
  };
}

export const ownerOf = (origin: Origin): string =>
  origin.kind === "remote" ? origin.deviceId : "local";

/**
 * The laptop's levels bind a paired phone: reading a copy out needs `read`,
 * sending anything in needs `edit`. The phone's own core has no levels, and
 * takes things in only from its app.
 */
export function checkAccess(
  context: CopyContext,
  origin: Origin,
  project: string,
  need: "read" | "edit",
): void {
  if (context.isPhone) {
    if (need === "edit" && origin.kind !== "remote") refuse("not-allowed");
    return;
  }
  if (origin.kind !== "remote") return;
  const level = projectAccess(context.config(), project).phone;
  if (level === "live" || (need === "edit" && level === "read")) refuse("no-access");
}

export function projectName(value: unknown): string {
  if (
    typeof value !== "string" ||
    value.trim() === "" ||
    value.length > 128 ||
    value === "__proto__" ||
    /\p{Cc}/u.test(value)
  ) {
    refuse("invalid");
  }
  return value;
}

export function projectPath(context: CopyContext, project: string): string | undefined {
  const projects = context.config().projects;
  return Object.hasOwn(projects, project) ? projects[project] : undefined;
}

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) refuse("invalid");
  return value as Record<string, unknown>;
}

export function byteCount(value: unknown, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) refuse("invalid");
  if (value > max) refuse("too-large");
  return value;
}

export function text(value: unknown, max: number): string {
  if (typeof value !== "string" || value === "" || value.length > max) refuse("invalid");
  return value;
}

export function chunk(value: unknown): Buffer {
  const data = text(value, COPY_CHUNK_BASE64);
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) refuse("invalid");
  return Buffer.from(data, "base64");
}

export const isSha256 = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
