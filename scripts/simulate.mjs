// End-to-end acceptance run against a live server (local dev or deployed).
// Usage: node scripts/simulate.mjs [baseUrl] [seekers] [hiders]
// Admin password comes from HS_ADMIN_PASSWORD or ADMIN_PASSWORD.local.txt.
import { readFileSync } from "node:fs";

const BASE = (process.argv[2] ?? "http://localhost:5173").replace(/\/$/, "");
const NS = Number(process.argv[3] ?? 20);
const NH = Number(process.argv[4] ?? 20);
const PASSWORD =
  process.env.HS_ADMIN_PASSWORD ??
  readFileSync(new URL("../ADMIN_PASSWORD.local.txt", import.meta.url), "utf8").match(/:\s*(\S+)/)[1];

const CENTER = { lat: 19.027, lng: 72.8383 };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// metres → degrees offset near CENTER
const off = (dn, de) => ({ lat: CENTER.lat + dn / 110540, lng: CENTER.lng + de / (111320 * Math.cos((CENTER.lat * Math.PI) / 180)) });

let cookie = "";
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
}

async function http(path, { method, body, admin } = {}) {
  const res = await fetch(BASE + path, {
    method: method ?? (body ? "POST" : "GET"),
    headers: { ...(body ? { "content-type": "application/json" } : {}), ...(admin ? { cookie, origin: BASE } : { origin: BASE }) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const sc = res.headers.get("set-cookie");
  if (sc) cookie = sc.split(";")[0];
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}
const admin = (path, opts = {}) => http(path, { ...opts, admin: true });
const action = (id, a, extra = {}) => admin(`/api/admin/rooms/${id}/action`, { body: { action: a, ...extra } });

class Client {
  constructor(token, join) {
    Object.assign(this, join);
    this.token = token;
    this.msgs = [];
    this.state = null;
    this.snaps = 0;
    this.lastSnap = null;
    this.waiters = [];
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(`${BASE.replace(/^http/, "ws")}/ws/play/${this.token}`);
      this.ws = ws;
      ws.onopen = () => ws.send(JSON.stringify({ type: "AUTH", session: this.session }));
      ws.onerror = (e) => reject(new Error(`WebSocket error for ${this.alias}: ${e.message ?? e.type}`));
      ws.onclose = (e) => { if (!this.state) reject(new Error(`WebSocket closed before auth for ${this.alias}: ${e.code} ${e.reason}`)); };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        this.msgs.push(m);
        if (m.type === "ROOM_STATE") {
          this.state = m;
          resolve();
        }
        // Real phones answer "where are you right now?" with a fresh reading; so do the simulated ones.
        if (m.type === "LOCATE_NOW" && this.pos && !this.silent) this.loc(this.pos, this.acc ?? 5);
        if (m.type === "LOCATION_SNAPSHOT") {
          this.snaps++;
          this.lastSnap = m;
        }
        for (const w of [...this.waiters]) if (w.pred(m)) { this.waiters.splice(this.waiters.indexOf(w), 1); w.res(m); }
      };
    });
  }
  waitFor(pred, ms = 5000) {
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error("timeout")), ms);
      this.waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
    });
  }
  send(m) { this.ws.send(JSON.stringify(m)); }
  loc(p, acc = this.acc ?? 5) { this.pos = p; this.send({ type: "LOCATION_UPDATE", lat: p.lat, lng: p.lng, acc, ageMs: 200, seq: Date.now() + Math.random() }); }
  capture(requestId = crypto.randomUUID()) {
    this.send({ type: "CAPTURE_ATTEMPT", requestId, lat: this.pos.lat, lng: this.pos.lng, acc: 5, ageMs: 100 });
    return this.waitFor((m) => (m.type === "CAPTURE_SUCCESS" || m.type === "CAPTURE_FAILED") && m.requestId === requestId);
  }
  close() { this.ws?.close(); }
}

