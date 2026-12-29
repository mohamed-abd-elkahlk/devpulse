import type { Prisma } from "../generated/prisma/client.js";

/**
 * Copy project settings (labels, issue types, custom fields) from a source
 * project into a target, skipping name collisions. Runs inside the
 * caller's transaction. Type-scoped fields are remapped to the target's
 * type with the same name. Returns created counts (Step 7g templates).
 */
export async function copyProjectSettings(
  tx: Prisma.TransactionClient,
  sourceProjectId: string,
  targetProjectId: string,
): Promise<{ labels: number; issueTypes: number; customFields: number }> {
  const [sourceLabels, targetLabels, sourceTypes, targetTypes, sourceFields, targetFields] =
    await Promise.all([
      tx.label.findMany({ where: { projectId: sourceProjectId } }),
      tx.label.findMany({ where: { projectId: targetProjectId }, select: { name: true } }),
      tx.projectIssueType.findMany({ where: { projectId: sourceProjectId } }),
      tx.projectIssueType.findMany({ where: { projectId: targetProjectId } }),
      tx.customField.findMany({ where: { projectId: sourceProjectId } }),
      tx.customField.findMany({
        where: { projectId: targetProjectId },
        select: { name: true },
      }),
    ]);

  const labelNames = new Set(targetLabels.map((l) => l.name));
  const newLabels = sourceLabels.filter((l) => !labelNames.has(l.name));
  if (newLabels.length > 0) {
    await tx.label.createMany({
      data: newLabels.map((l) => ({ projectId: targetProjectId, name: l.name, color: l.color })),
    });
  }

  const typeIdByName = new Map(targetTypes.map((t) => [t.name, t.id]));
  let issueTypesCreated = 0;
  for (const source of sourceTypes) {
    if (typeIdByName.has(source.name)) continue;
    const created = await tx.projectIssueType.create({
      data: { projectId: targetProjectId, name: source.name, icon: source.icon },
    });
    typeIdByName.set(source.name, created.id);
    issueTypesCreated++;
  }
  const sourceTypeNameById = new Map(sourceTypes.map((t) => [t.id, t.name]));

  const fieldNames = new Set(targetFields.map((f) => f.name));
  const newFields = sourceFields.filter((f) => !fieldNames.has(f.name));
  if (newFields.length > 0) {
    await tx.customField.createMany({
      data: newFields.map((f) => ({
        projectId: targetProjectId,
        issueTypeId: f.issueTypeId
          ? (typeIdByName.get(sourceTypeNameById.get(f.issueTypeId) ?? "") ?? null)
          : null,
        name: f.name,
        type: f.type,
        options: f.options as Prisma.InputJsonValue,
        required: f.required,
      })),
    });
  }

  return { labels: newLabels.length, issueTypes: issueTypesCreated, customFields: newFields.length };
}
