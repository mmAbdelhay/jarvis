// Hands the one cable setup `_layout.tsx` builds to the screen that shows it. Undefined wherever
// the phone has no such cable.
import { createContext, useContext, useEffect, useState } from "react";
import type { CableSetup, CableSetupState } from "./cable-setup";

export const CableSetupContext = createContext<CableSetup | undefined>(undefined);

export function useCableSetup(): { setup?: CableSetup; state: CableSetupState } {
  const setup = useContext(CableSetupContext);
  const [state, setState] = useState<CableSetupState>(setup?.get() ?? { step: "none" });
  useEffect(() => {
    if (setup === undefined) return;
    setState(setup.get());
    return setup.subscribe(setState);
  }, [setup]);
  return { setup, state };
}
