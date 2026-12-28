"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { use, useState } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table.js";
import { api } from "../../../../lib/api.js";

export default function DeskQueuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const [statusFilter, setStatusFilter] = useState("");
  const deskQuery = useQuery({ queryKey: ["desk", id], queryFn: () => api.getDesk(id) });
  const ticketsQuery = useQuery({
    queryKey: ["desk-tickets", id, statusFilter],
    queryFn: () => api.listDeskTickets(id),
  });
  const tickets = (ticketsQuery.data?.items ?? []).filter(
    (t) => !statusFilter || t.status === statusFilter,
  );

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <div className="mb-4 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold">Service desk queue</h1>
        <span className="text-sm text-stone-500">Portal: /portal/{deskQuery.data?.slug ?? "…"}</span>
        <div className="ml-auto">
          <label htmlFor="desk-status" className="sr-only">Status filter</label>
          <select
            id="desk-status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900"
          >
            <option value="">All statuses</option>
            <option value="open">open</option>
            <option value="in_progress">in_progress</option>
            <option value="done">done</option>
          </select>
        </div>
      </div>

      {deskQuery.isLoading || ticketsQuery.isLoading ? (
        <LoadingState label="Loading queue…" />
      ) : deskQuery.error ? (
        <ErrorState message={errorMessage(deskQuery.error)} />
      ) : ticketsQuery.error ? (
        <ErrorState message={errorMessage(ticketsQuery.error)} />
      ) : tickets.length === 0 ? (
        <EmptyState message="No tickets yet. Share your portal link /portal/<slug> with customers." />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Ticket</TableHead>
              <TableHead>Customer</TableHead>
              <TableHead>Type</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>SLA due</TableHead>
              <TableHead>Assignee</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {tickets.map((t) => (
              <TableRow key={t.id}>
                <TableCell className="font-medium">
                  <Link href={`/issues/${t.id}`} className="hover:underline">
                    {t.key ?? `#${t.number}`} {t.title}
                  </Link>
                </TableCell>
                <TableCell>
                  {t.customerName ?? "—"}
                  {t.customerEmail ? <span className="block text-xs text-stone-500">{t.customerEmail}</span> : null}
                </TableCell>
                <TableCell>{t.requestType?.name ?? "—"}</TableCell>
                <TableCell>{t.status}</TableCell>
                <TableCell>
                  {t.slaDueAt ? (
                    <span className={t.slaBreached ? "font-semibold text-red-600" : undefined}>
                      {new Date(t.slaDueAt).toLocaleString()}
                      {t.slaBreached ? " · breached" : ""}
                      {t.responded ? " · responded" : ""}
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell>{t.assignee?.name ?? "Unassigned"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </RequireAuth>
  );
}
