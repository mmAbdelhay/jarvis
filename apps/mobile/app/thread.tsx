// A thread as a full screen with its own composer: the first message and its replies. Opened
// from "N replies" under a message, or "Reply in thread" in the long-press sheet.
import { useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { WideShell } from "@/components/WideShell";
import { WidePanel } from "@/components/WidePanel";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { useLayoutClass } from "@/lib/use-layout-class";
import { Conversation } from "@/screens/chat/Conversation";
import { useChatStores } from "@/screens/chat/use-chat-stores";

export default function ThreadRoute() {
  const language = useLanguage();
  return (
    <WideShell>
      <WidePanel title={t(language, "chat.thread.title")}>
        <ThreadScreen />
      </WidePanel>
    </WideShell>
  );
}

function ThreadScreen() {
  const wide = useLayoutClass().kind === "wide";
  const params = useLocalSearchParams<{ conv?: string; root?: string }>();
  const conv = typeof params.conv === "string" ? params.conv : undefined;
  const root = typeof params.root === "string" ? params.root : undefined;
  const stores = useChatStores();
  const { store, view } = stores;
  useEffect(() => {
    // The Threads list can open a thread of another conversation than the one still open.
    const openConv = view.open !== undefined && "conv" in view.open ? view.open.conv : undefined;
    if (conv !== undefined && view.phase === "ready" && openConv !== conv) store.select(conv, root);
  }, [store, view.phase, view.open, conv, root]);
  return (
    <Conversation
      {...stores}
      {...(root === undefined ? {} : { thread: root })}
      fromRoute
      wide={wide}
    />
  );
}
