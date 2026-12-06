// Thin: the provider values are set once in app/_layout.tsx after prefs load. The language is
// applied live: Settings calls `useApplyLanguage()` after saving and the root re-renders every
// screen in the new language and layout direction, with no restart.
import { createContext, useContext } from "react";
import type { Language } from "./i18n";

export const LanguageContext = createContext<Language>("en");
export const ApplyLanguageContext = createContext<(language: Language) => void>(() => undefined);

export function useLanguage(): Language {
  return useContext(LanguageContext);
}

export function useApplyLanguage(): (language: Language) => void {
  return useContext(ApplyLanguageContext);
}
