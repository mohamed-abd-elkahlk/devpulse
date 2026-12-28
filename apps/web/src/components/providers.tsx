"use client";

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../lib/api.js";
import { AuthProvider, useAuth } from "../lib/auth.js";
import { LocaleProvider, useI18n, type Locale } from "../lib/i18n.js";
import { queryKeys } from "../lib/query-keys.js";

function ThemeToggle() {
  const { t } = useI18n();
  const [dark, setDark] = useState(false);
  useEffect(() => {
    const stored = localStorage.getItem("dp-theme");
    const initial =
      stored === "dark" ||
      (!stored && window.matchMedia("(prefers-color-scheme: dark)").matches);
    setDark(initial);
    document.documentElement.classList.toggle("dark", initial);
  }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("dp-theme", next ? "dark" : "light");
  };
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="rounded-md border border-stone-300 px-2.5 py-1 text-sm font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
    >
      {dark ? t("light") : t("dark")}
    </button>
  );
}

function LanguageSwitcher() {
  const { locale, setLocale, t } = useI18n();
  return (
    <select
      aria-label={t("language")}
      value={locale}
      onChange={(e) => setLocale(e.target.value as Locale)}
      className="rounded-md border border-stone-300 px-2 py-1 text-sm dark:border-stone-700 dark:bg-stone-900"
    >
      <option value="en">English</option>
      <option value="ar">العربية</option>
    </select>
  );
}

function Sidebar() {
  const { user } = useAuth();
  const { t } = useI18n();
  const projects = useQuery({
    queryKey: queryKeys.projects(),
    queryFn: () => api.listProjects(),
    enabled: Boolean(user),
  });
  if (!user) return null;
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 dark:border-stone-800 dark:bg-stone-900 md:flex">
      <div className="px-4 py-4">
        <Link href="/" className="text-lg font-bold tracking-tight">
          DevPulse
        </Link>
      </div>
      <nav aria-label="Projects" className="flex-1 overflow-y-auto px-2 pb-4">
        <p className="px-2 pb-1 text-xs font-semibold uppercase tracking-wide text-stone-400">
          {t("projects")}
        </p>
        {projects.isLoading ? (
          <p className="px-2 py-1 text-sm text-stone-400">{t("loading")}</p>
        ) : (
          (projects.data?.items ?? []).map((project) => (
            <Link
              key={project.id}
              href={`/projects/${project.id}`}
              className="block truncate rounded-md px-2 py-1.5 text-sm hover:bg-stone-100 dark:hover:bg-stone-800"
            >
              {project.name}
            </Link>
          ))
        )}
        <Link
          href="/projects/new"
          className="mt-1 block rounded-md px-2 py-1.5 text-sm font-medium text-stone-500 hover:bg-stone-100 dark:hover:bg-stone-800"
        >
          {t("createProject")}
        </Link>
      </nav>
    </aside>
  );
}

