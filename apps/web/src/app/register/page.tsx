"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { Controller, useForm } from "react-hook-form";
import { z } from "zod";
import { ErrorState, errorMessage } from "../../components/states.js";
import { useAuth } from "../../lib/auth.js";
import { Button } from "../../components/ui/button.js";
import { Field, FieldError, FieldGroup, FieldLabel } from "../../components/ui/field.js";
import { Input } from "../../components/ui/input.js";

const registerSchema = z.object({
  name: z.string().trim().min(1, "Name is required"),
  email: z.string().trim().email("Enter a valid email address"),
  password: z
    .string()
    .min(12, "Password must be at least 12 characters")
    .max(128, "Password must be at most 128 characters"),
});

type RegisterValues = z.infer<typeof registerSchema>;

export default function RegisterPage() {
  const { user, ready, register } = useAuth();
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [inviteToken, setInviteToken] = useState<string | null>(null);

  const {
    control,
    handleSubmit,
    setValue,
    formState: { isSubmitting },
  } = useForm<RegisterValues>({
    resolver: zodResolver(registerSchema),
    defaultValues: { name: "", email: "", password: "" },
  });

  useEffect(() => {
    if (ready && user) router.replace("/");
  }, [ready, user, router]);

  // Invitation links land here: ?invite=<token>&email=<invited email>
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite");
    const invitedEmail = params.get("email");
    if (token) setInviteToken(token);
    if (invitedEmail) setValue("email", invitedEmail);
  }, [setValue]);

  const onSubmit = handleSubmit(async (values) => {
    setError(null);
    try {
      await register({ ...values, inviteToken: inviteToken ?? undefined });
      router.push("/");
    } catch (err) {
      setError(errorMessage(err));
    }
  });

  return (
    <form onSubmit={onSubmit} className="mx-auto max-w-sm space-y-4" noValidate>
      <h1 className="text-2xl font-bold">Sign up</h1>
      {inviteToken ? (
        <p role="status" className="rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          You’re accepting a project invitation — create your account to join the team.
        </p>
      ) : null}
      {error ? <ErrorState message={error} /> : null}
      <FieldGroup>
        <Controller
          name="name"
          control={control}
          render={({ field, fieldState }) => (
            <Field>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input id="name" autoComplete="name" {...field} />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="email"
          control={control}
          render={({ field, fieldState }) => (
            <Field>
              <FieldLabel htmlFor="email">Email</FieldLabel>
              <Input id="email" type="email" autoComplete="email" {...field} />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
        <Controller
          name="password"
          control={control}
          render={({ field, fieldState }) => (
            <Field>
              <FieldLabel htmlFor="password">Password</FieldLabel>
              <Input id="password" type="password" autoComplete="new-password" {...field} />
              <FieldError errors={[fieldState.error]} />
            </Field>
          )}
        />
      </FieldGroup>
      <Button type="submit" disabled={isSubmitting} className="w-full">
        {isSubmitting ? "Signing up…" : "Sign up"}
      </Button>
    </form>
  );
}
