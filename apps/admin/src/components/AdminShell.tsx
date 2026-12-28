"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { adminApi } from "../lib/admin-api.js";
import { LoadingState } from "./states.js";
import { Button } from "./ui/button.js";
import { TooltipProvider } from "./ui/tooltip.js";

const NAV_LINKS = [
  { href: "/", label: "Overview" },
  { href: "/jobs", label: "Jobs" },
  { href: "/events", label: "Webhook events" },
  { href: "/admins", label: "Admins" },
] as const;

function ThemeToggle() {
  const [dark, setDark] = useState(false);
  useEffect(() => {
    setDark(document.documentElement.classList.contains("dark"));
  }, []);
  const toggle = () => {
    const next = !dark;
    setDark(next);
    document.documentElement.classList.toggle("dark", next);
    localStorage.setItem("dp-theme", next ? "dark" : "light");
  };
  return (
    <Button size="sm"
      type="button"
      onClick={toggle}
      aria-label={dark ? "Switch to light theme" : "Switch to dark theme"}
      className="rounded-md border border-stone-300 px-2.5 py-1 text-sm font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
    >
      {dark ? "Light" : "Dark"}
    </Button>
  );
}

function Sidebar({ user, role }: { user: string; role?: string }) {
  const pathname = usePathname();
  return (
    <aside className="sticky top-0 hidden h-screen w-60 shrink-0 flex-col border-r border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900 md:flex">
      <div className="px-4 py-4">
        <Link href="/" className="text-lg font-bold tracking-tight">
          DevPulse Admin
        </Link>
      </div>
      <nav aria-label="Admin" className="flex-1 space-y-1 px-2">
        {NAV_LINKS.map((link) => {
          const active = pathname === link.href;
          return (
            <Link
              key={link.href}
              href={link.href}
              aria-current={active ? "page" : undefined}
              className={`block rounded-md px-2 py-1.5 text-sm hover:bg-stone-100 dark:hover:bg-stone-800 ${
                active ? "bg-stone-100 font-semibold dark:bg-stone-800" : "font-medium"
              }`}
            >
              {link.label}
            </Link>
          );
        })}
      </nav>
      <p className="border-t border-stone-200 px-4 py-3 text-sm text-stone-500 dark:border-stone-800">
        {user}
        {role ? <span className="block text-xs">{role}</span> : null}
      </p>
    </aside>
  );
}

export function AdminShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const session = useQuery({
    queryKey: ["admin-session"],
    queryFn: () => adminApi.session(),
    retry: false,
  });

  useEffect(() => {
    if (session.isError) router.replace("/login");
  }, [session.isError, router]);

  const logout = useMutation({
    mutationFn: () => adminApi.logout(),
    onSettled: async () => {
      queryClient.removeQueries({ queryKey: ["admin-session"] });
      router.push("/login");
    },
  });

  if (session.isLoading || session.isError || !session.data) {
    return <LoadingState label="Checking your session…" />;
  }

  return (
   <TooltipProvider delayDuration={300}>
    <div className="flex min-h-screen">
      <Sidebar user={session.data.user} role={session.data.role} />
      <div className="min-w-0 flex-1">
        <header className="border-b border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
          <div className="flex items-center justify-between px-4 py-3">
            <div className="flex items-center gap-6">
              <Link href="/" className="text-lg font-bold tracking-tight md:hidden">
                DevPulse Admin
              </Link>
              <nav className="flex gap-4 text-sm font-medium md:hidden">
                <Link href="/jobs" className="hover:underline">Jobs</Link>
                <Link href="/events" className="hover:underline">Webhook events</Link>
              </nav>
            </div>
            <div className="flex items-center gap-3 text-sm">
              <ThemeToggle />
              <span className="hidden text-stone-500 sm:inline">
                {session.data.user} · {session.data.role}
              </span>
              <Button size="sm"
                type="button"
                onClick={() => logout.mutate()}
                className="rounded-md border border-stone-300 px-3 py-1 font-medium hover:bg-stone-100 dark:border-stone-700 dark:hover:bg-stone-800"
              >
                Log out
              </Button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8">{children}</main>
      </div>
    </div>
   </TooltipProvider>
  );
}
