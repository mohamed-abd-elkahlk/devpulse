"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ErrorState, errorMessage } from "../../components/states.js";
import { adminApi } from "../../lib/admin-api.js";

export default function LoginPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already signed in? Go straight to the dashboard.
  useEffect(() => {
    adminApi
      .session()
      .then(() => router.replace("/"))
      .catch(() => undefined);
  }, [router]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await adminApi.login(username, password);
      await queryClient.invalidateQueries({ queryKey: ["admin-session"] });
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inputClass = "w-full rounded-md border border-stone-300 px-3 py-2";
  return (
    <main className="mx-auto flex min-h-screen max-w-sm items-center px-4">
      <form onSubmit={onSubmit} className="w-full space-y-4">
        <h1 className="text-2xl font-bold">DevPulse Admin</h1>
        {error ? <ErrorState message={error} /> : null}
        <div>
          <label htmlFor="username" className="mb-1 block text-sm font-medium">Username</label>
          <input id="username" required autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} />
        </div>
        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-medium">Password</label>
          <input id="password" type="password" required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
        </div>
        <button type="submit" disabled={busy} className="w-full rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50">
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
