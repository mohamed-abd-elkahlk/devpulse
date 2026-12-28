"use client";

import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { AdminShell } from "../components/AdminShell.js";
import { ErrorState, LoadingState, errorMessage } from "../components/states.js";
import { adminApi } from "../lib/admin-api.js";

export default function DashboardPage() {
  const health = useQuery({
    queryKey: ["admin-health"],
    queryFn: () => adminApi.health(),
    refetchInterval: 10_000,
  });
  const stats = useQuery({
    queryKey: ["admin-stats"],
    queryFn: () => adminApi.stats(),
    refetchInterval: 10_000,
  });

  const chartData = useMemo(
    () =>
      (stats.data?.throughput ?? []).map((point) => ({
        time: new Date(point.minute).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        succeeded: point.succeeded,
        failed: point.failed,
      })),
    [stats.data],
  );

  const counts = stats.data?.counts ?? {};

  return (
    <AdminShell>
      <h1 className="mb-6 text-2xl font-bold">System overview</h1>

      <section aria-label="Service health" className="mb-8">
        <h2 className="mb-3 font-semibold">Service health</h2>
        {health.isLoading ? (
          <LoadingState label="Checking services…" />
        ) : health.error ? (
          <ErrorState message={errorMessage(health.error)} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {(health.data?.services ?? []).map((service) => (
              <div key={service.name} className="rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 shadow-sm">
                <p className="font-medium">{service.name}</p>
                <p className="text-sm text-stone-500">
                  <span className={service.live ? "text-emerald-700" : "text-red-700"}>
                    live: {service.live ? "yes" : "no"}
                  </span>
                  {" · "}
                  <span className={service.ready ? "text-emerald-700" : "text-red-700"}>
                    ready: {service.ready ? "yes" : "no"}
                  </span>
                </p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="Job counts" className="mb-8">
        <h2 className="mb-3 font-semibold">Jobs by status</h2>
        {stats.isLoading ? (
          <LoadingState label="Loading stats…" />
        ) : stats.error ? (
          <ErrorState message={errorMessage(stats.error)} />
        ) : (
          <div className="grid gap-3 sm:grid-cols-5">
            {["queued", "running", "succeeded", "failed", "dead"].map((status) => (
              <div key={status} className="rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 px-4 py-3 text-center shadow-sm">
                <p className="text-2xl font-bold">{counts[status] ?? 0}</p>
                <p className="text-xs uppercase text-stone-500">{status}</p>
              </div>
            ))}
          </div>
        )}
      </section>

      <section aria-label="Throughput">
        <h2 className="mb-3 font-semibold">Processed per minute (last 60 min)</h2>
        {stats.isLoading ? (
          <LoadingState label="Loading throughput…" />
        ) : chartData.length === 0 ? (
          <p className="rounded-lg border border-dashed border-stone-300 bg-white dark:bg-stone-900 px-4 py-8 text-center text-sm text-stone-500">
            No completed jobs in the last hour yet.
          </p>
        ) : (
          <div className="h-64 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-4 shadow-sm">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis dataKey="time" tick={{ fontSize: 12 }} />
                <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
                <Tooltip />
                <Legend />
                <Area type="monotone" dataKey="succeeded" stroke="#059669" fill="#a7f3d0" />
                <Area type="monotone" dataKey="failed" stroke="#dc2626" fill="#fecaca" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </section>
    </AdminShell>
  );
}
