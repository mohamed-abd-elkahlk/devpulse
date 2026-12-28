"use client";

import { useQuery } from "@tanstack/react-query";
import { useParams, useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { Button } from "../../../components/ui/button.js";
import { Input } from "../../../components/ui/input.js";
import { ErrorState, LoadingState, errorMessage } from "../../../components/states.js";
import { api } from "../../../lib/api.js";
import { Checkbox } from "../../../components/ui/checkbox.js";
import { Label } from "../../../components/ui/label.js";
import { Textarea } from "../../../components/ui/textarea.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select.js";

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
            <Label htmlFor="request-type" className="mb-1 block text-sm font-medium">Request type</Label>
            <Select value={selectedType?.id ?? ""} onValueChange={(v) => setRequestTypeId(v)}>
              <SelectTrigger id="request-type" className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* items */}{desk.requestTypes.map((t) => (
                <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
              ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <div>
          <Label htmlFor="portal-title" className="mb-1 block text-sm font-medium">Title</Label>
          <Input id="portal-title" required value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="portal-desc" className="mb-1 block text-sm font-medium">Description</Label>
          <Textarea
            id="portal-desc"
            rows={5}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900"
          />
        </div>
        {(selectedType?.formFields ?? []).map((f) => (
          <div key={f.key}>
            <Label htmlFor={`pf-${f.key}`} className="mb-1 block text-sm font-medium">
              {f.label}
              {f.required ? " *" : ""}
            </Label>
            {f.kind === "select" ? (
              <Select value={(fields[f.key] ?? "") || "__none__"} onValueChange={(v) => setFields((prev) => ({ ...prev, [f.key]: (v === "__none__" ? "" : v) }))}>
                <SelectTrigger id={`pf-${f.key}`} className={inputClass}>
                  <SelectValue placeholder="—" />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}<SelectItem value="__none__">—</SelectItem>
                {f.options.map((o) => (
                  <SelectItem key={o} value={o}>{o}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            ) : f.kind === "checkbox" ? (
              <Checkbox
                id={`pf-${f.key}`}
                
                checked={fields[f.key] === "true"}
                onCheckedChange={(checked) => setFields((prev) => ({ ...prev, [f.key]: String(checked === true) }))}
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
          <Label htmlFor="customer-name" className="mb-1 block text-sm font-medium">Your name</Label>
          <Input id="customer-name" required value={customerName} onChange={(e) => setCustomerName(e.target.value)} />
        </div>
        <div>
          <Label htmlFor="customer-email" className="mb-1 block text-sm font-medium">Email</Label>
          <Input id="customer-email" type="email" required value={customerEmail} onChange={(e) => setCustomerEmail(e.target.value)} />
        </div>
        <Button type="submit" disabled={busy} className="w-full">
          {busy ? "Submitting…" : "Submit request"}
        </Button>
      </form>
    </div>
  );
}
