import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import type { ServerMsg } from "../../shared/protocol";
import { ROLE_NAME, fmtClock, remainingAt } from "../../shared/protocol";
import { useSocket } from "../lib/socket";
import { useGeolocation, useWakeLock } from "../lib/geo";
import { clearSession, type PlayerSession } from "../lib/session";
import { ConnPill, GpsPill, Meter, Sheet, Spinner, aliasFont } from "../components/ui";
import { LocationDenied } from "./Join";
const HiderMap = lazy(() => import("./HiderMap"));
import SeekerHud from "./SeekerHud";
import ResultsView from "./ResultsView";

export type RoomState = Extract<ServerMsg, { type: "ROOM_STATE" }>;
export type Snapshot = Extract<ServerMsg, { type: "LOCATION_SNAPSHOT" }> & { recvAt: number };
export type CaptureOverlay =
  | { kind: "success"; hiderAlias: string; distanceM: number; captures: number }
  | { kind: "fail"; message: string };

export function useNow(ms = 250) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}

export default function Game({ token, session, onSessionLost }: { token: string; session: PlayerSession; onSessionLost: () => void }) {
  const [rs, setRs] = useState<RoomState | null>(null);
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [overlay, setOverlay] = useState<CaptureOverlay | null>(null);
  const [captured, setCaptured] = useState<{ by: string } | null>(null);
  const [ended, setEnded] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const offset = useRef(0);
  const pendingRef = useRef<string | null>(null);

  const status = rs?.clock.status;
  const me = rs?.me;
  const inGame = status === "COUNTDOWN" || status === "LIVE" || status === "PAUSED";
  const active = !me || me.status === "ACTIVE";
  const tracking = inGame && active;
  const geoOn = status !== "COMPLETED" && status !== "ARCHIVED" && active && !ended;

  const geo = useGeolocation(geoOn);
  useWakeLock(tracking);

  // Set below, once `send` exists: answer the server's "where are you right now?" during a catch check.
  const locateNow = useRef<() => void>(() => {});

  const onMessage = useCallback((m: ServerMsg) => {
    switch (m.type) {
      case "ROOM_STATE":
        offset.current = m.clock.serverNow - Date.now();
        setRs(m);
        if (m.me?.status === "CAPTURED") setCaptured((c) => c ?? { by: m.me?.capturedBy ?? "the Police" });
        if (m.me?.status === "ACTIVE") setCaptured(null); // capture reversed by admin
        break;
      case "LOCATION_SNAPSHOT":
        setSnap({ ...m, recvAt: Date.now() });
        break;
      case "CAPTURE_SUCCESS":
      case "CAPTURE_FAILED":
        if (m.requestId !== pendingRef.current) return;
        pendingRef.current = null;
        setPending(null);
        setOverlay(
          m.type === "CAPTURE_SUCCESS"
            ? { kind: "success", hiderAlias: m.hiderAlias, distanceM: m.distanceM, captures: m.captures }
            : { kind: "fail", message: m.message },
        );
        navigator.vibrate?.(m.type === "CAPTURE_SUCCESS" ? [60, 40, 120] : 200);
        break;
      case "PLAYER_CAPTURED":
        setCaptured({ by: m.by });
        navigator.vibrate?.([300, 100, 300]);
        break;
      case "LOCATE_NOW":
        locateNow.current();
        break;
      case "KICKED":
        clearSession(token);
        setEnded(m.reason);
        break;
      case "ERROR":
        if (m.code === "bad_session") {
          clearSession(token);
          setEnded("This game session is no longer valid.");
        }
        break;
    }
  }, [token]);

  const { state: conn, send } = useSocket(ended ? null : `/ws/play/${token}`, {
    onOpen: (s) => s({ type: "AUTH", session: session.session }),
    onMessage,
  });

  const sendFix = useCallback(
    (f: { lat: number; lng: number; acc: number; at: number }) =>
      send({ type: "LOCATION_UPDATE", lat: f.lat, lng: f.lng, acc: f.acc, ageMs: Math.max(0, Date.now() - f.at), seq: Date.now() }),
    [send],
  );
  locateNow.current = () => {
    if (!tracking) return;
    void geo.freshFix(2500).then((f) => f && sendFix(f));
  };

  // Phones pause web pages that aren't on screen, so GPS stops. Tell the server (the admin sees
  // "app in background"), and when the player comes back, send a fresh location at once.
  const [awayNotice, setAwayNotice] = useState<string | null>(null);
  const hiddenAt = useRef<number | null>(null);
  useEffect(() => {
    const onVis = () => {
      const hidden = document.visibilityState === "hidden";
      send({ type: "VISIBILITY", hidden });
      if (hidden) {
        hiddenAt.current = Date.now();
        return;
      }
      const away = hiddenAt.current ? Date.now() - hiddenAt.current : 0;
      hiddenAt.current = null;
      geo.refresh();
      const f = geo.fixRef.current;
      if (tracking && f) send({ type: "LOCATION_UPDATE", lat: f.lat, lng: f.lng, acc: f.acc, ageMs: Math.max(0, Date.now() - f.at), seq: Date.now() });
      if (tracking && away > 5000) {
        const sec = Math.round(away / 1000);
        setAwayNotice(sec < 90 ? `${sec} seconds` : `${Math.round(sec / 60)} minutes`);
        window.setTimeout(() => setAwayNotice(null), 9000);
      }
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onVis);
    return () => {
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onVis);
    };
  }, [send, tracking, geo.fixRef, geo.refresh]);

  // Location uplink: every second while LIVE (so a catch can be judged instantly), every 3 s otherwise.
  useEffect(() => {
    if (!tracking) return;
    const tick = () => {
      const f = geo.fixRef.current;
      if (f && Date.now() - f.at > 2500) geo.refresh();
      if (!f) return;
      send({ type: "LOCATION_UPDATE", lat: f.lat, lng: f.lng, acc: f.acc, ageMs: Math.max(0, Date.now() - f.at), seq: Date.now() });
    };
    tick();
    const t = window.setInterval(tick, status === "LIVE" ? 1000 : 3000);
    return () => window.clearInterval(t);
  }, [tracking, status, send, geo.fixRef, geo.refresh]);

  // Hiders fetch the map bundle while still in the lobby, so it's ready the moment the game starts.
  useEffect(() => {
    if (session.role === "HIDER") void import("./HiderMap");
  }, [session.role]);

  // Auto-dismiss capture feedback.
  useEffect(() => {
    if (!overlay) return;
    const t = window.setTimeout(() => setOverlay(null), overlay.kind === "success" ? 3200 : 2600);
    return () => window.clearTimeout(t);
  }, [overlay]);

  const capture = async () => {
    if (pendingRef.current) return;
    const requestId = crypto.randomUUID();
    pendingRef.current = requestId;
    setPending(requestId);
    // Send the latest reading straight away (the phone updates every second during play), so the
    // server can answer instantly. The server asks for a fresh one only if this is too old.
    const f = geo.fixRef.current;
    geo.refresh();
    const ok = send({
      type: "CAPTURE_ATTEMPT",
      requestId,
      ...(f ? { lat: f.lat, lng: f.lng, acc: f.acc, ageMs: Math.max(0, Date.now() - f.at) } : {}),
    });
    if (!ok) {
      pendingRef.current = null;
      setPending(null);
      setOverlay({ kind: "fail", message: "You're offline. Reconnecting…" });
      return;
    }
    window.setTimeout(() => {
      if (pendingRef.current === requestId) {
        pendingRef.current = null;
        setPending(null);
        setOverlay({ kind: "fail", message: "No answer from the server. Try again." });
      }
    }, 6000);
  };

  const leave = () => {
    send({ type: "LEAVE" });
    clearSession(token);
    setLeaveOpen(false);
    setEnded("You left the game. Location tracking has stopped.");
  };

  if (ended)
    return (
      <main className="screen justify-center text-center">
        <div className="h1">{ended}</div>
        <p className="sub mt-3">You can close this tab.</p>
        <button className="btn btn-ghost mt-8" onClick={onSessionLost}>
          Back to the invitation
        </button>
      </main>
    );

  if (geo.state === "denied" && geoOn) return <LocationDenied onRetry={() => location.reload()} />;

  if (!rs || !me)
    return (
      <main className="screen">
        <Spinner label={conn === "disconnected" ? "Can't reach the game server. Retrying…" : "Connecting to the game…"} />
      </main>
    );

  const leaveSheet = (
    <Sheet open={leaveOpen} onClose={() => setLeaveOpen(false)}>
      <div className="h1 text-xl">Leave the game?</div>
      <p className="sub mt-2">Your location stops being shared straight away. You can't rejoin this game with the same codename.</p>
      <div className="mt-5 flex flex-col gap-3">
        <button className="btn btn-danger" onClick={leave}>Leave game</button>
        <button className="btn btn-ghost" onClick={() => setLeaveOpen(false)}>Stay</button>
      </div>
    </Sheet>
  );

  let body;
  if (status === "COMPLETED" && rs.results) body = <ResultsView results={rs.results} me={me} />;
  else if (status === "ARCHIVED") body = <main className="screen justify-center text-center"><div className="h1">This game has been archived.</div></main>;
  else if (me.status === "CAPTURED" || captured) body = <CapturedScreen by={captured?.by ?? me.capturedBy ?? "the Police"} rs={rs} offset={offset.current} />;
  else if (status === "COUNTDOWN") body = <Countdown rs={rs} offset={offset.current} />;
  else if (status === "LIVE" || status === "PAUSED") {
    body =
      me.role === "HIDER" ? (
        <Suspense fallback={<main className="screen"><Spinner label="Loading map…" /></main>}>
          <HiderMap rs={rs} snap={snap} fix={geo.fix} geoState={geo.state} conn={conn} offset={offset.current} onLeave={() => setLeaveOpen(true)} />
        </Suspense>
      ) : (
        <SeekerHud rs={rs} fix={geo.fix} geoState={geo.state} conn={conn} offset={offset.current} pending={!!pending} onCapture={capture} onLeave={() => setLeaveOpen(true)} />
      );
  } else body = <Lobby rs={rs} geo={geo} conn={conn} onLeave={() => setLeaveOpen(true)} />;

  return (
    <>
      {body}
      {status === "PAUSED" && me.status === "ACTIVE" && (
        <div
          className="fs"
          role="alertdialog"
          aria-label="Game paused"
          style={{ background: "radial-gradient(circle at 50% 40%, rgba(255,193,90,.22), transparent 60%), rgba(5,8,13,.94)" }}
        >
          <div className="eyebrow" style={{ color: "var(--color-warn)" }}>The organiser paused the game</div>
          <div className="giant my-4">PAUSED</div>
          <div className="text-lg font-bold">Stay exactly where you are.</div>
          <p className="sub mt-2 max-w-xs">Don't move until the game resumes. The timer is frozen and nobody can be caught.</p>
          <p className="sub mt-6 max-w-xs text-xs">Keep this screen open so your location stays live.</p>
        </div>
      )}
      {awayNotice && status !== "COMPLETED" && (
        <div className="fixed inset-x-3 z-[65] flex justify-center" style={{ top: "calc(var(--sat) + 12px)" }} onClick={() => setAwayNotice(null)}>
          <div className="err-box w-full max-w-md" style={{ background: "rgba(40,26,8,.96)", borderColor: "rgba(255,193,90,.5)" }}>
            <span className="text-warn">●</span>
            <span>
              You left the game screen for {awayNotice}. Your location wasn't updating while you were away. Keep this screen open during the game.
            </span>
          </div>
        </div>
      )}
        {overlay && (
          <motion.div
            key="ov"
            className={`fs ${overlay.kind === "success" ? "fs-ok" : "fs-bad"}`}
            initial={{ opacity: 0, scale: 1.08 }}
            animate={{ opacity: 1, scale: 1 }}
            onClick={() => setOverlay(null)}
          >
            {overlay.kind === "success" ? (
              <>
                <div className="eyebrow" style={{ color: "var(--color-ok)" }}>Capture confirmed</div>
                <div className="giant my-4">GOT<br />{overlay.hiderAlias}</div>
                <div className="sub">{overlay.distanceM.toFixed(1)} m away · Your captures: <b className="text-white">{overlay.captures}</b></div>
              </>
            ) : (
              <>
                <div className="eyebrow" style={{ color: "var(--color-err)" }}>No capture</div>
                <div className="giant my-4" style={{ fontSize: "clamp(44px,13vw,64px)" }}>MISSED</div>
                <div className="sub max-w-xs">{overlay.message}</div>
              </>
            )}
            <div className="sub mt-10 text-xs">Tap to close</div>
          </motion.div>
        )}
      {leaveSheet}
    </>
  );
}

