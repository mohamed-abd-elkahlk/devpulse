"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState, type FormEvent } from "react";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "../../../../components/ui/alert-dialog.js";
import { ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import {
  api,
  CUSTOM_FIELD_TYPE,
  CUSTOM_FIELD_TYPES,
  PROJECT_VISIBILITY,
  ROLE,
  AUTOMATION_TRIGGER,
  AUTOMATION_TRIGGERS,
  RECURRENCE,
  RECURRENCES,
  TERMINOLOGIES,
  type AutomationAction,
  type AutomationTrigger,
  type Terminology,
  type CustomFieldType,
  type ProjectRole,
  type Recurrence,
  type ProjectVisibility,
} from "../../../../lib/api.js";
import { useAuth } from "../../../../lib/auth.js";
import { queryKeys } from "../../../../lib/query-keys.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";
import { Button } from "../../../../components/ui/button.js";
import { Checkbox } from "../../../../components/ui/checkbox.js";
import { Input } from "../../../../components/ui/input.js";
import { Label } from "../../../../components/ui/label.js";
import { Textarea } from "../../../../components/ui/textarea.js";
import { formatDate, formatDateTime } from "../../../../lib/format.js";

export default function SettingsPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user } = useAuth();
  const router = useRouter();
  const queryClient = useQueryClient();
  const [githubRepo, setGithubRepo] = useState("");
  const [forgeRepo, setForgeRepo] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [labelName, setLabelName] = useState("");
  const [labelColor, setLabelColor] = useState("#2563eb");
  const [visibility, setVisibility] = useState<ProjectVisibility>(PROJECT_VISIBILITY.PRIVATE);
  const [workspaceDefaultRole, setWorkspaceDefaultRole] = useState<ProjectRole>(ROLE.MEMBER);
  const [terminology, setTerminology] = useState<Terminology>("issue");
  const [componentName, setComponentName] = useState("");
  const [versionName, setVersionName] = useState("");
  const [issueTypeName, setIssueTypeName] = useState("");
  const [fieldName, setFieldName] = useState("");
  const [fieldType, setFieldType] = useState<CustomFieldType>(CUSTOM_FIELD_TYPE.TEXT);
  const [fieldOptions, setFieldOptions] = useState("");
  const [fieldRequired, setFieldRequired] = useState(false);
  const [fieldIssueTypeId, setFieldIssueTypeId] = useState("");
  const [templateName, setTemplateName] = useState("");
  const [templateTitle, setTemplateTitle] = useState("");
  const [recurringTitle, setRecurringTitle] = useState("");
  const [recurrence, setRecurrence] = useState<Recurrence>(RECURRENCE.DAILY);
  const [recurringTime, setRecurringTime] = useState("09:00");
  const [ruleName, setRuleName] = useState("");
  const [ruleTrigger, setRuleTrigger] = useState<AutomationTrigger>(AUTOMATION_TRIGGER.ISSUE_CREATED);
  const [ruleActionType, setRuleActionType] = useState<AutomationAction["type"]>("assign");
  const [ruleActionValue, setRuleActionValue] = useState("");

  const projectQuery = useQuery({ queryKey: queryKeys.project(id), queryFn: () => api.getProject(id) });
  const membersQuery = useQuery({ queryKey: queryKeys.members(id), queryFn: () => api.listMembers(id) });
  const labelsQuery = useQuery({ queryKey: ["labels", id], queryFn: () => api.listLabels(id) });
  const issueTypesQuery = useQuery({
    queryKey: ["issue-types", id],
    queryFn: () => api.listIssueTypes(id),
  });
  const customFieldsQuery = useQuery({
    queryKey: ["custom-fields", id],
    queryFn: () => api.listCustomFields(id),
  });
  const templatesQuery = useQuery({
    queryKey: ["issue-templates", id],
    queryFn: () => api.listIssueTemplates(id),
  });
  const recurringQuery = useQuery({
    queryKey: ["recurring-rules", id],
    queryFn: () => api.listRecurringRules(id),
  });
  const automationRulesQuery = useQuery({
    queryKey: ["automation-rules", id],
    queryFn: () => api.listAutomationRules(id),
  });
  const automationRunsQuery = useQuery({
    queryKey: ["automation-runs", id],
    queryFn: () => api.listAutomationRuns(id),
  });
  const webhooksQuery = useQuery({
    queryKey: ["webhooks", id],
    queryFn: () => api.listWebhooks(id),
  });
  const webhookDeliveriesQuery = useQuery({
    queryKey: ["webhook-deliveries", id],
    queryFn: () => api.listWebhookDeliveries(id),
  });
  const inboundHooksQuery = useQuery({
    queryKey: ["inbound-hooks", id],
    queryFn: () => api.listInboundHooks(id),
  });
  const deskQuery = useQuery({ queryKey: ["desk", id], queryFn: () => api.getDesk(id) });
  const requestTypesQuery = useQuery({
    queryKey: ["request-types", id],
    queryFn: () => api.listRequestTypes(id),
    enabled: Boolean(deskQuery.data),
  });
  const [deskName, setDeskName] = useState("");
  const [deskSlug, setDeskSlug] = useState("");
  const [rtName, setRtName] = useState("");
  const [rtSla, setRtSla] = useState("");
  const invalidateDesk = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["desk", id] }),
      queryClient.invalidateQueries({ queryKey: ["request-types", id] }),
    ]);
  const createDeskMutation = useMutation({
    mutationFn: () =>
      api.createDesk(id, { name: deskName.trim(), slug: deskSlug.trim() || undefined }),
    onSuccess: async () => {
      setDeskName("");
      setDeskSlug("");
      await invalidateDesk();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const createRequestTypeMutation = useMutation({
    mutationFn: () =>
      api.createRequestType(id, {
        name: rtName.trim(),
        slaMinutes: rtSla ? Number(rtSla) : null,
      }),
    onSuccess: async () => {
      setRtName("");
      setRtSla("");
      await invalidateDesk();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteRequestTypeMutation = useMutation({
    mutationFn: (tid: string) => api.deleteRequestType(id, tid),
    onSuccess: invalidateDesk,
    onError: (err) => setError(errorMessage(err)),
  });
  // Plugins (backlog #6): manifest-only extensions — signed webhooks + scoped tokens, no server code.
  const pluginsQuery = useQuery({ queryKey: ["plugins", id], queryFn: () => api.listPlugins(id) });
  const [pluginName, setPluginName] = useState("");
  const [pluginVersion, setPluginVersion] = useState("1.0.0");
  const [pluginUrl, setPluginUrl] = useState("");
  const [pluginEvents, setPluginEvents] = useState<string[]>(["issue.created"]);
  const [pluginPerms, setPluginPerms] = useState<string[]>(["issues:read"]);
  const [pluginPanelTitle, setPluginPanelTitle] = useState("");
  const [pluginPanelUrl, setPluginPanelUrl] = useState("");
  const [pluginSecretOnce, setPluginSecretOnce] = useState<string | null>(null);
  const [pluginTokenOnce, setPluginTokenOnce] = useState<string | null>(null);
  const [expandedPluginId, setExpandedPluginId] = useState<string | null>(null);
  const [tokenName, setTokenName] = useState("");
  const [tokenScopes, setTokenScopes] = useState<string[]>(["issues:read"]);
  const invalidatePlugins = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["plugins", id] }),
      queryClient.invalidateQueries({ queryKey: ["plugin-tokens", id, expandedPluginId] }),
    ]);
  const createPluginMutation = useMutation({
    mutationFn: () =>
      api.createPlugin(id, {
        name: pluginName.trim(),
        version: pluginVersion.trim(),
        webhookUrl: pluginUrl.trim() || null,
        events: pluginUrl.trim() ? pluginEvents : [],
        permissions: pluginPerms,
        panels:
          pluginPanelTitle.trim() && pluginPanelUrl.trim()
            ? [{ key: "main", title: pluginPanelTitle.trim(), placement: "issue_sidebar", url: pluginPanelUrl.trim() }]
            : [],
      }),
    onSuccess: async (plugin) => {
      setPluginSecretOnce(plugin.secret ?? null);
      setPluginName("");
      setPluginPanelTitle("");
      setPluginPanelUrl("");
      await invalidatePlugins();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const patchPluginMutation = useMutation({
    mutationFn: (input: { pluginId: string; enabled: boolean }) =>
      api.patchPlugin(id, input.pluginId, { enabled: input.enabled }),
    onSuccess: invalidatePlugins,
    onError: (err) => setError(errorMessage(err)),
  });
  const deletePluginMutation = useMutation({
    mutationFn: (pluginId: string) => api.deletePlugin(id, pluginId),
    onSuccess: invalidatePlugins,
    onError: (err) => setError(errorMessage(err)),
  });
  const rotateSecretMutation = useMutation({
    mutationFn: (pluginId: string) => api.rotatePluginSecret(id, pluginId),
    onSuccess: async (plugin) => {
      setPluginSecretOnce(plugin.secret ?? null);
      await invalidatePlugins();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const createPluginTokenMutation = useMutation({
    mutationFn: (pluginId: string) =>
      api.createPluginToken(id, pluginId, { name: tokenName.trim(), scopes: tokenScopes }),
    onSuccess: async (token) => {
      setPluginTokenOnce(token.token ?? null);
      setTokenName("");
      await invalidatePlugins();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const revokePluginTokenMutation = useMutation({
    mutationFn: (input: { pluginId: string; tokenId: string }) =>
      api.revokePluginToken(id, input.pluginId, input.tokenId),
    onSuccess: invalidatePlugins,
    onError: (err) => setError(errorMessage(err)),
  });
  const pluginTokensQuery = useQuery({
    queryKey: ["plugin-tokens", id, expandedPluginId],
    queryFn: () => api.listPluginTokens(id, expandedPluginId!),
    enabled: Boolean(expandedPluginId),
  });
  const componentsQuery = useQuery({
    queryKey: ["components", id],
    queryFn: () => api.listComponents(id),
  });
  const versionsQuery = useQuery({
    queryKey: ["versions", id],
    queryFn: () => api.listVersions(id),
  });
  const invalidateComponents = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["components", id] }),
      queryClient.invalidateQueries({ queryKey: ["versions", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    ]);
  const createComponentMutation = useMutation({
    mutationFn: () => api.createComponent(id, { name: componentName.trim() }),
    onSuccess: async () => {
      setComponentName("");
      await invalidateComponents();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteComponentMutation = useMutation({
    mutationFn: (cid: string) => api.deleteComponent(id, cid),
    onSuccess: invalidateComponents,
    onError: (err) => setError(errorMessage(err)),
  });
  const createVersionMutation = useMutation({
    mutationFn: () => api.createVersion(id, { name: versionName.trim() }),
    onSuccess: async () => {
      setVersionName("");
      await invalidateComponents();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const releaseVersionMutation = useMutation({
    mutationFn: (vid: string) => api.releaseVersion(id, vid),
    onSuccess: invalidateComponents,
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteVersionMutation = useMutation({
    mutationFn: (vid: string) => api.deleteVersion(id, vid),
    onSuccess: invalidateComponents,
    onError: (err) => setError(errorMessage(err)),
  });
  const archiveMutation = useMutation({
    mutationFn: (archived: boolean) => api.updateProject(id, { archived }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.project(id) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookEvents, setWebhookEvents] = useState<string[]>(["issue.created"]);
  const [createdWebhookSecret, setCreatedWebhookSecret] = useState<string | null>(null);
  const [hookName, setHookName] = useState("");
  const [importCsv, setImportCsv] = useState("");
  const [importFormat, setImportFormat] = useState("linear");
  const [importJson, setImportJson] = useState("");
  const [importPreview, setImportPreview] = useState<string | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const runImportPreview = async (kind: "csv" | "json") => {
    setImportBusy(true);
    setError(null);
    try {
      const res =
        kind === "csv"
          ? await api.previewCsvImport(id, importCsv)
          : await api.previewJsonImport(id, importFormat, JSON.parse(importJson) as unknown);
      setImportPreview(
        `Valid: ${res.valid} · Errors: ${res.errors.map((e) => `#${e.index} ${e.message}`).join("; ") || "none"}`,
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImportBusy(false);
    }
  };
  const runImportCommit = async (kind: "csv" | "json") => {
    setImportBusy(true);
    setError(null);
    try {
      const res =
        kind === "csv"
          ? await api.commitCsvImport(id, importCsv)
          : await api.commitJsonImport(id, importFormat, JSON.parse(importJson) as unknown);
      setImportPreview(`Created ${res.created} issue(s). Skipped: ${res.skipped.length}`);
      await queryClient.invalidateQueries({ queryKey: ["issues", id] });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setImportBusy(false);
    }
  };
  const [createdHookSecret, setCreatedHookSecret] = useState<string | null>(null);
  const invalidateIntegrations = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["webhooks", id] }),
      queryClient.invalidateQueries({ queryKey: ["webhook-deliveries", id] }),
      queryClient.invalidateQueries({ queryKey: ["inbound-hooks", id] }),
    ]);
  const createWebhookMutation = useMutation({
    mutationFn: () => api.createWebhook(id, { url: webhookUrl.trim(), events: webhookEvents }),
    onSuccess: async (res) => {
      setCreatedWebhookSecret(res.secret);
      setWebhookUrl("");
      await invalidateIntegrations();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteWebhookMutation = useMutation({
    mutationFn: (subId: string) => api.deleteWebhook(id, subId),
    onSuccess: invalidateIntegrations,
    onError: (err) => setError(errorMessage(err)),
  });
  const createHookMutation = useMutation({
    mutationFn: () => api.createInboundHook(id, { name: hookName.trim() }),
    onSuccess: async (res) => {
      setCreatedHookSecret(res.secret);
      setHookName("");
      await invalidateIntegrations();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteHookMutation = useMutation({
    mutationFn: (hookId: string) => api.deleteInboundHook(id, hookId),
    onSuccess: invalidateIntegrations,
    onError: (err) => setError(errorMessage(err)),
  });
  const invalidateAutomation = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["issue-templates", id] }),
      queryClient.invalidateQueries({ queryKey: ["recurring-rules", id] }),
      queryClient.invalidateQueries({ queryKey: ["automation-rules", id] }),
      queryClient.invalidateQueries({ queryKey: ["automation-runs", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    ]);
  const createTemplateMutation = useMutation({
    mutationFn: () => api.createIssueTemplate(id, { name: templateName.trim(), title: templateTitle.trim() }),
    onSuccess: async () => {
      setTemplateName("");
      setTemplateTitle("");
      await invalidateAutomation();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteTemplateMutation = useMutation({
    mutationFn: (tid: string) => api.deleteIssueTemplate(id, tid),
    onSuccess: invalidateAutomation,
    onError: (err) => setError(errorMessage(err)),
  });
  const createRecurringMutation = useMutation({
    mutationFn: () =>
      api.createRecurringRule(id, {
        title: recurringTitle.trim(),
        recurrence,
        timeOfDay: recurringTime,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    onSuccess: async () => {
      setRecurringTitle("");
      await invalidateAutomation();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteRecurringMutation = useMutation({
    mutationFn: (rid: string) => api.deleteRecurringRule(id, rid),
    onSuccess: invalidateAutomation,
    onError: (err) => setError(errorMessage(err)),
  });
  const runRecurringMutation = useMutation({
    mutationFn: (rid: string) => api.runRecurringRule(id, rid),
    onSuccess: invalidateAutomation,
    onError: (err) => setError(errorMessage(err)),
  });
  const createRuleMutation = useMutation({
    mutationFn: () => {
      const action: AutomationAction =
        ruleActionType === "assign"
          ? { type: "assign", userId: ruleActionValue }
          : ruleActionType === "set_priority"
            ? { type: "set_priority", priority: ruleActionValue as AutomationAction extends { priority: infer P } ? P : never }
            : ruleActionType === "set_status"
              ? { type: "set_status", status: ruleActionValue as AutomationAction extends { status: infer S } ? S : never }
              : { type: "add_label", labelId: ruleActionValue };
      return api.createAutomationRule(id, { name: ruleName.trim(), trigger: ruleTrigger, actions: [action] });
    },
    onSuccess: async () => {
      setRuleName("");
      setRuleActionValue("");
      await invalidateAutomation();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteRuleMutation = useMutation({
    mutationFn: (rid: string) => api.deleteAutomationRule(id, rid),
    onSuccess: invalidateAutomation,
    onError: (err) => setError(errorMessage(err)),
  });
  const invalidatePlanningTypes = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["issue-types", id] }),
      queryClient.invalidateQueries({ queryKey: ["custom-fields", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    ]);
  const createIssueTypeMutation = useMutation({
    mutationFn: () => api.createIssueType(id, { name: issueTypeName.trim() }),
    onSuccess: async () => {
      setIssueTypeName("");
      await invalidatePlanningTypes();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteIssueTypeMutation = useMutation({
    mutationFn: (typeId: string) => api.deleteIssueType(id, typeId),
    onSuccess: invalidatePlanningTypes,
    onError: (err) => setError(errorMessage(err)),
  });
  const createFieldMutation = useMutation({
    mutationFn: () =>
      api.createCustomField(id, {
        name: fieldName.trim(),
        type: fieldType,
        options: fieldOptions
          .split(",")
          .map((o) => o.trim())
          .filter(Boolean),
        required: fieldRequired,
        issueTypeId: fieldIssueTypeId || null,
      }),
    onSuccess: async () => {
      setFieldName("");
      setFieldOptions("");
      setFieldRequired(false);
      setFieldIssueTypeId("");
      await invalidatePlanningTypes();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteFieldMutation = useMutation({
    mutationFn: (fieldId: string) => api.deleteCustomField(id, fieldId),
    onSuccess: invalidatePlanningTypes,
    onError: (err) => setError(errorMessage(err)),
  });
  const myRole = (membersQuery.data?.items ?? []).find((m) => m.userId === user?.id)?.role;
  const isOwner = myRole === "owner";
  const canEdit = isOwner || myRole === "maintainer";

  useEffect(() => {
    if (projectQuery.data) {
      setGithubRepo(projectQuery.data.githubRepoFullName ?? "");
      setForgeRepo(projectQuery.data.forgeRepoFullName ?? "");
      setVisibility(projectQuery.data.visibility);
      setWorkspaceDefaultRole(projectQuery.data.workspaceDefaultRole);
      setTerminology((projectQuery.data.terminology as Terminology) ?? "issue");
    }
  }, [projectQuery.data]);

  const saveMutation = useMutation({
    mutationFn: () => {
      const p = projectQuery.data;
      return api.updateProject(id, {
        githubRepoFullName: githubRepo.trim() ? githubRepo.trim() : null,
        forgeRepoFullName: forgeRepo.trim() ? forgeRepo.trim() : null,
        // Only send visibility fields when changed: the server owner-guards
        // them, so an unchanged send would 403 a maintainer's other edits.
        ...(p && visibility !== p.visibility ? { visibility } : {}),
        ...(p && terminology !== p.terminology ? { terminology } : {}),
        ...(p && workspaceDefaultRole !== p.workspaceDefaultRole ? { workspaceDefaultRole } : {}),
      });
    },
    onSuccess: async () => {
      setSaved(true);
      await queryClient.invalidateQueries({ queryKey: queryKeys.project(id) });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const testMutation = useMutation({
    mutationFn: () => api.sendGithubTestEvent(id),
    onSuccess: (result) => {
      setTestNotice(
        `Test delivery ${result.status} — check the project's Issues list and Mailpit.`,
      );
      void queryClient.invalidateQueries({ queryKey: ["issues", id] });
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deleteProject(id),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
      router.push("/");
    },
    onError: (err) => setError(errorMessage(err)),
  });

  const invalidateLabels = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: ["labels", id] }),
      queryClient.invalidateQueries({ queryKey: ["issues", id] }),
    ]);
  const createLabelMutation = useMutation({
    mutationFn: () => api.createLabel(id, { name: labelName.trim(), color: labelColor }),
    onSuccess: async () => {
      setLabelName("");
      await invalidateLabels();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const deleteLabelMutation = useMutation({
    mutationFn: (labelId: string) => api.deleteLabel(id, labelId),
    onSuccess: invalidateLabels,
    onError: (err) => setError(errorMessage(err)),
  });
  const onCreateLabel = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    createLabelMutation.mutate();
  };

  const onSave = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setSaved(false);
    saveMutation.mutate();
  };

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">← Back to project</Link>
      <h1 className="mb-6 mt-2 text-2xl font-bold">Project settings</h1>
      {error ? <div className="mb-4"><ErrorState message={error} /></div> : null}
      {saved ? <p role="status" className="mb-4 text-sm text-emerald-700">Saved.</p> : null}

      {projectQuery.isLoading || membersQuery.isLoading ? (
        <LoadingState label="Loading settings…" />
      ) : projectQuery.error ? (
        <ErrorState message={errorMessage(projectQuery.error)} />
      ) : !canEdit ? (
        <ErrorState message="Only the project owner or a maintainer can change these settings." />
      ) : (
        <div className="max-w-md space-y-8">
          <form onSubmit={onSave} className="space-y-3">
            <div>
              <Label htmlFor="githubRepoFullName" className="mb-1 block text-sm font-medium">
                GitHub repo (owner/repo)
              </Label>
              <Input id="githubRepoFullName" value={githubRepo} onChange={(e) => setGithubRepo(e.target.value)} placeholder="devpulse/demo" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              <p className="mt-1 text-xs text-stone-500">
                Issues opened on this repo mirror into DevPulse (Phase 5). Clear the field to unlink.
              </p>
            </div>
            <div>
              <Label htmlFor="forgeRepoFullName" className="mb-1 block text-sm font-medium">
                Forgejo/Gitea repo (owner/repo)
              </Label>
              <Input id="forgeRepoFullName" value={forgeRepo} onChange={(e) => setForgeRepo(e.target.value)} placeholder="team/demo" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              <p className="mt-1 text-xs text-stone-500">
                Self-hosted forge (docker compose --profile forge): issues mirror and PRs link the same way.
                Point the forge webhook at webhook-api /webhooks/forgejo with FORGE_WEBHOOK_SECRET.
              </p>
            </div>
            {projectQuery.data?.workspaceId ? (
              <>
                <div>
                  <Label htmlFor="visibility" className="mb-1 block text-sm font-medium">Workspace visibility</Label>
                  <Select value={visibility} onValueChange={(v) => setVisibility(v as ProjectVisibility)} disabled={!isOwner}>
                    <SelectTrigger id="visibility" className="w-full rounded-md border border-stone-300 px-3 py-2">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {/* items */}<SelectItem value={PROJECT_VISIBILITY.PRIVATE}>Private — only project members</SelectItem>
                    <SelectItem value={PROJECT_VISIBILITY.WORKSPACE}>Workspace — all workspace members</SelectItem>
                    </SelectContent>
                  </Select>
                  <p className="mt-1 text-xs text-stone-500">Only the project owner (or workspace owner) can change this.</p>
                </div>
                <div>
                  <Label htmlFor="workspaceDefaultRole" className="mb-1 block text-sm font-medium">Default role for workspace members</Label>
                  <Select value={workspaceDefaultRole} onValueChange={(v) => setWorkspaceDefaultRole(v as ProjectRole)} disabled={!isOwner}>
                    <SelectTrigger id="workspaceDefaultRole" className="w-full rounded-md border border-stone-300 px-3 py-2">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {/* items */}<SelectItem value={ROLE.MAINTAINER}>maintainer</SelectItem>
                    <SelectItem value={ROLE.MEMBER}>member</SelectItem>
                    <SelectItem value={ROLE.COMMENTER}>commenter</SelectItem>
                    <SelectItem value={ROLE.VIEWER}>viewer</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </>
            ) : null}
            <div>
              <Label htmlFor="terminology" className="mb-1 block text-sm font-medium">Call issues</Label>
              <Select value={terminology} onValueChange={(v) => setTerminology(v as Terminology)}>
                <SelectTrigger id="terminology" className="w-full rounded-md border border-stone-300 px-3 py-2">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {/* items */}{TERMINOLOGIES.map((t) => (
                  <SelectItem key={t} value={t}>{t}</SelectItem>
                ))}
                </SelectContent>
              </Select>
            </div>
            <Button type="submit" disabled={saveMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
              {saveMutation.isPending ? "Saving…" : "Save settings"}
            </Button>
          </form>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Test the GitHub link</h2>
            <p className="mb-3 text-xs text-stone-500">
              Sends a signed synthetic delivery through the real webhook path (HMAC
              verified, logged, synced). Save a repo above first.
            </p>
            {testNotice ? (
              <p role="status" className="mb-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950 dark:text-emerald-200">
                {testNotice}
              </p>
            ) : null}
            <Button
              type="button"
              disabled={testMutation.isPending}
              onClick={() => {
                setError(null);
                setTestNotice(null);
                testMutation.mutate();
              }}
              className="rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              {testMutation.isPending ? "Sending test event…" : "Send test event"}
            </Button>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Labels</h2>
            <p className="mb-3 text-xs text-stone-500">
              Labels organize and filter issues. Anyone who can create issues can
              apply them; renaming or deleting labels needs owner/maintainer.
            </p>
            {labelsQuery.isLoading ? (
              <LoadingState label="Loading labels…" />
            ) : labelsQuery.error ? (
              <ErrorState message={errorMessage(labelsQuery.error)} />
            ) : (labelsQuery.data?.items.length ?? 0) === 0 ? (
              <p className="mb-3 text-sm text-stone-500">No labels yet.</p>
            ) : (
              <ul className="mb-3 space-y-1.5">
                {(labelsQuery.data?.items ?? []).map((label) => (
                  <li key={label.id} className="flex items-center gap-2 text-sm">
                    <span className="h-3 w-3 rounded-full border border-stone-300" style={{ backgroundColor: label.color }} />
                    <span className="flex-1 font-medium">{label.name}</span>
                    <Button
                      type="button"
                      disabled={deleteLabelMutation.isPending}
                      onClick={() => deleteLabelMutation.mutate(label.id)}
                      className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50"
                    >
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form onSubmit={onCreateLabel} className="flex flex-wrap items-end gap-2">
              <div className="flex-1">
                <Label htmlFor="label-name" className="mb-1 block text-sm font-medium">New label</Label>
                <Input id="label-name" required maxLength={50} value={labelName} onChange={(e) => setLabelName(e.target.value)} placeholder="bug" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="label-color" className="mb-1 block text-sm font-medium">Color</Label>
                <Input id="label-color" type="color" value={labelColor} onChange={(e) => setLabelColor(e.target.value)} className="h-10 w-14 rounded-md border border-stone-300 bg-white px-1" />
              </div>
              <Button type="submit" disabled={createLabelMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
                {createLabelMutation.isPending ? "Creating…" : "Create label"}
              </Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Issue types</h2>
            <p className="mb-3 text-xs text-stone-500">
              Bug/Story/Task presets come with every project. Deleting a type
              untypes its issues (and deletes fields scoped to it).
            </p>
            {issueTypesQuery.isLoading ? (
              <LoadingState label="Loading issue types…" />
            ) : issueTypesQuery.error ? (
              <ErrorState message={errorMessage(issueTypesQuery.error)} />
            ) : (
              <ul className="mb-3 space-y-1.5">
                {(issueTypesQuery.data?.items ?? []).map((t) => (
                  <li key={t.id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 font-medium">{t.name}</span>
                    <Button
                      type="button"
                      disabled={deleteIssueTypeMutation.isPending}
                      onClick={() => deleteIssueTypeMutation.mutate(t.id)}
                      className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50"
                    >
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (issueTypeName.trim()) createIssueTypeMutation.mutate();
              }}
              className="flex items-end gap-2"
            >
              <div className="flex-1">
                <Label htmlFor="issue-type-name" className="mb-1 block text-sm font-medium">New issue type</Label>
                <Input id="issue-type-name" required maxLength={100} value={issueTypeName} onChange={(e) => setIssueTypeName(e.target.value)} placeholder="Chore" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Button type="submit" disabled={createIssueTypeMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
                Create type
              </Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Custom fields</h2>
            <p className="mb-3 text-xs text-stone-500">
              Extra data on every issue, validated by the server. Fields can
              apply to all types or just one. Deleting a field removes its
              values from all issues.
            </p>
            {customFieldsQuery.isLoading ? (
              <LoadingState label="Loading custom fields…" />
            ) : customFieldsQuery.error ? (
              <ErrorState message={errorMessage(customFieldsQuery.error)} />
            ) : (customFieldsQuery.data?.items ?? []).length === 0 ? (
              <p className="mb-3 text-sm text-stone-500">No custom fields yet.</p>
            ) : (
              <ul className="mb-3 space-y-1.5">
                {(customFieldsQuery.data?.items ?? []).map((f) => (
                  <li key={f.id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 font-medium">
                      {f.name}
                      <span className="ml-1 text-xs text-stone-500">
                        {f.type}
                        {f.required ? " · required" : ""}
                        {f.issueTypeId
                          ? ` · ${(issueTypesQuery.data?.items ?? []).find((t) => t.id === f.issueTypeId)?.name ?? ""} only`
                          : " · all types"}
                      </span>
                    </span>
                    <Button
                      type="button"
                      disabled={deleteFieldMutation.isPending}
                      onClick={() => deleteFieldMutation.mutate(f.id)}
                      className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50"
                    >
                      Delete
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (fieldName.trim()) createFieldMutation.mutate();
              }}
              className="grid gap-2 sm:grid-cols-2"
            >
              <div>
                <Label htmlFor="field-name" className="mb-1 block text-sm font-medium">Field name</Label>
                <Input id="field-name" required maxLength={100} value={fieldName} onChange={(e) => setFieldName(e.target.value)} placeholder="Environment" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="field-type" className="mb-1 block text-sm font-medium">Kind</Label>
                <Select value={fieldType} onValueChange={(v) => setFieldType(v as CustomFieldType)}>
                  <SelectTrigger id="field-type" className="w-full rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}{CUSTOM_FIELD_TYPES.map((t) => (
                    <SelectItem key={t} value={t}>{t}</SelectItem>
                  ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="field-applies" className="mb-1 block text-sm font-medium">Applies to</Label>
                <Select value={fieldIssueTypeId || "__none__"} onValueChange={(v) => setFieldIssueTypeId((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="field-applies" className="w-full rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue placeholder="All issue types" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">All issue types</SelectItem>
                  {(issueTypesQuery.data?.items ?? []).map((t) => (
                    <SelectItem key={t.id} value={t.id}>{t.name} only</SelectItem>
                  ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="field-options" className="mb-1 block text-sm font-medium">Options (select kinds, comma-separated)</Label>
                <Input id="field-options" value={fieldOptions} onChange={(e) => setFieldOptions(e.target.value)} placeholder="prod, staging" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Label className="flex items-center gap-2 text-sm">
                <Checkbox  checked={fieldRequired} onCheckedChange={(checked) => setFieldRequired(checked === true)} />
                Required
              </Label>
              <div>
                <Button type="submit" disabled={createFieldMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
                  Create field
                </Button>
              </div>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Issue templates</h2>
            <p className="mb-3 text-xs text-stone-500">Reusable issue bundles; pick one in the New issue form to instantiate it.</p>
            {(templatesQuery.data?.items ?? []).map((t) => (
              <div key={t.id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 font-medium">{t.name} <span className="text-stone-500">— {t.title}</span></span>
                <Button type="button" disabled={deleteTemplateMutation.isPending} onClick={() => deleteTemplateMutation.mutate(t.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (templateName.trim() && templateTitle.trim()) createTemplateMutation.mutate(); }} className="mt-2 flex flex-wrap gap-1.5">
              <div className="flex-1">
                <Label htmlFor="tpl-name" className="mb-1 block text-sm font-medium">Template name</Label>
                <Input id="tpl-name" required value={templateName} onChange={(e) => setTemplateName(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div className="flex-1">
                <Label htmlFor="tpl-title" className="mb-1 block text-sm font-medium">Issue title</Label>
                <Input id="tpl-title" required value={templateTitle} onChange={(e) => setTemplateTitle(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Button type="submit" disabled={createTemplateMutation.isPending} className="self-end rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create template</Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Recurring issues</h2>
            <p className="mb-3 text-xs text-stone-500">Created automatically on schedule (in your timezone). One issue per slot, even across restarts.</p>
            {(recurringQuery.data?.items ?? []).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1 font-medium">{r.title} <span className="text-stone-500">· {r.recurrence} {r.timeOfDay} · next {formatDateTime(r.nextRunAt)}{r.enabled ? "" : " · disabled"}</span></span>
                <Button size="sm" type="button" disabled={runRecurringMutation.isPending} onClick={() => runRecurringMutation.mutate(r.id)} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">Run if due</Button>
                <Button type="button" disabled={deleteRecurringMutation.isPending} onClick={() => deleteRecurringMutation.mutate(r.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (recurringTitle.trim()) createRecurringMutation.mutate(); }} className="mt-2 flex flex-wrap items-end gap-1.5">
              <div className="flex-1">
                <Label htmlFor="rec-title" className="mb-1 block text-sm font-medium">Issue title</Label>
                <Input id="rec-title" required value={recurringTitle} onChange={(e) => setRecurringTitle(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="recurrence" className="mb-1 block text-sm font-medium">Schedule</Label>
                <Select value={recurrence} onValueChange={(v) => setRecurrence(v as Recurrence)}>
                  <SelectTrigger id="recurrence" className="rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}{RECURRENCES.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="rec-time" className="mb-1 block text-sm font-medium">Time</Label>
                <Input id="rec-time" type="time" value={recurringTime} onChange={(e) => setRecurringTime(e.target.value)} className="rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Button type="submit" disabled={createRecurringMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create rule</Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Automation rules</h2>
            <p className="mb-3 text-xs text-stone-500">When a trigger fires, the single action below runs. Every attempt is recorded in Recent runs.</p>
            {(automationRulesQuery.data?.items ?? []).map((r) => (
              <div key={r.id} className="flex flex-wrap items-center gap-2 text-sm">
                <span className="flex-1 font-medium">{r.name} <span className="text-stone-500">· {r.trigger} · {(r.actions as AutomationAction[]).map((a) => a.type).join(", ")}{r.enabled ? "" : " · disabled"}</span></span>
                <Button type="button" disabled={deleteRuleMutation.isPending} onClick={() => deleteRuleMutation.mutate(r.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (ruleName.trim() && ruleActionValue) createRuleMutation.mutate(); }} className="mt-2 flex flex-wrap items-end gap-1.5">
              <div className="flex-1">
                <Label htmlFor="rule-name" className="mb-1 block text-sm font-medium">Rule name</Label>
                <Input id="rule-name" required value={ruleName} onChange={(e) => setRuleName(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="rule-trigger" className="mb-1 block text-sm font-medium">Trigger</Label>
                <Select value={ruleTrigger} onValueChange={(v) => setRuleTrigger(v as AutomationTrigger)}>
                  <SelectTrigger id="rule-trigger" className="rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}{AUTOMATION_TRIGGERS.map((t) => <SelectItem key={t} value={t}>{t}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="rule-action" className="mb-1 block text-sm font-medium">Action</Label>
                <Select value={ruleActionType} onValueChange={(v) => { setRuleActionType(v as AutomationAction["type"]); setRuleActionValue(""); }}>
                  <SelectTrigger id="rule-action" className="rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="assign">Assign to…</SelectItem>
                  <SelectItem value="set_priority">Set priority</SelectItem>
                  <SelectItem value="set_status">Set status</SelectItem>
                  <SelectItem value="add_label">Add label</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="rule-value" className="mb-1 block text-sm font-medium">Value</Label>
                <Select value={ruleActionValue || "__none__"} onValueChange={(v) => setRuleActionValue((v === "__none__" ? "" : v))}>
                  <SelectTrigger id="rule-value" className="rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue placeholder="Choose…" />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="__none__">Choose…</SelectItem>
                  {ruleActionType === "assign"
                    ? (membersQuery.data?.items ?? []).map((m) => <SelectItem key={m.userId} value={m.userId}>{m.user?.name ?? m.userId}</SelectItem>)
                    : ruleActionType === "add_label"
                      ? (labelsQuery.data?.items ?? []).map((l) => <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>)
                      : ruleActionType === "set_priority"
                        ? ["none", "low", "medium", "high", "urgent"].map((p) => <SelectItem key={p} value={p}>{p}</SelectItem>)
                        : ["open", "in_progress", "done"].map((s) => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button type="submit" disabled={createRuleMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create rule</Button>
            </form>
            <h3 className="mb-1 mt-4 text-sm font-semibold">Recent runs</h3>
            {(automationRunsQuery.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-stone-500">No runs yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {(automationRunsQuery.data?.items ?? []).map((run) => (
                  <li key={run.id}>
                    <span className={run.success ? "text-emerald-700" : "text-red-600"}>{run.success ? "ok" : "failed"}</span>{" "}
                    {run.trigger} · {run.actionsApplied.join(", ") || "—"}
                    {run.error ? <span className="text-stone-500"> · {run.error}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Outgoing webhooks</h2>
            <p className="mb-3 text-xs text-stone-500">
              Signed POSTs (HMAC-SHA256 in <code>X-DevPulse-Signature</code>) with retries and a delivery log.
              The signing secret is shown once, at creation.
            </p>
            {createdWebhookSecret ? (
              <p role="status" className="mb-3 break-all rounded-md border border-emerald-300 bg-emerald-50 p-2 font-mono text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Signing secret: {createdWebhookSecret}
                <Button type="button" onClick={() => setCreatedWebhookSecret(null)} className="ml-2 font-sans font-medium underline">Dismiss</Button>
              </p>
            ) : null}
            {(webhooksQuery.data?.items ?? []).map((s) => (
              <div key={s.id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 break-all font-medium">{s.url} <span className="text-xs text-stone-500">{(s.events as string[]).join(", ")}{s.enabled ? "" : " · disabled"}</span></span>
                <Button type="button" disabled={deleteWebhookMutation.isPending} onClick={() => deleteWebhookMutation.mutate(s.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (webhookUrl.trim() && webhookEvents.length > 0) createWebhookMutation.mutate(); }} className="mt-2 flex flex-wrap items-end gap-2">
              <div className="flex-1">
                <Label htmlFor="webhook-url" className="mb-1 block text-sm font-medium">Endpoint URL</Label>
                <Input id="webhook-url" required type="url" value={webhookUrl} onChange={(e) => setWebhookUrl(e.target.value)} placeholder="https://example.com/devpulse" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Button type="submit" disabled={createWebhookMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create subscription</Button>
            </form>
            <fieldset className="mt-2">
              <legend className="mb-1 text-sm font-medium">Events</legend>
              <div className="flex flex-wrap gap-2">
                {["issue.created", "issue.updated", "comment.created"].map((ev) => (
                  <Label key={ev} className="flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs">
                    <Checkbox  checked={webhookEvents.includes(ev)} onCheckedChange={(checked) => setWebhookEvents((prev) => checked === true ? [...prev, ev] : prev.filter((x) => x !== ev))} />
                    {ev}
                  </Label>
                ))}
              </div>
            </fieldset>
            <h3 className="mb-1 mt-4 text-sm font-semibold">Recent deliveries</h3>
            {(webhookDeliveriesQuery.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-stone-500">No deliveries yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {(webhookDeliveriesQuery.data?.items ?? []).slice(0, 8).map((d) => (
                  <li key={d.id}>
                    <span className={d.status === "succeeded" ? "text-emerald-700" : d.status === "dead" ? "text-red-600" : "text-stone-500"}>{d.status}</span>{" "}
                    {d.eventType} · attempt {d.attempts}
                    {d.statusCode ? ` · HTTP ${d.statusCode}` : ""}
                    {d.error ? <span className="text-stone-500"> · {d.error}</span> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Inbound webhook hooks</h2>
            <p className="mb-3 text-xs text-stone-500">
              External systems POST <code>{"{action: create|comment|resolve}"}</code> to{" "}
              <code>/api/v1/integrations/inbound/&lt;hook-id&gt;</code> with header{" "}
              <code>x-webhook-secret</code>. The secret is shown once, at creation.
            </p>
            {createdHookSecret ? (
              <p role="status" className="mb-3 break-all rounded-md border border-emerald-300 bg-emerald-50 p-2 font-mono text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
                Hook secret: {createdHookSecret}
                <Button type="button" onClick={() => setCreatedHookSecret(null)} className="ml-2 font-sans font-medium underline">Dismiss</Button>
              </p>
            ) : null}
            {(inboundHooksQuery.data?.items ?? []).map((h) => (
              <div key={h.id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 font-medium">{h.name} <span className="font-mono text-xs text-stone-500">{h.id}</span></span>
                <Button type="button" disabled={deleteHookMutation.isPending} onClick={() => deleteHookMutation.mutate(h.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (hookName.trim()) createHookMutation.mutate(); }} className="mt-2 flex items-end gap-2">
              <div className="flex-1">
                <Label htmlFor="hook-name" className="mb-1 block text-sm font-medium">Hook name</Label>
                <Input id="hook-name" required value={hookName} onChange={(e) => setHookName(e.target.value)} placeholder="sentry-relay" className="w-full rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <Button type="submit" disabled={createHookMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create hook</Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Import / export</h2>
            <p className="mb-3 text-xs text-stone-500">
              Export every issue as CSV, or import issues from CSV / vendor JSON. Previews validate
              rows (assignees must be project members); commits create only the valid rows.
            </p>
            <Button
              type="button"
              onClick={() => void api.exportIssuesCsv(id).catch((err) => setError(errorMessage(err)))}
              className="mb-4 rounded-md border border-stone-300 px-3 py-2 text-sm font-medium dark:border-stone-700"
            >
              Export issues as CSV
            </Button>
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <Label htmlFor="import-csv" className="mb-1 block text-sm font-medium">CSV file content</Label>
                <Textarea
                  id="import-csv"
                  rows={5}
                  value={importCsv}
                  onChange={(e) => setImportCsv(e.target.value)}
                  placeholder={"title,status,priority,assigneeEmail,labels\nMy task,open,high,mate@example.com,bug"}
                  className="w-full rounded-md border border-stone-300 px-3 py-2 font-mono text-xs"
                />
                <Input
                  type="file"
                  accept=".csv,text/csv"
                  aria-label="Load CSV file"
                  className="mt-1 text-xs"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void file.text().then(setImportCsv);
                  }}
                />
                <div className="mt-2 flex gap-2">
                  <Button type="button" disabled={importBusy || !importCsv} onClick={() => void runImportPreview("csv")} className="rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-700">Preview CSV</Button>
                  <Button type="button" disabled={importBusy || !importCsv} onClick={() => void runImportCommit("csv")} className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-1.5 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Import CSV</Button>
                </div>
              </div>
              <div>
                <Label htmlFor="import-format" className="mb-1 block text-sm font-medium">Vendor JSON format</Label>
                <Select value={importFormat} onValueChange={(v) => setImportFormat(v)}>
                  <SelectTrigger id="import-format" className="mb-1 w-full rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}{["linear", "plane", "trello", "asana", "clickup"].map((f) => (
                    <SelectItem key={f} value={f}>{f}</SelectItem>
                  ))}
                  </SelectContent>
                </Select>
                <Label htmlFor="import-json" className="sr-only">Vendor JSON payload</Label>
                <Textarea id="import-json" rows={5} value={importJson} onChange={(e) => setImportJson(e.target.value)} placeholder='{"issues": …}' className="w-full rounded-md border border-stone-300 px-3 py-2 font-mono text-xs" />
                <div className="mt-2 flex gap-2">
                  <Button type="button" disabled={importBusy || !importJson} onClick={() => void runImportPreview("json")} className="rounded-md border border-stone-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-stone-700">Preview JSON</Button>
                  <Button type="button" disabled={importBusy || !importJson} onClick={() => void runImportCommit("json")} className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-1.5 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Import JSON</Button>
                </div>
              </div>
            </div>
            {importPreview ? (
              <p role="status" className="mt-3 text-sm text-stone-600 dark:text-stone-300">{importPreview}</p>
            ) : null}
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Components &amp; versions</h2>
            <p className="mb-3 text-xs text-stone-500">Components group issues by subsystem; versions are releases issues can target.</p>
            {(componentsQuery.data?.items ?? []).map((c) => (
              <div key={c.id} className="flex items-center gap-2 text-sm">
                <span className="flex-1 font-medium">{c.name} <span className="text-xs text-stone-500">({c.issueCount ?? 0} issues)</span></span>
                <Button type="button" disabled={deleteComponentMutation.isPending} onClick={() => deleteComponentMutation.mutate(c.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
              </div>
            ))}
            <form onSubmit={(e) => { e.preventDefault(); if (componentName.trim()) createComponentMutation.mutate(); }} className="mt-2 flex gap-1.5">
              <Label htmlFor="component-name" className="sr-only">Component name</Label>
              <Input id="component-name" required value={componentName} onChange={(e) => setComponentName(e.target.value)} placeholder="API" className="flex-1 rounded-md border border-stone-300 px-3 py-2 text-sm" />
              <Button type="submit" disabled={createComponentMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Add component</Button>
            </form>
            <div className="mt-4 space-y-1.5">
              {(versionsQuery.data?.items ?? []).map((v) => (
                <div key={v.id} className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="flex-1 font-medium">
                    {v.name}
                    <span className="text-xs text-stone-500">
                      {v.releasedAt ? ` · released ${formatDate(v.releasedAt)}` : ""}
                      {v.progress ? ` · ${v.progress.byStatus.done}/${v.progress.total} done` : ""}
                    </span>
                  </span>
                  {!v.releasedAt ? (
                    <Button size="sm" type="button" disabled={releaseVersionMutation.isPending} onClick={() => releaseVersionMutation.mutate(v.id)} className="text-xs font-medium text-emerald-700 hover:underline disabled:opacity-50">Release</Button>
                  ) : null}
                  <Button type="button" disabled={deleteVersionMutation.isPending} onClick={() => deleteVersionMutation.mutate(v.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
                </div>
              ))}
            </div>
            <form onSubmit={(e) => { e.preventDefault(); if (versionName.trim()) createVersionMutation.mutate(); }} className="mt-2 flex gap-1.5">
              <Label htmlFor="version-name" className="sr-only">Version name</Label>
              <Input id="version-name" required value={versionName} onChange={(e) => setVersionName(e.target.value)} placeholder="1.0" className="flex-1 rounded-md border border-stone-300 px-3 py-2 text-sm" />
              <Button type="submit" disabled={createVersionMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-3 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Add version</Button>
            </form>
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Service desk</h2>
            <p className="mb-3 text-xs text-stone-500">
              Public portal at <code>/portal/&lt;slug&gt;</code> — customers submit requests without accounts;
              tickets land in this project with SLA tracking. Agent queue lives at Desk in the project nav.
            </p>
            {deskQuery.data ? (
              <>
                <p className="mb-2 text-sm">
                  <span className="font-medium">{deskQuery.data.name}</span>{" "}
                  <span className="text-stone-500">/portal/{deskQuery.data.slug}{deskQuery.data.enabled ? "" : " · disabled"}</span>
                </p>
                {(requestTypesQuery.data?.items ?? []).map((t) => (
                  <div key={t.id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1 font-medium">
                      {t.name}
                      <span className="text-xs text-stone-500"> · SLA {t.slaMinutes ?? "—"} min{t.enabled ? "" : " · disabled"}</span>
                    </span>
                    <Button type="button" disabled={deleteRequestTypeMutation.isPending} onClick={() => deleteRequestTypeMutation.mutate(t.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Delete</Button>
                  </div>
                ))}
                <form onSubmit={(e) => { e.preventDefault(); if (rtName.trim()) createRequestTypeMutation.mutate(); }} className="mt-2 flex flex-wrap items-end gap-2">
                  <div className="flex-1">
                    <Label htmlFor="rt-name" className="mb-1 block text-sm font-medium">Request type</Label>
                    <Input id="rt-name" required value={rtName} onChange={(e) => setRtName(e.target.value)} placeholder="Bug report" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                  </div>
                  <div>
                    <Label htmlFor="rt-sla" className="mb-1 block text-sm font-medium">SLA minutes</Label>
                    <Input id="rt-sla" type="number" min={1} value={rtSla} onChange={(e) => setRtSla(e.target.value)} className="w-28 rounded-md border border-stone-300 px-3 py-2" />
                  </div>
                  <Button type="submit" disabled={createRequestTypeMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Add type</Button>
                </form>
              </>
            ) : deskQuery.isLoading ? (
              <LoadingState label="Loading desk…" />
            ) : (
              <form onSubmit={(e) => { e.preventDefault(); if (deskName.trim()) createDeskMutation.mutate(); }} className="flex flex-wrap items-end gap-2">
                <div className="flex-1">
                  <Label htmlFor="desk-name" className="mb-1 block text-sm font-medium">Desk name</Label>
                  <Input id="desk-name" required value={deskName} onChange={(e) => setDeskName(e.target.value)} placeholder="Support" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <div>
                  <Label htmlFor="desk-slug" className="mb-1 block text-sm font-medium">Slug (optional)</Label>
                  <Input id="desk-slug" value={deskSlug} onChange={(e) => setDeskSlug(e.target.value)} placeholder="support" className="w-36 rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <Button type="submit" disabled={createDeskMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Create desk</Button>
              </form>
            )}
          </div>

          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold">Plugins</h2>
            <p className="mb-3 text-xs text-stone-500">
              Manifest-only extensions: plugins receive HMAC-signed webhook events and call the API with scoped tokens
              pinned to this project. No plugin code runs on our servers; panels render as sandboxed iframes.
            </p>
            {pluginSecretOnce ? (
              <p role="status" className="mb-3 break-all rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
                Signing secret (shown once — store it now): <span className="font-mono text-xs">{pluginSecretOnce}</span>
              </p>
            ) : null}
            {pluginTokenOnce ? (
              <p role="status" className="mb-3 break-all rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950">
                Plugin token (shown once): <span className="font-mono text-xs">{pluginTokenOnce}</span>
              </p>
            ) : null}
            <form
              onSubmit={(e) => { e.preventDefault(); if (pluginName.trim()) createPluginMutation.mutate(); }}
              className="mb-3 space-y-2 rounded-md border border-stone-200 p-3 dark:border-stone-800"
            >
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-40 flex-1">
                  <Label htmlFor="plugin-name" className="mb-1 block text-sm font-medium">Name</Label>
                  <Input id="plugin-name" required value={pluginName} onChange={(e) => setPluginName(e.target.value)} placeholder="Syncer" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <div>
                  <Label htmlFor="plugin-version" className="mb-1 block text-sm font-medium">Version</Label>
                  <Input id="plugin-version" required value={pluginVersion} onChange={(e) => setPluginVersion(e.target.value)} className="w-28 rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <div className="min-w-52 flex-1">
                  <Label htmlFor="plugin-url" className="mb-1 block text-sm font-medium">Webhook URL (optional)</Label>
                  <Input id="plugin-url" type="url" value={pluginUrl} onChange={(e) => setPluginUrl(e.target.value)} placeholder="https://…" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                </div>
              </div>
              <div className="flex flex-wrap gap-4 text-sm">
                <fieldset>
                  <legend className="font-medium">Events</legend>
                  {["issue.created", "issue.updated", "comment.created", "sla.breached"].map((ev) => (
                    <Label key={ev} className="mr-3 flex items-center gap-1">
                      <Checkbox  checked={pluginEvents.includes(ev)} onCheckedChange={(checked) => setPluginEvents((prev) => checked === true ? [...prev, ev] : prev.filter((x) => x !== ev))} />
                      {ev}
                    </Label>
                  ))}
                </fieldset>
                <fieldset>
                  <legend className="font-medium">Permissions</legend>
                  {["issues:read", "issues:write", "comments:write", "projects:read"].map((perm) => (
                    <Label key={perm} className="mr-3 flex items-center gap-1">
                      <Checkbox  checked={pluginPerms.includes(perm)} onCheckedChange={(checked) => setPluginPerms((prev) => checked === true ? [...prev, perm] : prev.filter((x) => x !== perm))} />
                      {perm}
                    </Label>
                  ))}
                </fieldset>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <div className="flex-1">
                  <Label htmlFor="plugin-panel-title" className="mb-1 block text-sm font-medium">Panel title (optional)</Label>
                  <Input id="plugin-panel-title" value={pluginPanelTitle} onChange={(e) => setPluginPanelTitle(e.target.value)} placeholder="External context" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <div className="flex-1">
                  <Label htmlFor="plugin-panel-url" className="mb-1 block text-sm font-medium">Panel URL (optional)</Label>
                  <Input id="plugin-panel-url" type="url" value={pluginPanelUrl} onChange={(e) => setPluginPanelUrl(e.target.value)} placeholder="https://…/panel" className="w-full rounded-md border border-stone-300 px-3 py-2" />
                </div>
                <Button type="submit" disabled={createPluginMutation.isPending || pluginPerms.length === 0} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Install plugin</Button>
              </div>
            </form>

            {pluginsQuery.isLoading ? (
              <LoadingState label="Loading plugins…" />
            ) : pluginsQuery.error ? (
              <ErrorState message={errorMessage(pluginsQuery.error)} />
            ) : (pluginsQuery.data?.items ?? []).length === 0 ? (
              <p className="text-sm text-stone-500">No plugins installed.</p>
            ) : (
              <ul className="space-y-3">
                {(pluginsQuery.data?.items ?? []).map((p) => (
                  <li key={p.id} className="rounded-md border border-stone-200 p-3 dark:border-stone-800">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-medium">{p.name} <span className="text-stone-500">v{p.version}</span></span>
                      <span className="text-stone-500">perms: {p.permissions.join(", ") || "none"} · tokens: {p.tokenCount}</span>
                      {!p.enabled ? <span className="rounded-full bg-stone-200 px-2 py-0.5 text-[11px] dark:bg-stone-800">disabled</span> : null}
                      <span className="ml-auto flex gap-2">
                        <Button type="button" disabled={patchPluginMutation.isPending} onClick={() => patchPluginMutation.mutate({ pluginId: p.id, enabled: !p.enabled })} className="text-sm font-medium hover:underline disabled:opacity-50">{p.enabled ? "Disable" : "Enable"}</Button>
                        <Button type="button" disabled={rotateSecretMutation.isPending} onClick={() => rotateSecretMutation.mutate(p.id)} className="text-sm font-medium hover:underline disabled:opacity-50">Rotate secret</Button>
                        <Button type="button" disabled={deletePluginMutation.isPending} onClick={() => deletePluginMutation.mutate(p.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Uninstall</Button>
                        <Button type="button" onClick={() => setExpandedPluginId((cur) => (cur === p.id ? null : p.id))} className="text-sm font-medium hover:underline">{expandedPluginId === p.id ? "Hide tokens" : "Tokens"}</Button>
                      </span>
                    </div>
                    {expandedPluginId === p.id ? (
                      <div className="mt-2 border-t border-stone-200 pt-2 dark:border-stone-800">
                        <form
                          onSubmit={(e) => { e.preventDefault(); if (tokenName.trim() && tokenScopes.length > 0) createPluginTokenMutation.mutate(p.id); }}
                          className="mb-2 flex flex-wrap items-end gap-2"
                        >
                          <div className="flex-1">
                            <Label htmlFor={`token-name-${p.id}`} className="mb-1 block text-sm font-medium">Token name</Label>
                            <Input id={`token-name-${p.id}`} required value={tokenName} onChange={(e) => setTokenName(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
                          </div>
                          <fieldset>
                            <legend className="text-sm font-medium">Scopes (≤ manifest)</legend>
                            {p.permissions.map((perm) => (
                              <Label key={perm} className="mr-2 flex items-center gap-1 text-sm">
                                <Checkbox  checked={tokenScopes.includes(perm)} onCheckedChange={(checked) => setTokenScopes((prev) => checked === true ? [...prev, perm] : prev.filter((x) => x !== perm))} />
                                {perm}
                              </Label>
                            ))}
                          </fieldset>
                          <Button type="submit" disabled={createPluginTokenMutation.isPending || tokenScopes.length === 0} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">Issue token</Button>
                        </form>
                        {(pluginTokensQuery.data?.items ?? []).map((t) => (
                          <div key={t.id} className="flex items-center gap-2 py-0.5 text-sm">
                            <span className="flex-1">{t.name} <span className="text-stone-500">· {t.scopes.join(", ")}{t.revokedAt ? " · revoked" : ""}{t.expiresAt ? ` · expires ${t.expiresAt}` : ""}</span></span>
                            {!t.revokedAt ? (
                              <Button type="button" disabled={revokePluginTokenMutation.isPending} onClick={() => revokePluginTokenMutation.mutate({ pluginId: p.id, tokenId: t.id })} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">Revoke</Button>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </div>

          {isOwner ? (
          <div className="border-t border-stone-200 dark:border-stone-800 pt-6">
            <h2 className="mb-2 font-semibold text-red-800 dark:text-red-200">Danger zone</h2>
            <Button
              type="button"
              disabled={archiveMutation.isPending}
              onClick={() => archiveMutation.mutate(!(projectQuery.data?.archivedAt))}
              className="mb-2 block rounded-md border border-stone-300 px-4 py-2 text-sm font-medium hover:bg-stone-100 disabled:opacity-50 dark:border-stone-700 dark:hover:bg-stone-800"
            >
              {projectQuery.data?.archivedAt ? "Unarchive project" : "Archive project"}
            </Button>
            <AlertDialog>
              <AlertDialogTrigger asChild>
                <Button
                  type="button"
                  disabled={deleteMutation.isPending}
                  className="rounded-md border border-red-300 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 dark:bg-red-950 disabled:opacity-50"
                >
                  Delete project
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Delete this project?</AlertDialogTitle>
                  <AlertDialogDescription>
                    This permanently deletes the project and all its issues. This cannot be undone.
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancel</AlertDialogCancel>
                  <AlertDialogAction
                    variant="destructive"
                    disabled={deleteMutation.isPending}
                    onClick={() => deleteMutation.mutate()}
                  >
                    Delete project
                  </AlertDialogAction>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
          </div>
          ) : null}
        </div>
      )}
    </RequireAuth>
  );
}
