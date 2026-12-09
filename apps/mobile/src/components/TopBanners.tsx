// The connection and "call on my other device" banners, stacked under the status bar. The app is
// edge to edge, so the first visible banner pads the top inset itself and the screens below stop
// adding it a second time (they read the inset from the context, which is zeroed while a banner
// shows).
import type { ReactNode } from "react";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import type { ConnectionStore } from "@/lib/connection-store";
import { CallElsewhereBanner, useCallElsewhere } from "@/components/CallElsewhereBanner";
import { ConnectionBanner, useConnectionBanner } from "@/components/ConnectionBanner";

export function TopBanners(props: {
  store: ConnectionStore;
  revoked: boolean;
  onRetry: () => void;
  onPairAgain: () => void;
  children: ReactNode;
}) {
  const insets = useSafeAreaInsets();
  const { view, model } = useConnectionBanner(props.store, props.revoked);
  const elsewhere = useCallElsewhere();
  const shown = model !== undefined || elsewhere !== undefined;
  return (
    <>
      {model !== undefined && (
        <ConnectionBanner
          view={view}
          model={model}
          topInset={insets.top}
          onRetry={props.onRetry}
          onPairAgain={props.onPairAgain}
        />
      )}
      {elsewhere !== undefined && (
        <CallElsewhereBanner banner={elsewhere} topInset={model === undefined ? insets.top : 0} />
      )}
      <SafeAreaInsetsContext.Provider value={shown ? { ...insets, top: 0 } : insets}>
        {props.children}
      </SafeAreaInsetsContext.Provider>
    </>
  );
}
