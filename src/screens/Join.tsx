import { useEffect, useRef, useState } from "react";
import { motion } from "framer-motion";
import { ROLE_NAME, type Role, type RoomStatus } from "../../shared/protocol";
import { api, ApiError } from "../lib/api";
import { loadSession, saveSession, type PlayerSession } from "../lib/session";
import { requestLocationOnce } from "../lib/geo";
import { HiderIcon, Logo, RadarHero, SeekerIcon, Spinner, aliasFont } from "../components/ui";
import Game from "./Game";

interface JoinInfo {
  name: string;
  venue: string;
  scheduledAt: string | null;
  status: RoomStatus;
  registrationOpen: boolean;
  seekersJoined: number;
  hidersJoined: number;
  seekerCapacity: number;
  hiderCapacity: number;
}

type Step = "landing" | "role" | "code" | "alias" | "location" | "play";

// Enter-only animation: the next screen never waits for the previous one to animate out,
// so a throttled or slow phone can't get stuck between steps.
const slide = {
  initial: { opacity: 0, x: 24 },
  animate: { opacity: 1, x: 0 },
  transition: { duration: 0.2, ease: "easeOut" as const },
};

export default function Join({ token, roleHint }: { token: string; roleHint: Role | null }) {
  const [session, setSession] = useState<PlayerSession | null>(() => loadSession(token));
  const [step, setStep] = useState<Step>(() => (loadSession(token) ? "play" : "landing"));
  const [info, setInfo] = useState<JoinInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [role, setRole] = useState<Role | null>(roleHint);

  useEffect(() => {
    if (step === "play") return;
    api<JoinInfo>(`/api/join/${token}`)
      .then(setInfo)
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : "Couldn't reach the game server."));
  }, [token, step]);

  if (step === "play" && session) return <Game token={token} session={session} onSessionLost={() => { setSession(null); setStep("landing"); }} />;

  if (loadError)
    return (
      <main className="screen justify-center text-center">
        <Logo size={32} />
        <div className="err-box mt-8 text-left">
          <span className="text-err">●</span>
          <span>{loadError}</span>
        </div>
        <p className="sub mt-4">Ask your organiser for a fresh QR code.</p>
      </main>
    );
  if (!info) return <main className="screen"><Spinner label="Opening invitation…" /></main>;

  return (
    <>
      <motion.div key={step} {...slide}>
        {step === "landing" && <Landing info={info} onJoin={() => setStep("role")} />}
        {step === "role" && (
          <RolePick role={role} hint={roleHint} onPick={setRole} onNext={() => setStep("code")} />
        )}
        {step === "code" && role && (
          <CodeEntry
            token={token}
            role={role}
            onBack={() => setStep("role")}
            onSwitch={() => {
              setRole(role === "SEEKER" ? "HIDER" : "SEEKER");
            }}
            onJoined={(s) => {
              saveSession(token, s);
              setSession(s);
              setStep("alias");
            }}
          />
        )}
        {step === "alias" && session && <AliasReveal session={session} onNext={() => setStep("location")} />}
        {step === "location" && <LocationAsk onDone={() => setStep("play")} />}
      </motion.div>
    </>
  );
}

function Landing({ info, onJoin }: { info: JoinInfo; onJoin: () => void }) {
  const when = info.scheduledAt
    ? new Date(info.scheduledAt).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })
    : null;
  return (
    <main className="screen">
      <div className="eyebrow text-center">You're invited</div>
      <RadarHero />
      <Logo />
      <div className="card mt-6">
        <div className="sub text-xs">GAME</div>
        <div className="mt-0.5 text-lg font-bold">{info.name}</div>
        {(when || info.venue) && <div className="sub mt-1.5">{[when, info.venue].filter(Boolean).join(" · ")}</div>}
      </div>
      <div className="flex-1 min-h-6" />
      {info.registrationOpen ? (
        <button className="btn btn-primary" onClick={onJoin}>
          Join Game
        </button>
      ) : (
        <div className="card text-center">
          <div className="font-semibold">
            {["COUNTDOWN", "LIVE", "PAUSED"].includes(info.status) ? "This game has already started" : info.status === "COMPLETED" ? "This game is over" : "This game is closed"}
          </div>
          <div className="sub mt-1 text-[13px]">Check back with your organiser.</div>
        </div>
      )}
    </main>
  );
}

