import { DEFAULT_CONFIG, type Role, type RoomConfig } from "../shared/protocol";
import { pbkdf2Verify, randomToken, signValue, verifySigned } from "./crypto";
import { HqDO } from "./hq";
import { RoomDO, sanitiseConfig, validateConfig } from "./room";

export { HqDO, RoomDO };

interface Env {
  ROOM: DurableObjectNamespace<RoomDO>;
  HQ: DurableObjectNamespace<HqDO>;
  ASSETS: Fetcher;
  ADMIN_PASSWORD_HASH?: string;
  SESSION_SECRET?: string;
}

const COOKIE = "hs_admin";
const SESSION_TTL_S = 12 * 3600;

const json = (data: unknown, status = 200, headers: HeadersInit = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers },
  });

const err = (status: number, error: string, message = error) => json({ error, message }, status);

const hq = (env: Env) => env.HQ.get(env.HQ.idFromName("hq"));
const room = (env: Env, id: string) => env.ROOM.get(env.ROOM.idFromName(id));
const ipOf = (req: Request) => req.headers.get("CF-Connecting-IP") ?? "local";

async function readJson<T>(req: Request): Promise<T | null> {
  try {
    const text = await req.text();
    if (text.length > 20_000) return null;
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

function cookieValue(req: Request, name: string): string | null {
  const raw = req.headers.get("Cookie") ?? "";
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

async function isAdmin(req: Request, env: Env): Promise<boolean> {
  if (!env.SESSION_SECRET) return false;
  const c = cookieValue(req, COOKIE);
  if (!c) return false;
  const v = await verifySigned(c, env.SESSION_SECRET);
  if (!v) return false;
  const [, exp] = v.split(":");
  return Number(exp) > Date.now() / 1000;
}

/** CSRF: state-changing admin calls must come from our own origin. Cookie is also SameSite=Strict. */
function sameOrigin(req: Request): boolean {
  const origin = req.headers.get("Origin");
  if (!origin) return req.headers.get("Sec-Fetch-Site") !== "cross-site";
  return origin === new URL(req.url).origin;
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;
    try {
      if (path.startsWith("/ws/")) return await handleWs(req, env, path);
      if (path.startsWith("/api/admin")) return await handleAdmin(req, env, path);
      if (path.startsWith("/api/")) return await handlePublic(req, env, path);
      return env.ASSETS.fetch(req);
    } catch (e) {
      console.error(e);
      return err(500, "server_error", "Something went wrong on our side.");
    }
  },
} satisfies ExportedHandler<Env>;

// ---------------------------------------------------------------------------

async function handlePublic(req: Request, env: Env, path: string): Promise<Response> {
  const m = path.match(/^\/api\/join\/([A-Za-z0-9_-]{8,64})$/);
  if (!m) return err(404, "not_found");
  const roomId = await hq(env).resolve(m[1]);
  if (!roomId) return err(404, "invalid_invite", "This invitation link isn't valid any more.");
  const stub = room(env, roomId);
  if (req.method === "GET") return json(await stub.joinInfo());
  if (req.method === "POST") {
    const body = await readJson<{ role: Role; code: string }>(req);
    if (!body || typeof body.code !== "string" || body.code.length > 20)
      return err(400, "bad_request", "Enter the code.");
    const r = await stub.join(body.role, body.code, ipOf(req));
    return r.ok ? json(r) : json(r, r.error === "rate_limited" ? 429 : 400);
  }
  return err(405, "method_not_allowed");
}

async function handleWs(req: Request, env: Env, path: string): Promise<Response> {
  if (req.headers.get("Upgrade") !== "websocket") return err(426, "upgrade_required");
  let m = path.match(/^\/ws\/play\/([A-Za-z0-9_-]{8,64})$/);
  if (m) {
    const roomId = await hq(env).resolve(m[1]);
    if (!roomId) return err(404, "invalid_invite");
    const headers = new Headers(req.headers);
    headers.delete("X-HS-Admin");
    return room(env, roomId).fetch(new Request(req.url, { headers }));
  }
  m = path.match(/^\/ws\/admin\/([0-9a-f-]{36})$/);
  if (m) {
    if (!(await isAdmin(req, env))) return err(401, "unauthorised");
    if (!sameOrigin(req)) return err(403, "bad_origin");
    const headers = new Headers(req.headers);
    headers.set("X-HS-Admin", "1");
    return room(env, m[1]).fetch(new Request(req.url, { headers }));
  }
  return err(404, "not_found");
}

async function handleAdmin(req: Request, env: Env, path: string): Promise<Response> {
  const method = req.method;
  if (method !== "GET" && !sameOrigin(req)) return err(403, "bad_origin");

  if (path === "/api/admin/login" && method === "POST") {
    if (!env.ADMIN_PASSWORD_HASH || !env.SESSION_SECRET)
      return err(503, "not_configured", "Admin password isn't set up on the server yet.");
    const ip = ipOf(req);
    const h = hq(env);
    if (!(await h.loginAllowed(ip))) return err(429, "rate_limited", "Too many attempts. Try again in 15 minutes.");
    const body = await readJson<{ password: string }>(req);
    const ok = !!body && typeof body.password === "string" && (await pbkdf2Verify(body.password, env.ADMIN_PASSWORD_HASH));
    if (!ok) {
      await h.loginFailed(ip);
      return err(401, "bad_password", "That password isn't right.");
    }
    await h.loginSucceeded(ip);
    const exp = Math.floor(Date.now() / 1000) + SESSION_TTL_S;
    const value = await signValue(`admin:${exp}:${randomToken(8)}`, env.SESSION_SECRET);
    const secure = new URL(req.url).protocol === "https:" ? "; Secure" : "";
    return json({ ok: true }, 200, {
      "Set-Cookie": `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_TTL_S}${secure}`,
    });
  }
  if (path === "/api/admin/logout" && method === "POST") {
    return json({ ok: true }, 200, { "Set-Cookie": `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0` });
  }

  if (!(await isAdmin(req, env))) return err(401, "unauthorised", "Please sign in.");

  if (path === "/api/admin/me") return json({ ok: true });

  if (path === "/api/admin/rooms" && method === "GET") {
    const rows = await hq(env).list();
    const rooms = await Promise.all(rows.map((r) => room(env, r.id).summary().catch(() => null)));
    return json({ rooms: rooms.filter(Boolean) });
  }

  if (path === "/api/admin/rooms" && method === "POST") {
    const body = await readJson<Partial<RoomConfig>>(req);
    if (!body) return err(400, "bad_request");
    const config: RoomConfig = { ...DEFAULT_CONFIG, ...sanitiseConfig(body) };
    const problem = validateConfig(config);
    if (problem) return err(400, "invalid_config", problem);
    const id = crypto.randomUUID();
    const token = randomToken(12);
    const codes = await room(env, id).init(id, token, config);
    await hq(env).register(id, token, config.name);
    return json({ id, token, ...codes });
  }

  const m = path.match(/^\/api\/admin\/rooms\/([0-9a-f-]{36})(?:\/([a-z-]+))?$/);
  if (!m) return err(404, "not_found");
  const [, id, sub] = m;
  if (!(await hq(env).list()).some((r) => r.id === id)) return err(404, "no_such_room");
  const stub = room(env, id);

  if (!sub && method === "GET") return json(await stub.adminState());
  if (!sub && method === "PATCH") {
    const body = await readJson<Partial<RoomConfig>>(req);
    if (!body) return err(400, "bad_request");
    const r = await stub.updateConfig(sanitiseConfig(body));
    if (r.ok && typeof body.name === "string") await hq(env).rename(id, body.name.trim());
    return r.ok ? json(r) : err(400, "invalid_config", r.error);
  }
  if (sub === "codes" && method === "POST") {
    const body = await readJson<{ role: Role }>(req);
    if (!body || (body.role !== "SEEKER" && body.role !== "HIDER")) return err(400, "bad_role");
    return json(await stub.regenerateCode(body.role));
  }
  if (sub === "revoke-invite" && method === "POST") {
    const token = await hq(env).rotateToken(id);
    await stub.setToken(token);
    return json({ token });
  }
  if (sub === "action" && method === "POST") {
    const body = await readJson<{ action: string; playerId?: string; captureId?: string; seekerId?: string; reason?: string }>(req);
    if (!body || typeof body.action !== "string") return err(400, "bad_request");
    const r = await stub.adminAction(body);
    return r.ok ? json(r) : err(400, r.error, r.error);
  }
  return err(404, "not_found");
}
