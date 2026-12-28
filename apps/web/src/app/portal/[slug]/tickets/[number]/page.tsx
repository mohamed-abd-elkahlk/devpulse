"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Button } from "../../../../../components/ui/button.js";
import { ErrorState, LoadingState, errorMessage } from "../../../../../components/states.js";
import { api } from "../../../../../lib/api.js";
import { formatDate, formatDateTime } from "../../../../../lib/format.js";
import { Label } from "../../../../../components/ui/label.js";
import { Textarea } from "../../../../../components/ui/textarea.js";

type PortalTicket = Awaited<ReturnType<typeof api.getPortalTicket>>;

export default function PortalTicketPage() {
  const params = useParams<{ slug: string; number: string }>();
  const slug = params.slug;
  const number = Number(params.number);
  const [token, setToken] = useState<string | null>(null);
  const [ticket, setTicket] = useState<PortalTicket | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const fromQuery = new URLSearchParams(window.location.search).get("token");
    const stored = sessionStorage.getItem(`portal-token:${slug}:${number}`);
    const resolved = fromQuery ?? stored;
    if (!resolved) {
      setError("Missing access token — open the link from your confirmation email.");
      setLoading(false);
      return;
    }
    setToken(resolved);
    sessionStorage.setItem(`portal-token:${slug}:${number}`, resolved);
  }, [slug, number]);

  const load = async (tok: string) => {
    setLoading(true);
    try {
      setTicket(await api.getPortalTicket(slug, number, tok));
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (token) void load(token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!token || !body.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.postPortalComment(slug, number, token, body.trim());
      setBody("");
      await load(token);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading ticket…" />;

  return (
    <div className="mx-auto max-w-2xl py-10">
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}
      {ticket ? (
        <>
          <h1 className="text-2xl font-bold">
            {ticket.ticket.key ?? `#${ticket.ticket.number}`} {ticket.ticket.title}
          </h1>
          <p className="mb-4 mt-1 text-sm text-stone-500">
            {ticket.ticket.status} · {ticket.ticket.priority} · opened{" "}
            {formatDate(ticket.ticket.createdAt)}
            {ticket.ticket.slaDueAt
              ? ` · response due ${formatDateTime(ticket.ticket.slaDueAt)}`
              : ""}
          </p>
          <ul className="mb-6 space-y-3">
            {ticket.messages.map((m) => (
              <li
                key={m.id}
                className={`rounded-lg border p-3 text-sm dark:border-stone-800 ${
                  m.kind === "customer"
                    ? "bg-stone-50 dark:bg-stone-900"
                    : "ml-8 border-stone-200 bg-white dark:bg-stone-900"
                }`}
              >
                <p className="mb-1 text-xs font-medium text-stone-500">
                  {m.authorName} · {m.kind === "customer" ? "You" : "Support"} ·{" "}
                  {formatDateTime(m.createdAt)}
                </p>
                <p className="whitespace-pre-wrap">{m.body}</p>
              </li>
            ))}
          </ul>
          <form onSubmit={onSubmit} className="space-y-2">
            <Label htmlFor="portal-reply" className="mb-1 block text-sm font-medium">
              Reply
            </Label>
            <Textarea
              id="portal-reply"
              rows={3}
              required
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900"
            />
            <Button type="submit" disabled={busy || !body.trim()}>
              {busy ? "Posting…" : "Post reply"}
            </Button>
          </form>
        </>
      ) : null}
    </div>
  );
}
