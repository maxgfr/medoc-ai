import { createContext, type ReactNode, useContext, useEffect, useMemo, useState } from "react";
import { createTranslator, initialLocale, intlTag, type Locale, type Translate } from "./index";

const STORAGE_KEY = "medoc-ai:locale";

// The browser's storage for this site can be full or blocked.
function readLocale(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeLocale(l: Locale): void {
  try {
    localStorage.setItem(STORAGE_KEY, l);
  } catch {
    // The language still changes, for this page.
  }
}

/** `?lang=fr` in the address, as the French page links here: the language of this visit, never saved. */
const askedLang = () => new URLSearchParams(location.search).get("lang");

/** Takes `?lang=` out of the address: a language picked here wins over it, after a reload too. */
function forgetAskedLang(): void {
  const url = new URL(location.href);
  if (!url.searchParams.has("lang")) return;
  url.searchParams.delete("lang");
  history.replaceState(history.state, "", url);
}

interface I18nValue {
  locale: Locale;
  t: Translate;
  setLocale: (l: Locale) => void;
}

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => initialLocale(askedLang(), readLocale()));
  useEffect(() => {
    document.documentElement.lang = intlTag(locale);
  }, [locale]);
  const value = useMemo<I18nValue>(
    () => ({
      locale,
      t: createTranslator(locale),
      setLocale: (l) => {
        forgetAskedLang();
        writeLocale(l);
        setLocaleState(l);
      },
    }),
    [locale],
  );
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

function useI18n(): I18nValue {
  const v = useContext(I18nContext);
  if (!v) throw new Error("useT must be used inside <I18nProvider>");
  return v;
}

export const useT = () => useI18n().t;
export const useLocale = () => useI18n().locale;
export const useSetLocale = () => useI18n().setLocale;
