"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/button.js";
import { Input } from "../../../components/ui/input.js";
import { ErrorState, LoadingState, errorMessage } from "../../../components/states.js";
import { api } from "../../../lib/api.js";

export default function PortalPage() {
  const params = useParams<{ slug: string }>();
  const slug = params.slug;
  const router = useRouter();
  const [requestTypeId, setRequestTypeId] = useState("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);

  const deskQuery = useQuery({
    queryKey: ["portal", slug],
    queryFn: () => api.getPortalDesk(slug),
  });
  const desk = deskQuery.data;
  const selectedType =
    desk?.requestTypes.find((t) => t.id === requestTypeId) ?? desk?.requestTypes[0] ?? null;

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api.createPortalRequest(slug, {
        requestTypeId: selectedType?.id,
        title: title.trim(),
        description,
        customerName: customerName.trim(),
        customerEmail: customerEmail.trim(),
        fields,
      });
      setCreatedUrl(res.portalUrl);
      router.push(res.portalUrl);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const inputClass =
    "flex h-9 w-full rounded-md border border-stone-300 bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 dark:border-stone-700";

  if (deskQuery.isLoading) return <LoadingState label="Loading…" />;
  if (deskQuery.error || !desk) {
    return (
      <div className="mx-auto max-w-md py-10">
        <ErrorState message={deskQuery.error ? errorMessage(deskQuery.error) : "Desk not found"} />
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md py-10">
      <h1 className="mb-1 text-2xl font-bold">{desk.name}</h1>
      <p className="mb-4 text-sm text-stone-500">Submit a request — we&apos;ll reply here and by email.</p>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}
      {createdUrl ? (
        <p role="status" className="mb-4 break-all rounded-md border border-emerald-300 bg-emerald-50 p-3 text-sm dark:border-emerald-800 dark:bg-emerald-950">
          Created! Keep this link private: <span className="font-mono text-xs">{createdUrl}</span>
        </p>
      ) : null}
      <form onSubmit={onSubmit} className="space-y-3">
        {desk.requestTypes.length > 0 ? (
          <div>
            <label htmlFor="request-type" className="mb-1 block text-sm font-medium">Request type</label>
            <select
              id="request-type"
              value={selectedType?.id ?? ""}
              onChange={(e) => setRequestTypeId(e.target.value)}
              className={inputClass}
            >
              {desk.requestTypes.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
        ) : null}
        <div>
          <label htmlFor="portal-title" className="mb-1 block text-sm font-medium">Title</label>
          <Input id="portal-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <label htmlFor="portal-desc" className="mb-1 block text-sm font-medium">Description</label>
          <textarea
            id="portal-desc"
            rows={5}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900"
          />
        </div>
        {(selectedType?.formFields ?? []).map((f) => (
          <div key={f.key}>
            <label htmlFor={`pf-${f.key}`} className="mb-1 block text-sm font-medium">
              {f.label}
              {f.required ? " *" : ""}
            </label>
            {f.kind === "select" ? (
              <select
                id={`pf-${f.key}`}
                required={f.required}
                value={fields[f.key] ?? ""}
                onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
                className={inputClass}
              >
                <option value="">—</option>
                {f.options.map((o) => (
                  <option key={o} value={o}>{o}</option>
                ))}
              </select>
            ) : f.kind === "checkbox" ? (
              <input
                id={`pf-${f.key}`}
                type="checkbox"
                checked={fields[f.key] === "true"}
                onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: String(e.target.checked) }))}
              />
            ) : (
              <Input
                id={`pf-${f.key}`}
                type={f.kind === "number" ? "number" : f.kind === "date" ? "date" : "text"}
                required={f.required}
                value={fields[f.key] ?? ""}
                onChange={(e) => setFields((prev) => ({ ...prev, [f.key]: e.target.value }))}
              />
            )}
          </div>
        ))}
        <div>
          <label htmlFor="customer-name" className="mb-1 block text-sm font-medium">Your name</label>
          <Input id="customer-name" required value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
        </div>
        <div>
          <label htmlFor="customer-email" className="mb-1 block text-sm font-medium">Email</label>
          <Input id="customer-email" type="email" required value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Submitting…" : "Submit request"}
        </Button>
      </form>
    </div>
  );
}