function Header() {
  const { user, logout } = useAuth();
  const { t, locale, setLocale } = useI18n();
  const router = useRouter();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const paletteProjects = useQuery({
    queryKey: queryKeys.projects(),
    queryFn: () => api.listProjects(),
    enabled: Boolean(user) && paletteOpen,
  });
  useEffect(() => {
    let gPressedAt = 0;
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((open) => !open);
        setPaletteQuery("");
        return;
      }
      if (event.key === "Escape") setPaletteOpen(false);
      const target = event.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)) return;
      if (event.key === "g") {
        gPressedAt = Date.now();
        return;
      }
      if (Date.now() - gPressedAt < 800) {
        if (event.key === "p") router.push("/");
        if (event.key === "n") router.push("/projects/new");
        if (event.key === "s") router.push("/search");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [router]);
  const paletteActions = [
    ...(paletteProjects.data?.items ?? []).map((p) => ({
      label: p.name,
      hint: t("projects"),
      run: () => router.push(`/projects/${p.id}`),
    })),
    { label: t("createProject"), hint: "g n", run: () => router.push("/projects/new") },
    { label: t("notifications"), hint: "", run: () => router.push("/notifications") },
    {
      label: locale === "en" ? "Switch to Arabic (العربية)" : "Switch to English",
      hint: t("language"),
      run: () => setLocale(locale === "en" ? "ar" : "en"),
    },
    { label: "Search issues & pages", hint: "g s", run: () => router.push("/search") },
  ].filter((a) => a.label.toLowerCase().includes(paletteQuery.trim().toLowerCase()));
  const unread = useQuery({
    queryKey: ["notifications", "unread-count"],
    queryFn: () => api.unreadNotificationCount(),
    enabled: Boolean(user),
    refetchInterval: 30_000,
  });
  const unreadCount = unread.data?.count ?? 0;
  return (
    <header className="border-b border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 dark:border-stone-800 dark:bg-stone-900">
      <div className="flex items-center justify-between px-4 py-3">
        <Link href="/" className="text-lg font-bold tracking-tight md:hidden">
          DevPulse
        </Link>
        <span className="hidden md:block" />
        <nav className="flex items-center gap-3 text-sm">
          {user ? (
            <Link
              href="/notifications"
              aria-label={unreadCount > 0 ? `${t("notifications")} (${unreadCount})` : t("notifications")}
              className="relative rounded-md border border-stone-300 px-2.5 py-1 font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              {t("notifications")}
              {unreadCount > 0 ? (
                <span className="ml-1.5 rounded-full bg-red-600 px-1.5 py-0.5 text-[11px] font-semibold text-white">
                  {unreadCount}
                </span>
              ) : null}
            </Link>
          ) : null}
          <button
            type="button"
            onClick={() => setPaletteOpen(true)}
            className="rounded-md border border-stone-300 px-2.5 py-1 font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            ⌘K
          </button>
          <LanguageSwitcher />
          <ThemeToggle />
          {user ? (
            <>
              <span className="hidden text-stone-500 sm:inline">{user.email}</span>
              <button
                type="button"
                className="rounded-md border border-stone-300 px-3 py-1 font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
                onClick={async () => {
                  await logout();
                  router.push("/login");
                }}
              >
                {t("logout")}
              </button>
            </>
          ) : (
            <>
              <Link href="/login" className="font-medium hover:underline">
                Log in
              </Link>
              <Link href="/register" className="font-medium hover:underline">
                Sign up
              </Link>
            </>
          )}
        </nav>
      </div>
      {paletteOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center bg-black/40 px-4 pt-24"
          onClick={() => setPaletteOpen(false)}
          role="presentation"
        >
          <div
            className="w-full max-w-md rounded-lg border border-stone-200 bg-white p-3 shadow-xl dark:border-stone-700 dark:bg-stone-900"
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-label="Quick navigation"
          >
            <input
              autoFocus
              value={paletteQuery}
              onChange={(e) => setPaletteQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && paletteActions[0]) {
                  paletteActions[0].run();
                  setPaletteOpen(false);
                }
              }}
              placeholder="Go to project, action… (⌘K)"
              className="w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900"
            />
            <ul className="mt-2 max-h-72 overflow-y-auto">
              {paletteActions.map((action, i) => (
                <li key={`${action.label}-${i}`}>
                  <button
                    type="button"
                    className="flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm hover:bg-stone-100 dark:hover:bg-stone-800"
                    onClick={() => {
                      action.run();
                      setPaletteOpen(false);
                    }}
                  >
                    <span className="font-medium">{action.label}</span>
                    {action.hint ? <span className="text-xs text-stone-400">{action.hint}</span> : null}
                  </button>
                </li>
              ))}
              {paletteActions.length === 0 ? (
                <li className="px-2 py-1.5 text-sm text-stone-500">No matches</li>
              ) : null}
            </ul>
          </div>
        </div>
      ) : null}
    </header>
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <LocaleProvider>
      <AuthProvider>
        <div className="flex min-h-screen">
          <Sidebar />
          <div className="min-w-0 flex-1">
            <Header />
            <main className="mx-auto max-w-5xl px-4 py-8">{children}</main>
          </div>
        </div>
      </AuthProvider>
      </LocaleProvider>
    </QueryClientProvider>
  );
}
