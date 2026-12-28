import { NativeModule, requireOptionalNativeModule } from "expo-modules-core";

export type PhoneCableEvents = {
  onCable: (event: { kind: string; value: unknown }) => void;
};

declare class PhoneCableNativeModule extends NativeModule<PhoneCableEvents> {
  phone(): { model: string; android: string };
  connect(): Promise<boolean>;
  say(json: string): Promise<void>;
  expect(sha256: string, bytes: number): Promise<number>;
  have(sha256: string, bytes: number): Promise<string>;
  clear(): Promise<void>;
  close(): void;
}

/** Null on iOS, the browser and any build made before this module existed. */
export default requireOptionalNativeModule<PhoneCableNativeModule>("PhoneCable");
