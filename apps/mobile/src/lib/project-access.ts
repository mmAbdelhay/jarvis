// The laptop's `access:list` answer, read field by field. The phone only shows
// it: the laptop decides.
import { isPhoneAccessLevel, type PhoneAccessLevel } from "@jarvis/wire";
import type { MessageKey } from "./i18n";

export type AccessRow = { project: string; phone: PhoneAccessLevel };

export function readAccessList(value: unknown): AccessRow[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const raw = entry as { project?: unknown; phone?: unknown } | null;
    if (typeof raw?.project !== "string" || !isPhoneAccessLevel(raw.phone)) return [];
    return [{ project: raw.project, phone: raw.phone }];
  });
}

export function projectLevel(
  rows: readonly AccessRow[],
  project: string,
): PhoneAccessLevel | undefined {
  return rows.find((row) => row.project === project)?.phone;
}

export function accessLineKeys(level: PhoneAccessLevel): { label: MessageKey; line: MessageKey } {
  return { label: `access.${level}`, line: `access.${level}.line` };
}