function Lobby({ rs, geo, conn, onLeave }: { rs: RoomState; geo: ReturnType<typeof useGeolocation>; conn: Parameters<typeof ConnPill>[0]["state"]; onLeave: () => void }) {
  const { counts, me, room } = rs;
  const s = rs.clock.status;
  return (
    <main className="screen">
      <div className="flex justify-between">
        <GpsPill state={geo.state} fix={geo.fix} />
        <ConnPill state={conn} />
      </div>
      <div className="mt-7 text-center">
        <div className="sub text-xs tracking-[0.2em]">{ROLE_NAME[me!.role].upper}</div>
        <div className="alias-name" style={{ fontSize: aliasFont(me!.alias, 52, 10) }}>{me!.alias}</div>
      </div>
      <div className="card mt-6">
        <div className="flex items-center justify-between">
          <span className="sub">{ROLE_NAME.SEEKER.many}</span>
          <span className="num text-[22px]">
            {counts.seekersJoined} <span className="text-base text-muted">/ {counts.seekerCapacity}</span>
          </span>
        </div>
        <div className="mb-3.5 mt-2"><Meter value={counts.seekersJoined} max={counts.seekerCapacity} /></div>
        <div className="flex items-center justify-between">
          <span className="sub">{ROLE_NAME.HIDER.many}</span>
          <span className="num text-[22px]">
            {counts.hidersJoined} <span className="text-base text-muted">/ {counts.hiderCapacity}</span>
          </span>
        </div>
        <div className="mt-2"><Meter value={counts.hidersJoined} max={counts.hiderCapacity} color="#9AAEC2" /></div>
      </div>
      <div className="flex-1 min-h-6" />
      <div className="text-center">
        <div className="eyebrow">You're in the room</div>
        <div className="mt-1.5 text-lg font-bold">Waiting for the organiser to start</div>
        <div className="sub mt-1">{room.name}{room.venue ? ` · ${room.venue}` : ""}</div>
        <div className="sub mt-1 text-[13px]">No locations are shared until it begins.</div>
      </div>
      <div className="card mt-4 text-[13px] sub" style={{ borderColor: "rgba(255,193,90,.35)" }}>
        <b className="text-white">Keep this screen open for the whole game.</b> If you switch apps or lock your phone, the browser stops your location and you'll show as "last seen".
      </div>
      <div className="flex-1 min-h-6" />
      <div className="card mb-3 text-[13px] sub">
        <b className="text-white">Play safe:</b> stay inside the {room.boundaryRadiusM >= 1000 ? `${room.boundaryRadiusM / 1000} km` : `${room.boundaryRadiusM} m`} zone, keep off roads, and don't enter private or restricted areas.
      </div>
      <button className="btn btn-ghost btn-sm" onClick={onLeave}>Leave game</button>
    </main>
  );
}