async function main() {
  console.log(`Target ${BASE} · ${NS} Seekers + ${NH} Hiders\n`);
  const t0 = Date.now();

  check("Wrong admin password rejected", (await http("/api/admin/login", { body: { password: "nope-nope" } })).status === 401);
  check("Admin login", (await http("/api/admin/login", { body: { password: PASSWORD } })).status === 200);

  const cfg = {
    name: `Sim ${new Date().toISOString().slice(11, 19)}`,
    venue: "Simulator",
    seekerCapacity: NS,
    hiderCapacity: NH,
    centerLat: CENTER.lat,
    centerLng: CENTER.lng,
    boundaryRadiusM: 500,
    captureRadiusM: 5,
    durationSeconds: 120,
    countdownSeconds: 3,
    freshnessSeconds: 8,
    maxAccuracyM: 30,
  };
  const created = await admin("/api/admin/rooms", { body: cfg });
  check("Room created with two codes", created.status === 200 && created.data.seekerCode && created.data.hiderCode);
  const { id, token, seekerCode, hiderCode } = created.data;

  check("Game is joinable straight after creation (no registration step)", (await http(`/api/join/${token}`)).data?.registrationOpen === true);

  // Wrong code / role switch
  const wrong = await http(`/api/join/${token}`, { body: { role: "SEEKER", code: hiderCode } });
  check("Hider code rejected for Seeker role", wrong.status === 400 && wrong.data.message.startsWith("That code doesn't match this role"));
  // join all players in parallel
  const joins = await Promise.all([
    ...Array.from({ length: NS }, () => http(`/api/join/${token}`, { body: { role: "SEEKER", code: seekerCode } })),
    ...Array.from({ length: NH }, () => http(`/api/join/${token}`, { body: { role: "HIDER", code: hiderCode.toLowerCase() } })),
  ]);
  const okJoins = joins.filter((j) => j.status === 200);
  const failedJoins = joins.filter((j) => j.status !== 200);
  if (failedJoins.length) console.log("   join failures:", JSON.stringify(failedJoins.slice(0, 3)));
  check(`${NS} Seekers + ${NH} Hiders joined`, okJoins.length === NS + NH, `${okJoins.length} ok`);
  const aliases = new Set(okJoins.map((j) => j.data.alias));
  check("Aliases unique", aliases.size === okJoins.length, `${aliases.size} unique`);
  check("Over-capacity join rejected", (await http(`/api/join/${token}`, { body: { role: "HIDER", code: hiderCode } })).data?.error === "full");

  // Capacity edits
  check("Capacity below joined count rejected", (await admin(`/api/admin/rooms/${id}`, { method: "PATCH", body: { seekerCapacity: NS - 1 } })).status === 400);
  const info1 = await http(`/api/join/${token}`);
  await admin(`/api/admin/rooms/${id}`, { method: "PATCH", body: { name: cfg.name + " (edited)", seekerCapacity: Math.min(30, NS + 1) } });
  const info2 = await http(`/api/join/${token}`);
  check("Same QR link still works after room edit", info1.status === 200 && info2.status === 200 && info2.data.name.endsWith("(edited)"));

  // Regenerate hider code: old one dies
  await action(id, "close_registration");
  await action(id, "open_registration");
  const regen = await admin(`/api/admin/rooms/${id}/codes`, { body: { role: "HIDER" } });
  check("Old code invalid after regeneration", (await http(`/api/join/${token}`, { body: { role: "HIDER", code: hiderCode } })).data?.error === "wrong_code" && !!regen.data.code);

  const seekers = okJoins.filter((j) => j.data.role === "SEEKER").map((j) => new Client(token, j.data));
  const hiders = okJoins.filter((j) => j.data.role === "HIDER").map((j) => new Client(token, j.data));
  await Promise.all([...seekers, ...hiders].map((c) => c.connect()));
  check("All players connected over WebSocket", [...seekers, ...hiders].every((c) => c.state?.me?.alias === c.alias));

  // Start → countdown → live
  const startAt = Date.now();
  await action(id, "start");
  await hiders[0].waitFor((m) => m.type === "ROOM_STATE" && m.clock.status === "LIVE", 8000);
  check("Countdown then LIVE", Date.now() - startAt >= 2500, `${Date.now() - startAt} ms`);

  // Place everyone: hiders on a ring 100–400 m out, seekers 200 m+ away from any hider.
  hiders.forEach((h, i) => h.loc(off(Math.cos(i) * (100 + i * 12), Math.sin(i) * (100 + i * 12))));
  seekers.forEach((s, i) => (i >= 1 && i <= 4) || (i >= 7 && i <= 11) ? null : s.loc(off(-450 + i * 3, 450)));
  // Police 7–10 start ~30 m from the Chors used in the field-bug tests (walking, not teleporting).
  for (let i = 7; i <= 11; i++) { const h = hiders[i + 3]; seekers[i].loc({ lat: h.pos.lat + 30 / 110540, lng: h.pos.lng }); }
  // Seekers 1–4 start ~40 m from the Hiders they'll later walk up to (no teleporting: the server rejects that).
  const near40 = (h) => ({ lat: h.pos.lat + 40 / 110540, lng: h.pos.lng });
  seekers[1].loc(near40(hiders[0]));
  seekers[2].loc(near40(hiders[0]));
  seekers[3].loc(near40(hiders[2]));
  seekers[4].loc(near40(hiders[3]));
  const ticker = setInterval(() => {
    hiders.forEach((h) => !h.quiet && h.state?.me?.status === "ACTIVE" && h.loc(h.pos));
    seekers.forEach((s) => s.loc({ lat: s.pos.lat + 0.000005, lng: s.pos.lng }));
  }, 3000);

  await sleep(3800);
  const snap = hiders[1].lastSnap;
  check("Hider receives Seeker snapshot", !!snap && snap.seekers.length === NS, snap ? `${snap.seekers.length} seekers` : "none");
  const hiderIds = new Set(hiders.map((h) => h.playerId));
  check("Snapshot contains no Hider coordinates", !!snap && snap.seekers.every((s) => !hiderIds.has(s.id)));
  check("Seekers receive no location snapshots", seekers.every((s) => s.snaps === 0));
  const seekerRaw = seekers.flatMap((s) => s.msgs).map((m) => JSON.stringify(m));
  check("No Hider lat/lng ever sent to a Seeker", !seekerRaw.some((m) => hiders.some((h) => m.includes(String(h.pos.lat.toFixed(5))))));

  // Out of range
  const miss = await seekers[0].capture();
  check("Out-of-range capture fails", miss.type === "CAPTURE_FAILED" && miss.reason === "no_hider_nearby", miss.message);

  // Two seekers race for the same hider
  const target = hiders[0];
  const a = seekers[1], b = seekers[2];
  a.loc({ lat: target.pos.lat + 2 / 110540, lng: target.pos.lng });
  b.loc({ lat: target.pos.lat - 3 / 110540, lng: target.pos.lng });
  await sleep(200);
  const [ra, rb] = await Promise.all([a.capture(), b.capture()]);
  for (const r of [ra, rb]) if (r.type === "CAPTURE_FAILED") console.log("   race reply:", r.reason);
  const wins = [ra, rb].filter((r) => r.type === "CAPTURE_SUCCESS");
  check("Valid capture succeeds", wins.length >= 1, wins.map((w) => `${w.hiderAlias} @ ${w.distanceM} m`).join(","));
  check("Simultaneous attempts capture the Hider once", wins.filter((w) => w.hiderAlias === target.alias).length === 1);
  await sleep(300);
  check(
    "Captured Hider is told it's eliminated",
    target.msgs.some((m) => m.type === "PLAYER_CAPTURED") && target.state.me.status === "CAPTURED",
  );

  // Idempotency: same requestId twice gives the same answer, count unchanged
  const c2 = seekers[3];
  const t2 = hiders[2];
  c2.loc({ lat: t2.pos.lat, lng: t2.pos.lng + 4 / 111320 });
  await sleep(100);
  const rid = crypto.randomUUID();
  const r1 = await c2.capture(rid);
  await sleep(1600);
  const r2 = await c2.capture(rid);
  check("Duplicate request is idempotent", r1.type === "CAPTURE_SUCCESS" && r2.type === "CAPTURE_SUCCESS" && c2.state.me.captures === 1, `captures=${c2.state.me.captures}`);

  await sleep(3200);
  const after = hiders[5].lastSnap;
  check("Snapshots still only carry Seekers", after.seekers.length === NS);

  // ---- The field bug: catches must use positions taken AFTER the tap, and never beyond 5 m ----
  const nm = (h, dn, de = 0) => ({ lat: h.pos.lat + dn / 110540, lng: h.pos.lng + de / (111320 * Math.cos((h.pos.lat * Math.PI) / 180)) });
  // (a) Chor was 2 m away, stopped reporting for 2 s while walking 15 m away. Server's last position is 2 m.
  {
    const pol = seekers[7], chor = hiders[10];
    chor.quiet = true; // its phone stops reporting (e.g. GPS lag)
    chor.loc(chor.pos);
    pol.loc(nm(chor, 2));
    await sleep(2000);
    chor.pos = nm(chor, -13); // now 15 m from the Police; the server only learns this if it asks
    pol.loc(pol.pos);
    const r = await pol.capture();
    chor.quiet = false;
    check("Chor who walked 15 m away before the tap is NOT caught", r.type === "CAPTURE_FAILED", r.message ?? r.hiderAlias);
  }
  // (b) Chor 1.5 m away; server's last reading for them is 2 s old and 20 m off. Fresh reading must win.
  {
    const pol = seekers[8], chor = hiders[11];
    const real = chor.pos;
    chor.quiet = true;
    chor.loc(nm(chor, 20)); // old, wrong position
    chor.pos = real;
    pol.loc(nm(chor, 1.5));
    await sleep(2000);
    pol.loc(pol.pos);
    const r = await pol.capture();
    chor.quiet = false;
    check("Chor standing 1.5 m away IS caught (fresh reading beats old one)", r.type === "CAPTURE_SUCCESS" && r.distanceM <= 5, r.message ?? `${r.distanceM} m`);
  }
  // (b2) Both phones reporting every second (normal play): the answer must be near-instant.
  {
    const pol = seekers[11], chor = hiders[14];
    pol.loc({ lat: chor.pos.lat + 30 / 110540, lng: chor.pos.lng });
    await sleep(1200);
    pol.loc({ lat: chor.pos.lat + 2.5 / 110540, lng: chor.pos.lng });
    chor.loc(chor.pos);
    await sleep(150);
    const t0 = Date.now();
    const r = await pol.capture();
    const ms = Date.now() - t0;
    check("Catch with fresh readings is answered instantly (< 1 s, no waiting)", r.type === "CAPTURE_SUCCESS" && ms < 1000, `${ms} ms, ${r.distanceM ?? r.message} m`);
  }
  // (c) Chor 7 m away: over the 5 m limit.
  {
    const pol = seekers[9], chor = hiders[12];
    pol.loc(nm(chor, 30));
    await sleep(1600);
    pol.loc(nm(chor, 7));
    await sleep(300);
    const r = await pol.capture();
    check("Chor 7 m away is NOT caught (5 m limit)", r.type === "CAPTURE_FAILED" && r.reason === "no_hider_nearby", r.message);
  }
  // (d) Chor 2 m away with weak GPS: refused with an honest reason, not "nobody near".
  {
    const pol = seekers[10], chor = hiders[13];
    pol.loc(nm(chor, 30));
    await sleep(1600);
    chor.acc = 40; // worse than this game's ±30 m limit
    chor.loc(chor.pos); // the phone reports its weak reading
    pol.loc(nm(chor, 2));
    await sleep(300);
    const r = await pol.capture();
    check("Weak Chor GPS gives an honest 'GPS too weak' reason", r.type === "CAPTURE_FAILED" && r.reason === "target_poor_accuracy", JSON.stringify(r));
    chor.acc = 5;
  }
  const missLog = (await admin(`/api/admin/rooms/${id}`)).data.events.filter((e) => e.type === "CATCH_MISSED");
  check("Missed catches are logged for the admin with distances", missLog.length >= 2, missLog[0]?.detail);

  // Pause
  const st1 = (await admin(`/api/admin/rooms/${id}`)).data;
  await action(id, "pause");
  const p1 = (await admin(`/api/admin/rooms/${id}`)).data.clock.remainingMs;
  await sleep(1500);
  const p2 = (await admin(`/api/admin/rooms/${id}`)).data.clock.remainingMs;
  check("Pause freezes the timer", p1 === p2, `${p1} vs ${p2}`);
  const c3 = seekers[4];
  c3.loc({ lat: hiders[3].pos.lat, lng: hiders[3].pos.lng });
  const paused = await c3.capture();
  check("Pause disables capture", paused.type === "CAPTURE_FAILED" && paused.reason === "not_live");
  await action(id, "resume");
  await sleep(300);
  const resumed = await c3.capture();
  check("Resume restores capture", resumed.type === "CAPTURE_SUCCESS", resumed.message ?? resumed.hiderAlias);

  // Reverse capture with audit
  const capList = (await admin(`/api/admin/rooms/${id}`)).data.captures.filter((c) => c.status === "SUCCESS");
  const rev = await action(id, "reverse_capture", { captureId: capList[0].id, reason: "sim test" });
  const st2 = (await admin(`/api/admin/rooms/${id}`)).data;
  check("Admin reverses a capture with an audit event", rev.status === 200 && st2.events.some((e) => e.type === "CAPTURE_REVERSED" && e.detail.includes("sim test")));

  // Reconnect restores session
  const r = seekers[5];
  r.close();
  const again = new Client(token, { session: r.session, playerId: r.playerId, alias: r.alias, role: r.role });
  await again.connect();
  check("Reconnect restores player session and state", again.state.me.alias === r.alias && again.state.clock.status === "LIVE");
  seekers[5] = again;
  again.pos = r.pos;

  // Stale marker: one seeker stops sending; age should grow in snapshots
  const quiet = seekers[6];
  const keep = quiet.pos;
  quiet.loc = () => {};
  await sleep(11_500);
  const st = hiders[7].lastSnap.seekers.find((s) => s.id === quiet.playerId);
  check("Silent Seeker shows growing location age (client marks stale)", !!st && st.ageMs > 9_000, st ? `${st.ageMs} ms` : "missing");
  void keep;

  // End
  clearInterval(ticker);
  const endP = hiders[8].waitFor((m) => m.type === "ROOM_STATE" && m.clock.status === "COMPLETED", 5000);
  await action(id, "end", { reason: "sim done" });
  const end = await endP;
  check("Results list every Chor's outcome", end.results.hiders?.length === hiders.length && end.results.hiders.filter((h) => h.caught).length === end.results.hidersCaptured);
  check("End game produces results", !!end.results && end.results.outcome === "ENDED_BY_ADMIN", `${end.results.hidersCaptured} captured / ${end.results.hidersSurvived} survived`);
  const lb = end.results.leaderboard;
  check("Leaderboard sorted by captures", lb.every((x, i) => i === 0 || lb[i - 1].captures >= x.captures));
  // Location ignored after end
  hiders[9].loc(off(0, 0));
  await sleep(300);
  const fin = (await admin(`/api/admin/rooms/${id}`)).data;
  check("Tracking stopped after end", fin.players.every((p) => p.lastLocationAgeMs === null));

  check("Joining closed once the game has been played", (await http(`/api/join/${token}`, { body: { role: "HIDER", code: regen.data.code } })).data?.error === "registration_closed");
  [...seekers, ...hiders].forEach((c) => c.close());

  // A 20+20 game can start with just one player on each side.
  const small = (await admin("/api/admin/rooms", { body: { ...cfg, name: "Sim small", seekerCapacity: 20, hiderCapacity: 20, countdownSeconds: 0 } })).data;
  check("Start refused with nobody in the room", (await action(small.id, "start")).status === 400);
  await http(`/api/join/${small.token}`, { body: { role: "SEEKER", code: small.seekerCode } });
  check("Start refused with only one side present", (await action(small.id, "start")).status === 400);
  await http(`/api/join/${small.token}`, { body: { role: "HIDER", code: small.hiderCode } });
  const st1p1 = await action(small.id, "start");
  check("Game starts with 1 Police + 1 Chor out of 20+20", st1p1.status === 200 && (await admin(`/api/admin/rooms/${small.id}`)).data.clock.status === "LIVE");
  await action(small.id, "end");
  await action(small.id, "archive");
  await action(id, "archive");
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
