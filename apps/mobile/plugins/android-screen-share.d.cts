// Types for android-screen-share.cjs (plain CommonJS so the Expo config loader
// can require it with no build step).
export declare const PERMISSIONS: string[];
export declare function enableMediaProjection(src: string, language: string): string;
export declare function withAndroidScreenShare<T extends object>(config: T): T;
