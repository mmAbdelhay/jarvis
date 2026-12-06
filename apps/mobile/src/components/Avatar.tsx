// A round avatar with the person's initial in their deterministic tint, and an optional
// presence dot (Phone-People.dc.html). The dot sits at the end edge, so it mirrors in RTL.

import { useState } from "react";
import { Image, StyleSheet, Text, View } from "react-native";
import { StatusIcon } from "@/components/StatusIcon";
import type { ShownStatus } from "@/lib/status-model";
import { initials, tintFor } from "@/lib/collab-ui";
import { usePhoto } from "@/lib/use-photo";
import { theme } from "@/lib/theme";

export function Avatar(props: {
  login: string;
  name?: string;
  size?: number;
  online?: boolean;
  /** Overrides the online dot with the status glyph dot (Busy, Do not disturb, Away, Out of office…). */
  status?: ShownStatus;
  /** Ignored: every avatar shows the laptop-cached photo when there is one. */
  photo?: boolean;
  /** The ring around the dot / stacked avatar: the colour behind it. */
  ring?: string;
}) {
  // The photo comes from the laptop's cache (photo-store.ts); initials show while it loads,
  // when there is none, or when the image fails to draw.
  const [failedPhoto, setFailedPhoto] = useState<string | undefined>(undefined);
  const cached = usePhoto(props.login);
  // A photo that failed to draw is skipped; a changed one (new data URL) gets a fresh try.
  const photo = cached === failedPhoto ? undefined : cached;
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
          onError={() => setFailedPhoto(cached)}
        />
      )}
      {props.status !== undefined && (
        <View style={styles.statusDot}>
          <StatusIcon
            status={props.status}
            size={Math.max(14, Math.round(size * 0.36))}
            ring={ring}
          />
        </View>
      )}
      {props.status === undefined && props.online !== undefined && (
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
  statusDot: { position: "absolute", end: -3, bottom: -3 },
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
