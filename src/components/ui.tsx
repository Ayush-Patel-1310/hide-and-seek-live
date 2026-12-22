import type { ReactNode } from "react";
import type { ConnState } from "../lib/socket";
import type { GeoFix, GeoState } from "../lib/geo";

export function ConnPill({ state }: { state: ConnState }) {
  const map: Record<ConnState, [string, string]> = {
    connecting: ["dot-warn", "Connecting"],
    connected: ["dot-ok", "Connected"],
    reconnecting: ["dot-warn", "Reconnecting"],
    disconnected: ["dot-err", "Disconnected"],
  };
  const [cls, label] = map[state];
  return (
    <span className="pill" role="status">
      <span className={`dot ${cls}`} />
      {label}
    </span>
  );
}

export function GpsPill({ state, fix, staleAfterMs = 10_000 }: { state: GeoState; fix: GeoFix | null; staleAfterMs?: number }) {
  if (state === "denied")
    return (
      <span className="pill">
        <span className="dot dot-err" />
        Location blocked
      </span>
    );
  if (!fix)
    return (
      <span className="pill">
        <span className="dot dot-off" />
        {state === "unsupported" ? "No GPS" : "Finding GPS…"}
      </span>
    );
  const stale = Date.now() - fix.at > staleAfterMs;
  const weak = fix.acc > 30;
  return (
    <span className="pill">
      <span className={`dot ${stale || weak ? "dot-warn" : "dot-ok"}`} />
      {stale ? "GPS stale" : `GPS ±${Math.round(fix.acc)} m`}
    </span>
  );
}

export function Meter({ value, max, color }: { value: number; max: number; color?: string }) {
  const pct = max > 0 ? Math.min(100, (value / max) * 100) : 0;
  return (
    <div className="meter">
      <i style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

export function Logo({ size = 40 }: { size?: number }) {
  return (
    <div className="num text-center" style={{ fontSize: size, letterSpacing: "0.06em", lineHeight: 1 }}>
      HIDE <span className="text-blue">&amp;</span> SEEK
    </div>
  );
}

export function RadarHero() {
  return (
    <div className="radar-hero" aria-hidden>
      <span />
      <span />
      <span />
      <div className="sweep" />
      <div className="core" />
    </div>
  );
}

export function Spinner({ label }: { label?: string }) {
  return (
    <div className="flex flex-col items-center justify-center gap-4 py-16">
      <div className="h-10 w-10 animate-spin rounded-full border-2 border-blue/30 border-t-blue" />
      {label && <div className="sub">{label}</div>}
    </div>
  );
}

export function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}

export const SeekerIcon = ({ size = 44 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#65D8FF" strokeWidth="1.6" aria-hidden>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
    <circle cx="11" cy="11" r="2.5" fill="#65D8FF" />
  </svg>
);

export const HiderIcon = ({ size = 44 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="#9AAEC2" strokeWidth="1.6" aria-hidden>
    <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
    <path d="M4 20L20 4" />
  </svg>
);

/** Shrink display font so the longest word of an alias never breaks mid-word. */
export function aliasFont(alias: string, base: number, fitChars = 8) {
  const longest = Math.max(...alias.split(/\s+/).map((w) => w.length));
  return Math.round(base * Math.min(1, fitChars / longest));
}

export function fmtTime(ts: number | null | undefined) {
  if (!ts) return "—";
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function fmtAgo(ms: number | null | undefined) {
  if (ms == null) return "never";
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ago`;
}
