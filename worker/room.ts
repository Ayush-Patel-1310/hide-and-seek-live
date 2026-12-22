import { DurableObject } from "cloudflare:workers";
import {
  ROLE_NAME,
  type AdminCapture,
  type AdminEvent,
  type AdminPlayer,
  type CaptureFailReason,
  type ClientMsg,
  type Clock,
  type Counts,
  type LeaderRow,
  type MeInfo,
  type Outcome,
  type PlayerStatus,
  type Results,
  type Role,
  type RoomConfig,
  type RoomPublic,
  type RoomStatus,
  type SeekerBlip,
  type ServerMsg,
  CAPTURE_MESSAGES,
  DEFAULT_CONFIG,
  LIMITS,
  haversineM,
} from "../shared/protocol";
import { pickAlias } from "./aliases";
import { normaliseCode, randomCode, randomToken, safeEqual, sha256Hex } from "./crypto";

type PlayerRow = {
  id: string;
  alias: string;
  role: Role;
  status: PlayerStatus;
  joined_at: number;
  captured_at: number | null;
  captured_by: string | null;
  session_hash: string;
  captures: number;
  last_capture_at: number | null;
}

type CaptureRow = {
  id: string;
  seeker_id: string | null;
  hider_id: string;
  distance_m: number;
  created_at: number;
  status: "SUCCESS" | "REVERSED";
  request_id: string;
  manual: number;
}

interface Meta {
  roomId: string;
  publicToken: string;
  config: RoomConfig;
  status: RoomStatus;
  seekerCodeHash: string;
  hiderCodeHash: string;
  countdownEndsAt: number | null;
  /** ms left in the game when the current LIVE segment began (or when paused) */
  baselineMs: number | null;
  /** server time the current LIVE segment began; null unless LIVE */
  segmentStart: number | null;
  startedAt: number | null;
  endedAt: number | null;
  results: Results | null;
}

interface Fix {
  lat: number;
  lng: number;
  acc: number;
  /** server-clock time the fix was taken */
  fixAt: number;
  seq: number;
}

type Attachment = { kind: "player"; playerId: string } | { kind: "admin" } | { kind: "pending" };

const IN_GAME: RoomStatus[] = ["COUNTDOWN", "LIVE", "PAUSED"];

