// DEV / DEMO ONLY: joins bot Seekers to a room and walks them around so you can watch the Hider map.
// Usage: node scripts/bots.mjs <baseUrl> <inviteToken> <seekerCode> [count=4] [centerLat] [centerLng]
const [BASE = "http://localhost:5173", TOKEN, CODE, N = "4", LAT = "19.027", LNG = "72.8383"] = process.argv.slice(2);
if (!TOKEN || !CODE) {
  console.error("Usage: node scripts/bots.mjs <baseUrl> <inviteToken> <seekerCode> [count] [lat] [lng]");
  process.exit(1);
}
const C = { lat: Number(LAT), lng: Number(LNG) };
const toDeg = (dn, de) => ({ lat: C.lat + dn / 110540, lng: C.lng + de / (111320 * Math.cos((C.lat * Math.PI) / 180)) });

for (let i = 0; i < Number(N); i++) {
  const res = await fetch(`${BASE}/api/join/${TOKEN}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ role: "SEEKER", code: CODE }),
  });
  const j = await res.json();
  if (!res.ok) {
    console.error("join failed:", j.message);
    process.exit(1);
  }
  console.log(`bot ${j.alias} joined`);
  const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws/play/${TOKEN}`);
  // Each bot walks a slow circle (~1.4 m/s) of a different radius around the centre.
  const r = 60 + i * 45;
  let a = (i * Math.PI) / 2;
  ws.onopen = () => ws.send(JSON.stringify({ type: "AUTH", session: j.session }));
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "ROOM_STATE" && m.clock.status === "COMPLETED") process.exit(0);
  };
  setInterval(() => {
    a += (1.4 * 3) / r;
    const p = toDeg(Math.cos(a) * r, Math.sin(a) * r);
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: "LOCATION_UPDATE", lat: p.lat, lng: p.lng, acc: 6, ageMs: 150, seq: Date.now() }));
  }, 3000);
}
