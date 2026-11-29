// Types for ios-screen-share.cjs (plain CommonJS so the Expo config loader can
// require it with no build step).
type PlistValue = string | boolean | PlistValue[] | { [key: string]: PlistValue };
type Plist = { [key: string]: PlistValue };

export declare const APP_GROUP: string;
export declare const EXTENSION_NAME: string;
export declare function appInfoPlist(plist: Plist, bundleId: string): Plist;
export declare function appEntitlements(entitlements: Plist): Plist;
export declare function extensionInfoPlist(): Plist;
export declare function extensionEntitlements(): Plist;
export declare function toPlistXml(dict: Plist): string;
export declare function sampleHandlerSwift(): string;
export declare function withIosScreenShare<T extends object>(
  config: T,
  props: { enabled: boolean },
): T;
