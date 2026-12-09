// A drop-in for react-native's Modal that follows the app's language live. A Modal opens in its
// own native window, which does not inherit the root view's `direction` (the live language
// switch, app/_layout.tsx), so its content gets the direction here; and it opens without sliding
// when the system asks for reduced motion.
import { Modal, type ModalProps, View } from "react-native";
import { useLanguage } from "@/lib/language-context";
import { rootDirection } from "@/lib/platform-rtl";
import { useReduceMotion } from "@/lib/use-reduce-motion";

export type { ModalProps };

export function DirModal(props: ModalProps) {
  const language = useLanguage();
  const reduce = useReduceMotion();
  const { children, animationType, ...rest } = props;
  return (
    <Modal {...rest} animationType={reduce ? "none" : animationType}>
      <View style={{ flex: 1, direction: rootDirection(language) }}>{children}</View>
    </Modal>
  );
}
