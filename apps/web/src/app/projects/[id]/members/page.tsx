"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { use, useEffect, useState, type FormEvent } from "react";
import { Avatar } from "../../../../components/Avatar.js";
import { RequireAuth } from "../../../../components/RequireAuth.js";
import { EmptyState, ErrorState, LoadingState, errorMessage } from "../../../../components/states.js";
import { api, memberLabel, PROJECT_ROLE_RANK, PROJECT_ROLES, type ProjectRole, type UserStatus } from "../../../../lib/api.js";
import { useAuth } from "../../../../lib/auth.js";
import { queryKeys } from "../../../../lib/query-keys.js";
import { formatDate, formatDateTime } from "../../../../lib/format.js";
import { Checkbox } from "../../../../components/ui/checkbox.js";
import { Input } from "../../../../components/ui/input.js";
import { Label } from "../../../../components/ui/label.js";
import { Button } from "../../../../components/ui/button.js";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../../../components/ui/select.js";

const ROLE_RANK = PROJECT_ROLE_RANK;
const ALL_ROLES: ProjectRole[] = [...PROJECT_ROLES];

const STATUS_STYLES: Record<UserStatus, string> = {
  available: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200",
  busy: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200",
  away: "bg-stone-200 text-stone-700 dark:bg-stone-800 dark:text-stone-300",
  focus: "bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200",
};
const COMMON_TIMEZONES = [
  "UTC", "Africa/Cairo", "Europe/London", "Europe/Berlin", "America/New_York",
  "America/Los_Angeles", "Asia/Dubai", "Asia/Kolkata", "Asia/Singapore", "Australia/Sydney",
];

