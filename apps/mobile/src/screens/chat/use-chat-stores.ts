// The stores a chat screen (the conversation, or a thread) lives on: the people chat, the
// collaboration contacts and presence, and the work snapshot (who granted which agent). Opened
// while the screen is focused, closed when it loses focus.
import { useFocusEffect } from "expo-router";
import { useCallback, useMemo, useState } from "react";
import { AppState } from "react-native";
import { type ChatState, createChatStore } from "@/lib/chat-store";
import { type CollabState, createCollabStore } from "@/lib/collab-store";
import { useRpcClient } from "@/lib/rpc-context";
import { createWorkStore, type WorkState } from "@/lib/work-store";

export function useChatStores() {
  const client = useRpcClient();
  const store = useMemo(() => createChatStore({ client, appState: AppState }), [client]);
  const collab = useMemo(() => createCollabStore({ client, appState: AppState }), [client]);
  const work = useMemo(() => createWorkStore({ client, appState: AppState }), [client]);
  const [view, setView] = useState<ChatState>(store.get());
  const [collabView, setCollabView] = useState<CollabState>(collab.get());
  const [workView, setWorkView] = useState<WorkState>(work.get());

  useFocusEffect(
    useCallback(() => {
      const offs = [
        store.subscribe(setView),
        collab.subscribe(setCollabView),
        work.subscribe(setWorkView),
      ];
      store.open();
      collab.open();
      work.open();
      setView(store.get());
      setCollabView(collab.get());
      setWorkView(work.get());
      return () => {
        for (const off of offs) off();
        store.close();
        collab.close();
        work.close();
      };
    }, [store, collab, work]),
  );

  return { client, store, collab, work, view, collabView, workView };
}
