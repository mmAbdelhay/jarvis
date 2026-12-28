import { execFile } from "node:child_process";
import { hostname } from "node:os";

const MAX_NAME = 60;

/** One line a person can read, or undefined. */
export function tidyName(text: string): string | undefined {
  const name = text
    .replace(/\p{Cc}/gu, " ")
    .trim()
    .slice(0, MAX_NAME);
  return name === "" ? undefined : name;
}

/** The network's name for this machine, without the part no person says. */
export const plainName = (host: string = hostname()): string =>
  tidyName(host.replace(/\.(local|lan|home)$/i, "")) ?? "Jarvis";

/** What the person calls this machine: the name in macOS's settings, else the network's. */
export function machineName(
  platform: NodeJS.Platform = process.platform,
  ask: () => Promise<string> = computerName,
  host: string = hostname(),
): Promise<string> {
  if (platform !== "darwin") return Promise.resolve(plainName(host));
  return ask().then(
    (text) => tidyName(text) ?? plainName(host),
    () => plainName(host),
  );
}

function computerName(): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("/usr/sbin/scutil", ["--get", "ComputerName"], { timeout: 5_000 }, (error, stdout) =>
      error === null ? resolve(stdout) : reject(error),
    );
  });
}
