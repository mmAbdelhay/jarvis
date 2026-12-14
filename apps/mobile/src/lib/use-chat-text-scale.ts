import { useEffect, useState } from "react";
import { chatTextScale, onChatTextScaleChange } from "./chat-text-size";

/** Re-renders the caller when the chat text size changes; returns the multiplier. */
export function useChatTextScale(): number {
  const [scale, setScale] = useState(chatTextScale());
  useEffect(() => {
    setScale(chatTextScale());
    return onChatTextScaleChange(() => setScale(chatTextScale()));
  }, []);
  return scale;
}
