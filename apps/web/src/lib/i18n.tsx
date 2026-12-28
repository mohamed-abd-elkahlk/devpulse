"use client";

/**
 * Minimal EN/AR i18n (Step 7l): DevPulse ships Arabic + English only by
 * product decision. `t()` covers app chrome (shell, login) and common
 * actions; deeper screens are migrated incrementally (untranslated strings
 * fall back to English text in place). Locale persists in localStorage and
 * flips `dir`/`lang` on <html> so flex layouts mirror automatically.
 */
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";

export type Locale = "en" | "ar";

const DICT = {
  projects: { en: "Projects", ar: "المشاريع" },
  notifications: { en: "Notifications", ar: "الإشعارات" },
  logout: { en: "Log out", ar: "تسجيل الخروج" },
  createProject: { en: "Create a project", ar: "إنشاء مشروع" },
  loading: { en: "Loading…", ar: "جارٍ التحميل…" },
  loginTitle: { en: "Log in", ar: "تسجيل الدخول" },
  email: { en: "Email", ar: "البريد الإلكتروني" },
  password: { en: "Password", ar: "كلمة المرور" },
  logIn: { en: "Log in", ar: "دخول" },
  loggingIn: { en: "Logging in…", ar: "جارٍ الدخول…" },
  continueWith: { en: "Or continue with", ar: "أو تابع عبر" },
  emailCodeLogin: { en: "Email code login", ar: "الدخول برمز عبر البريد" },
  emailMeCode: { en: "Email me a code", ar: "أرسل لي رمزًا" },
  verify: { en: "Verify", ar: "تحقق" },
  verifying: { en: "Verifying…", ar: "جارٍ التحقق…" },
  language: { en: "Language", ar: "اللغة" },
  light: { en: "Light", ar: "فاتح" },
  dark: { en: "Dark", ar: "داكن" },
} as const;

export type I18nKey = keyof typeof DICT;

interface LocaleState {
  locale: Locale;
  setLocale: (next: Locale) => void;
  t: (key: I18nKey) => string;
}

const LocaleContext = createContext<LocaleState | null>(null);

function storedLocale(): Locale {
  try {
    const v = localStorage.getItem("dp-locale");
    return v === "ar" ? "ar" : "en";
  } catch {
    return "en";
  }
}

export function LocaleProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>("en");

  useEffect(() => {
    setLocaleState(storedLocale());
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === "ar" ? "rtl" : "ltr";
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      localStorage.setItem("dp-locale", next);
    } catch {
      // storage unavailable (private mode): locale still applies this session
    }
  }, []);

  const t = useCallback((key: I18nKey) => DICT[key][locale], [locale]);

  return <LocaleContext.Provider value={{ locale, setLocale, t }}>{children}</LocaleContext.Provider>;
}

export function useI18n(): LocaleState {
  const ctx = useContext(LocaleContext);
  // Fallback (tests/storybook bare renders): English defaults, no-op setter.
  if (!ctx) return { locale: "en", setLocale: () => undefined, t: (key) => DICT[key].en };
  return ctx;
}
