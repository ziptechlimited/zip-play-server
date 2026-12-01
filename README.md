# ZipPlay server

Room server for ZipPlay by ZipTech, and the **master copy** of everything the apps share: game engines, content decks and the fixtures that keep the Dart port honest.

ZipPlay is three standalone projects: `server/` (this one), `client/` (React web app) and `mobile/` (Flutter). Each has its own repo, and they are meant to sit side by side in one folder.

## Run

```bash
npm install
cp envexample.txt .env      # optional; defaults work locally (loaded automatically if present)
npm run dev                 # http://localhost:4000 (memory only unless MONGODB_URI is set)
npm test                    # engines, content censoring, parity fixtures, sockets, MongoDB restart persistence
npm run build && npm start  # production bundle (dist/index.js), as Render runs it
```

**Deploying:** see [DEPLOY.md](DEPLOY.md). It covers Render (`render.yaml`), MongoDB Atlas, Vercel for the website, and mobile release builds.

## What lives here

| Path | What |
|---|---|
| `src/` | Express + Socket.IO room server (`rooms.ts` holds the logic, `sockets.ts` the wiring) |
| `src/shared/engine/` | Pure game engines: host games (`timedTeams`, `deck`, `toolkit`), room games (`room/`), watch-mode builder (`mirror.ts`), wire protocol (`room/protocol.ts`) |
| `content/` | `games.json`, hand-written `decks/*.json`, and the built `bundle.json` |
| `fixtures/` | `cases/`: engine parity fixtures; `views/`: real server payloads for the Dart models |
| `scripts/` | `build-content.ts`, `gen-fixtures.ts`, `sync.mjs` |

## Accounts, plays, likes and recommendations

- **Host accounts:** email + password, bcrypt hashes, JWT; `src/auth.ts`. They're only needed to open a **public room**. Admins are the emails in `ADMIN_EMAILS`.
- **Stats:** `src/stats.ts`.
  - The server records every online game start itself.
  - The apps queue one-phone and Local Play games and 👍/👎 ratings, then POST them to `/stats/events` when online.
  - Only an anonymous device id is stored: no names, no typed text. One device counts at most 5 plays of a game per day.
- **Recommendations:** `GET /stats/recommendations?group=` ranks the games a group can play, cached for 5 minutes. The ranking blends recent plays (30-day half-life), likes (with other groups' votes used until a group has its own), and the catalog's default order, which wins until there's data.
- **Admin:** `GET /admin/stats?days=` and `/admin/reports`, shown at `/admin` on the website.
- **Moderation:**
  - Clean rooms (Office, Church, public, or Clean chosen) mask profanity in everything typed (`src/shared/engine/moderation.ts`).
  - Players can report each other. In public rooms, 2–3 separate reports remove a player automatically.

## Shared code: change it here, then sync

The client and mobile apps carry **copies** of the shared code:

| Copy | In |
|---|---|
| `src/shared/engine` + `content/bundle.json` | `client/src/shared/` |
| `content/bundle.json` | `mobile/assets/content/` |
| `fixtures/cases` + `fixtures/views` | `mobile/test/fixtures/` |

After changing an engine, a deck or a fixture:

```bash
npm run content      # if you edited decks: validate + rebuild bundle.json
npm run sounds       # if you changed scripts/gen-sounds.ts: regenerate content/sounds/*.wav
npm run fixtures     # if you changed engine behaviour on purpose: regenerate fixtures + recorded views
npm test
npm run sync         # copy into ../client and ../mobile (stamps a fingerprint)
npm run sync:check   # anytime: is every copy up to date?
```

Each copy has a `SYNCED.json` fingerprint. The client's `npm test`/`npm run build` and mobile's `flutter test` fail if their copy was edited by hand.

If a change alters engine behaviour, update the Dart port in `mobile/lib/engine/` until `flutter test` passes again. That includes the room games in `mobile/lib/engine/room/` (Local Play runs them on the host phone) and the room manager in `mobile/lib/local/local_room.dart`, which mirrors `src/rooms.ts`.

## Protocol version

`PROTOCOL_VERSION` / `MIN_PROTOCOL` in `src/shared/engine/room/protocol.ts`. Clients send `v` when they create, join or resume a room. Bump `PROTOCOL_VERSION` for changes older apps can't handle. Raise `MIN_PROTOCOL` to turn old apps away with an "update ZipPlay" message. Phone apps in the wild lag behind the server, so prefer additive changes.

## Content rules

| Group | Tiers allowed |
|---|---|
| Friends, Campus | Clean, Regular, After Dark (18+ confirmation) |
| Office, Church | Clean only |
| Public rooms (Phase 4) | Clean only |

The server caps every room's tier to its group, and filters room-game cards before a game starts.

### Editing cards

Decks look like `{ id, game, title, groups, defaults, cards }`. Use `sections` to give a set of cards shared defaults, such as a Truth or Dare `kind` or an Imposter category. Unknown keys are rejected, so a misplaced `tier` can't silently become Clean. Card IDs are a hash of the text.

## Settings (`.env`)

`PORT`, `CORS_ORIGINS` (web origins allowed to connect; `*` allowed for preview addresses; **required in production**), `PUBLIC_WEB_URL`, `MONGODB_URI` (rooms, accounts, plays and likes; pending room changes are flushed on shutdown), `JWT_SECRET` (**required in production**), `ADMIN_EMAILS`, `MAX_PLAYERS` and `MAX_PUBLIC_PLAYERS` (default 20). See `envexample.txt`.
