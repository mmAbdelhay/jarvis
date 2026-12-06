// Types for android-gif.cjs (plain CommonJS so the Expo config loader can require it).
export type GradleProperty =
  | { type: "property"; key: string; value: string }
  | { type: "comment"; value: string }
  | { type: "empty" };
export declare function setGif(properties: GradleProperty[]): GradleProperty[];
export declare function withAndroidGif<T extends object>(config: T): T;
