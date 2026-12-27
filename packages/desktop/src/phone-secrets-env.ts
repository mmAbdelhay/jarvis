// Phone only: the variables that arrived from the laptop, for the terminals and agents jarvisd
// starts. One file, readable by its owner alone.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isSecretEnvName } from "./phone-secrets-config.js";

export const phoneEnvPath = (home: string): string => join(home, ".config/jarvis/phone-env.json");

export function readPhoneEnv(home: string): Record<string, string> {
  try {
    const parsed: unknown = JSON.parse(readFileSync(phoneEnvPath(home), "utf8"));
    return Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(
        (entry): entry is [string, string] =>
          isSecretEnvName(entry[0]) && typeof entry[1] === "string",
      ),
    );
  } catch {
    // Never quoted: a parse error carries the text it failed on.
    return {};
  }
}
