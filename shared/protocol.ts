// Shared types and helpers used by both the Worker and the browser client.

export type Role = "SEEKER" | "HIDER";

/**
 * What players see. Internally the roles stay SEEKER / HIDER; change only these words to rename them
 * (e.g. back to "Seeker" / "Hider").
 */
export const ROLE_NAME = {
  SEEKER: { one: "Police", many: "Police", a: "Police", upper: "POLICE" },
  HIDER: { one: "Chor", many: "Chors", a: "a Chor", upper: "CHOR" },
} as const;
const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
export type PlayerStatus = "ACTIVE" | "CAPTURED" | "REMOVED";
export type RoomStatus =
  | "SCHEDULED"
  | "REGISTRATION_OPEN"
  | "WAITING"
  | "COUNTDOWN"
  | "LIVE"
  | "PAUSED"
  | "COMPLETED"
  | "ARCHIVED";
export type Outcome = "SEEKERS_WIN" | "HIDERS_WIN" | "ENDED_BY_ADMIN";

export interface RoomConfig {
  name: string;
  venue: string;
  scheduledAt: string | null; // ISO
  registrationOpensAt: string | null;
  registrationClosesAt: string | null;
  expiresAt: string | null;
  seekerCapacity: number;
  hiderCapacity: number;
  centerLat: number;
  centerLng: number;
  boundaryRadiusM: number;
  captureRadiusM: number;
  durationSeconds: number;
  countdownSeconds: number;
  freshnessSeconds: number; // a location older than this is stale
  maxAccuracyM: number; // readings worse than this cannot be used for capture
}

export const DEFAULT_CONFIG: RoomConfig = {
  name: "",
  venue: "",
  scheduledAt: null,
  registrationOpensAt: null,
  registrationClosesAt: null,
  expiresAt: null,
  seekerCapacity: 20,
  hiderCapacity: 20,
  // Default play-zone centre: Vadodara. Organisers move it with search or a tap on the map.
  centerLat: 22.3072,
  centerLng: 73.1812,
  boundaryRadiusM: 500,
  captureRadiusM: 5,
  durationSeconds: 30 * 60,
  countdownSeconds: 10,
  freshnessSeconds: 10,
  maxAccuracyM: 30,
};

export const LIMITS = {
  maxPerRole: 30,
  minCaptureRadius: 2,
  /** Hard ceiling: a catch is never allowed beyond 5 m, whatever a game is configured to. */
  maxCaptureRadius: 5,
  /** How long the server waits for fresh positions after a Catch tap. */
  catchWaitMs: 1500,
  minBoundary: 100,
  maxBoundary: 5000,
  snapshotMs: 3000,
  locationSendMs: 3000,
} as const;

/** Public game clock, enough for any client to render the timer locally. */
export interface Clock {
  status: RoomStatus;
  serverNow: number;
  countdownEndsAt: number | null;
  /** ms remaining when the snapshot was taken (frozen while paused) */
  remainingMs: number | null;
  durationMs: number;
}

export interface Counts {
  seekersJoined: number;
  hidersJoined: number;
  seekerCapacity: number;
  hiderCapacity: number;
  hidersRemaining: number;
  hidersCaptured: number;
  hidersTotal: number;
}

export interface MeInfo {
  id: string;
  alias: string;
  role: Role;
  status: PlayerStatus;
  captures: number;
  capturedBy: string | null;
  capturedAt: number | null;
}

export interface RoomPublic {
  name: string;
  venue: string;
  scheduledAt: string | null;
  centerLat: number;
  centerLng: number;
  boundaryRadiusM: number;
  captureRadiusM: number;
  maxAccuracyM: number;
}

export interface SeekerBlip {
  id: string;
  alias: string;
  lat: number;
  lng: number;
  acc: number;
  /** ms since the server received this position */
  ageMs: number;
}

export interface LeaderRow {
  id: string;
  alias: string;
  captures: number;
  lastCaptureAt: number | null;
}

export interface Results {
  outcome: Outcome;
  durationMs: number;
  hidersCaptured: number;
  hidersSurvived: number;
  leaderboard: LeaderRow[];
  captures: { seeker: string; hider: string; at: number; distanceM: number }[];
  survivors: string[];
  /** Every Chor's outcome, for the results screens. */
  hiders: { alias: string; caught: boolean; caughtBy: string | null; at: number | null }[];
}

