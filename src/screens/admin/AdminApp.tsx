import { useEffect, useState } from "react";
import { ROLE_NAME, type RoomStatus } from "../../../shared/protocol";

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
import { api, ApiError } from "../../lib/api";
import { navigate } from "../../App";
import { Logo, Spinner } from "../../components/ui";
import CreateRoom from "./CreateRoom";
import RoomLive from "./RoomLive";

export interface RoomSummary {
  id: string;
  token: string;
  name: string;
  venue: string;
  status: RoomStatus;
  scheduledAt: string | null;
  seekers: number;
  hiders: number;
  seekerCapacity: number;
  hiderCapacity: number;
  hidersRemaining: number;
  outcome: string | null;
}

export const STATUS_LABEL: Record<RoomStatus, [string, string]> = {
  SCHEDULED: ["Waiting for players", "dot-ok"],
  REGISTRATION_OPEN: ["Waiting for players", "dot-ok"],
  WAITING: ["Waiting for players", "dot-ok"],
  COUNTDOWN: ["Countdown", "dot-ok"],
  LIVE: ["Live", "dot-ok"],
  PAUSED: ["Paused", "dot-warn"],
  COMPLETED: ["Completed", "dot-off"],
  ARCHIVED: ["Archived", "dot-off"],
};

export default function AdminApp({ path }: { path: string }) {
  const [authed, setAuthed] = useState<boolean | null>(null);

  useEffect(() => {
    api("/api/admin/me")
      .then(() => setAuthed(true))
      .catch(() => setAuthed(false));
  }, []);

  if (authed === null) return <main className="screen"><Spinner /></main>;
  if (!authed) return <Login onDone={() => setAuthed(true)} />;

  const room = path.match(/^\/admin\/room\/([0-9a-f-]{36})/);
  if (room) return <RoomLive id={room[1]} />;
  if (path.startsWith("/admin/new")) return <CreateRoom />;
  return <Dashboard onSignOut={() => setAuthed(false)} />;
}

function Login({ onDone }: { onDone: () => void }) {
  const [pw, setPw] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api("/api/admin/login", { body: { password: pw } });
      onDone();
    } catch (x) {
      setErr(x instanceof ApiError ? x.message : "Couldn't reach the server.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="screen">
      <div className="mt-10"><Logo size={34} /></div>
      <div className="eyebrow mt-3 text-center">Organiser</div>
      <form onSubmit={submit} className="mt-10 flex flex-col gap-4">
        <label className="field">
          <span>Admin password</span>
          <input className="input" type="password" autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} autoFocus />
        </label>
        {err && <div className="err-box"><span className="text-err">●</span><span>{err}</span></div>}
        <button className="btn btn-primary" disabled={!pw || busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <div className="flex-1" />
      <button className="btn btn-ghost btn-sm" onClick={() => navigate("/")}>Back</button>
    </main>
  );
}

function Dashboard({ onSignOut }: { onSignOut: () => void }) {
  const [rooms, setRooms] = useState<RoomSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const load = () =>
      api<{ rooms: RoomSummary[] }>("/api/admin/rooms")
        .then((r) => setRooms(r.rooms))
        .catch((e) => setErr(e.message));
    load();
    const t = window.setInterval(load, 10_000);
    return () => window.clearInterval(t);
  }, []);

  const signOut = async () => {
    await api("/api/admin/logout", { method: "POST" }).catch(() => {});
    onSignOut();
  };

  const list = rooms ?? [];
  const k = (pred: (r: RoomSummary) => boolean) => list.filter(pred).length;
  const groups: [string, RoomSummary[]][] = [
    ["Active games", list.filter((r) => ["COUNTDOWN", "LIVE", "PAUSED"].includes(r.status))],
    ["Waiting for players", list.filter((r) => ["SCHEDULED", "REGISTRATION_OPEN", "WAITING"].includes(r.status))],
    ["Completed", list.filter((r) => r.status === "COMPLETED")],
    ["Archived", list.filter((r) => r.status === "ARCHIVED")],
  ];

  return (
    <main className="screen" style={{ maxWidth: 720 }}>
      <div className="flex items-center justify-between">
        <div>
          <div className="eyebrow">Organiser</div>
          <div className="h1 text-[22px]">Your games</div>
        </div>
        <button className="pill" onClick={signOut}>Sign out</button>
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        <div className="kpi"><div className="v">{k((r) => ["COUNTDOWN", "LIVE", "PAUSED"].includes(r.status))}</div><div className="k">Active</div></div>
        <div className="kpi"><div className="v">{k((r) => ["SCHEDULED", "REGISTRATION_OPEN", "WAITING"].includes(r.status))}</div><div className="k">Waiting</div></div>
        <div className="kpi"><div className="v">{list.filter((r) => r.status !== "ARCHIVED").reduce((s, r) => s + r.seekers + r.hiders, 0)}</div><div className="k">Participants</div></div>
      </div>
      <button className="btn btn-primary mt-4" onClick={() => navigate("/admin/new")}>+ Create game</button>
      {err && <div className="err-box mt-4"><span className="text-err">●</span><span>{err}</span></div>}
      {!rooms && !err && <Spinner />}
      {rooms && rooms.length === 0 && <p className="sub mt-8 text-center">No games yet. Create your first one.</p>}
      {groups.map(([title, rs]) =>
        rs.length === 0 ? null : (
          <section key={title} className="mt-6">
            <div className="eyebrow mb-2">{title}</div>
            <div className="flex flex-col gap-2.5">
              {rs.map((r) => (
                <button key={r.id} className="card text-left" onClick={() => navigate(`/admin/room/${r.id}`)}>
                  <div className="flex items-center justify-between gap-2">
                    <div className="truncate font-bold">{r.name}</div>
                    <span className="pill flex-none"><span className={`dot ${STATUS_LABEL[r.status][1]}`} />{STATUS_LABEL[r.status][0]}</span>
                  </div>
                  <div className="sub mt-1 text-[13px]">
                    {r.scheduledAt ? new Date(r.scheduledAt).toLocaleString([], { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + " · " : ""}
                    {r.seekers}/{r.seekerCapacity} {S.many} · {r.hiders}/{r.hiderCapacity} {H.many}
                  </div>
                </button>
              ))}
            </div>
          </section>
        ),
      )}
    </main>
  );
}
