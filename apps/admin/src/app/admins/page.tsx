"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { AdminShell } from "../../components/AdminShell.js";
import { EmptyState, ErrorState, SkeletonRows, errorMessage } from "../../components/states.js";
import { adminApi, type PlatformAdminRole } from "../../lib/admin-api.js";

const inputClass = "w-full rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-stone-700 dark:bg-stone-900";

export default function AdminsPage() {
  const queryClient = useQueryClient();
  const [actionError, setActionError] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<PlatformAdminRole>("viewer");
  const [displayName, setDisplayName] = useState("");

  const sessionQuery = useQuery({ queryKey: ["admin-session"], queryFn: () => adminApi.session(), retry: false });
  const isPlatformAdmin = sessionQuery.data?.role === "platform_admin";
  const adminsQuery = useQuery({
    queryKey: ["platform-admins"],
    queryFn: () => adminApi.listAdmins(),
    enabled: isPlatformAdmin,
    retry: false,
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ["platform-admins"] });
  const createMutation = useMutation({
    mutationFn: () =>
      adminApi.createAdmin({
        username: username.trim(),
        password,
        role,
        displayName: displayName.trim() || null,
      }),
    onSuccess: async () => {
      setUsername("");
      setPassword("");
      setDisplayName("");
      setRole("viewer");
      await invalidate();
    },
    onError: (err) => setActionError(errorMessage(err)),
  });
  const updateMutation = useMutation({
    mutationFn: (input: { id: string; disabled: boolean }) =>
      adminApi.updateAdmin(input.id, { disabled: input.disabled }),
    onSuccess: invalidate,
    onError: (err) => setActionError(errorMessage(err)),
  });

  const onCreate = (event: FormEvent) => {
    event.preventDefault();
    setActionError(null);
    createMutation.mutate();
  };

  return (
    <AdminShell>
      <h1 className="mb-6 text-2xl font-bold">Platform admins</h1>
      {actionError ? (
        <div className="mb-4"><ErrorState message={actionError} /></div>
      ) : null}

      {!isPlatformAdmin ? (
        <EmptyState message="Only a platform_admin can manage admin accounts. Your role can use the ops views above." />
      ) : adminsQuery.isLoading ? (
        <SkeletonRows count={3} />
      ) : adminsQuery.error ? (
        <ErrorState message={errorMessage(adminsQuery.error)} />
      ) : (
        <>
          <div className="mb-8 overflow-x-auto rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-stone-200 dark:border-stone-800 bg-stone-50 text-xs uppercase text-stone-500">
                <tr>
                  <th className="px-4 py-3">Username</th>
                  <th className="px-4 py-3">Role</th>
                  <th className="px-4 py-3">Last login</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">Action</th>
                </tr>
              </thead>
              <tbody>
                {(adminsQuery.data?.items ?? []).map((admin) => (
                  <tr key={admin.id} className="border-b border-stone-100 dark:border-stone-800 last:border-0">
                    <td className="px-4 py-3 font-medium">
                      {admin.username}
                      {admin.displayName ? (
                        <span className="block text-xs font-normal text-stone-500">{admin.displayName}</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">{admin.role}</td>
                    <td className="px-4 py-3 text-stone-500">
                      {admin.lastLoginAt ? new Date(admin.lastLoginAt).toLocaleString() : "—"}
                    </td>
                    <td className="px-4 py-3">{admin.disabledAt ? "disabled" : "active"}</td>
                    <td className="px-4 py-3">
                      <button
                        type="button"
                        disabled={updateMutation.isPending}
                        onClick={() => updateMutation.mutate({ id: admin.id, disabled: !admin.disabledAt })}
                        className="font-medium text-red-700 hover:underline disabled:opacity-50"
                      >
                        {admin.disabledAt ? "Enable" : "Disable"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 className="mb-3 font-semibold">Create admin</h2>
          <form onSubmit={onCreate} className="grid max-w-lg gap-3">
            <div>
              <label htmlFor="admin-username" className="mb-1 block text-sm font-medium">Username</label>
              <input id="admin-username" required pattern="[a-z0-9._-]{3,50}" value={username} onChange={(e) => setUsername(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="admin-password" className="mb-1 block text-sm font-medium">Password (min 12 chars)</label>
              <input id="admin-password" required type="password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} className={inputClass} />
            </div>
            <div>
              <label htmlFor="admin-role" className="mb-1 block text-sm font-medium">Role</label>
              <select id="admin-role" value={role} onChange={(e) => setRole(e.target.value as PlatformAdminRole)} className={inputClass}>
                <option value="viewer">viewer (read-only)</option>
                <option value="operator">operator (+ retry/reprocess)</option>
                <option value="platform_admin">platform_admin (+ manage admins)</option>
              </select>
            </div>
            <div>
              <label htmlFor="admin-display" className="mb-1 block text-sm font-medium">Display name (optional)</label>
              <input id="admin-display" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className={inputClass} />
            </div>
            <button type="submit" disabled={createMutation.isPending} className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white disabled:opacity-50 dark:bg-stone-100 dark:text-stone-900">
              {createMutation.isPending ? "Creating…" : "Create admin"}
            </button>
          </form>
        </>
      )}
    </AdminShell>
  );
}
