// Hands the one This phone controller `_layout.tsx` builds to whichever screen needs it, and
// follows its state. Undefined wherever the phone cannot run Linux.
import { createContext, useContext, useEffect, useState } from "react";
import type { ThisPhoneController, ThisPhoneState } from "./this-phone-controller";

export const ThisPhoneContext = createContext<ThisPhoneController | undefined>(undefined);

export function useThisPhone(): ThisPhoneController | undefined {
  return useContext(ThisPhoneContext);
}

export function useThisPhoneState(): ThisPhoneState | undefined {
  const controller = useThisPhone();
  const [state, setState] = useState(controller?.get());
  useEffect(() => {
    if (controller === undefined) return;
    setState(controller.get());
    const unsubscribe = controller.subscribe(setState);
    void controller.load();
    return unsubscribe;
  }, [controller]);
  return state;
}