export interface AdminPlayer {
  id: string;
  alias: string;
  role: Role;
  status: PlayerStatus;
  captures: number;
  capturedBy: string | null;
  capturedAt: number | null;
  joinedAt: number;
  connected: boolean;
  lastLocationAgeMs: number | null;
  accuracy: number | null;
  lastCaptureAt: number | null;
  /** The player's phone reported the game tab went to the background (location stops updating). */
  inBackground: boolean;
}

export interface AdminCapture {
  id: string;
  seekerAlias: string;
  hiderAlias: string;
  hiderId: string;
  distanceM: number;
  at: number;
  status: "SUCCESS" | "REVERSED";
  manual: boolean;
}

export interface AdminEvent {
  at: number;
  type: string;
  actor: string;
  detail: string;
}

// ---- WebSocket messages ----

export type ClientMsg =
  | { type: "AUTH"; session: string }
  | { type: "LOCATION_UPDATE"; lat: number; lng: number; acc: number; ageMs: number; seq: number }
  | { type: "CAPTURE_ATTEMPT"; requestId: string; lat?: number; lng?: number; acc?: number; ageMs?: number }
  | { type: "PLAYER_HEARTBEAT" }
  | { type: "VISIBILITY"; hidden: boolean }
  | { type: "REQUEST_SYNC" }
  | { type: "LEAVE" };

export type CaptureFailReason =
  | "not_live"
  | "not_seeker"
  | "not_active"
  | "no_fix"
  | "stale_fix"
  | "poor_accuracy"
  | "no_hider_nearby"
  | "rate_limited"
  | "target_poor_accuracy"
  | "busy";

export type ServerMsg =
  | {
      type: "ROOM_STATE";
      room: RoomPublic;
      clock: Clock;
      counts: Counts;
      me: MeInfo | null;
      results: Results | null;
    }
  | { type: "LOCATION_SNAPSHOT"; serverNow: number; seekers: SeekerBlip[] }
  | { type: "CAPTURE_SUCCESS"; requestId: string; hiderAlias: string; distanceM: number; captures: number }
  | { type: "CAPTURE_FAILED"; requestId: string; reason: CaptureFailReason; message: string }
  | { type: "PLAYER_CAPTURED"; by: string; at: number }
  | { type: "ERROR"; code: string; message: string }
  | { type: "KICKED"; reason: string }
  /** Server asks a phone for an immediate fresh GPS reading (a catch is being judged nearby). */
  | { type: "LOCATE_NOW" }
  | {
      type: "ADMIN_STATE";
      roomId: string;
      publicToken: string;
      config: RoomConfig;
      clock: Clock;
      counts: Counts;
      players: AdminPlayer[];
      captures: AdminCapture[];
      events: AdminEvent[];
      results: Results | null;
    };

// ---- helpers ----

export function haversineM(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371008.8;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function remainingAt(clock: Clock, localNow: number, offsetMs: number): number | null {
  if (clock.remainingMs == null) return null;
  if (clock.status !== "LIVE") return clock.remainingMs;
  const elapsed = localNow + offsetMs - clock.serverNow;
  return Math.max(0, clock.remainingMs - elapsed);
}

export function fmtClock(ms: number | null): string {
  if (ms == null) return "--:--";
  const s = Math.ceil(ms / 1000);
  const m = Math.floor(s / 60);
  return `${String(m).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
}

export const CAPTURE_MESSAGES: Record<CaptureFailReason, string> = {
  not_live: "Captures are off right now. The game isn't live.",
  not_seeker: `Only ${S.many} can catch.`,
  not_active: "You're not active in this game.",
  no_fix: "We don't have your location yet. Hold still in the open.",
  stale_fix: "Your GPS signal is old. Step into the open and try again.",
  poor_accuracy: "GPS too weak for a fair capture. Step away from buildings.",
  no_hider_nearby: `No ${H.one} close enough. Get closer.`,
  rate_limited: "Easy. Wait a second before trying again.",
  target_poor_accuracy: `A ${H.one} is close, but their GPS is too weak to judge fairly. Try again in a moment.`,
  busy: "Still checking your last catch…",
};
