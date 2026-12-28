import { PromptCard } from "@/components/PromptCard";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { answerPane, attentionContext, paneRoute, usePaneAttention } from "@/lib/pane-attention";
import { useRpcClient } from "@/lib/rpc-context";
import { promptLayout } from "@/lib/session-prompt";
import { useRouter } from "expo-router";
import { useState } from "react";

/** Answer cards for agents waiting in terminals: every pane's (Workspace), or one pane's
 *  own (`paneKey`, above its keys). Nothing is typed until a button is pressed. */
export function AttentionCards(props: { paneKey?: string }) {
  const language = useLanguage();
  const client = useRpcClient();
  const router = useRouter();
  const { items, reload } = usePaneAttention(client);
  const [busy, setBusy] = useState<string | undefined>(undefined);
  const [changed, setChanged] = useState<string | undefined>(undefined);
  return items
    .filter((item) => props.paneKey === undefined || item.paneKey === props.paneKey)
    .map((item) => (
      <PromptCard
        key={item.paneKey}
        prompt={item}
        busy={busy === item.paneKey}
        note={changed === item.paneKey ? t(language, "session.promptChanged") : undefined}
        layout={promptLayout(item.options.length)}
        heading={t(language, "home.needsYou")}
        context={attentionContext(item)}
        onAnswer={(index, label) => {
          setBusy(item.paneKey);
          void answerPane(client, item.paneKey, index, label, item.digest).then((outcome) => {
            setBusy(undefined);
            setChanged(outcome === "answered" ? undefined : item.paneKey);
            if (outcome === "changed") reload();
          });
        }}
        {...(props.paneKey === undefined && {
          open: {
            label: t(language, "home.open"),
            onPress: () => router.push(paneRoute(item.paneKey)),
          },
        })}
      />
    ));
}
