import { StyleSheet, Text, View } from "react-native";
import { theme } from "@/lib/theme";
import type { ChatDiffLine } from "@jarvis/wire";

/** An edit's lines, removed and added, as code: left to right in any language. */
export function ChatDiff(props: { lines: readonly ChatDiffLine[] }) {
  return (
    <View style={styles.box}>
      {props.lines.map((line, index) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional.
          key={index}
          style={[styles.line, line.sign === "+" ? styles.added : styles.removed]}
          selectable
        >
          {line.sign} {line.text}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    direction: "ltr",
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: theme.colors.terminalGround,
    borderRadius: theme.radius.small,
  },
  line: { fontFamily: theme.font.mono, fontSize: 12, lineHeight: 17, writingDirection: "ltr" },
  added: { color: theme.colors.successText },
  removed: { color: theme.colors.dangerText },
});
