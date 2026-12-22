import { useState, type ReactNode } from "react";
import { DEFAULT_CONFIG, LIMITS, ROLE_NAME, type RoomConfig } from "../../../shared/protocol";
import { api, ApiError } from "../../lib/api";
import { navigate } from "../../App";
import MapPicker from "../../components/MapPicker";
import QrInvite from "../../components/QrInvite";

export function saveCodes(roomId: string, codes: { SEEKER?: string; HIDER?: string }) {
  try {
    const prev = JSON.parse(sessionStorage.getItem(`hs:codes:${roomId}`) ?? "{}");
    sessionStorage.setItem(`hs:codes:${roomId}`, JSON.stringify({ ...prev, ...codes }));
  } catch {
    /* ignore */
  }
}
export function loadCodes(roomId: string): { SEEKER?: string; HIDER?: string } {
  try {
    return JSON.parse(sessionStorage.getItem(`hs:codes:${roomId}`) ?? "{}");
  } catch {
    return {};
  }
}

export function Stepper({ value, min, max, step = 1, onChange, suffix }: { value: number; min: number; max: number; step?: number; onChange: (v: number) => void; suffix?: string }) {
  return (
    <div className="stepper">
      <button type="button" onClick={() => onChange(Math.max(min, value - step))} aria-label="Decrease">−</button>
      <div className="num min-w-[64px] text-center text-[26px]">
        {value}
        {suffix && <span className="text-base text-muted"> {suffix}</span>}
      </div>
      <button type="button" onClick={() => onChange(Math.min(max, value + step))} aria-label="Increase">+</button>
    </div>
  );
}

