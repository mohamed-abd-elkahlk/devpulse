"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { Mail } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { ErrorState, errorMessage } from "@/components/states";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { API_URL, api } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { useI18n } from "@/lib/i18n";

/** Brand glyphs: lucide dropped brand icons — official paths (simple-icons /
 *  Google), GitHub in currentColor so it adapts to light/dark themes. */
function GithubIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className="size-4 shrink-0" aria-hidden="true">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  );
}

function GoogleIcon() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" aria-hidden="true">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email address"),
  password: z.string().min(1, "Password is required"),
});

const otpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});

type LoginValues = z.infer<typeof loginSchema>;
type OtpValues = z.infer<typeof otpSchema>;

export default function LoginPage() {
  const { user, ready, login, loginWithOtp } = useAuth();
  const { t } = useI18n();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [otpSent, setOtpSent] = useState(false);

  const loginForm = useForm<LoginValues>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });
  const otpForm = useForm<OtpValues>({
    resolver: zodResolver(otpSchema),
    defaultValues: { code: "" },
  });
  const watchedEmail = loginForm.watch("email");

  const onRequestOtp = async () => {
    setError(null);
    try {
      await api.requestOtp(loginForm.getValues("email"));
      setOtpSent(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const onVerifyOtp = otpForm.handleSubmit(async (values) => {
    setError(null);
    try {
      await loginWithOtp(loginForm.getValues("email"), values.code);
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  useEffect(() => {
    if (ready && user) router.replace("/");
  }, [ready, user, router]);

  const onSubmit = loginForm.handleSubmit(async (values) => {
    setError(null);
    try {
      await login(values.email, values.password);
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-sm space-y-4" noValidate>
      <h1 className="text-2xl font-bold">{t("loginTitle")}</h1>
      {error ? <ErrorState message={error} /> : null}
      <Field>
        <FieldLabel htmlFor="email">{t("email")}</FieldLabel>
        <Controller
          name="email"
          control={loginForm.control}
          render={({ field, fieldState }) => (
            <>
              <Input id="email" type="email" autoComplete="email" {...field} />
              <FieldError errors={[fieldState.error]} />
            </>
          )}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="password">{t("password")}</FieldLabel>
        <Controller
          name="password"
          control={loginForm.control}
          render={({ field, fieldState }) => (
            <>
              <Input id="password" type="password" autoComplete="current-password" {...field} />
              <FieldError errors={[fieldState.error]} />
            </>
          )}
        />
      </Field>
      <Button type="submit" disabled={loginForm.formState.isSubmitting} className="w-full">
        {loginForm.formState.isSubmitting ? t("loggingIn") : t("logIn")}
      </Button>

      <div className="border-t border-stone-200 pt-4 dark:border-stone-800">
        <p className="mb-2 text-sm font-medium">{t("continueWith")}</p>
        <div className="grid grid-cols-2 gap-2">
          <a
            href={`${API_URL}/api/v1/auth/oauth/github/start`}
            className="inline-flex items-center justify-center gap-2 rounded-md border border-stone-300 px-4 py-2 text-center text-sm font-medium hover:bg-stone-50 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            <GithubIcon />
            GitHub
          </a>
          <a
            href={`${API_URL}/api/v1/auth/oauth/google/start`}
            className="inline-flex items-center justify-center gap-2 rounded-md border border-stone-300 px-4 py-2 text-center text-sm font-medium hover:bg-stone-50 dark:border-stone-700 dark:hover:bg-stone-800"
          >
            <GoogleIcon />
            Google
          </a>
        </div>
        <p className="mt-3 text-sm font-medium">{t("emailCodeLogin")}</p>
        {otpSent ? (
          <form onSubmit={onVerifyOtp} className="mt-2 flex gap-2" noValidate>
            <div className="flex-1">
              <Field>
                <FieldLabel htmlFor="otp-code" className="sr-only">6-digit code</FieldLabel>
                <Controller
                  name="code"
                  control={otpForm.control}
                  render={({ field, fieldState }) => (
                    <>
                      <Input id="otp-code" inputMode="numeric" maxLength={6} placeholder="123456" {...field} />
                      <FieldError errors={[fieldState.error]} />
                    </>
                  )}
                />
              </Field>
            </div>
            <Button type="submit" disabled={otpForm.formState.isSubmitting}>
              {otpForm.formState.isSubmitting ? t("verifying") : t("verify")}
            </Button>
          </form>
        ) : (
          <Button
            type="button"
            variant="outline"
            disabled={loginForm.formState.isSubmitting || !watchedEmail.includes("@")}
            onClick={onRequestOtp}
            className="mt-1 w-full"
          >
            <Mail className="size-4 text-amber-500" aria-hidden />
            {t("emailMeCode")}
          </Button>
        )}
      </div>
    </form>
  );
}
