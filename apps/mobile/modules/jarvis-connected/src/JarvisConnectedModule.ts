import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export type JarvisConnectedEvents = {
  onCallAction: (event: { action: "accept" | "decline" | "open"; call: string }) => void;
  onPushToken: () => void;
};

declare class JarvisConnectedNativeModule extends NativeModule<JarvisConnectedEvents> {
  startService(title: string, text: string): boolean;
  stopService(): void;
  showCall(
    id: string,
    title: string,
    body: string,
    video: boolean,
    accept: string,
    decline: string,
    caller?: string,
    rtl?: boolean,
  ): void;
  cancelCall(id: string): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  pushInit(
    apiKey: string,
    appId: string,
    projectId: string,
    senderId: string,
    owner: string,
  ): boolean;
  pushToken(): Promise<string>;
  pushDeleteToken(): Promise<void>;
  pushKey(): string;
  pushOwner(): string | null;
  pushProject(): string | null;
  setAppState(live: boolean, openConv: string | null): void;
  setPushFallback(title: string, body: string): void;
  setBootPolicy(reconnectNote: boolean, title: string, body: string): void;
  isIgnoringBatteryOptimizations(): boolean;
  requestIgnoreBatteryOptimizations(): void;
  openSleepingAppsSettings(): boolean;
  takePendingTap(): Record<string, string> | null;
  takePendingAction(): { action: "accept" | "decline" | "open"; call: string } | null;
}

/** Null on iOS, the browser and any build made before this module existed. */
export default requireOptionalNativeModule<JarvisConnectedNativeModule>("JarvisConnected");
