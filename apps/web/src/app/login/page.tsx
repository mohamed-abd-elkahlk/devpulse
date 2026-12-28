"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { ErrorState } from "../../components/states.js";
import { api, API_URL } from "../../lib/api.js";
import { useI18n } from "../../lib/i18n.js";
import { useAuth } from "../../lib/auth.js";
import { errorMessage } from "../../components/states.js";

export default function LoginPage() {
  const { user, ready, login, loginWithOtp } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [otpCode, setOtpCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [otpBusy, setOtpBusy] = useState(false);

  const onRequestOtp = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.requestOtp(email);
      setOtpSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const onVerifyOtp = async (event: FormEvent) => {
    event.preventDefault();
    setOtpBusy(true);
    setError(null);
    try {
      await loginWithOtp(email, otpCode.trim());
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setOtpBusy(false);
    }
  };

  useEffect(() => {
    if (ready && user) router.replace("/");
  }, [ready, user, router]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await login(email, password);
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-sm space-y-4">
      <h1 className="text-2xl font-bold">{t("loginTitle")}</h1>
      {error ? <ErrorState message={error} /> : null}
      <div>
        <label htmlFor="email" className="mb-1 block text-sm font-medium">{t("email")}</label>
        <input id="email" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
      </div>
      <div>
        <label htmlFor="password" className="mb-1 block text-sm font-medium">{t("password")}</label>
        <input id="password" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
      </div>
      <button type="submit" disabled={busy} className="w-full rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50">
        {busy ? t("loggingIn") : t("logIn")}
      </button>

      <div className="border-t border-stone-200 pt-4 dark:border-stone-800">
        <p className="mb-2 text-sm font-medium">{t("continueWith")}</p>
        <div className="grid grid-cols-2 gap-2">
          <a
            href={`${API_URL}/api/v1/auth/oauth/github/start`}
            className="rounded-md border border-stone-300 px-4 py-2 text-center text-sm font-medium hover:bg-stone-50 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            GitHub
          </a>
          <a
            href={`${API_URL}/api/v1/auth/oauth/google/start`}
            className="rounded-md border border-stone-300 px-4 py-2 text-center text-sm font-medium hover:bg-stone-50 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            Google
          </a>
        </div>
        <p className="mt-3 text-sm font-medium">{t("emailCodeLogin")}</p>
        {otpSent ? (
          <form onSubmit={onVerifyOtp} className="mt-2 flex gap-2">
            <div className="flex-1">
              <label htmlFor="otp-code" className="sr-only">6-digit code</label>
              <input
                id="otp-code"
                required
                inputMode="numeric"
                pattern="[0-9]{6}"
                maxLength={6}
                value={otpCode}
                onChange={(e) => setOtpCode(e.target.value)}
                placeholder="123456"
                className="w-full rounded-md border border-stone-300 px-3 py-2"
              />
            </div>
            <button
              type="submit"
              disabled={otpBusy}
              className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 font-medium text-white dark:text-stone-900 disabled:opacity-50"
            >
              {otpBusy ? t("verifying") : t("verify")}
            </button>
          </form>
        ) : (
          <button
            type="button"
            disabled={busy || !email.includes("@")}
            onClick={onRequestOtp}
            className="mt-1 w-full rounded-md border border-stone-300 px-4 py-2 font-medium disabled:opacity-50 dark:border-stone-700"
          >
            {t("emailMeCode")}
          </button>
        )}
      </div>
    </form>
  );
}
