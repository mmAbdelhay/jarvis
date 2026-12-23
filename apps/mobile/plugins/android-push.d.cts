// Types for android-push.cjs.
export type AndroidManifest = {
  manifest: {
    $: Record<string, string>;
    application?: { service?: { $: Record<string, string> }[] }[];
  };
};
export declare function removeExpoMessagingService<T extends AndroidManifest>(manifest: T): T;
export declare function withAndroidPush<T extends object>(config: T): T;
