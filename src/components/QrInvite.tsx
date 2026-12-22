import { useEffect, useState } from "react";
import QRCode from "qrcode";
import { ROLE_NAME, type Role } from "../../shared/protocol";

/** One invitation link per game. Players pick their side after scanning, then enter that side's code. */
export function inviteUrl(token: string) {
  return `${location.origin}/join/${token}`;
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export default function QrInvite({
  token,
  codes,
  roomName,
  onRegenerate,
}: {
  token: string;
  codes: Partial<Record<Role, string>>;
  roomName: string;
  onRegenerate?: (role: Role) => void;
}) {
  const url = inviteUrl(token);
  const [png, setPng] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    QRCode.toDataURL(url, { margin: 1, width: 720, errorCorrectionLevel: "M", color: { dark: "#05080D", light: "#FFFFFF" } }).then(setPng);
  }, [url]);

  const flash = (what: string) => {
    setCopied(what);
    window.setTimeout(() => setCopied(null), 1500);
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="card flex flex-col items-center p-4 text-center">
        <div className="eyebrow">Game QR · same for everyone</div>
        <div className="mt-3 w-[220px] max-w-full overflow-hidden rounded-2xl bg-white p-2.5">
          {png && <img src={png} alt="Game invitation QR code" className="block h-auto w-full" />}
        </div>
        <div className="mt-3 flex flex-wrap justify-center gap-1.5">
          <button className="pill" onClick={async () => (await copy(url)) && flash("link")}>
            {copied === "link" ? "Copied" : "Copy link"}
          </button>
          {png && (
            <a className="pill" href={png} download={`${roomName.replace(/[^\w-]+/g, "_")}_QR.png`}>
              Download QR
            </a>
          )}
        </div>
      </div>

      {(["SEEKER", "HIDER"] as Role[]).map((role) => {
        const code = codes[role] ?? null;
        return (
          <div key={role} className="card flex items-center justify-between gap-3 p-3.5">
            <div className="min-w-0">
              <div className="eyebrow" style={role === "HIDER" ? { color: "#c9d6e3" } : undefined}>
                {ROLE_NAME[role].one} code
              </div>
              <div className="num mt-1 text-[28px] leading-none tracking-[0.12em]">{code ?? "••••••"}</div>
              {!code && <div className="sub mt-1 text-[11px]">Hidden. Tap “New code” to issue one.</div>}
            </div>
            <div className="flex flex-none flex-col gap-1.5">
              {code && (
                <button className="pill" onClick={async () => (await copy(code)) && flash(role)}>
                  {copied === role ? "Copied" : "Copy"}
                </button>
              )}
              {onRegenerate && (
                <button className="pill" style={{ color: "var(--color-warn)" }} onClick={() => onRegenerate(role)}>
                  New code
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
