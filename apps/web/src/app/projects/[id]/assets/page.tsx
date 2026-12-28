"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, Flame, Link2, Upload } from "lucide-react";
import Link from "next/link";
import { use, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { Button } from "../../../../components/ui/button.js";
import { Input } from "../../../../components/ui/input.js";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table.js";
import { api, type AssetImportPreview } from "../../../../lib/api.js";
import { Label } from "../../../../components/ui/label.js";
import { Textarea } from "../../../../components/ui/textarea.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";

const selectClass =
  "flex h-9 rounded-md border border-stone-300 bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 dark:border-stone-700 dark:bg-stone-900";

const textareaClass =
  "w-full rounded-md border border-stone-300 px-3 py-2 text-sm font-mono dark:border-stone-700 dark:bg-stone-900";

export default function AssetsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);

  const [typeName, setTypeName] = useState("");
  const [assetName, setAssetName] = useState("");
  const [assetTypeId, setAssetTypeId] = useState("");
  const [assetStatus, setAssetStatus] = useState("active");
  const [assetLocation, setAssetLocation] = useState("");
  const [assetSerial, setAssetSerial] = useState("");
  const [assetAttrs, setAssetAttrs] = useState("{}");
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [depToAssetId, setDepToAssetId] = useState("");
  const [depType, setDepType] = useState("depends_on");
  const [linkIssueId, setLinkIssueId] = useState("");
  const [importFormat, setImportFormat] = useState<"csv" | "json">("csv");
  const [importPayload, setImportPayload] = useState("name,type,status,location,serial_number\nsrv-1,Server,active,dc1,SN-1");
  const [preview, setPreview] = useState<AssetImportPreview | null>(null);

  const typesQuery = useQuery({ queryKey: ["asset-types", id], queryFn: () => api.listAssetTypes(id) });
  const assetsQuery = useQuery({ queryKey: ["assets", id], queryFn: () => api.listAssets(id) });
  const issuesQuery = useQuery({ queryKey: ["issues", id, "assets"], queryFn: () => api.listIssues(id, {}) });
  const assetDetailQuery = useQuery({
    queryKey: ["asset", id, selectedAssetId],
    queryFn: () => api.getAsset(id, selectedAssetId!),
    enabled: Boolean(selectedAssetId),
  });
  const impactQuery = useQuery({
    queryKey: ["asset-impact", id, selectedAssetId],
    queryFn: () => api.getAssetImpact(id, selectedAssetId!),
    enabled: Boolean(selectedAssetId),
  });

  const types = typesQuery.data?.items ?? [];
  const assets = assetsQuery.data?.items ?? [];
  const issues = issuesQuery.data?.items ?? [];
  const detail = assetDetailQuery.data;

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["asset-types", id] }),
      queryClient.invalidateQueries({ queryKey: ["assets", id] }),
      queryClient.invalidateQueries({ queryKey: ["asset", id, selectedAssetId] }),
      queryClient.invalidateQueries({ queryKey: ["asset-impact", id, selectedAssetId] }),
    ]);
  const onError = (err: unknown) => setError(errorMessage(err));

  const createType = useMutation({
    mutationFn: () => api.createAssetType(id, { name: typeName.trim() }),
    onSuccess: async () => {
      setTypeName("");
      await invalidate();
    },
    onError,
  });
  const createAsset = useMutation({
    mutationFn: () => {
      let attributes: Record<string, unknown> = {};
      try {
        attributes = JSON.parse(assetAttrs || "{}") as Record<string, unknown>;
      } catch {
        throw new Error("Attributes must be valid JSON");
      }
      return api.createAsset(id, {
        name: assetName.trim(),
        typeId: assetTypeId || null,
        status: assetStatus,
        location: assetLocation,
        serialNumber: assetSerial,
        attributes,
      });
    },
    onSuccess: async () => {
      setAssetName("");
      await invalidate();
    },
    onError,
  });
  const deleteAsset = useMutation({
    mutationFn: (assetId: string) => api.deleteAsset(id, assetId),
    onSuccess: async () => {
      setSelectedAssetId(null);
      await invalidate();
    },
    onError,
  });
  const addDependency = useMutation({
    mutationFn: () => api.addAssetDependency(id, selectedAssetId!, { toAssetId: depToAssetId, type: depType }),
    onSuccess: invalidate,
    onError,
  });
  const linkIssue = useMutation({
    mutationFn: () => api.linkAssetIssue(id, selectedAssetId!, { issueId: linkIssueId }),
    onSuccess: invalidate,
    onError,
  });
  const runPreview = useMutation({
    mutationFn: () => api.previewAssetImport(id, { format: importFormat, payload: importPayload }),
    onSuccess: (data) => setPreview(data),
    onError,
  });
  const runCommit = useMutation({
    mutationFn: () => api.commitAssetImport(id, { format: importFormat, payload: importPayload }),
    onSuccess: async () => {
      setPreview(null);
      await invalidate();
    },
    onError,
  });

  const busy =
    createType.isPending || createAsset.isPending || addDependency.isPending ||
    linkIssue.isPending || runPreview.isPending || runCommit.isPending || deleteAsset.isPending;

  const submitType = (e: FormEvent) => {
    e.preventDefault();
    if (typeName.trim()) createType.mutate();
  };
  const submitAsset = (e: FormEvent) => {
    e.preventDefault();
    if (assetName.trim()) createAsset.mutate();
  };
  const submitDependency = (e: FormEvent) => {
    e.preventDefault();
    if (selectedAssetId && depToAssetId) addDependency.mutate();
  };
  const submitIssueLink = (e: FormEvent) => {
    e.preventDefault();
    if (selectedAssetId && linkIssueId) linkIssue.mutate();
  };

  const fieldClass = "mb-1 block text-sm font-medium";

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">
        ← Back to project
      </Link>
      <h1 className="mb-4 mt-2 flex items-center gap-2 text-2xl font-bold">
        <Database className="size-6" aria-hidden /> CMDB / Assets
      </h1>
      {error ? (
        <div className="mb-4">
          <ErrorState message={error} />
        </div>
      ) : null}

      {assetsQuery.isLoading ? (
        <LoadingState label="Loading assets…" />
      ) : assetsQuery.error ? (
        <ErrorState message={errorMessage(assetsQuery.error)} />
      ) : (
        <>
          <section className="mb-8">
            <h2 className="mb-2 font-semibold">Asset types</h2>
            <form onSubmit={submitType} className="mb-2 flex flex-wrap items-end gap-2">
              <div className="min-w-48 flex-1">
                <Label htmlFor="type-name" className={fieldClass}>Type name</Label>
                <Input id="type-name" required value={typeName} onChange={(e) => setTypeName(e.target.value)} placeholder="Server" />
              </div>
              <Button type="submit" size="sm" disabled={busy || !typeName.trim()}>Add type</Button>
            </form>
            <p className="text-sm text-stone-500">
              {(types ?? []).length === 0
                ? "No types yet — assets work without one; add a type to validate attributes."
                : types.map((t) => `${t.name} (${t.assetCount})`).join(" · ")}
            </p>
          </section>

          <section className="mb-8">
            <h2 className="mb-2 font-semibold">Assets</h2>
            <form onSubmit={submitAsset} className="mb-3 rounded-md border border-stone-200 p-3 dark:border-stone-800">
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-44 flex-1">
                  <Label htmlFor="asset-name" className={fieldClass}>Name</Label>
                  <Input id="asset-name" required value={assetName} onChange={(e) => setAssetName(e.target.value)} placeholder="srv-1" />
                </div>
                <div>
                  <Label htmlFor="asset-type" className={fieldClass}>Type</Label>
                  <Select value={assetTypeId || "__none__"} onValueChange={(v) => setAssetTypeId((v === "__none__" ? "" : v))}>
                    <SelectTrigger id="asset-type" className={selectClass}>
                      <SelectValue placeholder="None" />
                    </SelectTrigger>
                    <SelectContent>
                      {/* items */}<SelectItem value="__none__">None</SelectItem>
                    {types.map((t) => (
                      <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>
                    ))}
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="asset-status" className={fieldClass}>Status</Label>
                  <Select value={assetStatus} onValueChange={(v) => setAssetStatus(v)}>
                    <SelectTrigger id="asset-status" className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {/* items */}<SelectItem value="active">active</SelectItem>
                    <SelectItem value="maintenance">maintenance</SelectItem>
                    <SelectItem value="retired">retired</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div>
                  <Label htmlFor="asset-location" className={fieldClass}>Location</Label>
                  <Input id="asset-location" value={assetLocation} onChange={(e) => setAssetLocation(e.target.value)} placeholder="dc1" className="w-32" />
                </div>
                <div>
                  <Label htmlFor="asset-serial" className={fieldClass}>Serial</Label>
                  <Input id="asset-serial" value={assetSerial} onChange={(e) => setAssetSerial(e.target.value)} className="w-32" />
                </div>
                <Button type="submit" size="sm" disabled={busy || !assetName.trim()}>Add asset</Button>
              </div>
              <Label htmlFor="asset-attrs" className={`${fieldClass} mt-2`}>Attributes (JSON)</Label>
              <Textarea id="asset-attrs" rows={2} value={assetAttrs} onChange={(e) => setAssetAttrs(e.target.value)} className={textareaClass} />
            </form>
            {assets.length === 0 ? (
              <EmptyState message="No assets yet — add one above or import below." />
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Asset</TableHead><TableHead>Type</TableHead><TableHead>Status</TableHead><TableHead>Location</TableHead><TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {assets.map((a) => (
                    <TableRow key={a.id} className={selectedAssetId === a.id ? "bg-stone-100 dark:bg-stone-800/70" : undefined}>
                      <TableCell className="font-medium">
                        <Button type="button" className="hover:underline" onClick={() => setSelectedAssetId(a.id)}>{a.name}</Button>
                      </TableCell>
                      <TableCell>{a.type?.name ?? "—"}</TableCell>
                      <TableCell>{a.status}</TableCell>
                      <TableCell>{a.location || "—"}</TableCell>
                      <TableCell>
                        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => deleteAsset.mutate(a.id)}>Delete</Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </section>

          {selectedAssetId ? (
            assetDetailQuery.isLoading ? (
              <LoadingState label="Loading asset…" />
            ) : detail ? (
              <section className="mb-8 rounded-md border border-stone-200 p-3 dark:border-stone-800">
                <h2 className="mb-1 font-semibold">
                  {detail.name} <span className="text-sm font-normal text-stone-500">· {detail.status} · {detail.type?.name ?? "untyped"}</span>
                </h2>
                <div className="mb-3 grid gap-4 sm:grid-cols-2">
                  <div>
                    <h3 className="mb-1 text-sm font-medium">Depends on</h3>
                    {detail.dependencies.length === 0 ? (
                      <p className="text-sm text-stone-500">Nothing.</p>
                    ) : (
                      <ul className="text-sm">
                        {detail.dependencies.map((d) => (
                          <li key={d.id}>{d.asset.name} <span className="text-stone-500">({d.type})</span></li>
                        ))}
                      </ul>
                    )}
                  </div>
                  <div>
                    <h3 className="mb-1 text-sm font-medium">Depended on by</h3>
                    {detail.dependents.length === 0 ? (
                      <p className="text-sm text-stone-500">Nothing.</p>
                    ) : (
                      <ul className="text-sm">
                        {detail.dependents.map((d) => (
                          <li key={d.id}>{d.asset.name} <span className="text-stone-500">({d.type})</span></li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
                <form onSubmit={submitDependency} className="mb-3 flex flex-wrap items-end gap-2">
                  <div>
                    <Label htmlFor="dep-to" className={fieldClass}>This asset depends on</Label>
                    <Select value={depToAssetId || "__none__"} onValueChange={(v) => setDepToAssetId((v === "__none__" ? "" : v))}>
                      <SelectTrigger id="dep-to" className={selectClass}>
                        <SelectValue placeholder="Select…" />
                      </SelectTrigger>
                      <SelectContent>
                        {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                      {assets.filter((a) => a.id !== selectedAssetId).map((a) => (
                        <SelectItem key={a.id} value={a.id}>{a.name}</SelectItem>
                      ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div>
                    <Label htmlFor="dep-type" className={fieldClass}>Edge type</Label>
                    <Select value={depType} onValueChange={(v) => setDepType(v)}>
                      <SelectTrigger id="dep-type" className={selectClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {/* items */}<SelectItem value="depends_on">depends_on</SelectItem>
                      <SelectItem value="hosted_by">hosted_by</SelectItem>
                      <SelectItem value="connects_to">connects_to</SelectItem>
                      <SelectItem value="part_of">part_of</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <Button type="submit" size="sm" disabled={busy || !depToAssetId}>
                    <Link2 className="size-3.5" aria-hidden /> Add dependency
                  </Button>
                </form>

                <h3 className="mb-1 text-sm font-medium">Linked issues</h3>
                <form onSubmit={submitIssueLink} className="mb-2 flex flex-wrap items-end gap-2">
                  <div>
                    <Label htmlFor="link-issue" className={fieldClass}>Issue</Label>
                    <Select value={linkIssueId || "__none__"} onValueChange={(v) => setLinkIssueId((v === "__none__" ? "" : v))}>
                      <SelectTrigger id="link-issue" className={selectClass}>
                        <SelectValue placeholder="Select…" />
                      </SelectTrigger>
                      <SelectContent>
                        {/* items */}<SelectItem value="__none__">Select…</SelectItem>
                      {issues.map((i) => (
                        <SelectItem key={i.id} value={i.id}>{i.key ?? `#${i.number}`} {i.title}</SelectItem>
                      ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button type="submit" size="sm" variant="outline" disabled={busy || !linkIssueId}>Link issue</Button>
                </form>
                {detail.issues.length === 0 ? (
                  <p className="text-sm text-stone-500">No linked issues.</p>
                ) : (
                  <ul className="text-sm">
                    {detail.issues.map((l) => (
                      <li key={l.linkId}>
                        <Link href={`/issues/${l.issue.id}`} className="hover:underline">
                          {l.issue.issueKey ?? `#${l.issue.number}`} {l.issue.title}
                        </Link>{" "}
                        <span className="text-stone-500">({l.kind})</span>
                      </li>
                    ))}
                  </ul>
                )}

                {impactQuery.data ? (
                  <div className="mt-4 border-t border-stone-200 pt-3 dark:border-stone-800">
                    <h3 className="mb-1 flex items-center gap-1 text-sm font-medium">
                      <Flame className="size-4" aria-hidden /> Impact (depth {impactQuery.data.depth})
                    </h3>
                    <p className="text-sm text-stone-500">
                      {impactQuery.data.impactedCount} asset(s) affected:{" "}
                      {impactQuery.data.impacted.map((i) => `${i.asset.name ?? i.asset.id} (d${i.depth})`).join(", ") || "none"}
                    </p>
                    <p className="text-sm text-stone-500">
                      Affected issues:{" "}
                      {impactQuery.data.affectedIssues.length === 0
                        ? "none"
                        : impactQuery.data.affectedIssues.map((a) => `${a.issue.issueKey ?? `#${a.issue.number}`} ${a.issue.title}`).join(", ")}
                    </p>
                  </div>
                ) : null}
              </section>
            ) : null
          ) : null}

          <section>
            <h2 className="mb-2 flex items-center gap-2 font-semibold">
              <Upload className="size-4" aria-hidden /> Import assets (CSV/JSON, upsert by name)
            </h2>
            <div className="mb-2 flex flex-wrap items-end gap-2">
              <div>
                <Label htmlFor="import-format" className={fieldClass}>Format</Label>
                <Select value={importFormat} onValueChange={(v) => setImportFormat(v as "csv" | "json")}>
                  <SelectTrigger id="import-format" className={selectClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="csv">csv</SelectItem>
                  <SelectItem value="json">json</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => runPreview.mutate()}>Preview</Button>
              <Button type="button" size="sm" disabled={busy} onClick={() => runCommit.mutate()}>Commit import</Button>
            </div>
            <Label htmlFor="import-payload" className={fieldClass}>Payload</Label>
            <Textarea id="import-payload" rows={5} value={importPayload} onChange={(e) => setImportPayload(e.target.value)} className={textareaClass} />
            {preview ? (
              <div className="mt-2 text-sm">
                <p>
                  Preview: {preview.summary.create} create · {preview.summary.update} update · {preview.summary.errorRows} error row(s)
                </p>
                {preview.errors.map((e) => (
                  <p key={`${e.row}-${e.message}`} className="text-red-600">Row {e.row}: {e.message}</p>
                ))}
              </div>
            ) : null}
          </section>
        </>
      )}
    </RequireAuth>
  );
}
