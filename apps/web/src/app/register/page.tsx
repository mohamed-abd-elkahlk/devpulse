"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ErrorState, errorMessage } from "../../components/states.js";
import { useAuth } from "../../lib/auth.js";

export default function RegisterPage() {
  const { user, ready, register } = useAuth();
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [inviteToken, setInviteToken] = useState<string | null>(null);

  useEffect(() => {
    if (ready && user) router.replace("/");
  }, [ready, user, router]);

  // Invitation links land here: ?invite=<token>&email=<invited email>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite");
    const invitedEmail = params.get("email");
    if (token) setInviteToken(token);
    if (invitedEmail) setEmail(invitedEmail);
  }, []);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await register({ name, email, password, inviteToken: inviteToken ?? undefined });
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inputClass = "w-full rounded-md border border-stone-300 px-3 py-2";
  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-sm space-y-4">
      <h1 className="text-2xl font-bold">Sign up</h1>
      {inviteToken ? (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          You’re accepting a project invitation — create your account to join the team.
        </p>
      ) : null}
      {error ? <ErrorState message={error} /> : null}
      <div>
        <label htmlFor="name" className="mb-1 block text-sm font-medium">Name</label>
        <input id="name" required value={name} onChange={(e) => setName(e.target.value)} className={inputClass} />
      </div>
      <div>
        <label htmlFor="email" className="mb-1 block text-sm font-medium">Email</label>
        <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} />
      </div>
      <div>
        <label htmlFor="password" className="mb-1 block text-sm font-medium">Password</label>
        <input id="password" type="password" required minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
      </div>
      <button type="submit" disabled={busy} className="w-full rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50">
        {busy ? "Signing up…" : "Sign up"}
      </button>
    </form>
  );
}
