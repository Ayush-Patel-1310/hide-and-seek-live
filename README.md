# Hide & Seek Live

**A real-world game of Police and Chor for up to 60 people, played on phones with live GPS. Scan a QR code, pick a side, run.**

No app to install and no account. Chors see the Police moving on a live map. Police get a catch button and no map. An organiser runs the game from a phone.

## The product problem

Group games outdoors break down in three places: joining takes too long, nobody agrees who was caught, and players worry about sharing their location. Most of the decisions here answer one of those.

| Decision | Why | What it costs |
|---|---|---|
| **Web page, not an app** | A crowd can join from one QR code. An install step would lose people. | The browser stops GPS when the phone locks |
| **Privacy enforced on the server** | Police never receive any coordinates. Hiding a dot in the interface isn't privacy, because anyone can read the data. | The catch button can't show who is close |
| **The server decides every catch** | Two people tapping together can't both catch the same player | Needs a live connection |
| **A miss says nothing about distance** | Otherwise players would tap repeatedly to find people | Feels less helpful in the moment |
| **Say when location is stale** | A wrong dot shown with confidence is worse than an honest "last seen" | More states to design |
| **Built for ₹0 running cost** | A community game has no budget | Tied to free-plan limits |

## Architecture

```mermaid
flowchart LR
  P[Police phones] <-->|WebSocket| R[One Durable Object per game]
  C[Chor phones] <-->|WebSocket| R
  O[Organiser] <--> R
  R --> D[(SQLite: players, catches, events)]
```

- Cloudflare Workers with SQLite-backed Durable Objects. One object handles one event at a time, so catches can't race.
- Live positions stay in memory and are cleared when the game ends. They are never written to the database.
- React, Vite, Tailwind and MapLibre with OpenFreeMap tiles.

```
worker/    routing, admin sign-in, game rooms, catch rules
shared/    message contract, distance maths, limits
src/       player screens, map, organiser panel
scripts/   simulated players and acceptance checks
```

## Run it

```bash
npm install
node scripts/hash-password.mjs "choose-a-password" > .dev.vars
npm run dev                       # http://localhost:5173, organiser panel at /admin
```

In a second terminal, run the acceptance checks with simulated players (20 a side by default):

```bash
HS_ADMIN_PASSWORD="choose-a-password" npm run simulate
```

They cover wrong codes, over-capacity, simultaneous catches, repeated requests, pause and resume, reconnects, stale locations, and that no Chor coordinate ever reaches a Police phone.

To deploy, set `ADMIN_PASSWORD_HASH` and `SESSION_SECRET` with `npm run wrangler -- secret put <NAME>`, then `npm run deploy`.

## Limits

- Phone GPS is typically accurate to several metres and worse near buildings, so some catches are arguable.
- Location apps that fake GPS can still cheat. Impossible jumps are ignored and logged.
- No excluded zones yet, and one shared organiser password.
- The simulator covers rules and capacity, not how real phones behave outdoors.

Built by [Ayush Patel](https://ayushpatel.co.in) with Claude Code.
