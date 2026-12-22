import { Logo, RadarHero } from "../components/ui";
import { navigate } from "../App";

export default function Home() {
  return (
    <main className="screen">
      <div className="eyebrow mt-6 text-center">Real-world multiplayer</div>
      <RadarHero />
      <Logo />
      <p className="sub mx-auto mt-5 max-w-xs text-center">
        Scan the QR code your organiser shared to join a game. No sign-up, no app download.
      </p>
      <div className="flex-1" />
      <div className="card text-center">
        <div className="font-semibold">Got a link instead?</div>
        <div className="sub mt-1 text-[13px]">Open it on this phone and you'll land straight in the game.</div>
      </div>
      <button className="btn btn-ghost btn-sm mt-3" onClick={() => navigate("/admin")}>
        Organiser sign in
      </button>
    </main>
  );
}
