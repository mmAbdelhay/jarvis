import { Tabs } from "expo-router";
import { PhoneTabBar, type TabBarInput } from "@/components/PhoneTabBar";
import { WideShell } from "@/components/WideShell";
import { t } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { TAB_NAMES, tabBadge } from "@/lib/tab-model";
import { useChatUnread } from "@/lib/use-chat-unread";
import { useInbox } from "@/lib/use-inbox";
import { useLayoutClass } from "@/lib/use-layout-class";

const noTabBar = () => null;

// Wide layout: the same Tabs navigator inside the WideShell, its bottom bar
// replaced by the shell's own navigation. Keeping one navigator for both
// classes means crossing the breakpoint keeps the route and the mounted
// screens.
export default function TabLayout() {
  const layout = useLayoutClass();
  return (
    <WideShell>
      <TabsNavigator wide={layout.kind === "wide"} />
    </WideShell>
  );
}

function TabsNavigator(props: { wide: boolean }) {
  const language = useLanguage();
  // People's badge: what waits in the Inbox plus unread chat messages (muted chats left out).
  const badge = tabBadge(useInbox().count + useChatUnread().count);
  const phoneBar = (input: TabBarInput) => (
    <PhoneTabBar {...input} language={language} peopleBadge={badge} />
  );
  return (
    <Tabs tabBar={props.wide ? noTabBar : phoneBar} screenOptions={{ headerShown: false }}>
      {TAB_NAMES.map((name) => (
        <Tabs.Screen key={name} name={name} options={{ title: t(language, `nav.${name}`) }} />
      ))}
    </Tabs>
  );
}
