import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

declare class JarvisPushNativeModule extends NativeModule {
  initFirebase(apiKey: string, appId: string, projectId: string, senderId: string): boolean;
  getFcmToken(): Promise<string>;
  setPushKey(b64: string): void;
}

export default requireOptionalNativeModule<JarvisPushNativeModule>("JarvisPush");
