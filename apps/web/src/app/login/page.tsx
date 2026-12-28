"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { ErrorState, errorMessage } from "../../components/states.js";
import { Button } from "../../components/ui/button.js";
import { Field, FieldError, FieldLabel } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";
import { API_URL, api } from "../../lib/api.js";
import { useAuth } from "../../lib/auth.js";
import { useI18n } from "../../lib/i18n.js";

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
            {t("emailMeCode")}
          </Button>
        )}
      </div>
    </form>
  );
}
