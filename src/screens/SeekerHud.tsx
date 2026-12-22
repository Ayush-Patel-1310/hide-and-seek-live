import { motion } from "framer-motion";
import { ROLE_NAME, fmtClock, remainingAt } from "../../shared/protocol";

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
import type { GeoFix, GeoState } from "../lib/geo";
import type { ConnState } from "../lib/socket";
import { ConnPill, GpsPill } from "../components/ui";
import { useNow, type RoomState } from "./Game";

/** Seekers get no map in the MVP: counters plus one big, server-validated Capture button. */
export default function SeekerHud({
  rs,
  fix,
  geoState,
  conn,
  offset,
  pending,
  onCapture,
  onLeave,
}: {
  rs: RoomState;
  fix: GeoFix | null;
  geoState: GeoState;
  conn: ConnState;
  offset: number;
  pending: boolean;
  onCapture: () => void;
  onLeave: () => void;
}) {
  const now = useNow(250);
  const { me, counts, room } = rs;
  const live = rs.clock.status === "LIVE";
  const canTry = live && conn === "connected" && !!fix && !pending;
  const hint = pending
    ? "Taking a fresh GPS reading from you and nearby Chors…"
    : !live
    ? "Captures are paused."
    : conn !== "connected"
      ? "Reconnecting to the server…"
      : !fix
        ? "Waiting for your GPS…"
        : fix.acc > room.maxAccuracyM
          ? `GPS is ±${Math.round(fix.acc)} m; catches need ±${room.maxAccuracyM} m or better. Step into the open.`
          : `Tap when you're next to ${H.a}. Catches only if they're within ${Math.min(room.captureRadiusM, 5)} m right now.`;

  return (
    <main
      className="screen"
      style={{ background: "radial-gradient(90% 50% at 50% 100%, rgba(53,191,255,.16), transparent 70%), var(--color-bg)", maxWidth: "none" }}
    >
      <div className="mx-auto flex w-full max-w-[480px] flex-1 flex-col">
        <div className="flex items-start justify-between">
          <div>
            <div className="sub text-[11px] tracking-[0.16em]">{S.upper}</div>
            <div className="text-lg font-bold">{me!.alias}</div>
          </div>
          <div className="text-right">
            <div className="sub text-[11px] tracking-[0.16em]">TIME LEFT</div>
            <div className="timer" style={{ fontSize: 32 }}>{fmtClock(remainingAt(rs.clock, now, offset))}</div>
          </div>
        </div>

        <div className="mt-5">
          <div className="sub text-center text-xs tracking-[0.2em]">YOUR CAPTURES</div>
          <motion.div
            key={me!.captures}
            className="num text-center"
            style={{ fontSize: "min(30vw, 120px)", lineHeight: 0.9 }}
            initial={{ scale: 1.3, color: "#65D8FF" }}
            animate={{ scale: 1, color: "#FFFFFF" }}
            transition={{ duration: 0.5 }}
          >
            {me!.captures}
          </motion.div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-2.5">
          <div className="card">
            <div className="num text-[32px] leading-none">{counts.hidersRemaining}</div>
            <div className="sub mt-0.5 text-xs">{H.many} remaining</div>
          </div>
          <div className="card">
            <div className="num text-[32px] leading-none">{counts.hidersCaptured}</div>
            <div className="sub mt-0.5 text-xs">Caught by all {S.many}</div>
          </div>
        </div>

        <div className="min-h-6 flex-1" />
        <button className="capture" onClick={onCapture} disabled={!canTry} aria-label={`Catch the nearest ${H.one}`}>
          {pending ? <span style={{ fontSize: 20 }}>CHECKING…</span> : "CATCH"}
        </button>
        <p className="sub mt-4 text-center text-xs">{hint}</p>
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          <GpsPill state={geoState} fix={fix} />
          <ConnPill state={conn} />
        </div>
        <button className="btn btn-ghost btn-sm mt-4" onClick={onLeave}>
          Leave game
        </button>
      </div>
    </main>
  );
}
