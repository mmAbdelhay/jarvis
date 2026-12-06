import { NativeModule, requireNativeModule } from "expo-modules-core";

// The shape of the Android-only native module (Kotlin: android/.../CallNativeModule.kt). Only
// imported through the lazily-required wrappers src/lib/call-speech.ts and call-pip.ts, so a unit
// test (or the web build) never loads expo-modules-core.
export type CallNativeEvents = {
  onSpeechPartial: (event: { text: string }) => void;
  onSpeechFinal: (event: { text: string }) => void;
  onSpeechError: (event: { kind: string }) => void;
};

declare class CallNative extends NativeModule<CallNativeEvents> {
  pipAvailable(): boolean;
  pipArm(on: boolean): void;
  isInPip(): boolean;
  enterPip(): void;
  speechAvailable(): boolean;
  speechStart(lang: string): void;
  speechStop(): void;
}

export default requireNativeModule<CallNative>("CallNative");
