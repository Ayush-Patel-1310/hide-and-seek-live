import { useCallback, useState } from "react";
import type { AdminPlayer, Role, ServerMsg } from "../../../shared/protocol";
import { LIMITS, ROLE_NAME, fmtClock, remainingAt } from "../../../shared/protocol";

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
import { api, ApiError } from "../../lib/api";
import { useSocket } from "../../lib/socket";
import { navigate } from "../../App";
import { ConnPill, Sheet, Spinner, fmtAgo, fmtTime } from "../../components/ui";
import QrInvite from "../../components/QrInvite";
import ResultsView from "../ResultsView";
import { useNow } from "../Game";
import { STATUS_LABEL } from "./AdminApp";
import { Stepper, loadCodes, saveCodes } from "./CreateRoom";

type AdminState = Extract<ServerMsg, { type: "ADMIN_STATE" }>;
type Tab = "seekers" | "hiders" | "log" | "setup";

export default function RoomLive({ id }: { id: string }) {
  const [st, setSt] = useState<AdminState | null>(null);
  const [offset, setOffset] = useState(0);
  const [tab, setTab] = useState<Tab>("seekers");
  const [sel, setSel] = useState<AdminPlayer | null>(null);
  const [msg, setMsg] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [codes, setCodes] = useState(() => loadCodes(id));
  const [caps, setCaps] = useState<{ s: number; h: number } | null>(null);
  const now = useNow(500);

  const onMessage = useCallback((m: ServerMsg) => {
    if (m.type === "ADMIN_STATE") {
      setSt(m);
      setOffset(m.clock.serverNow - Date.now());
    }
  }, []);
  const { state: conn } = useSocket(`/ws/admin/${id}`, { onMessage });

  const toast = (tone: "ok" | "err", text: string) => {
    setMsg({ tone, text });
    window.setTimeout(() => setMsg(null), 3500);
  };

  const act = async (action: string, extra: Record<string, unknown> = {}, confirmText?: string, askReason = false) => {
    if (confirmText && !window.confirm(confirmText)) return;
    let reason: string | undefined;
    if (askReason) {
      const r = window.prompt("Reason (saved to the audit log, optional):", "");
      if (r === null) return;
      reason = r;
    }
    setBusy(true);
    try {
      await api(`/api/admin/rooms/${id}/action`, { body: { action, ...extra, reason } });
      setSel(null);
    } catch (e) {
      toast("err", e instanceof ApiError ? e.message.replace(/_/g, " ") : "Action failed.");
    } finally {
      setBusy(false);
    }
  };

  const regen = async (role: Role) => {
    if (!window.confirm(`Issue a new ${ROLE_NAME[role].one} code? The old code stops working. The QR stays the same.`)) return;
    try {
      const r = await api<{ code: string }>(`/api/admin/rooms/${id}/codes`, { body: { role } });
      saveCodes(id, { [role]: r.code });
      setCodes(loadCodes(id));
      toast("ok", "New code issued.");
    } catch (e) {
      toast("err", e instanceof ApiError ? e.message : "Failed.");
    }
  };

  const revoke = async () => {
    if (!window.confirm("Revoke the invitation link? The current QR stops working and you'll need to share the new one.")) return;
    try {
      await api(`/api/admin/rooms/${id}/revoke-invite`, { method: "POST" });
      toast("ok", "New invitation links issued.");
    } catch (e) {
      toast("err", e instanceof ApiError ? e.message : "Failed.");
    }
  };

  const saveCaps = async () => {
    if (!caps || !st) return;
    try {
      await api(`/api/admin/rooms/${id}`, { method: "PATCH", body: { seekerCapacity: caps.s, hiderCapacity: caps.h } });
      setCaps(null);
      toast("ok", "Capacity updated. QR codes unchanged.");
    } catch (e) {
      toast("err", e instanceof ApiError ? e.message.replace("capacity_below_joined: ", "") : "Failed.");
    }
  };

  if (!st)
    return (
      <main className="screen">
        <Spinner label={conn === "disconnected" ? "Can't connect. Are you still signed in?" : "Loading game…"} />
        <button className="btn btn-ghost btn-sm" onClick={() => navigate("/admin")}>Back to games</button>
      </main>
    );

  const s = st.clock.status;
  const players = st.players.filter((p) => p.status !== "REMOVED");
  const seekers = players
    .filter((p) => p.role === "SEEKER")
    .sort((a, b) => b.captures - a.captures || (a.lastCaptureAt ?? Infinity) - (b.lastCaptureAt ?? Infinity) || a.alias.localeCompare(b.alias));
  const hiders = players.filter((p) => p.role === "HIDER").sort((a, b) => (a.status === b.status ? a.alias.localeCompare(b.alias) : a.status === "ACTIVE" ? -1 : 1));
  const disconnected = players.filter((p) => !p.connected && p.status === "ACTIVE").length;
  const inGame = s === "COUNTDOWN" || s === "LIVE" || s === "PAUSED";
  const remaining = s === "COUNTDOWN" ? Math.max(0, (st.clock.countdownEndsAt ?? 0) - (now + offset)) : remainingAt(st.clock, now, offset);
  const freshMs = st.config.freshnessSeconds * 1000;

  const dot = (p: AdminPlayer) => {
    if (!p.connected) return "dot-err";
    if (p.inBackground) return "dot-warn";
    if (inGame && (p.lastLocationAgeMs == null || p.lastLocationAgeMs > freshMs)) return "dot-warn";
    return "dot-ok";
  };

  return (
    <main className="screen" style={{ maxWidth: 720 }}>
      <div className="flex items-center justify-between">
        <button className="sub -ml-1 px-1 py-2" onClick={() => navigate("/admin")}>‹ Games</button>
        <ConnPill state={conn} />
      </div>
      <div className="mt-1 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <span className={`dot ${STATUS_LABEL[s][1]}`} /> {STATUS_LABEL[s][0]}
          </div>
          <div className="truncate text-[18px] font-bold">{st.config.name}</div>
        </div>
        <div className="timer flex-none" style={{ fontSize: 32 }}>{fmtClock(remaining ?? st.clock.durationMs)}</div>
      </div>

      <div className="mt-3 grid grid-cols-3 gap-2">
        <div className="kpi"><div className="v">{players.length}</div><div className="k">Participants</div></div>
        <div className="kpi"><div className="v">{seekers.length}</div><div className="k">{S.many}</div></div>
        <div className="kpi"><div className="v">{st.counts.hidersRemaining}</div><div className="k">{H.many} left</div></div>
        <div className="kpi"><div className="v">{st.counts.hidersCaptured}</div><div className="k">Captured</div></div>
        <div className="kpi"><div className="v">{st.counts.hidersTotal}</div><div className="k">{H.many} total</div></div>
        <div className="kpi"><div className="v" style={disconnected ? { color: "var(--color-warn)" } : undefined}>{disconnected}</div><div className="k">Disconnected</div></div>
      </div>

      <div className="mt-3 grid grid-cols-2 gap-2">
        {(s === "SCHEDULED" || s === "REGISTRATION_OPEN" || s === "WAITING") && (
          <>
            <button
              className="btn btn-primary col-span-2"
              disabled={busy || seekers.length < 1 || st.counts.hidersRemaining < 1}
              onClick={() => act("start", {}, `Start the game now with ${seekers.length} ${S.many} and ${st.counts.hidersRemaining} ${H.many}?`)}
            >
              Start game
            </button>
            <p className="sub col-span-2 text-center text-xs">
              {seekers.length < 1 || st.counts.hidersRemaining < 1
                ? `Waiting for at least 1 ${S.one} and 1 ${H.one} to join.`
                : `${seekers.length} ${S.many} and ${st.counts.hidersRemaining} ${st.counts.hidersRemaining === 1 ? H.one : H.many} in the room. Players can keep joining until you start.`}
            </p>
          </>
        )}
        {s === "LIVE" && <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act("pause")}>Pause</button>}
        {s === "PAUSED" && <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act("resume")}>Resume</button>}
        {inGame && <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => act("end", {}, "End the game now? The result will show as \"Ended by admin\".", true)}>End game</button>}
        {s === "COMPLETED" && <button className="btn btn-sm btn-ghost col-span-2" disabled={busy} onClick={() => act("archive", {}, "Archive this game? Its invitation links stop working.")}>Archive game</button>}
      </div>

      {msg && (
        <div className={msg.tone === "err" ? "err-box mt-3" : "card mt-3 text-sm"} style={msg.tone === "ok" ? { borderColor: "rgba(53,217,154,.4)" } : undefined}>
          <span className={msg.tone === "err" ? "text-err" : "text-ok"}>●</span> <span>{msg.text}</span>
        </div>
      )}

      {s === "COMPLETED" && st.results && (
        <div className="mt-4"><ResultsView results={st.results} embedded /></div>
      )}

      <div className="tabs mb-1 mt-4">
        {(["seekers", "hiders", "log", "setup"] as Tab[]).map((t) => (
          <button key={t} data-on={tab === t} onClick={() => setTab(t)}>
            {t === "seekers" ? `${S.many} ${seekers.length}` : t === "hiders" ? `${H.many} ${hiders.length}` : t === "log" ? "Log" : "Invite"}
          </button>
        ))}
      </div>

      {tab === "seekers" && (
        <div>
          {seekers.length === 0 && <p className="sub py-6 text-center">No {S.many} have joined yet.</p>}
          {seekers.map((p, i) => (
            <button key={p.id} className="row-line grid w-full grid-cols-[24px_1fr_auto_44px] items-center gap-2 py-3 text-left text-sm" onClick={() => setSel(p)}>
              <span className="num text-muted">{i + 1}</span>
              <span className="min-w-0">
                <span className="block truncate font-semibold">{p.alias}</span>
                <span className="sub block text-[11px]">
                  {p.inBackground ? "app in background" : p.connected ? "online" : "offline"} · loc {fmtAgo(p.lastLocationAgeMs)}{p.accuracy != null ? ` · ±${p.accuracy} m` : ""}
                </span>
              </span>
              <span className={`dot ${dot(p)}`} />
              <span className="num text-right text-2xl">{p.captures}</span>
            </button>
          ))}
        </div>
      )}

      {tab === "hiders" && (
        <div>
          {hiders.length === 0 && <p className="sub py-6 text-center">No {H.many} have joined yet.</p>}
          {hiders.map((p) => (
            <button key={p.id} className="row-line grid w-full grid-cols-[1fr_auto] items-center gap-2 py-3 text-left text-sm" onClick={() => setSel(p)}>
              <span className="min-w-0">
                <span className="block truncate font-semibold">{p.alias}</span>
                <span className="sub block text-[11px]">
                  {p.status === "CAPTURED"
                    ? `Captured by ${p.capturedBy ?? "admin"} · ${fmtTime(p.capturedAt)}`
                    : `${p.inBackground ? "app in background" : p.connected ? "online" : "offline"} · loc ${fmtAgo(p.lastLocationAgeMs)}${p.accuracy != null ? ` · ±${p.accuracy} m` : ""}`}
                </span>
              </span>
              <span className="pill">
                <span className={`dot ${p.status === "CAPTURED" ? "dot-err" : dot(p)}`} />
                {p.status === "CAPTURED" ? "Caught" : !p.connected ? "Disconnected" : p.inBackground ? "Background" : "Active"}
              </span>
            </button>
          ))}
        </div>
      )}

      {tab === "log" && (
        <div>
          <div className="eyebrow mb-1 mt-2">Captures</div>
          {st.captures.length === 0 && <p className="sub py-3 text-sm">No captures yet.</p>}
          {st.captures.map((c) => (
            <div key={c.id} className="row-line flex items-center justify-between gap-2 py-2.5 text-[13px]">
              <span className="min-w-0" style={c.status === "REVERSED" ? { textDecoration: "line-through", opacity: 0.55 } : undefined}>
                <b>{c.seekerAlias}</b> <span className="sub">→</span> <b>{c.hiderAlias}</b>
                <span className="sub"> · {c.manual ? "manual" : `${c.distanceM} m`} · {fmtTime(c.at)}</span>
              </span>
              {c.status === "SUCCESS" && (s === "LIVE" || s === "PAUSED") && (
                <button className="pill flex-none" style={{ color: "var(--color-warn)" }} onClick={() => act("reverse_capture", { captureId: c.id }, `Reverse the capture of ${c.hiderAlias}? They return to the game.`, true)}>
                  Reverse
                </button>
              )}
            </div>
          ))}
          <div className="eyebrow mb-1 mt-5">Audit log</div>
          {st.events.map((e, i) => (
            <div key={i} className="row-line flex justify-between gap-3 py-2 text-[12px]">
              <span className="min-w-0 truncate">
                <b>{e.type.replace(/_/g, " ").toLowerCase()}</b> <span className="sub">{e.actor}{e.detail ? ` · ${e.detail}` : ""}</span>
              </span>
              <span className="sub flex-none">{fmtTime(e.at)}</span>
            </div>
          ))}
        </div>
      )}

      {tab === "setup" && (
        <div className="mt-2 flex flex-col gap-3">
          <QrInvite token={st.publicToken} codes={codes} roomName={st.config.name} onRegenerate={regen} />
          {!inGame && s !== "COMPLETED" && s !== "ARCHIVED" && (
            <div className="card flex flex-col gap-3">
              <div className="font-semibold">Team capacity</div>
              <div className="flex items-center justify-between"><span className="sub">{S.many} ({st.counts.seekersJoined} joined)</span><Stepper value={caps?.s ?? st.config.seekerCapacity} min={1} max={LIMITS.maxPerRole} onChange={(v) => setCaps({ s: v, h: caps?.h ?? st.config.hiderCapacity })} /></div>
              <div className="flex items-center justify-between"><span className="sub">{H.many} ({st.counts.hidersJoined} joined)</span><Stepper value={caps?.h ?? st.config.hiderCapacity} min={1} max={LIMITS.maxPerRole} onChange={(v) => setCaps({ h: v, s: caps?.s ?? st.config.seekerCapacity })} /></div>
              {caps && <button className="btn btn-sm btn-primary" onClick={saveCaps}>Save capacity</button>}
            </div>
          )}
          <div className="card sub text-[13px]">
            Zone {st.config.boundaryRadiusM} m · capture {st.config.captureRadiusM} m · {st.config.durationSeconds / 60} min · freshness {st.config.freshnessSeconds} s · accuracy ≤ {st.config.maxAccuracyM} m
          </div>
          <button className="btn btn-sm btn-ghost" onClick={revoke}>Revoke invitation QR</button>
        </div>
      )}

      <Sheet open={!!sel} onClose={() => setSel(null)}>
        {sel && (
          <>
            <div className="sub text-xs tracking-[0.16em]">{ROLE_NAME[sel.role].upper}</div>
            <div className="h1 text-2xl">{sel.alias}</div>
            <div className="sub mt-1 text-sm">
              {sel.connected ? "Online" : "Offline"} · last location {fmtAgo(sel.lastLocationAgeMs)} · joined {fmtTime(sel.joinedAt)}
            </div>
            <div className="mt-5 flex flex-col gap-2.5">
              {sel.role === "HIDER" && sel.status === "ACTIVE" && (s === "LIVE" || s === "PAUSED") && (
                <button className="btn btn-sm btn-primary" disabled={busy} onClick={() => act("mark_captured", { playerId: sel.id }, `Mark ${sel.alias} as captured?`, true)}>
                  Mark captured
                </button>
              )}
              {sel.role === "HIDER" && sel.status === "CAPTURED" && (s === "LIVE" || s === "PAUSED") && (() => {
                const c = st.captures.find((x) => x.hiderId === sel.id && x.status === "SUCCESS");
                return c ? (
                  <button className="btn btn-sm btn-ghost" disabled={busy} onClick={() => act("reverse_capture", { captureId: c.id }, `Reverse the capture of ${sel.alias}?`, true)}>
                    Reverse capture
                  </button>
                ) : null;
              })()}
              <button className="btn btn-sm btn-danger" disabled={busy} onClick={() => act("remove_player", { playerId: sel.id }, `Remove ${sel.alias} from the game? They can't rejoin with this session.`, true)}>
                Remove player
              </button>
              <button className="btn btn-sm btn-ghost" onClick={() => setSel(null)}>Close</button>
            </div>
          </>
        )}
      </Sheet>
    </main>
  );
}
