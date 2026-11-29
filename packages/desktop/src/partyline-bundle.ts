import { join } from "node:path";

/**
 * Where the partyline rooms host bundle lives: `pnpm build` writes
 * packages/partyline-host/dist/index.mjs, and electron-builder ships it (with
 * LICENSE-partyline) at <resources>/partyline-host. Pure, like webExportDir.
 */
export function partylineBundlePath(options: {
  packaged: boolean;
  resourcesPath: string;
  /** The repository root. */
  devRoot: string;
}): string {
  return options.packaged
    ? join(options.resourcesPath, "partyline-host", "index.mjs")
    : join(options.devRoot, "packages", "partyline-host", "dist", "index.mjs");
}

/**
 * The jarvis-coedit code-server extension: `pnpm build` writes
 * packages/coedit-extension/dist/jarvis-coedit.vsix, and electron-builder ships it at
 * <resources>/coedit-extension. Installed into Jarvis's code-server on its first start.
 */
export function coeditExtensionPath(options: {
  packaged: boolean;
  resourcesPath: string;
  devRoot: string;
}): string {
  return options.packaged
    ? join(options.resourcesPath, "coedit-extension", "jarvis-coedit.vsix")
    : join(options.devRoot, "packages", "coedit-extension", "dist", "jarvis-coedit.vsix");
}
