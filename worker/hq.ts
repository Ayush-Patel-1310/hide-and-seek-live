import { DurableObject } from "cloudflare:workers";
import { randomToken } from "./crypto";

export type RoomIndexRow = {
  id: string;
  token: string;
  name: string;
  created_at: number;
}

/**
 * Singleton registry: which rooms exist, which invitation token maps to which room,
 * and admin login throttling. Kept tiny on purpose; per-room data lives in RoomDO.
 */
export class HqDO extends DurableObject<Record<string, unknown>> {
  private failures = new Map<string, { count: number; since: number }>();

  constructor(ctx: DurableObjectState, env: Record<string, unknown>) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS rooms (
      id TEXT PRIMARY KEY, token TEXT UNIQUE NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL)`);
  }

  register(id: string, token: string, name: string) {
    this.ctx.storage.sql.exec("INSERT INTO rooms (id, token, name, created_at) VALUES (?, ?, ?, ?)", id, token, name, Date.now());
  }

  rename(id: string, name: string) {
    this.ctx.storage.sql.exec("UPDATE rooms SET name = ? WHERE id = ?", name, id);
  }

  resolve(token: string): string | null {
    const row = this.ctx.storage.sql.exec<{ id: string }>("SELECT id FROM rooms WHERE token = ?", token).toArray()[0];
    return row?.id ?? null;
  }

  list(): RoomIndexRow[] {
    return this.ctx.storage.sql.exec<RoomIndexRow>("SELECT * FROM rooms ORDER BY created_at DESC").toArray();
  }

  rotateToken(id: string): string {
    const token = randomToken(12);
    this.ctx.storage.sql.exec("UPDATE rooms SET token = ? WHERE id = ?", token, id);
    return token;
  }

  // ---- admin login throttling: 8 failures per 15 minutes per IP ----
  loginAllowed(ip: string): boolean {
    const f = this.failures.get(ip);
    if (!f) return true;
    if (Date.now() - f.since > 15 * 60_000) {
      this.failures.delete(ip);
      return true;
    }
    return f.count < 8;
  }

  loginFailed(ip: string) {
    const f = this.failures.get(ip);
    if (!f || Date.now() - f.since > 15 * 60_000) this.failures.set(ip, { count: 1, since: Date.now() });
    else f.count++;
  }

  loginSucceeded(ip: string) {
    this.failures.delete(ip);
  }
}
