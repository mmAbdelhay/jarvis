// A round avatar with the person's initial in their deterministic tint, and an optional
// presence dot (Phone-People.dc.html). The dot sits at the end edge, so it mirrors in RTL.

import { useState } from "react";
import { Image, Platform, StyleSheet, Text, View } from "react-native";
import { avatarPhotoUrl, initials, tintFor } from "@/lib/collab-ui";
import { theme } from "@/lib/theme";

export function Avatar(props: {
  login: string;
  name?: string;
  size?: number;
  online?: boolean;
  /** The ring around the dot / stacked avatar: the colour behind it. */
  ring?: string;
  /** Draw the GitHub photo over the initials (native only); the initials stay if it fails. */
  photo?: boolean;
}) {
  const [photoFailed, setPhotoFailed] = useState(false);
  const photo =
    props.photo === true && !photoFailed ? avatarPhotoUrl(props.login, Platform.OS) : undefined;
  const size = props.size ?? 44;
  const tint = tintFor(props.login);
  const ring = props.ring ?? theme.colors.ground;
  return (
    <View
      style={[
        styles.av,
        { width: size, height: size, borderRadius: size / 2, backgroundColor: tint.bg },
      ]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Text style={[styles.initial, { color: tint.fg, fontSize: Math.round(size * 0.34) }]}>
        {initials(props.login, props.name)}
      </Text>
      {photo !== undefined && (
        <Image
          source={{ uri: photo }}
          style={[StyleSheet.absoluteFill, { borderRadius: size / 2 }]}
          onError={() => setPhotoFailed(true)}
        />
      )}
      {props.online !== undefined && (
        <View
          style={[
            styles.dot,
            {
              borderColor: ring,
              backgroundColor: props.online ? theme.colors.success : theme.colors.disabledDot,
            },
          ]}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  av: { alignItems: "center", justifyContent: "center" },
  initial: { fontFamily: theme.font.bold, fontWeight: theme.font.weight.bold },
  dot: {
    position: "absolute",
    end: -1,
    bottom: -1,
    width: 13,
    height: 13,
    borderRadius: 7,
    borderWidth: 3,
  },
});
