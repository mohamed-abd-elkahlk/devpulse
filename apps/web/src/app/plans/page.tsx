"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { RequireAuth } from "../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../components/states.js";
import { Button } from "../../components/ui/button.js";
import { Input } from "../../components/ui/input.js";
import { api } from "../../lib/api.js";
import { Checkbox } from "../../components/ui/checkbox.js";
import { Label } from "../../components/ui/label.js";

export default function PlansPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [selectedProjects, setSelectedProjects] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  const plansQuery = useQuery({ queryKey: ["plans"], queryFn: () => api.listPlans() });
  const projectsQuery = useQuery({ queryKey: ["projects"], queryFn: () => api.listProjects() });
  const projects = projectsQuery.data?.items ?? [];

  const createMutation = useMutation({
    mutationFn: () => api.createPlan({ name: name.trim(), projectIds: selectedProjects, startDate, endDate }),
    onSuccess: async (plan) => {
      await queryClient.invalidateQueries({ queryKey: ["plans"] });
      router.push(`/plans/${plan.id}`);
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() && selectedProjects.length > 0 && startDate && endDate) createMutation.mutate();
  };

  return (
    <RequireAuth>
      <h1 className="mb-1 flex items-center gap-2 text-2xl font-bold">
        <CalendarRange className="size-6" aria-hidden /> Plans
      </h1>
      <p className="mb-4 text-sm text-stone-500">
        Cross-project roadmaps: place dated issues across projects, check weekly capacity, and try what-if scenarios.
      </p>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}

      <form onSubmit={onSubmit} className="mb-6 rounded-md border border-stone-200 p-3 dark:border-stone-800">
        <h2 className="mb-2 flex items-center gap-1 font-semibold">
          <Plus className="size-4" aria-hidden /> New plan
        </h2>
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Label htmlFor="plan-name" className="mb-1 block text-sm font-medium">Name</Label>
            <Input id="plan-name" required value={name} onChange={(e) => setName(e.target.value)} placeholder="2027 Roadmap" />
          </div>
          <div>
            <Label htmlFor="plan-start" className="mb-1 block text-sm font-medium">Start</Label>
            <Input id="plan-start" type="date" required value={startDate} onChange={(e) => setStartDate(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="plan-end" className="mb-1 block text-sm font-medium">End</Label>
            <Input id="plan-end" type="date" required value={endDate} onChange={(e) => setEndDate(e.target.value)} />
          </div>
          <Button type="submit" size="sm" disabled={createMutation.isPending || selectedProjects.length === 0}>
            Create plan
          </Button>
        </div>
        <fieldset className="mt-3">
          <legend className="mb-1 text-sm font-medium">Projects</legend>
          {projectsQuery.isLoading ? (
            <LoadingState label="Loading projects…" />
          ) : projects.length === 0 ? (
            <p className="text-sm text-stone-500">No projects yet — create one first.</p>
          ) : (
            <div className="flex flex-wrap gap-3">
              {projects.map((p) => (
                <Label key={p.id} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    
                    checked={selectedProjects.includes(p.id)}
                    onCheckedChange={(checked) =>
                      setSelectedProjects((prev) =>
                        checked === true ? [...prev, p.id] : prev.filter((x) => x !== p.id),
                      )
                    }
                  />
                  {p.name}
                </Label>
              ))}
            </div>
          )}
        </fieldset>
      </form>

      {plansQuery.isLoading ? (
        <LoadingState label="Loading plans…" />
      ) : plansQuery.error ? (
        <ErrorState message={errorMessage(plansQuery.error)} />
      ) : (plansQuery.data?.items ?? []).length === 0 ? (
        <EmptyState message="No plans yet — create one above." />
      ) : (
        <ul className="space-y-2">
          {(plansQuery.data?.items ?? []).map((plan) => (
            <li key={plan.id} className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
              <Link href={`/plans/${plan.id}`} className="font-medium hover:underline">
                {plan.name}
              </Link>
              <span className="ml-2 text-sm text-stone-500">
                {plan.startDate} → {plan.endDate} · {plan.projects.map((p) => p.name).join(", ")} · {plan.itemCount} items ·{" "}
                {plan.scenarioCount} scenarios
              </span>
            </li>
          ))}
        </ul>
      )}
    </RequireAuth>
  );
}