function Chips<T extends number>({ options, value, onChange, fmt }: { options: T[]; value: T; onChange: (v: T) => void; fmt: (v: T) => string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => (
        <button
          type="button"
          key={o}
          className="pill"
          style={o === value ? { borderColor: "var(--color-blue)", color: "var(--color-cyan)", background: "rgba(53,191,255,.12)", height: 36, padding: "0 14px" } : { height: 36, padding: "0 14px" }}
          onClick={() => onChange(o)}
        >
          {fmt(o)}
        </button>
      ))}
    </div>
  );
}

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="card flex flex-col gap-2.5">
      <div>
        <div className="font-semibold">{label}</div>
        {hint && <div className="sub text-xs">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;

/**
 * Two short steps, then the invitation. No dates and no registration:
 * the game is joinable as soon as it's created and starts when the organiser taps Start.
 */
export default function CreateRoom() {
  const [step, setStep] = useState(1);
  const [c, setC] = useState<RoomConfig>({ ...DEFAULT_CONFIG, name: "" });
  const [more, setMore] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; token: string; seekerCode: string; hiderCode: string } | null>(null);
  const set = <K extends keyof RoomConfig>(k: K, v: RoomConfig[K]) => setC((p) => ({ ...p, [k]: v }));

  const create = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await api<{ id: string; token: string; seekerCode: string; hiderCode: string }>("/api/admin/rooms", { body: c });
      saveCodes(r.id, { SEEKER: r.seekerCode, HIDER: r.hiderCode });
      setCreated(r);
      setStep(3);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : "Couldn't create the game.");
    } finally {
      setBusy(false);
    }
  };

  const next = () => {
    setErr(null);
    if (step === 1 && c.name.trim().length < 2) return setErr("Give the game a name.");
    if (step === 2) return void create();
    setStep(step + 1);
  };

  return (
    <main className="screen" style={{ maxWidth: 560 }}>
      <div className="flex items-center justify-between">
        <button className="sub -ml-1 px-1 py-2" onClick={() => (step === 2 ? setStep(1) : navigate("/admin"))}>
          ‹ {step === 2 ? "Back" : "Games"}
        </button>
        <span className="sub text-sm">Step {step} of 3</span>
      </div>
      <div className="h1 mt-1 text-[22px]">{["Game and place", "Players and time", "Game ready"][step - 1]}</div>
      <div className="mb-4 mt-2.5 flex gap-1.5">
        {[1, 2, 3].map((i) => (
          <i key={i} className="h-1 flex-1 rounded" style={{ background: i <= step ? "var(--color-blue)" : "rgba(154,174,194,.2)" }} />
        ))}
      </div>

      {step === 1 && (
        <div className="flex flex-col gap-3">
          <label className="field">
            <span>Game name</span>
            <input className="input" value={c.name} maxLength={60} placeholder="Subhanpura Night Hunt" onChange={(e) => set("name", e.target.value)} />
          </label>
          <label className="field">
            <span>Address / meeting point (optional)</span>
            <input className="input" value={c.venue} maxLength={120} placeholder="Subhanpura Garden, Gate 1" onChange={(e) => set("venue", e.target.value)} />
          </label>
          <Row label="Play zone" hint="Search the place or tap the map. Players stay inside this circle.">
            <MapPicker lat={c.centerLat} lng={c.centerLng} radiusM={c.boundaryRadiusM} onChange={(lat, lng) => setC((p) => ({ ...p, centerLat: lat, centerLng: lng }))} />
            <Chips options={[300, 500, 1000, 2000]} value={c.boundaryRadiusM} onChange={(v) => set("boundaryRadiusM", v)} fmt={(v) => (v >= 1000 ? `${v / 1000} km` : `${v} m`)} />
          </Row>
        </div>
      )}

      {step === 2 && (
        <div className="flex flex-col gap-3">
          <Row label={`${S.many} (seekers)`} hint={`Maximum players. You can start with fewer. Up to ${LIMITS.maxPerRole}.`}>
            <Stepper value={c.seekerCapacity} min={1} max={LIMITS.maxPerRole} onChange={(v) => set("seekerCapacity", v)} />
          </Row>
          <Row label={`${H.many} (hiders)`} hint={`Maximum players. You can start with fewer. Up to ${LIMITS.maxPerRole}.`}>
            <Stepper value={c.hiderCapacity} min={1} max={LIMITS.maxPerRole} onChange={(v) => set("hiderCapacity", v)} />
          </Row>
          <Row label="Game time">
            <Chips options={[600, 900, 1200, 1800, 2700, 3600]} value={c.durationSeconds} onChange={(v) => set("durationSeconds", v)} fmt={(v) => `${v / 60} min`} />
          </Row>
          <button type="button" className="sub flex items-center justify-between px-1 py-2 text-left text-sm" onClick={() => setMore(!more)} aria-expanded={more}>
            <span>More settings: catch distance, countdown, GPS rules</span>
            <span aria-hidden>{more ? "▲" : "▼"}</span>
          </button>
          {more && (
            <>
              <Row label="Catch distance" hint="Maximum 5 m. A catch is judged on fresh GPS readings from both phones taken after the tap.">
                <Stepper value={c.captureRadiusM} min={LIMITS.minCaptureRadius} max={LIMITS.maxCaptureRadius} onChange={(v) => set("captureRadiusM", v)} suffix="m" />
              </Row>
              <Row label="Countdown when you press Start">
                <Chips options={[0, 10, 30]} value={c.countdownSeconds} onChange={(v) => set("countdownSeconds", v)} fmt={(v) => (v ? `${v} s` : "None")} />
              </Row>
              <Row label="Location freshness" hint="A location older than this can't be used for a catch.">
                <Stepper value={c.freshnessSeconds} min={3} max={60} onChange={(v) => set("freshnessSeconds", v)} suffix="s" />
              </Row>
              <Row label="Worst accepted GPS accuracy" hint="Only throws out clearly broken readings. Phones near buildings normally report ±10–25 m; below ±25 m most catches get refused.">
                <Stepper value={c.maxAccuracyM} min={5} max={200} step={5} onChange={(v) => set("maxAccuracyM", v)} suffix="m" />
              </Row>
            </>
          )}
        </div>
      )}

      {step === 3 && created && (
        <div className="flex flex-col gap-3">
          <QrInvite token={created.token} codes={{ SEEKER: created.seekerCode, HIDER: created.hiderCode }} roomName={c.name} />
          <p className="sub text-xs leading-relaxed">
            Players can join now. They scan this QR, pick {S.one} or {H.one}, and enter that side's code. Start the game from the game screen once everyone is in, even if only one {S.one} and one {H.one} have joined. Copy both codes now: the server can't show them again later.
          </p>
        </div>
      )}

      {err && <div className="err-box mt-4"><span className="text-err">●</span><span>{err}</span></div>}
      <div className="min-h-6 flex-1" />
      {step < 3 ? (
        <button className="btn btn-primary mt-4" onClick={next} disabled={busy}>
          {step === 2 ? (busy ? "Creating…" : "Create game") : "Continue"}
        </button>
      ) : (
        <button className="btn btn-primary mt-4" onClick={() => navigate(`/admin/room/${created!.id}`, true)}>
          Open game control
        </button>
      )}
    </main>
  );
}
