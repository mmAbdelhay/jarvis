// The one switch look: accent track when on, the muted dot colour off, a light thumb, on both
// platforms (the platform default was Android teal and iOS green next to the accent ones).
import { Switch, type SwitchProps } from "react-native";
import { theme } from "@/lib/theme";

export function AppSwitch(props: SwitchProps) {
  return (
    <Switch
      trackColor={{ true: theme.colors.accent, false: theme.colors.disabledDot }}
      thumbColor={theme.colors.text}
      ios_backgroundColor={theme.colors.disabledDot}
      {...props}
    />
  );
}
