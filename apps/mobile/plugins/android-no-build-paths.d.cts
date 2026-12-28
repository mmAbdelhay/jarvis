import type { ConfigPlugin } from "expo/config-plugins";

declare const plugin: ConfigPlugin & { addNoBuildPaths(gradle: string): string };
export = plugin;
