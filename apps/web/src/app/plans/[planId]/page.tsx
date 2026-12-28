"use client";

import { useMutation, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, FlaskConical, Gauge, Wand2 } from "lucide-react";
import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../components/states.js";
import { Button } from "../../../components/ui/button.js";
import { Input } from "../../../components/ui/input.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../components/ui/table.js";
import { api, type PlanCapacity, type PlanItemRow } from "../../../lib/api.js";
import { Label } from "../../../components/ui/label.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../components/ui/select.js";

const selectClass =
  "flex h-9 rounded-md border border-stone-300 bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 dark:border-stone-700 dark:bg-stone-900";

function CapacityWeeks({ capacity }: { capacity: PlanCapacity }) {
  return (
    <div>
      <p className="mb-1 text-sm text-stone-500">
        Total <strong className="text-stone-800 dark:text-stone-100">{capacity.totalPoints} pts</strong>
        {capacity.capacityPointsPerWeek !== null ? ` · capacity ${capacity.capacityPointsPerWeek}/week` : ""}
        {capacity.overCapacityWeeks.length > 0 ? ` · over capacity: ${capacity.overCapacityWeeks.join(", ")}` : ""}
      </p>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Week of</TableHead>
            <TableHead>Load (pts)</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {capacity.weeks.map((w) => (
            <TableRow key={w.weekStart}>
              <TableCell>{w.weekStart}</TableCell>
              <TableCell className={w.overCapacity ? "font-semibold text-red-600" : undefined}>
                {w.loadPoints}
                {w.overCapacity ? " · over" : ""}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export default function PlanDetailPage({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = use(params);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  const [addIssueId, setAddIssueId] = useState("");
  const [addStart, setAddStart] = useState("");
  const [addEnd, setAddEnd] = useState("");
  const [capInput, setCapInput] = useState("");
  const [planCapacity, setPlanCapacity] = useState<PlanCapacity | null>(null);
  const [scenarioName, setScenarioName] = useState("");
  const [scenarioCapacity, setScenarioCapacity] = useState("");
  const [selectedScenarioId, setSelectedScenarioId] = useState<string | null>(null);
  const [scenarioDates, setScenarioDates] = useState<Record<string, string>>({});

  const planQuery = useQuery({ queryKey: ["plan", planId], queryFn: () => api.getPlan(planId) });
  const plan = planQuery.data;
  const projectIds = (plan?.projects ?? []).map((p) => p.id).join(",");

  const projectIssuesQueries = useQueries({
    queries: (plan?.projects ?? []).map((p) => ({
      queryKey: ["issues", p.id, "plan-add"],
      queryFn: () => api.listIssues(p.id, {}),
    })),
    combine: (results) => results.flatMap((r) => r.data?.items ?? []),
  });

  const scenarioQuery = useQuery({
    queryKey: ["plan-scenario", planId, selectedScenarioId],
    queryFn: () => api.getScenario(planId, selectedScenarioId!),
    enabled: Boolean(selectedScenarioId),
  });
  const scenarioCapacityQuery = useQuery({
    queryKey: ["plan-scenario-capacity", planId, selectedScenarioId],
    queryFn: () => api.getScenarioCapacity(planId, selectedScenarioId!),
    enabled: Boolean(selectedScenarioId),
  });

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["plan", planId] }),
      queryClient.invalidateQueries({ queryKey: ["plans"] }),
      queryClient.invalidateQueries({ queryKey: ["plan-scenario", planId, selectedScenarioId] }),
      queryClient.invalidateQueries({ queryKey: ["plan-scenario-capacity", planId, selectedScenarioId] }),
    ]);
  const onError = (err: unknown) => setError(errorMessage(err));

  const addItem = useMutation({
    mutationFn: () => api.addPlanItem(planId, { issueId: addIssueId, plannedStart: addStart, plannedEnd: addEnd }),
    onSuccess: invalidate,
    onError,
  });
  const removeItem = useMutation({
    mutationFn: (itemId: string) => api.deletePlanItem(planId, itemId),
    onSuccess: invalidate,
    onError,
  });
  const autoSchedule = useMutation({
    mutationFn: () => api.autoSchedulePlan(planId),
    onSuccess: async () => {
      setPlanCapacity(null);
      await invalidate();
    },
    onError,
  });
  const loadCapacity = useMutation({
    mutationFn: () => api.getPlanCapacity(planId, capInput ? Number(capInput) : undefined),
    onSuccess: (data) => setPlanCapacity(data),
    onError,
  });
  const createScenario = useMutation({
    mutationFn: () =>
      api.createScenario(planId, {
        name: scenarioName.trim(),
        capacityPointsPerWeek: scenarioCapacity ? Number(scenarioCapacity) : null,
      }),
    onSuccess: async (scenario) => {
      setScenarioName("");
      setScenarioCapacity("");
      setSelectedScenarioId(scenario.id);
      await invalidate();
    },
    onError,
  });
  const deletePlan = useMutation({
    mutationFn: () => api.deletePlan(planId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["plans"] }),
    onError,
  });
  const patchScenarioItem = useMutation({
    mutationFn: (input: { itemId: string; plannedStart: string }) =>
      api.patchScenarioItem(planId, selectedScenarioId!, input.itemId, { plannedStart: input.plannedStart }),
    onSuccess: invalidate,
    onError,
  });
  const autoScheduleScenario = useMutation({
    mutationFn: () => api.autoScheduleScenario(planId, selectedScenarioId!),
    onSuccess: invalidate,
    onError,
  });

  const busy =
    addItem.isPending || removeItem.isPending || autoSchedule.isPending || loadCapacity.isPending ||
    createScenario.isPending || patchScenarioItem.isPending || autoScheduleScenario.isPending;

  const submitAdd = (e: FormEvent) => {
    e.preventDefault();
    if (addIssueId && addStart && addEnd) addItem.mutate();
  };
  const submitScenario = (e: FormEvent) => {
    e.preventDefault();
    if (scenarioName.trim()) createScenario.mutate();
  };

  const issueLabel = (item: PlanItemRow) =>
    item.issue ? `${item.issue.issueKey ?? `#${item.issue.number}`} ${item.issue.title}` : item.issueId;

  if (planQuery.isLoading) return <RequireAuth><LoadingState label="Loading plan…" /></RequireAuth>;
  if (planQuery.error || !plan) {
    return (
      <RequireAuth>
        <ErrorState message={planQuery.error ? errorMessage(planQuery.error) : "Plan not found"} />
      </RequireAuth>
    );
  }
  void projectIds;

  return (
    <RequireAuth>
      <Link href="/plans" className="text-sm font-medium hover:underline">
        ← All plans
      </Link>
      <div className="mb-1 mt-2 flex flex-wrap items-center gap-3">
        <h1 className="flex items-center gap-2 text-2xl font-bold">
          <CalendarRange className="size-6" aria-hidden /> {plan.name}
        </h1>
        <span className="text-sm text-stone-500">
          {plan.startDate} → {plan.endDate} · {plan.projects.map((p) => p.name).join(", ")}
        </span>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => autoSchedule.mutate()}
        >
          <Wand2 aria-hidden /> Auto-schedule
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={deletePlan.isPending} onClick={() => deletePlan.mutate()}>
          Delete plan
        </Button>
      </div>
      {plan.description ? <p className="mb-3 text-sm text-stone-500">{plan.description}</p> : null}
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}

      <section className="mb-8">
        <h2 className="mb-2 font-semibold">Timeline items</h2>
        <form onSubmit={submitAdd} className="mb-3 flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="item-issue" className="mb-1 block text-sm font-medium">Issue (any linked project)</Label>
            <Select value={addIssueId || "__none__"} onValueChange={(v) => setAddIssueId((v === "__none__" ? "" : v))}>
              <SelectTrigger id="item-issue" className={selectClass}>
                <SelectValue placeholder="Select…" />
              </SelectTrigger>
              <SelectContent>
                {/* items */}<SelectItem value="__none__">Select…</SelectItem>
              {projectIssuesQueries.map((i) => (
                <SelectItem key={i.id} value={i.id}>
                  {i.key ?? `#${i.number}`} {i.title}
                </SelectItem>
              ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="item-start" className="mb-1 block text-sm font-medium">Planned start</Label>
            <Input id="item-start" type="date" required value={addStart} onChange={(e) => setAddStart(e.target.value)} />
          </div>
          <div>
            <Label htmlFor="item-end" className="mb-1 block text-sm font-medium">Planned end</Label>
            <Input id="item-end" type="date" required value={addEnd} onChange={(e) => setAddEnd(e.target.value)} />
          </div>
          <Button type="submit" size="sm" disabled={busy || !addIssueId}>Add item</Button>
        </form>
        {plan.items.length === 0 ? (
          <EmptyState message="No items yet — add issues to the timeline above." />
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Issue</TableHead>
                <TableHead>Planned</TableHead>
                <TableHead>Estimate</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {plan.items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell className="font-medium">
                    <Link href={`/issues/${item.issueId}`} className="hover:underline">{issueLabel(item)}</Link>
                  </TableCell>
                  <TableCell>{item.plannedStart} → {item.plannedEnd}</TableCell>
                  <TableCell>{item.issue?.estimate ?? "—"}</TableCell>
                  <TableCell>
                    <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => removeItem.mutate(item.id)}>
                      Remove
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>

      <section className="mb-8">
        <h2 className="mb-2 flex items-center gap-2 font-semibold">
          <Gauge className="size-4" aria-hidden /> Capacity
        </h2>
        <div className="mb-2 flex flex-wrap items-end gap-2">
          <div>
            <Label htmlFor="cap-input" className="mb-1 block text-sm font-medium">Points / week (optional)</Label>
            <Input id="cap-input" type="number" min={1} value={capInput} onChange={(e) => setCapInput(e.target.value)} placeholder="10" className="w-36" />
          </div>
          <Button type="button" size="sm" disabled={busy} onClick={() => loadCapacity.mutate()}>
            Load capacity
          </Button>
        </div>
        {planCapacity ? <CapacityWeeks capacity={planCapacity} /> : <p className="text-sm text-stone-500">Weekly load is computed from item estimates by start week.</p>}
      </section>

      <section>
        <h2 className="mb-2 flex items-center gap-2 font-semibold">
          <FlaskConical className="size-4" aria-hidden /> What-if scenarios
        </h2>
        <form onSubmit={submitScenario} className="mb-3 flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <Label htmlFor="sc-name" className="mb-1 block text-sm font-medium">Scenario name</Label>
            <Input id="sc-name" required value={scenarioName} onChange={(e) => setScenarioName(e.target.value)} placeholder="Lean Q1" />
          </div>
          <div>
            <Label htmlFor="sc-cap" className="mb-1 block text-sm font-medium">Capacity / week (optional)</Label>
            <Input id="sc-cap" type="number" min={1} value={scenarioCapacity} onChange={(e) => setScenarioCapacity(e.target.value)} className="w-36" />
          </div>
          <Button type="submit" size="sm" disabled={busy || !scenarioName.trim()}>Create scenario (copies items)</Button>
        </form>
        {(plan.scenarios ?? []).length === 0 ? (
          <p className="text-sm text-stone-500">No scenarios yet.</p>
        ) : (
          <div className="mb-3 flex flex-wrap gap-2">
            {(plan.scenarios ?? []).map((s) => (
              <Button
                key={s.id}
                type="button"
                size="sm"
                variant={selectedScenarioId === s.id ? "default" : "outline"}
                onClick={() => setSelectedScenarioId(s.id)}
              >
                {s.name} ({s.itemCount})
              </Button>
            ))}
          </div>
        )}
        {selectedScenarioId ? (
          scenarioQuery.isLoading ? (
            <LoadingState label="Loading scenario…" />
          ) : scenarioQuery.data ? (
            <div>
              <div className="mb-2 flex flex-wrap items-center gap-2">
                <span className="text-sm font-medium">
                  {scenarioQuery.data.name}
                  {scenarioQuery.data.capacityPointsPerWeek !== null ? ` · ${scenarioQuery.data.capacityPointsPerWeek} pts/week` : ""}
                </span>
                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => autoScheduleScenario.mutate()}>
                  <Wand2 aria-hidden /> Auto-schedule scenario
                </Button>
              </div>
              {scenarioCapacityQuery.data ? <CapacityWeeks capacity={scenarioCapacityQuery.data} /> : null}
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Issue</TableHead>
                    <TableHead>Planned</TableHead>
                    <TableHead>Move start</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {scenarioQuery.data.items.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">{issueLabel(item)}</TableCell>
                      <TableCell>{item.plannedStart} → {item.plannedEnd}</TableCell>
                      <TableCell>
                        <div className="flex items-center gap-1">
                          <Input
                            type="date"
                            aria-label={`New start for ${issueLabel(item)}`}
                            value={scenarioDates[item.id] ?? ""}
                            onChange={(e) => setScenarioDates((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            className="w-40"
                          />
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={busy || !scenarioDates[item.id]}
                            onClick={() => patchScenarioItem.mutate({ itemId: item.id, plannedStart: scenarioDates[item.id]! })}
                          >
                            Move
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          ) : null
        ) : null}
      </section>
    </RequireAuth>
  );
}