function Countdown({ rs, offset }: { rs: RoomState; offset: number }) {
  const now = useNow(100);
  const left = Math.max(0, Math.ceil(((rs.clock.countdownEndsAt ?? 0) - (now + offset)) / 1000));
  const hider = rs.me?.role === "HIDER";
  return (
    <div className="fs fs-blue">
      <div className="eyebrow">You are {ROLE_NAME[hider ? "HIDER" : "SEEKER"].a} · Game starts in</div>
      <AnimatePresence mode="popLayout">
        <motion.div
          key={left}
          className="num"
          style={{ fontSize: "min(56vw, 230px)", lineHeight: 0.85, textShadow: "0 0 50px rgba(53,191,255,.6)" }}
          initial={{ scale: 1.6, opacity: 0 }}
          animate={{ scale: 1, opacity: 1 }}
          exit={{ scale: 0.6, opacity: 0 }}
          transition={{ duration: 0.35 }}
        >
          {left}
        </motion.div>
      </AnimatePresence>
      <div className="text-xl font-bold tracking-[0.1em]">{hider ? "STAY HIDDEN" : "GET READY TO HUNT"}</div>
    </div>
  );
}

function CapturedScreen({ by, rs, offset }: { by: string; rs: RoomState; offset: number }) {
  const now = useNow(1000);
  return (
    <div className="fs fs-bad">
      <div className="eyebrow" style={{ color: "var(--color-err)" }}>The Police got you</div>
      <div className="giant my-4">CAUGHT</div>
      <div className="sub">
        by <b className="text-white">{by}</b>
        {rs.me?.capturedAt ? ` at ${new Date(rs.me.capturedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : ""}
      </div>
      <div className="card mt-10 w-full max-w-xs">
        <div className="flex justify-between"><span className="sub">Time left</span><span className="num text-xl">{fmtClock(remainingAt(rs.clock, now, offset))}</span></div>
        <div className="mt-2 flex justify-between"><span className="sub">{ROLE_NAME.HIDER.many} still hidden</span><span className="num text-xl">{rs.counts.hidersRemaining}</span></div>
      </div>
      <p className="sub mt-6 max-w-xs text-[13px]">Your location is no longer shared. Results appear here when the game ends.</p>
    </div>
  );
}
