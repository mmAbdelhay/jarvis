import { useEffect, useState } from "react";
import { offlineTodosUnlock, subscribeSynced } from "./offline-todos-unlock";

/** The offline todos flag as React state, re-read when the effect subscribes. */
export function useOfflineTodosUnlocked(): boolean {
  const [unlocked, setUnlocked] = useState(offlineTodosUnlock.get());
  useEffect(() => subscribeSynced(offlineTodosUnlock, setUnlocked), []);
  return unlocked;
}
