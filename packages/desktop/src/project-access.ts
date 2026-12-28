// Reading the `access:` section. Apart from config.ts because dispatch.ts needs
// it at runtime, and loading config.ts fixes its paths from HOME.
import { DEFAULT_PROJECT_ACCESS, type ProjectAccess } from "@jarvis/wire";
import type { JarvisConfig } from "./config.js";

/** A project's effective access. The one way to read `access:` — an own-key
 *  lookup, since a config that crossed IPC has Object.prototype again and a
 *  project may be named "constructor". */
export function projectAccess(
  config: Pick<JarvisConfig, "access">,
  project: string,
): ProjectAccess {
  const access = config.access;
  const entry = access !== undefined && Object.hasOwn(access, project) ? access[project] : {};
  return { ...DEFAULT_PROJECT_ACCESS, ...entry };
}
