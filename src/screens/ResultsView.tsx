import { ROLE_NAME, fmtClock, type MeInfo, type Results } from "../../shared/protocol";

const S = ROLE_NAME.SEEKER;
const H = ROLE_NAME.HIDER;
import { fmtTime } from "../components/ui";

const TITLE: Record<Results["outcome"], [string, string]> = {
  SEEKERS_WIN: [S.upper, "WINS"],
  HIDERS_WIN: [`${H.upper}S`, "WIN"],
  ENDED_BY_ADMIN: ["ENDED BY", "ADMIN"],
};

export default function ResultsView({ results, me, embedded }: { results: Results; me?: MeInfo | null; embedded?: boolean }) {
  const [a, b] = TITLE[results.outcome];
  const top = results.leaderboard[0];
  const mine = me
    ? me.role === "SEEKER"
      ? `${me.captures} capture${me.captures === 1 ? "" : "s"} · rank #${results.leaderboard.findIndex((r) => r.id === me.id) + 1 || "–"}`
      : me.status === "CAPTURED"
        ? `Captured${me.capturedBy ? ` by ${me.capturedBy}` : ""} at ${fmtTime(me.capturedAt)}`
        : "You escaped!"
    : null;
  const sub =
    results.outcome === "HIDERS_WIN"
      ? `${results.hidersSurvived} ${results.hidersSurvived === 1 ? H.one : H.many} escaped till the end`
      : results.outcome === "SEEKERS_WIN"
        ? `Every ${H.one} was caught`
        : "No winner declared";

  const inner = (
    <>
      <div className="py-4 text-center" style={{ background: "radial-gradient(circle at 50% 30%, rgba(53,191,255,.25), transparent 65%)" }}>
        <div className="eyebrow">Game over · {fmtClock(results.durationMs)} played</div>
        <div className="num mt-2" style={{ fontSize: 54, lineHeight: 0.95 }}>
          {a}
          <br />
          {b}
        </div>
        <div className="sub mt-1.5">{sub}</div>
      </div>
      {mine && (
        <div className="card mb-2.5 text-center">
          <span className="sub">You ({me!.alias}): </span>
          <b>{mine}</b>
        </div>
      )}
      <div className="grid grid-cols-2 gap-2.5">
        <div className="card">
          <div className="num text-[32px] leading-none">{results.hidersCaptured}</div>
          <div className="sub mt-0.5 text-xs">{H.many} caught</div>
        </div>
        <div className="card">
          <div className="num text-[32px] leading-none">{results.hidersSurvived}</div>
          <div className="sub mt-0.5 text-xs">{H.many} escaped</div>
        </div>
      </div>
      {top && top.captures > 0 && (
        <div className="card mt-2.5 flex items-center gap-3" style={{ borderColor: "rgba(53,191,255,.45)" }}>
          <span className="text-2xl" aria-hidden>🏆</span>
          <div>
            <div className="sub text-xs">Top {S.one}</div>
            <div className="font-bold">
              {top.alias} · {top.captures} capture{top.captures === 1 ? "" : "s"}
            </div>
          </div>
        </div>
      )}
      <div className="eyebrow mb-1 mt-5">{S.one} leaderboard</div>
      <div>
        {results.leaderboard.map((r, i) => (
          <div key={r.id} className="row-line grid grid-cols-[26px_1fr_auto] items-center gap-2 py-2.5 text-sm" style={me?.id === r.id ? { color: "var(--color-cyan)" } : undefined}>
            <span className="num text-muted">{i + 1}</span>
            <span className="truncate">{r.alias}</span>
            <span className="num text-xl">{r.captures}</span>
          </div>
        ))}
      </div>
      {results.hiders?.length ? (
        <>
          <div className="eyebrow mb-1 mt-5">{H.one} results</div>
          {results.hiders.map((h, i) => (
            <div
              key={i}
              className="row-line grid grid-cols-[1fr_auto] items-center gap-2 py-2.5 text-sm"
              style={me?.alias === h.alias ? { color: "var(--color-cyan)" } : undefined}
            >
              <span className="min-w-0">
                <span className="block truncate font-semibold">{h.alias}</span>
                {h.caught && <span className="sub block text-[11px]">Caught by {h.caughtBy} · {fmtTime(h.at)}</span>}
              </span>
              <span className="pill" style={{ color: h.caught ? "var(--color-err)" : "var(--color-ok)" }}>
                {h.caught ? "Caught" : "Escaped"}
              </span>
            </div>
          ))}
        </>
      ) : (
        results.survivors.length > 0 && (
          <>
            <div className="eyebrow mb-1 mt-5">Escaped</div>
            <div className="sub">{results.survivors.join(", ")}</div>
          </>
        )
      )}
      {results.captures.length > 0 && (
        <>
          <div className="eyebrow mb-1 mt-5">Capture history</div>
          {results.captures.map((c, i) => (
            <div key={i} className="row-line flex justify-between gap-3 py-2 text-[13px]">
              <span className="truncate">
                <b>{c.seeker}</b> <span className="sub">caught</span> <b>{c.hider}</b>
              </span>
              <span className="sub flex-none">{fmtTime(c.at)}</span>
            </div>
          ))}
        </>
      )}
    </>
  );
  if (embedded) return <div>{inner}</div>;
  return <main className="screen">{inner}</main>;
}
