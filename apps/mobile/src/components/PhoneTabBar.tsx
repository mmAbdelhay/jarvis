import { Platform, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Icon } from "@/components/Icon";
import type { IconName } from "@/lib/icon-paths";
import { t, type Language, type MessageKey } from "@/lib/i18n";
import { PHONE_BAR_ORDER, TAB_ICONS } from "@/lib/tab-model";
import { theme } from "@/lib/theme";

/** The parts of the navigator's tab-bar props this bar uses. */
export type TabBarInput = {
  state: { index: number; routes: { key: string; name: string }[] };
  navigation: { navigate(name: string): void };
};

type Slot =
  | { kind: "tab"; route: string; label: MessageKey; icon: IconName; badge?: string }
  | { kind: "talk"; route: string };

/**
 * The phone's bottom bar (beta 6): Home · People (with the inbox badge) · the raised Talk
 * button (the Voice tab) · Sessions · Workspace — four tabs, two on each side, so the mic is
 * exactly centred. Changes lives inside Workspace ([Files | Changes]). The row follows the
 * layout direction, so it mirrors in RTL with the mic still in the middle.
 */
export function PhoneTabBar(
  props: TabBarInput & { language: Language; peopleBadge: string | undefined },
) {
  const insets = useSafeAreaInsets();
  const current = props.state.routes[props.state.index]?.name;
  const slots: Slot[] = PHONE_BAR_ORDER.map((route): Slot => {
    if (route === "voice") return { kind: "talk", route };
    return {
      kind: "tab",
      route,
      label: `nav.${route}`,
      icon: TAB_ICONS[route],
      ...(route === "people" && props.peopleBadge !== undefined
        ? { badge: props.peopleBadge }
        : {}),
    };
  });
  return (
    // Android: the root view already reserves the nav bar (NavBarInset).
    <View
      style={[
        styles.bar,
        { paddingBottom: Platform.OS === "android" ? 10 : Math.max(insets.bottom, 26) },
      ]}
    >
      {slots.map((slot) => {
        if (slot.kind === "talk") {
          const active = current === slot.route;
          return (
            <View key="talk" style={styles.slot}>
              <TouchableOpacity
                accessibilityRole="tab"
                accessibilityLabel={t(props.language, "nav.talk")}
                accessibilityState={{ selected: active }}
                onPress={() => props.navigation.navigate(slot.route)}
                style={styles.talk}
              >
                <Icon name="mic" size={24} strokeWidth={2.2} color={theme.colors.primaryText} />
              </TouchableOpacity>
            </View>
          );
        }
        const active = current === slot.route;
        const color = active ? theme.colors.accent : theme.colors.textDim;
        return (
          <TouchableOpacity
            key={slot.label}
            accessibilityRole="tab"
            accessibilityLabel={
              slot.badge === undefined
                ? t(props.language, slot.label)
                : `${t(props.language, slot.label)}, ${slot.badge}`
            }
            accessibilityState={{ selected: active }}
            onPress={() => props.navigation.navigate(slot.route)}
            style={styles.slot}
          >
            <View>
              <Icon name={slot.icon} size={22} color={color} />
              {slot.badge !== undefined ? (
                <View style={styles.badge}>
                  <Text style={styles.badgeText} maxFontSizeMultiplier={1.3}>
                    {slot.badge}
                  </Text>
                </View>
              ) : null}
            </View>
            <Text
              style={[styles.label, { color }, active && styles.labelActive]}
              numberOfLines={1}
              maxFontSizeMultiplier={1.3}
            >
              {t(props.language, slot.label)}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 8,
    paddingHorizontal: 10,
    borderTopWidth: 1,
    borderTopColor: theme.colors.hairlineSoft,
    backgroundColor: theme.colors.surfaceDim,
  },
  slot: { flex: 1, minHeight: 48, alignItems: "center", justifyContent: "center", gap: 3 },
  label: { fontFamily: theme.font.semibold, fontSize: 11 },
  labelActive: { fontFamily: theme.font.bold },
  badge: {
    position: "absolute",
    top: -6,
    end: -12,
    minWidth: 18,
    minHeight: 18,
    paddingHorizontal: 4,
    borderRadius: 999,
    backgroundColor: theme.colors.warning,
    alignItems: "center",
    justifyContent: "center",
  },
  badgeText: { color: theme.colors.ground, fontFamily: theme.font.bold, fontSize: 10 },
  talk: {
    width: 58,
    height: 58,
    marginTop: -22,
    borderRadius: 999,
    borderWidth: 4,
    borderColor: theme.colors.ground,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
  },
});