export class RoomDO extends DurableObject<Record<string, unknown>> {
  private meta: Meta | null = null;
  private fixes = new Map<string, Fix>();
  /** last few seconds of readings per player, for smoothing at catch time (memory only) */
  private history = new Map<string, Fix[]>();
  /** players whose phone reported the game tab is hidden (switched app / locked screen) */
  private background = new Set<string>();
  private lastCaptureTry = new Map<string, number>();
  private captureReplies = new Map<string, ServerMsg>();
  private pendingCatches = new Map<
    string,
    { seekerId: string; ws: WebSocket; tapAt: number; waitingFor: Set<string>; timer: ReturnType<typeof setTimeout> }
  >();
  private joinFailures = new Map<string, { count: number; since: number }>();
  private msgBudget = new Map<WebSocket, { tokens: number; at: number }>();
  private flagged = new Set<string>();

  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env);
    const sql = ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY, alias TEXT UNIQUE NOT NULL, role TEXT NOT NULL, status TEXT NOT NULL,
      joined_at INTEGER NOT NULL, captured_at INTEGER, captured_by TEXT, session_hash TEXT UNIQUE NOT NULL,
      captures INTEGER NOT NULL DEFAULT 0, last_capture_at INTEGER)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS captures (
      id TEXT PRIMARY KEY, seeker_id TEXT, hider_id TEXT NOT NULL, distance_m REAL NOT NULL,
      created_at INTEGER NOT NULL, status TEXT NOT NULL, request_id TEXT UNIQUE NOT NULL, manual INTEGER NOT NULL DEFAULT 0)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, actor_type TEXT NOT NULL, actor_id TEXT,
      type TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')`);
    const row = sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'room'").toArray()[0];
    if (row) this.meta = JSON.parse(row.v);
  }

  // ======================================================================
  // persistence helpers
  // ======================================================================

  private m(): Meta {
    if (!this.meta) throw new Error("room_not_initialised");
    return this.meta;
  }

  private save() {
    this.ctx.storage.sql.exec(
      "INSERT INTO meta (k, v) VALUES ('room', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
      JSON.stringify(this.meta),
    );
  }

  private event(actorType: "admin" | "player" | "system", actorId: string | null, type: string, detail = "") {
    this.ctx.storage.sql.exec(
      "INSERT INTO events (at, actor_type, actor_id, type, detail) VALUES (?, ?, ?, ?, ?)",
      Date.now(),
      actorType,
      actorId,
      type,
      detail,
    );
  }

  private players(): PlayerRow[] {
    return this.ctx.storage.sql.exec<PlayerRow>("SELECT * FROM players ORDER BY joined_at").toArray();
  }

  private player(id: string): PlayerRow | undefined {
    return this.ctx.storage.sql.exec<PlayerRow>("SELECT * FROM players WHERE id = ?", id).toArray()[0];
  }

  // ======================================================================
  // admin RPC
  // ======================================================================

  async init(roomId: string, publicToken: string, config: RoomConfig) {
    if (this.meta) throw new Error("already_initialised");
    const seekerCode = randomCode();
    const hiderCode = randomCode();
    this.meta = {
      roomId,
      publicToken,
      config,
      status: "REGISTRATION_OPEN", // joinable straight away; no registration step
      seekerCodeHash: await this.codeHash(roomId, "SEEKER", seekerCode),
      hiderCodeHash: await this.codeHash(roomId, "HIDER", hiderCode),
      countdownEndsAt: null,
      baselineMs: null,
      segmentStart: null,
      startedAt: null,
      endedAt: null,
      results: null,
    };
    this.save();
    this.event("admin", "admin", "ROOM_CREATED", config.name);
    return { seekerCode, hiderCode };
  }

  private codeHash(roomId: string, role: Role, code: string) {
    return sha256Hex(`${roomId}:${role}:${normaliseCode(code)}`);
  }

  summary() {
    const m = this.m();
    const c = this.counts();
    return {
      id: m.roomId,
      token: m.publicToken,
      name: m.config.name,
      venue: m.config.venue,
      status: m.status,
      scheduledAt: m.config.scheduledAt,
      seekers: c.seekersJoined,
      hiders: c.hidersJoined,
      seekerCapacity: m.config.seekerCapacity,
      hiderCapacity: m.config.hiderCapacity,
      hidersRemaining: c.hidersRemaining,
      outcome: m.results?.outcome ?? null,
    };
  }

  adminState(): ServerMsg {
    const m = this.m();
    const now = Date.now();
    const connected = this.connectedPlayerIds();
    const byId = new Map(this.players().map((p) => [p.id, p]));
    const players: AdminPlayer[] = [...byId.values()].map((p) => {
      const f = this.fixes.get(p.id);
      return {
        id: p.id,
        alias: p.alias,
        role: p.role,
        status: p.status,
        captures: p.captures,
        capturedBy: p.captured_by ? (byId.get(p.captured_by)?.alias ?? "Admin") : p.status === "CAPTURED" ? "Admin" : null,
        capturedAt: p.captured_at,
        joinedAt: p.joined_at,
        connected: connected.has(p.id),
        lastLocationAgeMs: f ? now - f.fixAt : null,
        accuracy: f ? Math.round(f.acc) : null,
        lastCaptureAt: p.last_capture_at,
        inBackground: this.background.has(p.id),
      };
    });
    const captures: AdminCapture[] = this.ctx.storage.sql
      .exec<CaptureRow>("SELECT * FROM captures ORDER BY created_at DESC LIMIT 200")
      .toArray()
      .map((c) => ({
        id: c.id,
        seekerAlias: c.seeker_id ? (byId.get(c.seeker_id)?.alias ?? "?") : "Admin",
        hiderAlias: byId.get(c.hider_id)?.alias ?? "?",
        hiderId: c.hider_id,
        distanceM: Math.round(c.distance_m * 10) / 10,
        at: c.created_at,
        status: c.status,
        manual: !!c.manual,
      }));
    const events: AdminEvent[] = this.ctx.storage.sql
      .exec<{ at: number; actor_type: string; actor_id: string | null; type: string; detail: string }>(
        "SELECT * FROM events ORDER BY id DESC LIMIT 100",
      )
      .toArray()
      .map((e) => ({
        at: e.at,
        type: e.type,
        actor: e.actor_type === "player" ? (byId.get(e.actor_id ?? "")?.alias ?? "player") : e.actor_type,
        detail: e.detail,
      }));
    return {
      type: "ADMIN_STATE",
      roomId: m.roomId,
      publicToken: m.publicToken,
      config: m.config,
      clock: this.clock(),
      counts: this.counts(),
      players,
      captures,
      events,
      results: m.results,
    };
  }

  updateConfig(patch: Partial<RoomConfig>): { ok: true } | { ok: false; error: string } {
    const m = this.m();
    const next: RoomConfig = { ...m.config, ...patch };
    const inGame = IN_GAME.includes(m.status) || m.status === "COMPLETED" || m.status === "ARCHIVED";
    if (inGame) {
      // Once a game is running, only cosmetic details may change.
      const allowed: (keyof RoomConfig)[] = ["name", "venue"];
      for (const k of Object.keys(patch) as (keyof RoomConfig)[]) {
        if (!allowed.includes(k) && patch[k] !== m.config[k]) return { ok: false, error: "rules_locked_during_game" };
      }
    }
    const err = validateConfig(next);
    if (err) return { ok: false, error: err };
    const c = this.counts();
    if (next.seekerCapacity < c.seekersJoined)
      return { ok: false, error: `capacity_below_joined: ${c.seekersJoined} ${ROLE_NAME.SEEKER.many} already joined. Remove players first.` };
    if (next.hiderCapacity < c.hidersJoined)
      return { ok: false, error: `capacity_below_joined: ${c.hidersJoined} ${ROLE_NAME.HIDER.many} already joined. Remove players first.` };
    m.config = next;
    this.save();
    this.event("admin", "admin", "ROOM_UPDATED", Object.keys(patch).join(", "));
    this.broadcastState();
    return { ok: true };
  }

  async regenerateCode(role: Role) {
    const m = this.m();
    const code = randomCode();
    const h = await this.codeHash(m.roomId, role, code);
    if (role === "SEEKER") m.seekerCodeHash = h;
    else m.hiderCodeHash = h;
    this.save();
    this.event("admin", "admin", "CODE_REGENERATED", role);
    return { code };
  }

  setToken(token: string) {
    this.m().publicToken = token;
    this.save();
    this.event("admin", "admin", "INVITE_REVOKED", "New QR links issued");
    this.pushAdmin();
  }

  adminAction(input: {
    action: string;
    playerId?: string;
    captureId?: string;
    seekerId?: string;
    reason?: string;
  }): { ok: true } | { ok: false; error: string } {
    const m = this.m();
    const now = Date.now();
    const reason = (input.reason ?? "").slice(0, 200);
    const fail = (error: string) => ({ ok: false as const, error });

    switch (input.action) {
      case "open_registration":
        if (!["SCHEDULED", "WAITING"].includes(m.status)) return fail("bad_state");
        m.status = "REGISTRATION_OPEN";
        break;
      case "close_registration":
        if (m.status !== "REGISTRATION_OPEN") return fail("bad_state");
        m.status = "WAITING";
        break;
      case "start": {
        if (!["REGISTRATION_OPEN", "WAITING", "SCHEDULED"].includes(m.status)) return fail("bad_state");
        const c = this.counts();
        if (c.seekersJoined < 1 || c.hidersRemaining < 1) return fail("need_at_least_one_seeker_and_hider");
        m.baselineMs = m.config.durationSeconds * 1000;
        if (m.config.countdownSeconds > 0) {
          m.status = "COUNTDOWN";
          m.countdownEndsAt = now + m.config.countdownSeconds * 1000;
          this.ctx.storage.setAlarm(m.countdownEndsAt);
        } else {
          this.goLive(now);
        }
        break;
      }
      case "pause":
        if (m.status !== "LIVE") return fail("bad_state");
        m.baselineMs = this.remainingMs(now);
        m.segmentStart = null;
        m.status = "PAUSED";
        this.ctx.storage.deleteAlarm();
        break;
      case "resume":
        if (m.status !== "PAUSED") return fail("bad_state");
        m.status = "LIVE";
        m.segmentStart = now;
        this.scheduleTick(now);
        break;
      case "end":
        if (!IN_GAME.includes(m.status)) return fail("bad_state");
        this.save();
        this.event("admin", "admin", "GAME_ENDED", reason || "Ended by admin");
        this.endGame("ENDED_BY_ADMIN");
        return { ok: true };
      case "archive":
        if (IN_GAME.includes(m.status)) return fail("end_the_game_first");
        m.status = "ARCHIVED";
        break;
      case "remove_player": {
        const p = input.playerId ? this.player(input.playerId) : undefined;
        if (!p || p.status === "REMOVED") return fail("no_such_player");
        this.ctx.storage.sql.exec("UPDATE players SET status = 'REMOVED' WHERE id = ?", p.id);
        this.fixes.delete(p.id);
        this.history.delete(p.id);
        for (const ws of this.socketsFor(p.id)) {
          this.send(ws, { type: "KICKED", reason: "The organiser removed you from this game." });
          ws.close(4001, "removed");
        }
        this.event("admin", "admin", "PLAYER_REMOVED", `${p.alias}${reason ? ` · ${reason}` : ""}`);
        this.save();
        this.afterRosterChange();
        return { ok: true };
      }
      case "mark_captured": {
        if (!["LIVE", "PAUSED"].includes(m.status)) return fail("bad_state");
        const h = input.playerId ? this.player(input.playerId) : undefined;
        if (!h || h.role !== "HIDER" || h.status !== "ACTIVE") return fail("not_an_active_hider");
        const seeker = input.seekerId ? this.player(input.seekerId) : undefined;
        if (input.seekerId && (!seeker || seeker.role !== "SEEKER")) return fail("bad_seeker");
        this.recordCapture(seeker ?? null, h, 0, `admin-${crypto.randomUUID()}`, true);
        this.event("admin", "admin", "MANUAL_CAPTURE", `${h.alias}${seeker ? ` → ${seeker.alias}` : ""}${reason ? ` · ${reason}` : ""}`);
        this.checkAllCaptured();
        return { ok: true };
      }
      case "reverse_capture": {
        if (!["LIVE", "PAUSED"].includes(m.status)) return fail("only_while_game_running");
        const c = this.ctx.storage.sql
          .exec<CaptureRow>("SELECT * FROM captures WHERE id = ?", input.captureId ?? "")
          .toArray()[0];
        if (!c || c.status !== "SUCCESS") return fail("no_such_capture");
        this.ctx.storage.sql.exec("UPDATE captures SET status = 'REVERSED' WHERE id = ?", c.id);
        this.ctx.storage.sql.exec(
          "UPDATE players SET status = 'ACTIVE', captured_at = NULL, captured_by = NULL WHERE id = ? AND status = 'CAPTURED'",
          c.hider_id,
        );
        if (c.seeker_id) {
          const last = this.ctx.storage.sql
            .exec<{ t: number | null }>(
              "SELECT MAX(created_at) AS t FROM captures WHERE seeker_id = ? AND status = 'SUCCESS'",
              c.seeker_id,
            )
            .toArray()[0];
          this.ctx.storage.sql.exec(
            "UPDATE players SET captures = MAX(0, captures - 1), last_capture_at = ? WHERE id = ?",
            last?.t ?? null,
            c.seeker_id,
          );
        }
        const h = this.player(c.hider_id);
        this.event("admin", "admin", "CAPTURE_REVERSED", `${h?.alias ?? "?"}${reason ? ` · ${reason}` : ""}`);
        this.broadcastState();
        return { ok: true };
      }
      default:
        return fail("unknown_action");
    }
    this.save();
    this.event("admin", "admin", input.action.toUpperCase(), reason);
    this.broadcastState();
    return { ok: true };
  }

  // ======================================================================
  // player join
  // ======================================================================

  joinInfo() {
    const m = this.m();
    const c = this.counts();
    return {
      name: m.config.name,
      venue: m.config.venue,
      scheduledAt: m.config.scheduledAt,
      status: m.status,
      registrationOpen: this.registrationOpen(),
      seekersJoined: c.seekersJoined,
      hidersJoined: c.hidersJoined,
      seekerCapacity: m.config.seekerCapacity,
      hiderCapacity: m.config.hiderCapacity,
    };
  }

  /** Players can join any time before the organiser starts the game. No dates, no registration window. */
  private registrationOpen(): boolean {
    return ["SCHEDULED", "REGISTRATION_OPEN", "WAITING"].includes(this.m().status);
  }

  async join(
    role: Role,
    code: string,
    ip: string,
  ): Promise<
    | { ok: true; session: string; playerId: string; alias: string; role: Role }
    | { ok: false; error: string; message: string }
  > {
    const m = this.m();
    const now = Date.now();
    const f = this.joinFailures.get(ip);
    if (f && now - f.since < 10 * 60_000 && f.count >= 12)
      return { ok: false, error: "rate_limited", message: "Too many wrong codes. Wait a few minutes and try again." };
    if (m.status === "ARCHIVED") return { ok: false, error: "expired", message: "This game has been closed." };
    if (!this.registrationOpen())
      return {
        ok: false,
        error: "registration_closed",
        message: m.status === "COMPLETED" ? "This game is over." : "This game has already started.",
      };
    if (role !== "SEEKER" && role !== "HIDER") return { ok: false, error: "bad_role", message: "Pick a side first." };

    const expected = role === "SEEKER" ? m.seekerCodeHash : m.hiderCodeHash;
    const got = await this.codeHash(m.roomId, role, code);
    if (!safeEqual(got, expected)) {
      if (!f || now - f.since >= 10 * 60_000) this.joinFailures.set(ip, { count: 1, since: now });
      else f.count++;
      return { ok: false, error: "wrong_code", message: "That code doesn't match this role. Check it or switch sides." };
    }
    // Re-check after the await: the DO may have processed other joins meanwhile.
    if (!this.registrationOpen())
      return { ok: false, error: "registration_closed", message: "The game just started." };
    const c = this.counts();
    const full = role === "SEEKER" ? c.seekersJoined >= m.config.seekerCapacity : c.hidersJoined >= m.config.hiderCapacity;
    if (full)
      return {
        ok: false,
        error: "full",
        message: `All ${ROLE_NAME[role].one} spots are taken. Ask the organiser.`,
      };

    const session = randomToken(32);
    const sessionHash = await sha256Hex(session);
    // Pick the alias after the last await so two joins can't race onto the same name.
    const taken = new Set(this.players().map((p) => p.alias));
    const alias = pickAlias(taken);
    const id = crypto.randomUUID();
    this.ctx.storage.sql.exec(
      "INSERT INTO players (id, alias, role, status, joined_at, session_hash) VALUES (?, ?, ?, 'ACTIVE', ?, ?)",
      id,
      alias,
      role,
      Date.now(),
      sessionHash,
    );
    this.event("player", id, "PLAYER_JOINED", role);
    this.broadcastState();
    return { ok: true, session, playerId: id, alias, role };
  }

  // ======================================================================
  // game clock
  // ======================================================================

  private remainingMs(now: number): number | null {
    const m = this.m();
    if (m.baselineMs == null) return null;
    if (m.status === "LIVE" && m.segmentStart != null) return Math.max(0, m.baselineMs - (now - m.segmentStart));
    return m.baselineMs;
  }

  private clock(): Clock {
    const m = this.m();
    const now = Date.now();
    return {
      status: m.status,
      serverNow: now,
      countdownEndsAt: m.status === "COUNTDOWN" ? m.countdownEndsAt : null,
      remainingMs: this.remainingMs(now),
      durationMs: m.config.durationSeconds * 1000,
    };
  }

  private goLive(now: number) {
    const m = this.m();
    m.status = "LIVE";
    m.countdownEndsAt = null;
    m.segmentStart = now;
    m.startedAt = m.startedAt ?? now;
    this.scheduleTick(now);
  }

  private scheduleTick(now: number) {
    const m = this.m();
    const endAt = now + (this.remainingMs(now) ?? 0);
    this.ctx.storage.setAlarm(Math.min(now + LIMITS.snapshotMs, endAt));
  }

  async alarm() {
    if (!this.meta) return;
    const m = this.meta;
    const now = Date.now();
    if (m.status === "COUNTDOWN") {
      if (m.countdownEndsAt && now + 50 >= m.countdownEndsAt) {
        this.goLive(now);
        this.save();
        this.event("system", null, "GAME_STARTED");
        this.broadcastState();
        this.broadcastSnapshot();
      } else if (m.countdownEndsAt) this.ctx.storage.setAlarm(m.countdownEndsAt);
      return;
    }
    if (m.status !== "LIVE") return;
    const left = this.remainingMs(now) ?? 0;
    if (left <= 50) {
      this.event("system", null, "TIME_UP");
      this.endGame(this.counts().hidersRemaining > 0 ? "HIDERS_WIN" : "SEEKERS_WIN");
      return;
    }
    this.broadcastSnapshot();
    this.pushAdmin();
    this.scheduleTick(now);
  }

  private endGame(outcome: Outcome) {
    const m = this.m();
    const now = Date.now();
    const played = m.startedAt ? (m.config.durationSeconds * 1000 - (this.remainingMs(now) ?? 0)) : 0;
    m.baselineMs = this.remainingMs(now);
    m.segmentStart = null;
    m.status = "COMPLETED";
    m.countdownEndsAt = null;
    m.endedAt = now;
    m.results = this.computeResults(outcome, played);
    this.ctx.storage.deleteAlarm();
    this.fixes.clear(); // stop holding any location data once the game is over
    this.history.clear();
    this.save();
    this.event("system", null, "GAME_COMPLETED", outcome);
    this.broadcastState();
  }

  private computeResults(outcome: Outcome, durationMs: number): Results {
    const players = this.players();
    const byId = new Map(players.map((p) => [p.id, p]));
    const caps = this.ctx.storage.sql
      .exec<CaptureRow>("SELECT * FROM captures WHERE status = 'SUCCESS' ORDER BY created_at")
      .toArray();
    const hiders = players.filter((p) => p.role === "HIDER" && p.status !== "REMOVED");
    return {
      outcome,
      durationMs: Math.max(0, durationMs),
      hidersCaptured: hiders.filter((h) => h.status === "CAPTURED").length,
      hidersSurvived: hiders.filter((h) => h.status === "ACTIVE").length,
      leaderboard: this.leaderboard(players),
      captures: caps.map((c) => ({
        seeker: c.seeker_id ? (byId.get(c.seeker_id)?.alias ?? "?") : "Admin",
        hider: byId.get(c.hider_id)?.alias ?? "?",
        at: c.created_at,
        distanceM: Math.round(c.distance_m * 10) / 10,
      })),
      survivors: hiders.filter((h) => h.status === "ACTIVE").map((h) => h.alias),
      hiders: hiders
        .map((h) => ({
          alias: h.alias,
          caught: h.status === "CAPTURED",
          caughtBy: h.status === "CAPTURED" ? (h.captured_by ? (byId.get(h.captured_by)?.alias ?? "?") : "Admin") : null,
          at: h.captured_at,
        }))
        .sort((a, b) => Number(a.caught) - Number(b.caught) || (a.at ?? 0) - (b.at ?? 0)),
    };
  }

  /** Captures desc; ties broken by who reached that count first, then alias. */
  private leaderboard(players: PlayerRow[]): LeaderRow[] {
    return players
      .filter((p) => p.role === "SEEKER" && p.status !== "REMOVED")
      .sort(
        (a, b) =>
          b.captures - a.captures ||
          (a.last_capture_at ?? Infinity) - (b.last_capture_at ?? Infinity) ||
          a.alias.localeCompare(b.alias),
      )
      .map((p) => ({ id: p.id, alias: p.alias, captures: p.captures, lastCaptureAt: p.last_capture_at }));
  }

  private counts(): Counts {
    const m = this.m();
    const rows = this.ctx.storage.sql
      .exec<{ role: Role; status: PlayerStatus; n: number }>(
        "SELECT role, status, COUNT(*) AS n FROM players GROUP BY role, status",
      )
      .toArray();
    const n = (role: Role, status?: PlayerStatus) =>
      rows.filter((r) => r.role === role && (status ? r.status === status : r.status !== "REMOVED")).reduce((s, r) => s + r.n, 0);
    return {
      seekersJoined: n("SEEKER"),
      hidersJoined: n("HIDER"),
      seekerCapacity: m.config.seekerCapacity,
      hiderCapacity: m.config.hiderCapacity,
      hidersRemaining: n("HIDER", "ACTIVE"),
      hidersCaptured: n("HIDER", "CAPTURED"),
      hidersTotal: n("HIDER"),
    };
  }

  // ======================================================================
  // capture
  // ======================================================================

  /**
   * Catch rules (v2, from the field test log):
   * - Phones report ~1/s during LIVE, so the server almost always has readings < 1.5 s old: the answer is
   *   given instantly. Only a phone whose latest reading is older is asked for a fresh one (LOCATE_NOW),
   *   and that wait is capped at LIMITS.catchWaitMs.
   * - Readings older than FRESH_MS before the tap are never used, so a Chor who already left can't be caught.
   * - Each phone's position is the accuracy-weighted average of its readings in that short window,
   *   which cancels a lot of GPS jitter between two phones standing still next to each other.
   * - Distance must be <= the catch radius (hard max 5 m). The reported accuracy is only used to throw out
   *   clearly broken readings (worse than the game's limit), not to block normal ±10–20 m phone GPS.
   */
  private static readonly FRESH_MS = 1500;

  private startCapture(seeker: PlayerRow, ws: WebSocket, requestId: string) {
    const m = this.m();
    const now = Date.now();
    const failed = (reason: CaptureFailReason) => this.failMsg(requestId, reason);

    const prior = this.captureReplies.get(requestId);
    if (prior) return this.send(ws, prior);
    if (this.pendingCatches.has(requestId)) return;
    const done = this.ctx.storage.sql.exec<CaptureRow>("SELECT * FROM captures WHERE request_id = ?", requestId).toArray()[0];
    if (done) {
      const h = this.player(done.hider_id);
      return this.send(ws, { type: "CAPTURE_SUCCESS", requestId, hiderAlias: h?.alias ?? "?", distanceM: done.distance_m, captures: seeker.captures });
    }
    if (m.status !== "LIVE") return this.send(ws, failed("not_live"));
    if (seeker.role !== "SEEKER") return this.send(ws, failed("not_seeker"));
    if (seeker.status !== "ACTIVE") return this.send(ws, failed("not_active"));
    for (const pc of this.pendingCatches.values()) if (pc.seekerId === seeker.id) return this.send(ws, failed("busy"));
    const last = this.lastCaptureTry.get(seeker.id) ?? 0;
    if (now - last < 800) return this.send(ws, failed("rate_limited"));
    this.lastCaptureTry.set(seeker.id, now);

    const tapAt = now;
    const freshAfter = tapAt - RoomDO.FRESH_MS;
    const waitingFor = new Set<string>();
    const sf = this.fixes.get(seeker.id);
    if (!sf || sf.fixAt < freshAfter) waitingFor.add(seeker.id);
    const hiders = this.ctx.storage.sql.exec<PlayerRow>("SELECT * FROM players WHERE role = 'HIDER' AND status = 'ACTIVE'").toArray();
    for (const h of hiders) {
      const hf = this.fixes.get(h.id);
      if (hf && hf.fixAt >= freshAfter) continue; // already fresh: no need to wait for this one
      const near = !sf || !hf || haversineM(sf.lat, sf.lng, hf.lat, hf.lng) <= 80 || now - hf.fixAt > 30_000;
      if (near) waitingFor.add(h.id);
    }
    if (waitingFor.size === 0) {
      this.pendingCatches.set(requestId, { seekerId: seeker.id, ws, tapAt, waitingFor, timer: setTimeout(() => {}, 0) });
      return this.finishCapture(requestId);
    }
    const timer = setTimeout(() => this.finishCapture(requestId), LIMITS.catchWaitMs);
    this.pendingCatches.set(requestId, { seekerId: seeker.id, ws, tapAt, waitingFor, timer });
    for (const id of waitingFor) for (const sock of this.socketsFor(id)) this.send(sock, { type: "LOCATE_NOW" });
  }

  /** Called when a fresh fix arrives: finish any catch that was only waiting on this player. */
  private onFreshFix(playerId: string, fixAt: number) {
    for (const [rid, pc] of this.pendingCatches) {
      if (fixAt < pc.tapAt - RoomDO.FRESH_MS) continue;
      if (pc.waitingFor.delete(playerId) && pc.waitingFor.size === 0) this.finishCapture(rid);
    }
  }

  /** Accuracy-weighted average of a player's readings taken at or after `since`. */
  private smoothed(playerId: string, since: number): { lat: number; lng: number; acc: number; n: number } | null {
    const recent = (this.history.get(playerId) ?? []).filter((f) => f.fixAt >= since);
    if (recent.length === 0) return null;
    // Average only readings that agree with the latest one (standing-still jitter). Anything further away
    // means the player moved, and the latest reading wins on its own, so a walking player never lags behind.
    const latest = recent.reduce((a, b) => (b.fixAt >= a.fixAt ? b : a));
    const near = Math.max(3, Math.min(latest.acc, 8));
    const hist = recent.filter((f) => haversineM(f.lat, f.lng, latest.lat, latest.lng) <= near);
    let w = 0, lat = 0, lng = 0;
    for (const f of hist) {
      const wi = 1 / Math.max(1, f.acc) ** 2;
      w += wi;
      lat += f.lat * wi;
      lng += f.lng * wi;
    }
    // Report the latest reading's accuracy: it's the phone's current confidence.
    return { lat: lat / w, lng: lng / w, acc: latest.acc, n: hist.length };
  }

  private failMsg(requestId: string, reason: CaptureFailReason): ServerMsg {
    return {
      type: "CAPTURE_FAILED",
      requestId,
      reason,
      message:
        reason === "no_hider_nearby"
          ? `No ${ROLE_NAME.HIDER.one} within ${this.catchRadius()} m. Get closer.`
          : CAPTURE_MESSAGES[reason],
    };
  }

  private catchRadius() {
    return Math.min(this.m().config.captureRadiusM, LIMITS.maxCaptureRadius);
  }

  private finishCapture(requestId: string) {
    const pc = this.pendingCatches.get(requestId);
    if (!pc) return;
    this.pendingCatches.delete(requestId);
    clearTimeout(pc.timer);
    const m = this.m();
    const radius = this.catchRadius();
    const maxAcc = m.config.maxAccuracyM;
    const seeker = this.player(pc.seekerId);
    const since = pc.tapAt - RoomDO.FRESH_MS;
    const sf = this.smoothed(pc.seekerId, since);
    const waitedMs = Date.now() - pc.tapAt;
    const log = (detail: string) => this.event("player", pc.seekerId, "CATCH_MISSED", `${detail} · judged in ${waitedMs} ms`);
    let reply: ServerMsg;

    if (!seeker || seeker.status !== "ACTIVE") reply = this.failMsg(requestId, "not_active");
    else if (m.status !== "LIVE") reply = this.failMsg(requestId, "not_live");
    else if (!sf) {
      reply = this.failMsg(requestId, this.fixes.has(pc.seekerId) ? "stale_fix" : "no_fix");
      log("no fresh GPS reading from the Police phone");
    } else if (sf.acc > maxAcc) {
      reply = this.failMsg(requestId, "poor_accuracy");
      log(`Police GPS ±${Math.round(sf.acc)} m (limit ±${maxAcc} m)`);
    } else {
      type Cand = { hider: PlayerRow; d: number; acc: number; n: number };
      let best: Cand | null = null;
      let weak: Cand | null = null;
      let unheard: { alias: string; d: number } | null = null;
      const hiders = this.ctx.storage.sql.exec<PlayerRow>("SELECT * FROM players WHERE role = 'HIDER' AND status = 'ACTIVE'").toArray();
      for (const h of hiders) {
        const hf = this.smoothed(h.id, since);
        if (!hf) {
          const lastFix = this.fixes.get(h.id);
          if (lastFix) {
            const d = haversineM(sf.lat, sf.lng, lastFix.lat, lastFix.lng);
            if (d <= 30 && (!unheard || d < unheard.d)) unheard = { alias: h.alias, d };
          }
          continue;
        }
        const c: Cand = { hider: h, d: haversineM(sf.lat, sf.lng, hf.lat, hf.lng), acc: hf.acc, n: hf.n };
        if (hf.acc > maxAcc) {
          if (!weak || c.d < weak.d) weak = c;
          continue;
        }
        if (!best || c.d < best.d) best = c;
      }
      if (best && best.d <= radius) {
        // Synchronous from here: single-threaded DO, so exactly one catch can win a Chor.
        this.recordCapture(seeker, best.hider, best.d, requestId, false, `±${Math.round(sf.acc)} m / ±${Math.round(best.acc)} m · ${waitedMs} ms`);
        reply = { type: "CAPTURE_SUCCESS", requestId, hiderAlias: best.hider.alias, distanceM: Math.round(best.d * 10) / 10, captures: seeker.captures + 1 };
      } else if (weak && weak.d <= radius + weak.acc && (!best || weak.d < best.d)) {
        reply = this.failMsg(requestId, "target_poor_accuracy");
        log(`${weak.hider.alias} ${weak.d.toFixed(1)} m, their GPS ±${Math.round(weak.acc)} m (limit ±${maxAcc} m)`);
      } else {
        reply = this.failMsg(requestId, "no_hider_nearby");
        log(
          best
            ? `nearest ${best.hider.alias} ${best.d.toFixed(1)} m (limit ${radius} m) · GPS ±${Math.round(sf.acc)} m / ±${Math.round(best.acc)} m`
            : unheard
              ? `${unheard.alias} (last seen ${unheard.d.toFixed(1)} m) sent no fresh reading`
              : `no ${ROLE_NAME.HIDER.one} nearby`,
        );
      }
    }
    this.captureReplies.set(requestId, reply);
    if (this.captureReplies.size > 2000) this.captureReplies.delete(this.captureReplies.keys().next().value!);
    this.send(pc.ws, reply);
    if (reply.type === "CAPTURE_SUCCESS") this.checkAllCaptured();
    else this.pushAdmin();
  }

  private recordCapture(seeker: PlayerRow | null, hider: PlayerRow, distance: number, requestId: string, manual: boolean, gps = "") {
    const now = Date.now();
    const sql = this.ctx.storage.sql;
    const changed = sql
      .exec(
        "UPDATE players SET status = 'CAPTURED', captured_at = ?, captured_by = ? WHERE id = ? AND status = 'ACTIVE'",
        now,
        seeker?.id ?? null,
        hider.id,
      ).rowsWritten;
    if (!changed) return;
    sql.exec(
      "INSERT INTO captures (id, seeker_id, hider_id, distance_m, created_at, status, request_id, manual) VALUES (?, ?, ?, ?, ?, 'SUCCESS', ?, ?)",
      crypto.randomUUID(),
      seeker?.id ?? null,
      hider.id,
      distance,
      now,
      requestId,
      manual ? 1 : 0,
    );
    if (seeker) sql.exec("UPDATE players SET captures = captures + 1, last_capture_at = ? WHERE id = ?", now, seeker.id);
    if (!manual) this.event("player", seeker?.id ?? null, "CAPTURE", `${hider.alias} at ${distance.toFixed(1)} m${gps ? ` · GPS ${gps}` : ""}`);
    this.fixes.delete(hider.id);
    this.history.delete(hider.id);
    for (const ws of this.socketsFor(hider.id))
      this.send(ws, { type: "PLAYER_CAPTURED", by: seeker?.alias ?? "the organiser", at: now });
    this.broadcastState();
  }

  private checkAllCaptured() {
    const m = this.m();
    if ((m.status === "LIVE" || m.status === "PAUSED") && this.counts().hidersRemaining === 0) {
      this.event("system", null, "ALL_HIDERS_CAPTURED");
      this.endGame("SEEKERS_WIN");
    }
  }

  private afterRosterChange() {
    const m = this.m();
    if (IN_GAME.includes(m.status) && m.status !== "COUNTDOWN") this.checkAllCaptured();
    if (this.meta?.status !== "COMPLETED") this.broadcastState();
  }

  // ======================================================================
  // WebSockets (hibernation API)
  // ======================================================================

  async fetch(request: Request): Promise<Response> {
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426 });
    if (!this.meta) return new Response("No such room", { status: 404 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    const isAdmin = request.headers.get("X-HS-Admin") === "1";
    this.ctx.acceptWebSocket(server, [isAdmin ? "admin" : "pending"]);
    server.serializeAttachment(isAdmin ? ({ kind: "admin" } satisfies Attachment) : ({ kind: "pending" } satisfies Attachment));
    if (isAdmin) this.send(server, this.adminState());
    return new Response(null, { status: 101, webSocket: client });
  }

  private att(ws: WebSocket): Attachment {
    return (ws.deserializeAttachment() as Attachment) ?? { kind: "pending" };
  }

  private send(ws: WebSocket, msg: ServerMsg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      /* socket already gone */
    }
  }

  private socketsFor(playerId: string): WebSocket[] {
    return this.ctx.getWebSockets().filter((ws) => {
      const a = this.att(ws);
      return a.kind === "player" && a.playerId === playerId;
    });
  }

  private connectedPlayerIds(): Set<string> {
    const s = new Set<string>();
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (a.kind === "player") s.add(a.playerId);
    }
    return s;
  }

  private allowMessage(ws: WebSocket): boolean {
    // token bucket: 6 msgs/s sustained, burst 12
    const now = Date.now();
    const b = this.msgBudget.get(ws) ?? { tokens: 12, at: now };
    b.tokens = Math.min(12, b.tokens + ((now - b.at) / 1000) * 6);
    b.at = now;
    if (b.tokens < 1) {
      this.msgBudget.set(ws, b);
      return false;
    }
    b.tokens -= 1;
    this.msgBudget.set(ws, b);
    return true;
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer) {
    if (!this.meta) return;
    if (typeof raw !== "string" || raw.length > 2000) return;
    if (!this.allowMessage(ws)) return;
    let msg: ClientMsg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const a = this.att(ws);
    if (a.kind === "admin") return; // admin uses REST for actions; socket is receive-only

    if (a.kind === "pending") {
      if (msg.type !== "AUTH" || typeof msg.session !== "string") {
        this.send(ws, { type: "ERROR", code: "auth_required", message: "Authenticate first." });
        return;
      }
      const hash = await sha256Hex(msg.session);
      const p = this.ctx.storage.sql.exec<PlayerRow>("SELECT * FROM players WHERE session_hash = ?", hash).toArray()[0];
      if (!p || p.status === "REMOVED") {
        this.send(ws, { type: "ERROR", code: "bad_session", message: "This session is no longer valid." });
        ws.close(4003, "bad_session");
        return;
      }
      ws.serializeAttachment({ kind: "player", playerId: p.id } satisfies Attachment);
      this.background.delete(p.id); // a fresh connection means the tab is open again
      this.send(ws, this.playerState(p));
      if (p.role === "HIDER" && this.meta.status === "LIVE") this.send(ws, this.snapshot());
      this.pushAdmin();
      return;
    }

    const p = this.player(a.playerId);
    if (!p || p.status === "REMOVED") {
      ws.close(4001, "removed");
      return;
    }
    switch (msg.type) {
      case "LOCATION_UPDATE":
        this.acceptFix(p, msg);
        break;
      case "CAPTURE_ATTEMPT": {
        if (typeof msg.requestId !== "string" || msg.requestId.length > 64) return;
        if (typeof msg.lat === "number") this.acceptFix(p, { lat: msg.lat, lng: msg.lng!, acc: msg.acc!, ageMs: msg.ageMs ?? 0, seq: -1 });
        this.startCapture(p, ws, msg.requestId);
        break;
      }
      case "REQUEST_SYNC":
        this.send(ws, this.playerState(p));
        if (p.role === "HIDER" && this.meta.status === "LIVE") this.send(ws, this.snapshot());
        break;
      case "LEAVE":
        this.ctx.storage.sql.exec("UPDATE players SET status = 'REMOVED' WHERE id = ?", p.id);
        this.fixes.delete(p.id);
        this.history.delete(p.id);
        this.event("player", p.id, "PLAYER_LEFT");
        ws.close(1000, "left");
        this.afterRosterChange();
        break;
      case "VISIBILITY": {
        const was = this.background.has(p.id);
        if (msg.hidden) this.background.add(p.id);
        else this.background.delete(p.id);
        if (was !== !!msg.hidden) {
          if (msg.hidden && IN_GAME.includes(this.meta.status)) this.event("player", p.id, "APP_BACKGROUNDED", "Location may stop updating");
          this.pushAdmin();
        }
        break;
      }
      case "PLAYER_HEARTBEAT":
      default:
        break;
    }
  }

  private acceptFix(p: PlayerRow, msg: { lat: number; lng: number; acc: number; ageMs: number; seq: number }) {
    const m = this.m();
    if (!IN_GAME.includes(m.status) || p.status !== "ACTIVE") return;
    const { lat, lng, acc } = msg;
    if (![lat, lng, acc].every((v) => typeof v === "number" && Number.isFinite(v))) return;
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180 || acc <= 0 || acc > 5000) return;
    const ageMs = Math.min(Math.max(0, Number(msg.ageMs) || 0), 120_000);
    const now = Date.now();
    const fixAt = now - ageMs;
    const prev = this.fixes.get(p.id);
    if (prev) {
      if (msg.seq >= 0 && prev.seq >= 0 && msg.seq <= prev.seq) return; // out of order
      if (fixAt < prev.fixAt) return;
      // Implausible jump: faster than ~180 km/h beyond what the accuracy circles explain.
      const d = haversineM(prev.lat, prev.lng, lat, lng);
      const dt = Math.max(0.5, (fixAt - prev.fixAt) / 1000);
      if (d - acc - prev.acc > 50 * dt && d > 100) {
        if (!this.flagged.has(p.id)) {
          this.flagged.add(p.id);
          this.event("system", p.id, "SUSPICIOUS_JUMP", `${p.alias} moved ${Math.round(d)} m in ${dt.toFixed(1)} s`);
        }
        return;
      }
    }
    const fix = { lat, lng, acc, fixAt, seq: msg.seq >= 0 ? msg.seq : (prev?.seq ?? 0) };
    this.fixes.set(p.id, fix);
    const hist = (this.history.get(p.id) ?? []).filter((f) => now - f.fixAt < 6000);
    hist.push(fix);
    this.history.set(p.id, hist);
    if (this.pendingCatches.size) this.onFreshFix(p.id, fixAt);
  }

  async webSocketClose(ws: WebSocket) {
    const a = this.att(ws);
    this.msgBudget.delete(ws);
    if (this.meta) this.pushAdmin();
  }

  async webSocketError(ws: WebSocket) {
    await this.webSocketClose(ws);
  }

  // ======================================================================
  // outbound state
  // ======================================================================

  private roomPublic(): RoomPublic {
    const c = this.m().config;
    return {
      name: c.name,
      venue: c.venue,
      scheduledAt: c.scheduledAt,
      centerLat: c.centerLat,
      centerLng: c.centerLng,
      boundaryRadiusM: c.boundaryRadiusM,
      captureRadiusM: c.captureRadiusM,
      maxAccuracyM: c.maxAccuracyM,
    };
  }

  private me(p: PlayerRow): MeInfo {
    const by = p.captured_by ? this.player(p.captured_by)?.alias ?? null : p.status === "CAPTURED" ? "the organiser" : null;
    return { id: p.id, alias: p.alias, role: p.role, status: p.status, captures: p.captures, capturedBy: by, capturedAt: p.captured_at };
  }

  private playerState(p: PlayerRow): ServerMsg {
    const m = this.m();
    return { type: "ROOM_STATE", room: this.roomPublic(), clock: this.clock(), counts: this.counts(), me: this.me(p), results: m.results };
  }

  /** Seeker positions only. Hider coordinates never leave this object. */
  private snapshot(): ServerMsg {
    const now = Date.now();
    const seekers: SeekerBlip[] = [];
    const rows = this.ctx.storage.sql
      .exec<PlayerRow>("SELECT * FROM players WHERE role = 'SEEKER' AND status = 'ACTIVE'")
      .toArray();
    for (const s of rows) {
      const f = this.fixes.get(s.id);
      if (!f || now - f.fixAt > 5 * 60_000) continue;
      seekers.push({
        id: s.id,
        alias: s.alias,
        lat: Math.round(f.lat * 1e6) / 1e6,
        lng: Math.round(f.lng * 1e6) / 1e6,
        acc: Math.round(f.acc),
        ageMs: now - f.fixAt,
      });
    }
    return { type: "LOCATION_SNAPSHOT", serverNow: now, seekers };
  }

  private livePlayerSockets(): { ws: WebSocket; playerId: string }[] {
    const out: { ws: WebSocket; playerId: string }[] = [];
    for (const ws of this.ctx.getWebSockets()) {
      const a = this.att(ws);
      if (a.kind === "player") out.push({ ws, playerId: a.playerId });
    }
    return out;
  }

  private broadcastSnapshot() {
    const snap = JSON.stringify(this.snapshot());
    const hiders = new Set(
      this.ctx.storage.sql
        .exec<{ id: string }>("SELECT id FROM players WHERE role = 'HIDER' AND status = 'ACTIVE'")
        .toArray()
        .map((r) => r.id),
    );
    for (const { ws, playerId } of this.livePlayerSockets()) {
      if (!hiders.has(playerId)) continue;
      try {
        ws.send(snap);
      } catch {
        /* ignore */
      }
    }
  }

  private broadcastState() {
    if (!this.meta) return;
    const byId = new Map(this.players().map((p) => [p.id, p]));
    const room = this.roomPublic();
    const clock = this.clock();
    const counts = this.counts();
    for (const { ws, playerId } of this.livePlayerSockets()) {
      const p = byId.get(playerId);
      if (!p) continue;
      this.send(ws, { type: "ROOM_STATE", room, clock, counts, me: this.me(p), results: this.meta.results });
    }
    this.pushAdmin();
  }

  private pushAdmin() {
    const admins = this.ctx.getWebSockets("admin");
    if (admins.length === 0) return;
    const msg = JSON.stringify(this.adminState());
    for (const ws of admins) {
      try {
        ws.send(msg);
      } catch {
        /* ignore */
      }
    }
  }
}

