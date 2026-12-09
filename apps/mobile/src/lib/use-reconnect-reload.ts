import { useIsFocused } from "expo-router";
import { useEffect, useRef } from "react";
import { useConnectionStore } from "./rpc-context";
import { becameOpen } from "./todos-view";

/**
 * Runs `reload` each time the connection returns to "open" while the screen is
 * mounted, so changes made while the phone was offline show up.
 */
export function useReconnectReload(reload: () => void): void {
  const connection = useConnectionStore();
  const focused = useIsFocused();
  const latest = useRef(reload);
  latest.current = reload;
  const isFocused = useRef(focused);
  isFocused.current = focused;
  useEffect(() => {
    let previous: string | undefined = connection.get().state;
    return connection.subscribe((view) => {
      // A blurred screen reloads on its next focus anyway.
      if (becameOpen(previous, view.state) && isFocused.current) latest.current();
      previous = view.state;
    });
  }, [connection]);
}
