import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

/** State maps cross the bridge untyped; src/phone-linux parses them. */
export type PhoneLinuxEvents = {
  onStateChange: (state: Record<string, unknown>) => void;
};

declare class PhoneLinuxNativeModule extends NativeModule<PhoneLinuxEvents> {
  isSupported(): boolean;
  state(): Record<string, unknown>;
  install(source: string, sha256: string, version: string, unpackedBytes: number): Promise<void>;
  cancelInstall(): void;
  installPack(
    name: string,
    source: string,
    sha256: string,
    version: string,
    unpackedBytes: number,
    applyCommand: string,
  ): Promise<void>;
  packs(): Record<string, string>;
  start(program: string, args: string[], env: Record<string, string>): Promise<void>;
  stop(): Promise<void>;
  run(command: string, timeoutMs: number): Promise<Record<string, unknown>>;
  remove(userData: boolean): Promise<void>;
  /** iPhone and iPad only. */
  isAwake?(): boolean;
  wake?(timeoutMs: number): Promise<boolean>;
}

/** Null in the browser and any build made before this module existed. */
export default requireOptionalNativeModule<PhoneLinuxNativeModule>("PhoneLinux");