function RolePick({ role, hint, onPick, onNext }: { role: Role | null; hint: Role | null; onPick: (r: Role) => void; onNext: () => void }) {
  return (
    <main className="screen">
      <div className="eyebrow">Step 1 of 3</div>
      <h1 className="h1 mb-5 mt-1.5">Pick your side</h1>
      <div className="flex flex-col gap-3.5">
        <button className="role seek" data-on={role === "SEEKER"} onClick={() => onPick("SEEKER")} aria-pressed={role === "SEEKER"}>
          <span className="absolute right-4 top-4"><SeekerIcon /></span>
          <span className="big">{ROLE_NAME.SEEKER.upper}</span>
          <span className="sub mt-1">The seekers. Find them. Catch them.</span>
        </button>
        <button className="role hide" data-on={role === "HIDER"} onClick={() => onPick("HIDER")} aria-pressed={role === "HIDER"}>
          <span className="absolute right-4 top-4"><HiderIcon /></span>
          <span className="big">{ROLE_NAME.HIDER.upper}</span>
          <span className="sub mt-1">The hiders. Stay hidden. Stay free.</span>
        </button>
      </div>
      {hint && <p className="sub mt-4 text-center text-xs">Your link was for {ROLE_NAME[hint].many}, so that side is pre-selected.</p>}
      <div className="flex-1 min-h-6" />
      <button className="btn btn-primary" disabled={!role} onClick={onNext}>
        Continue
      </button>
    </main>
  );
}

