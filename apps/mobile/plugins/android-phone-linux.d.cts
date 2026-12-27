// Types for android-phone-linux.cjs (plain CommonJS so the Expo config loader can require it).
import type { GradleProperty } from "./android-gif.cjs";

export declare function setLegacyPackaging(properties: GradleProperty[]): GradleProperty[];
export declare function networkSecurityXml(debug: boolean): string;
export declare function useNetworkSecurityConfig<
  T extends { manifest: { application?: { $?: Record<string, string> }[] } },
>(manifest: T): T;
export declare function accessoryFilterXml(model: string): string;
type Named = { $: Record<string, string> };
type Activity = Named & { "intent-filter"?: { action?: Named[] }[]; "meta-data"?: Named[] };
export declare function useAccessoryFilter<
  T extends { manifest: { application?: { activity?: Activity[] }[] } },
>(manifest: T): T;
declare function withAndroidPhoneLinux<T extends object>(
  config: T,
  options?: { cableModel?: string },
): T;
export default withAndroidPhoneLinux;
