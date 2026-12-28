// A tracker screen's data: loaded on focus, again when the connection comes
// back, and on each tracker change the core announces.
import { useFocusEffect } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { useRpcClient } from "./rpc-context";
import type { Answer } from "./tracker-client";
import { useReconnectReload } from "./use-reconnect-reload";

const PUSHES = ["tracker:changed", "tracker:actionChanged"] as const;

export type Loaded<T> = {
  data: T | undefined;
  failure: Extract<Answer<unknown>, { ok: false }> | undefined;
  loading: boolean;
  reload(): Promise<void>;
};

export function useTracker<T>(
  load: (client: ReturnType<typeof useRpcClient>) => Promise<Answer<T>>,
  key: string,
): Loaded<T> {
  const client = useRpcClient();
  const [state, setState] = useState<{
    key: string;
    data: T | undefined;
    failure: Loaded<T>["failure"];
    loading: boolean;
  }>({ key, data: undefined, failure: undefined, loading: true });
  const latest = useRef(load);
  latest.current = load;
  const ticket = useRef(0);
  const reload = useCallback(async () => {
    ticket.current += 1;
    const mine = ticket.current;
    const answer = await latest.current(client);
    if (mine !== ticket.current) return;
    setState((previous) =>
      answer.ok
        ? { key, data: answer.value, failure: undefined, loading: false }
        : // What was read before stays on screen under the error.
          {
            key,
            data: previous.key === key ? previous.data : undefined,
            failure: answer,
            loading: false,
          },
    );
  }, [client, key]);
  useFocusEffect(
    useCallback(() => {
      void reload();
      const stops = PUSHES.map((channel) => client.onPush(channel, () => void reload()));
      for (const channel of PUSHES) client.subscribe(channel);
      return () => {
        for (const stop of stops) stop();
        for (const channel of PUSHES) client.unsubscribe(channel);
      };
    }, [client, reload]),
  );
  useReconnectReload(() => void reload());
  // Another feature or filter: what was shown is not this one's.
  const fresh = state.key === key;
  return {
    data: fresh ? state.data : undefined,
    failure: fresh ? state.failure : undefined,
    loading: fresh ? state.loading : true,
    reload,
  };
}