export default function MembersPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { user, updateUser } = useAuth();
  const queryClient = useQueryClient();
  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<ProjectRole>("member");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const tokensQuery = useQuery({ queryKey: ["my-tokens"], queryFn: () => api.listMyTokens() });
  const [tokenName, setTokenName] = useState("");
  const [tokenScope, setTokenScope] = useState<"read" | "write">("read");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const createTokenMutation = useMutation({
    mutationFn: () => api.createMyToken({ name: tokenName.trim(), scope: tokenScope }),
    onSuccess: async (res) => {
      setCreatedToken(res.token);
      setTokenName("");
      await queryClient.invalidateQueries({ queryKey: ["my-tokens"] });
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const revokeTokenMutation = useMutation({
    mutationFn: (tokenId: string) => api.revokeMyToken(tokenId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["my-tokens"] }),
    onError: (err) => setError(errorMessage(err)),
  });

  const membersQuery = useQuery({ queryKey: queryKeys.members(id), queryFn: () => api.listMembers(id) });
  const members = membersQuery.data?.items ?? [];
  const myRole = members.find((m) => m.userId === user?.id)?.role;
  const isOwner = myRole === "owner";
  const canManage = isOwner || myRole === "maintainer";
  const myRank = myRole ? ROLE_RANK[myRole] : 0;
  const grantableRoles = ALL_ROLES.filter((r) => isOwner || ROLE_RANK[r] < myRank);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.members(id) });
  const invitationsQuery = useQuery({
    queryKey: ["invitations", id],
    queryFn: () => api.listInvitations(id),
    enabled: canManage,
  });

  const inviteMutation = useMutation({
    mutationFn: (value: { email: string; role: ProjectRole }) =>
      api.inviteMember(id, value.email, value.role),
    onSuccess: async (result) => {
      setEmail("");
      setNotice(
        result.status === "invited"
          ? `Invitation sent to ${result.invitation.email}.`
          : `${result.member.user?.email ?? "User"} added to the team.`,
      );
      await Promise.all([
        invalidate(),
        queryClient.invalidateQueries({ queryKey: ["invitations", id] }),
      ]);
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const revokeMutation = useMutation({
    mutationFn: (invitationId: string) => api.revokeInvitation(id, invitationId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["invitations", id] }),
    onError: (err) => setError(errorMessage(err)),
  });
  const removeMutation = useMutation({
    mutationFn: (userId: string) => api.removeMember(id, userId),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });
  const roleMutation = useMutation({
    mutationFn: (value: { userId: string; role: ProjectRole }) =>
      api.updateMemberRole(id, value.userId, value.role),
    onSuccess: invalidate,
    onError: (err) => setError(errorMessage(err)),
  });

  const [profileName, setProfileName] = useState("");
  const [profileTitle, setProfileTitle] = useState("");
  const [profileTimezone, setProfileTimezone] = useState("UTC");
  const [profileStatus, setProfileStatus] = useState<UserStatus>("available");
  const [prefAssigned, setPrefAssigned] = useState(true);
  const [prefCommented, setPrefCommented] = useState(true);
  const [prefMentioned, setPrefMentioned] = useState(true);
  const [prefStatusChanged, setPrefStatusChanged] = useState(true);
  const [prefUpdated, setPrefUpdated] = useState(true);
  const [prefDigest, setPrefDigest] = useState<"off" | "daily" | "weekly">("off");
  const [prefQuietStart, setPrefQuietStart] = useState("");
  const [prefQuietEnd, setPrefQuietEnd] = useState("");
  useEffect(() => {
    if (user) {
      setProfileName(user.name);
      setProfileTitle(user.title ?? "");
      setProfileTimezone(user.timezone);
      setProfileStatus(user.status);
      const prefs = user.notificationPrefs ?? {};
      setPrefAssigned(prefs.assigned !== false);
      setPrefCommented(prefs.commented !== false);
      setPrefMentioned(prefs.mentioned !== false);
      setPrefStatusChanged(prefs.status_changed !== false);
      setPrefUpdated(prefs.updated !== false);
      setPrefDigest(prefs.digest ?? "off");
      setPrefQuietStart(prefs.quietStart ?? "");
      setPrefQuietEnd(prefs.quietEnd ?? "");
    }
    // Load once per signed-in user; edits after that are local form state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);
  const profileMutation = useMutation({
    mutationFn: () =>
      api.updateMyProfile({
        name: profileName.trim(),
        title: profileTitle.trim() ? profileTitle.trim() : null,
        timezone: profileTimezone.trim(),
        status: profileStatus,
        notificationPrefs: {
          assigned: prefAssigned,
          commented: prefCommented,
          mentioned: prefMentioned,
          status_changed: prefStatusChanged,
          updated: prefUpdated,
          digest: prefDigest,
          quietStart: prefQuietStart || null,
          quietEnd: prefQuietEnd || null,
        },
      }),
    onSuccess: async (updated) => {
      updateUser(updated);
      setNotice("Profile saved.");
      await invalidate();
    },
    onError: (err) => setError(errorMessage(err)),
  });
  const onSaveProfile = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    profileMutation.mutate();
  };

  const onAdd = (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    setNotice(null);
    inviteMutation.mutate({ email, role: inviteRole });
  };

  return (
    <RequireAuth>
      <Link href={`/projects/${id}`} className="text-sm font-medium hover:underline">← Back to project</Link>
      <h1 className="mb-6 mt-2 text-2xl font-bold">Members</h1>
      {error ? <div className="mb-4"><ErrorState message={error} /></div> : null}
      {notice ? (
        <p role="status" className="mb-4 rounded-lg border border-emerald-200 bg-emerald-50 dark:bg-emerald-950 px-4 py-3 text-sm text-emerald-800 dark:text-emerald-200">
          {notice}
        </p>
      ) : null}

      <section className="mb-8 max-w-md rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 p-4 shadow-sm">
        <h2 className="mb-3 font-semibold">Your profile</h2>
        <form onSubmit={onSaveProfile} className="space-y-3">
          <div>
            <Label htmlFor="profile-name" className="mb-1 block text-sm font-medium">Name</Label>
            <Input id="profile-name" required value={profileName} onChange={(e) => setProfileName(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
          </div>
          <div>
            <Label htmlFor="profile-title" className="mb-1 block text-sm font-medium">Title (optional)</Label>
            <Input id="profile-title" value={profileTitle} onChange={(e) => setProfileTitle(e.target.value)} placeholder="e.g. Backend Engineer" className="w-full rounded-md border border-stone-300 px-3 py-2" />
          </div>
          <div>
            <Label htmlFor="profile-timezone" className="mb-1 block text-sm font-medium">Timezone</Label>
            <Input id="profile-timezone" required list="common-timezones" value={profileTimezone} onChange={(e) => setProfileTimezone(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
            <datalist id="common-timezones">
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz} />
              ))}
            </datalist>
          </div>
          <div>
            <Label htmlFor="profile-status" className="mb-1 block text-sm font-medium">Availability</Label>
            <Select value={profileStatus} onValueChange={(v) => setProfileStatus(v as UserStatus)}>
              <SelectTrigger id="profile-status" className="w-full rounded-md border border-stone-300 px-3 py-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* items */}<SelectItem value="available">Available</SelectItem>
              <SelectItem value="busy">Busy</SelectItem>
              <SelectItem value="away">Away</SelectItem>
              <SelectItem value="focus">Focusing</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label htmlFor="avatar-upload" className="mb-1 block text-sm font-medium">Profile picture (PNG/JPEG/GIF/WebP, ≤2MB)</Label>
            <Input
              id="avatar-upload"
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              className="text-sm"
              onChange={async (e) => {
                const file = e.target.files?.[0];
                if (!file) return;
                try {
                  const updated = await api.uploadAvatar(file);
                  updateUser(updated);
                  setNotice("Profile picture updated.");
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            />
          </div>
          <fieldset>
            <legend className="mb-1 block text-sm font-medium">Notifications</legend>
            <div className="space-y-1 text-sm">
              {[
                { label: "Assigned to me", value: prefAssigned, set: setPrefAssigned },
                { label: "New comments", value: prefCommented, set: setPrefCommented },
                { label: "Mentions", value: prefMentioned, set: setPrefMentioned },
                { label: "Status changes", value: prefStatusChanged, set: setPrefStatusChanged },
                { label: "Other issue updates", value: prefUpdated, set: setPrefUpdated },
              ].map((row) => (
                <Label key={row.label} className="flex items-center gap-2">
                  <Checkbox  checked={row.value} onCheckedChange={(checked) => row.set(checked === true)} />
                  {row.label}
                </Label>
              ))}
            </div>
            <p className="mt-1 text-xs text-stone-500">
              Quiet hours suppress email only; the inbox still records everything.
            </p>
            <div className="mt-2 flex flex-wrap items-end gap-2">
              <div>
                <Label htmlFor="quiet-start" className="mb-1 block text-sm font-medium">Quiet from</Label>
                <Input id="quiet-start" type="time" value={prefQuietStart} onChange={(e) => setPrefQuietStart(e.target.value)} className="rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="quiet-end" className="mb-1 block text-sm font-medium">Quiet until</Label>
                <Input id="quiet-end" type="time" value={prefQuietEnd} onChange={(e) => setPrefQuietEnd(e.target.value)} className="rounded-md border border-stone-300 px-3 py-2" />
              </div>
              <div>
                <Label htmlFor="digest" className="mb-1 block text-sm font-medium">Digest email</Label>
                <Select value={prefDigest} onValueChange={(v) => setPrefDigest(v as typeof prefDigest)}>
                  <SelectTrigger id="digest" className="rounded-md border border-stone-300 px-3 py-2">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {/* items */}<SelectItem value="off">Off</SelectItem>
                  <SelectItem value="daily">Daily</SelectItem>
                  <SelectItem value="weekly">Weekly</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
          </fieldset>
          <Button type="submit" disabled={profileMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
            {profileMutation.isPending ? "Saving…" : "Save profile"}
          </Button>
        </form>
      </section>

      {canManage ? (
        <form onSubmit={onAdd} className="mb-6 flex max-w-md gap-2">
          <div className="flex-1">
            <Label htmlFor="member-email" className="sr-only">Member email</Label>
            <Input id="member-email" type="email" required placeholder="teammate@example.com" value={email} onChange={(e) => setEmail(e.target.value)} className="w-full rounded-md border border-stone-300 px-3 py-2" />
          </div>
          <div>
            <Label htmlFor="member-role" className="sr-only">Role</Label>
            <Select value={inviteRole} onValueChange={(v) => setInviteRole(v as ProjectRole)}>
              <SelectTrigger id="member-role" className="rounded-md border border-stone-300 px-3 py-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* items */}{grantableRoles.map((r) => (
                <SelectItem key={r} value={r}>{r}</SelectItem>
              ))}
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={inviteMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
            {inviteMutation.isPending ? "Sending…" : "Add / invite"}
          </Button>
        </form>
      ) : (
        <p className="mb-6 text-sm text-stone-500">Only the project owner or a maintainer can add or remove members.</p>
      )}
      {canManage ? (
        <p className="mb-6 max-w-md text-xs text-stone-500">
          Existing DevPulse users join immediately. New emails receive a sign-up invitation
          link that expires after 7 days.
        </p>
      ) : null}

      {membersQuery.isLoading ? (
        <LoadingState label="Loading members…" />
      ) : membersQuery.error ? (
        <ErrorState message={errorMessage(membersQuery.error)} />
      ) : members.length === 0 ? (
        <EmptyState message="No members yet." />
      ) : (
        <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
          {members.map((member) => (
            <li key={member.userId} className="flex items-center justify-between px-4 py-3">
              <span className="flex items-center gap-2">
                <Avatar label={memberLabel(member)} size="sm" online={member.user?.online ?? false} src={member.user?.avatarUrl} />
                <span>
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{memberLabel(member)}</span>
                    <span className="rounded-full bg-stone-100 px-2 py-0.5 text-xs">{member.role}</span>
                    {member.source === "workspace" ? (
                      <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs text-sky-900 dark:text-sky-200">via workspace</span>
                    ) : null}
                    <span className={`rounded-full px-2 py-0.5 text-xs ${STATUS_STYLES[member.user?.status ?? "available"]}`}>
                      {member.user?.status ?? "available"}
                    </span>
                  </span>
                  <span className="block text-xs text-stone-500">
                    {[member.user?.title, member.user?.timezone ?? "UTC"].filter(Boolean).join(" · ")}
                    {" · "}
                    {member.openIssuesAssigned ?? 0} open issues assigned
                    {" · "}
                    {member.user?.online ? "online" : "offline"}
                  </span>
                </span>
              </span>
              {canManage && member.userId !== user?.id ? (
                <span className="flex items-center gap-3">
                  {isOwner || ROLE_RANK[member.role] < myRank ? (
                    <>
                      <Label htmlFor={`role-${member.userId}`} className="sr-only">
                        Role for {memberLabel(member)}
                      </Label>
                      <Select value={member.role} onValueChange={(v) =>
                          roleMutation.mutate({
                            userId: member.userId,
                            role: v as ProjectRole,
                          })
                        } disabled={roleMutation.isPending}>
                        <SelectTrigger id={`role-${member.userId}`} className="rounded-md border border-stone-300 px-2 py-1 text-sm">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {/* items */}{grantableRoles.map((r) => (
                          <SelectItem key={r} value={r}>{r}</SelectItem>
                        ))}
                        </SelectContent>
                      </Select>
                      {member.role !== "owner" ? (
                        <Button
                          type="button"
                          onClick={() => removeMutation.mutate(member.userId)}
                          className="text-sm font-medium text-red-700 hover:underline"
                        >
                          Remove
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      {canManage && (invitationsQuery.data?.items.length ?? 0) > 0 ? (
        <section className="mt-8">
          <h2 className="mb-3 font-semibold">Pending invitations</h2>
          <ul className="divide-y divide-stone-200 rounded-lg border border-stone-200 dark:border-stone-800 bg-white dark:bg-stone-900 shadow-sm">
            {(invitationsQuery.data?.items ?? []).map((invitation) => (
              <li key={invitation.id} className="flex items-center justify-between px-4 py-3">
                <span>
                  <span className="font-medium">{invitation.email}</span>
                  <span className="ml-2 text-xs text-stone-500">
                    expires {formatDate(invitation.expiresAt)}
                  </span>
                </span>
                <Button
                  type="button"
                  disabled={revokeMutation.isPending}
                  onClick={() => revokeMutation.mutate(invitation.id)}
                  className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50"
                >
                  Revoke
                </Button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="mt-8 max-w-xl">
        <h2 className="mb-1 font-semibold">Your API tokens</h2>
        <p className="mb-3 text-xs text-stone-500">
          Scoped personal tokens for scripts/agents. The raw token is shown once, at creation.
          Read tokens cannot mutate; expired or revoked tokens stop working immediately.
        </p>
        {createdToken ? (
          <p role="status" className="mb-3 break-all rounded-md border border-emerald-300 bg-emerald-50 p-2 font-mono text-xs text-emerald-900 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-200">
            {createdToken}
            <Button type="button" onClick={() => setCreatedToken(null)} className="ml-2 font-sans font-medium underline">Dismiss</Button>
          </p>
        ) : null}
        <ul className="mb-3 divide-y divide-stone-200 rounded-lg border border-stone-200 bg-white shadow-sm dark:divide-stone-800 dark:border-stone-800 dark:bg-stone-900">
          {(tokensQuery.data?.items ?? []).map((token) => (
            <li key={token.id} className="flex items-center gap-2 px-4 py-2 text-sm">
              <span className="flex-1">
                <span className="font-medium">{token.name}</span>{" "}
                <span className="text-xs text-stone-500">
                  {token.scope}
                  {token.expiresAt ? ` · expires ${formatDate(token.expiresAt)}` : " · no expiry"}
                  {token.lastUsedAt ? ` · used ${formatDateTime(token.lastUsedAt)}` : ""}
                  {token.revokedAt ? " · revoked" : ""}
                </span>
              </span>
              {!token.revokedAt ? (
                <Button type="button" disabled={revokeTokenMutation.isPending} onClick={() => revokeTokenMutation.mutate(token.id)} className="text-sm font-medium text-red-700 hover:underline disabled:opacity-50">
                  Revoke
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (tokenName.trim()) createTokenMutation.mutate();
          }}
          className="flex flex-wrap items-end gap-2"
        >
          <div className="flex-1">
            <Label htmlFor="token-name" className="mb-1 block text-sm font-medium">Token name</Label>
            <Input id="token-name" required value={tokenName} onChange={(e) => setTokenName(e.target.value)} placeholder="ci-runner" className="w-full rounded-md border border-stone-300 px-3 py-2" />
          </div>
          <div>
            <Label htmlFor="token-scope" className="mb-1 block text-sm font-medium">Scope</Label>
            <Select value={tokenScope} onValueChange={(v) => setTokenScope(v as "read" | "write")}>
              <SelectTrigger id="token-scope" className="rounded-md border border-stone-300 px-3 py-2">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* items */}<SelectItem value="read">read</SelectItem>
              <SelectItem value="write">write</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button type="submit" disabled={createTokenMutation.isPending} className="rounded-md bg-stone-900 dark:bg-stone-100 px-4 py-2 text-sm font-medium text-white dark:text-stone-900 disabled:opacity-50">
            Create token
          </Button>
        </form>
      </section>
    </RequireAuth>
  );
}
