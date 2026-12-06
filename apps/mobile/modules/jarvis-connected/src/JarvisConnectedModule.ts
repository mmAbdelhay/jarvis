import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export type JarvisConnectedEvents = {
  onCallAction: (event: { action: "accept" | "decline" | "open"; call: string }) => void;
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
  ): void;
  cancelCall(id: string): void;
  canUseFullScreenIntent(): boolean;
  openFullScreenIntentSettings(): void;
  takePendingAction(): { action: "accept" | "decline" | "open"; call: string } | null;
}

/** Null on iOS, the browser and any build made before this module existed. */
export default requireOptionalNativeModule<JarvisConnectedNativeModule>("JarvisConnected");
