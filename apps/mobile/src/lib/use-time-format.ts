import { useEffect, useState } from "react";
import { onTimeFormatChange, timeFormatSetting } from "./collab-ui";

/** Re-renders the caller when the time format changes; returns the format as a memo key. */
export function useTimeFormat(): string {
  const [format, setFormat] = useState<string>(timeFormatSetting());
  useEffect(() => {
    setFormat(timeFormatSetting());
    return onTimeFormatChange(() => setFormat(timeFormatSetting()));
  }, []);
  return format;
}
