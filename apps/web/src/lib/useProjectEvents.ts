"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, apiRequest } from "./api.js";
import { queryKeys } from "./query-keys.js";
import {
  WS_BASE_URL,
  WS_HEARTBEAT_MS,
  WS_TYPING_HINT_MS,
  WS_VIEWING_HINT_MS,
} from "@/constants/ws";
import { ProjectEventsConnection } from "./ws.js";
import type { ServerMessage } from "@/types/ws";

/**
 * Live updates for one project room. Events are invalidation hints only:
 * the payload carries ids, and TanStack refetch is the correctness mechanism
 * (CONTRACTS §2/§4). On `resync` (server Redis reconnect) we refetch broadly.
 */
export function useProjectEvents(projectId: string | null): {
  sendTyping: (issueId?: string) => void;
  sendViewing: (issueId?: string) => void;
  typingUserIds: string[];
  viewingByIssue: Record<string, string[]>;
} {
  const queryClient = useQueryClient();
  const connectionRef = useRef<ProjectEventsConnection | null>(null);
  const [typingUserIds, setTypingUserIds] = useState<string[]>([]);
  const typingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const [viewingByIssue, setViewingByIssue] = useState<Record<string, string[]>>({});
  const viewingTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());

  const sendTyping = useCallback(
    (issueId?: string) => {
      if (projectId) connectionRef.current?.sendTyping(projectId, issueId);
    },
    [projectId],
  );
  const sendViewing = useCallback(
    (issueId?: string) => {
      if (projectId) connectionRef.current?.sendViewing(projectId, issueId);
    },
    [projectId],
  );

  useEffect(() => {
    if (!projectId) return;
    const invalidateForIssue = (issueId: string | undefined) => {
      void queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
      if (issueId) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.issue(issueId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.comments(issueId) });
      }
    };
    const onMessage = (message: ServerMessage) => {
      if (message.type === "event") {
        invalidateForIssue(message.event.payload?.issueId);
      } else if (message.type === "presence") {
        // Hint only: refetch members (online/lastSeenAt) from REST truth.
        void queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) });
      } else if (message.type === "typing") {
        if (message.userId) {
          setTypingUserIds((prev) => (prev.includes(message.userId) ? prev : [...prev, message.userId]));
          const existing = typingTimers.current.get(message.userId);
          if (existing) clearTimeout(existing);
          const timer = setTimeout(() => {
            setTypingUserIds((prev) => prev.filter((u) => u !== message.userId));
            typingTimers.current.delete(message.userId);
          }, WS_TYPING_HINT_MS);
          typingTimers.current.set(message.userId, timer);
        }
      } else if (message.type === "viewing") {
        if (message.userId && message.issueId) {
          const issueKey = message.issueId;
          setViewingByIssue((prev) => {
            const current = prev[issueKey] ?? [];
            return { ...prev, [issueKey]: current.includes(message.userId) ? current : [...current, message.userId] };
          });
          const timerKey = `${issueKey}:${message.userId}`;
          const existing = viewingTimers.current.get(timerKey);
          if (existing) clearTimeout(existing);
          const timer = setTimeout(() => {
            setViewingByIssue((prev) => ({
              ...prev,
              [issueKey]: (prev[issueKey] ?? []).filter((u) => u !== message.userId),
            }));
            viewingTimers.current.delete(timerKey);
          }, WS_VIEWING_HINT_MS);
          viewingTimers.current.set(timerKey, timer);
        }
      } else if (message.type === "resync") {
        void queryClient.invalidateQueries({ queryKey: ["issues", projectId] });
        void queryClient.invalidateQueries({ queryKey: ["issue"] });
        void queryClient.invalidateQueries({ queryKey: ["comments"] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
        void queryClient.invalidateQueries({ queryKey: queryKeys.members(projectId) });
      }
    };

    const connection = new ProjectEventsConnection({
      baseUrl: WS_BASE_URL,
      projectId,
      fetchTicket: async () => {
        const res = await apiRequest<{ ticket: string }>("/api/v1/auth/ws-ticket", {
          method: "POST",
        });
        return res.ticket;
      },
      onMessage,
    });
    connectionRef.current = connection;
    connection.connect();

    // Presence heartbeat: while this room is open, tell core-api we're here
    // every 30s (server window is 90s). Best-effort — failures just let the
    // freshness decay; the next successful beat flips us back online.
    const beat = () => {
      void api.heartbeatPresence().catch(() => undefined);
    };
    beat();
    const beatTimer = setInterval(beat, WS_HEARTBEAT_MS);
    // Capture ref values for cleanup (lint: refs may change before cleanup runs).
    const typingTimersAtMount = typingTimers.current;
    const viewingTimersAtMount = viewingTimers.current;

    return () => {
      clearInterval(beatTimer);
      for (const timer of typingTimersAtMount.values()) clearTimeout(timer);
      typingTimersAtMount.clear();
      for (const timer of viewingTimersAtMount.values()) clearTimeout(timer);
      viewingTimersAtMount.clear();
      setViewingByIssue({});
      setTypingUserIds([]);
      connection.disconnect();
      if (connectionRef.current === connection) connectionRef.current = null;
    };
  }, [projectId, queryClient]);

  return { sendTyping, sendViewing, typingUserIds, viewingByIssue };
}
