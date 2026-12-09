import { useEffect, useRef } from "react";
import { useConnectionStore } from "./rpc-context";

/** True when a connection moves into "open" from any other state. */
export function becameOpen(previous: string | undefined, next: string): boolean {
  return next === "open" && previous !== "open";
}

/**
 * Runs `reload` each time the connection returns to "open" while the screen is
 * mounted, so changes made while the phone was offline show up.
 */
export function useReconnectReload(reload: () => void): void {
  const connection = useConnectionStore();
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    let previous: string | undefined = connection.get().state;
    return connection.subscribe((view) => {
      if (becameOpen(previous, view.state)) latest.current();
      previous = view.state;
    });
  }, [connection]);
}