export function validateConfig(c: RoomConfig): string | null {
  if (!c.name || c.name.trim().length < 2 || c.name.length > 60) return "Game name must be 2–60 characters.";
  if (c.venue.length > 120) return "Venue is too long.";
  const int = (v: number) => Number.isInteger(v);
  if (!int(c.seekerCapacity) || c.seekerCapacity < 1 || c.seekerCapacity > LIMITS.maxPerRole) return `${ROLE_NAME.SEEKER.one} capacity must be 1–${LIMITS.maxPerRole}.`;
  if (!int(c.hiderCapacity) || c.hiderCapacity < 1 || c.hiderCapacity > LIMITS.maxPerRole) return `${ROLE_NAME.HIDER.one} capacity must be 1–${LIMITS.maxPerRole}.`;
  if (!(Math.abs(c.centerLat) <= 90 && Math.abs(c.centerLng) <= 180)) return "Set a valid play-zone centre.";
  if (!(c.boundaryRadiusM >= LIMITS.minBoundary && c.boundaryRadiusM <= LIMITS.maxBoundary)) return "Play zone radius must be 100 m – 5 km.";
  if (!(c.captureRadiusM >= LIMITS.minCaptureRadius && c.captureRadiusM <= LIMITS.maxCaptureRadius)) return `Catch distance must be ${LIMITS.minCaptureRadius}–${LIMITS.maxCaptureRadius} m.`;
  if (!int(c.durationSeconds) || c.durationSeconds < 60 || c.durationSeconds > 6 * 3600) return "Duration must be 1 minute – 6 hours.";
  if (!int(c.countdownSeconds) || c.countdownSeconds < 0 || c.countdownSeconds > 60) return "Countdown must be 0–60 seconds.";
  if (!(c.freshnessSeconds >= 3 && c.freshnessSeconds <= 60)) return "Location freshness must be 3–60 seconds.";
  if (!(c.maxAccuracyM >= 5 && c.maxAccuracyM <= 200)) return "Accuracy threshold must be 5–200 m.";
  return null;
}

export function sanitiseConfig(input: Partial<RoomConfig>): Partial<RoomConfig> {
  const out: Partial<RoomConfig> = {};
  const keys = Object.keys(DEFAULT_CONFIG) as (keyof RoomConfig)[];
  for (const k of keys) {
    if (!(k in input)) continue;
    const v = input[k];
    const def = DEFAULT_CONFIG[k];
    if (typeof def === "number" && typeof v === "number" && Number.isFinite(v)) (out as Record<string, unknown>)[k] = v;
    else if (typeof def === "string" && typeof v === "string") (out as Record<string, unknown>)[k] = v.trim();
    else if (def === null && (v === null || typeof v === "string")) (out as Record<string, unknown>)[k] = v || null;
  }
  return out;
}
