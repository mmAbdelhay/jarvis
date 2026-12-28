import { ltr } from "./bidi";

export function formatSize(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1) return ltr(`${Math.floor(bytes / 1024)} KB`);
  return ltr(`${megabytes < 10 ? megabytes.toFixed(1) : Math.round(megabytes)} MB`);
}
