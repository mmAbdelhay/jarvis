import { type ReactNode, createContext, useContext, useMemo } from "react";
import { Platform, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { isRtl } from "@/lib/i18n";
import { useLanguage } from "@/lib/language-context";
import { insetsBelowReserve, navBarReserve, sideReserve } from "@/lib/nav-bar-inset";
import { theme } from "@/lib/theme";

const Reserve = createContext(0);

/** The height kept for Android's navigation bar. A modal draws under the bar, and the insets it
 *  sees were already cleared for the screens. */
export function useNavBarReserve(): number {
  return useContext(Reserve);
}

/** Keeps every screen above Android's navigation bar (see nav-bar-inset.ts). */
export function NavBarInset(props: { children: ReactNode }) {
  const insets = useSafeAreaInsets();
  const reserve = navBarReserve(Platform.OS, insets.bottom);
  const inner = useMemo(() => insetsBelowReserve(Platform.OS, insets), [insets]);
  const sides = sideReserve(Platform.OS, insets, isRtl(useLanguage()));
  if (inner === insets) return <>{props.children}</>;
  return (
    // The strip under the content takes the tab bar's colour, so the main
    // tabs read as one bar and other screens get a plain system-bar strip.
    <View
      style={{
        flex: 1,
        paddingBottom: reserve,
        ...sides,
        backgroundColor: theme.colors.surfaceDim,
      }}
    >
      <SafeAreaInsetsContext.Provider value={inner}>
        <Reserve.Provider value={reserve}>{props.children}</Reserve.Provider>
      </SafeAreaInsetsContext.Provider>
    </View>
  );
}