function CodeEntry({
  token,
  role,
  onBack,
  onSwitch,
  onJoined,
}: {
  token: string;
  role: Role;
  onBack: () => void;
  onSwitch: () => void;
  onJoined: (s: PlayerSession) => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const label = ROLE_NAME[role].one;

  useEffect(() => {
    setError(null);
    setCode("");
    input.current?.focus();
  }, [role]);

  const submit = async () => {
    if (code.length < 4 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<PlayerSession & { ok: true }>(`/api/join/${token}`, { body: { role, code } });
      onJoined({ session: r.session, playerId: r.playerId, alias: r.alias, role: r.role });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Couldn't reach the server. Check your connection.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="screen">
      <button className="sub -ml-1 self-start px-1 py-2" onClick={onBack}>
        ‹ Back
      </button>
      <div className="eyebrow mt-3">Step 2 of 3 · {label}</div>
      <h1 className="h1 mb-1.5 mt-1.5">Enter the {label} code</h1>
      <p className="sub mb-5">Your organiser shared a 6-character code with your team.</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <input
          ref={input}
          className="code-input"
          data-bad={!!error}
          value={code}
          maxLength={8}
          autoCapitalize="characters"
          autoComplete="one-time-code"
          spellCheck={false}
          inputMode="text"
          aria-label={`${label} code`}
          placeholder="••••••"
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
        />
      </form>
      {error && (
        <div className="err-box mt-4" role="alert">
          <span className="text-err">●</span>
          <span>{error}</span>
        </div>
      )}
      <div className="flex-1 min-h-6" />
      <div className="flex flex-col gap-3">
        <button className="btn btn-primary" disabled={code.length < 4 || busy} onClick={submit}>
          {busy ? "Checking…" : "Verify code"}
        </button>
        <button className="btn btn-ghost" onClick={onSwitch}>
          Switch to {ROLE_NAME[role === "SEEKER" ? "HIDER" : "SEEKER"].one}
        </button>
      </div>
    </main>
  );
}

function AliasReveal({ session, onNext }: { session: PlayerSession; onNext: () => void }) {
  return (
    <main className="screen text-center">
      <div className="eyebrow mt-4">Your codename</div>
      <motion.div
        className="alias-badge"
        initial={{ scale: 0.6, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ type: "spring", stiffness: 180, damping: 14 }}
      >
        <div className="sub text-xs tracking-[0.2em]">{ROLE_NAME[session.role].upper}</div>
        <div className="alias-name mt-1" style={{ fontSize: aliasFont(session.alias, 44, 7) }}>{session.alias}</div>
      </motion.div>
      <p className="sub mt-4 px-2.5">This is who you are for the whole game. Nobody sees your real name, because we never ask for it.</p>
      <div className="flex-1 min-h-6" />
      <button className="btn btn-primary" onClick={onNext}>
        Continue
      </button>
    </main>
  );
}

function LocationAsk({ onDone }: { onDone: () => void }) {
  const [state, setState] = useState<"ask" | "busy" | "denied" | "error">("ask");
  const ask = async () => {
    setState("busy");
    try {
      await requestLocationOnce();
      onDone();
    } catch (e) {
      const code = (e as GeolocationPositionError).code;
      setState(code === 1 ? "denied" : "error");
    }
  };
  if (state === "denied") return <LocationDenied onRetry={ask} />;
  return (
    <main className="screen">
      <div className="eyebrow mt-2">Step 3 of 3</div>
      <h1 className="h1 mb-2.5 mt-1.5">Your live location powers the game.</h1>
      <p className="sub">Allow precise location to continue.</p>
      <div className="mt-5 flex flex-col gap-3">
        {[
          ["📍", "Precise, only during the game.", "Tracking stops the moment the game ends or you leave."],
          ["🔆", "Keep this screen open.", "Phones pause GPS when locked. We'll try to keep your screen awake."],
          ["🛡️", "No history kept.", "Only your latest position is held, and it's dropped when the game ends."],
        ].map(([icon, title, body]) => (
          <div key={title} className="card flex items-start gap-3">
            <span className="text-xl" aria-hidden>{icon}</span>
            <div className="sub text-[13px]">
              <b className="text-white">{title}</b> {body}
            </div>
          </div>
        ))}
      </div>
      {state === "error" && (
        <div className="err-box mt-4">
          <span className="text-warn">●</span>
          <span>We couldn't get a GPS fix. Step outside or near a window and try again.</span>
        </div>
      )}
      <div className="flex-1 min-h-6" />
      <button className="btn btn-primary" disabled={state === "busy"} onClick={ask}>
        {state === "busy" ? "Waiting for GPS…" : "Allow location"}
      </button>
      {state === "error" && (
        <button className="btn btn-ghost btn-sm mt-3" onClick={onDone}>
          Continue anyway
        </button>
      )}
    </main>
  );
}

export function LocationDenied({ onRetry }: { onRetry: () => void }) {
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  return (
    <main className="screen">
      <div className="eyebrow mt-2" style={{ color: "var(--color-err)" }}>Location is blocked</div>
      <h1 className="h1 mb-3 mt-1.5">We need your location to play.</h1>
      <div className="card sub text-[14px]">
        {ios ? (
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>Open <b className="text-white">Settings → Privacy & Security → Location Services</b> and make sure it's on.</li>
            <li>Scroll to <b className="text-white">Safari Websites</b> (or your browser) and choose <b className="text-white">While Using the App</b>, with Precise Location on.</li>
            <li>Come back here and tap the <b className="text-white">aA</b> icon → Website Settings → Location → Allow.</li>
          </ol>
        ) : (
          <ol className="list-decimal space-y-1.5 pl-5">
            <li>Tap the <b className="text-white">lock icon</b> next to the address bar.</li>
            <li>Open <b className="text-white">Permissions → Location</b> and choose <b className="text-white">Allow</b>.</li>
            <li>Make sure phone Location is on and set to high accuracy, then reload.</li>
          </ol>
        )}
      </div>
      <div className="flex-1 min-h-6" />
      <button className="btn btn-primary" onClick={onRetry}>
        Try again
      </button>
      <button className="btn btn-ghost btn-sm mt-3" onClick={() => location.reload()}>
        Reload page
      </button>
    </main>
  );
}
