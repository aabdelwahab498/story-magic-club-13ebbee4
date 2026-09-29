import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import LanguageDetector from "i18next-browser-languagedetector";

import en from "./locales/en.json";
import de from "./locales/de.json";
import fr from "./locales/fr.json";
import it from "./locales/it.json";
import es from "./locales/es.json";

export const SUPPORTED_LANGUAGES = [
  { code: "en", label: "English", flag: "🇺🇸", nativeName: "English", rtl: false },
  { code: "de", label: "German", flag: "🇩🇪", nativeName: "Deutsch", rtl: false },
  { code: "fr", label: "French", flag: "🇫🇷", nativeName: "Français", rtl: false },
  { code: "it", label: "Italian", flag: "🇮🇹", nativeName: "Italiano", rtl: false },
  { code: "es", label: "Spanish", flag: "🇪🇸", nativeName: "Español", rtl: false },
] as const;

export type LanguageCode = (typeof SUPPORTED_LANGUAGES)[number]["code"];

const LANGUAGE_STORAGE_KEY = "starry-tales-language";
const storedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY)?.split("-")[0];
if (!SUPPORTED_LANGUAGES.some((language) => language.code === storedLanguage)) {
  localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
}

i18n
  .use(LanguageDetector)
  .use(initReactI18next)
  .init({
    resources: {
      en: { translation: en },
      de: { translation: de },
      fr: { translation: fr },
      it: { translation: it },
      es: { translation: es },
    },
    fallbackLng: "en",
    // Default to English; only switch if the user has explicitly chosen
    // another language (persisted to localStorage by the LanguageSwitcher).
    supportedLngs: SUPPORTED_LANGUAGES.map((l) => l.code),
    interpolation: { escapeValue: false },
    detection: {
      order: ["localStorage"],
      caches: ["localStorage"],
      lookupLocalStorage: LANGUAGE_STORAGE_KEY,
    },
  });

const applyDirection = (lng: string) => {
  const normalized = SUPPORTED_LANGUAGES.some((language) => language.code === lng) ? lng : "en";
  document.documentElement.setAttribute("dir", "ltr");
  document.documentElement.setAttribute("lang", normalized);
};

applyDirection(i18n.language || "en");
i18n.on("languageChanged", applyDirection);

export default i18n;
