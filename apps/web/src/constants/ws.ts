/** Base URL of the Rust ws-service (browser-visible, build-time env). */
export const WS_BASE_URL = process.env.NEXT_PUBLIC_WS_URL ?? "ws://localhost:4200";

/** Reconnect backoff bounds (see backoffMs in lib/ws.ts). */
export const WS_RECONNECT_BASE_MS = 250;
export const WS_RECONNECT_MAX_MS = 5000;
export const WS_RECONNECT_JITTER_MS = 250;

/** Presence heartbeat: beat every 30s while a project room is open
 *  (server freshness window is 90s — see useProjectEvents). */
export const WS_HEARTBEAT_MS = 30_000;

/** How long typing/viewing hints stay visible after the last hint. */
export const WS_TYPING_HINT_MS = 3000;
export const WS_VIEWING_HINT_MS = 12_000;
