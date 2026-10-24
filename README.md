# Backend

Express 5 + TypeScript API on the **Bun** runtime, with PostgreSQL (**Drizzle ORM**) and **Redis**
(Bun's built-in client), for the Deal Empire card game. It exposes `GET /health`, player
accounts (email and password, and Google) under `/api/v1/auth` built on
[Better Auth](https://www.better-auth.com), and game HTTP under `/api/v1`: rooms, puzzles (the
tutorial and the Daily Deal), Coin tables, the wallet, daily rewards, progression, match history
and replays, and avatars, plus a WebSocket gateway for live rooms and matches.

## API

`GET /health`

| Situation                                 | Status | Body                                                                   |
| ----------------------------------------- | ------ | ---------------------------------------------------------------------- |
| PostgreSQL, Redis, and the gateway answer | 200    | `{"status":"ok","database":"ok","redis":"ok","gateway":"ok"}`          |
| Any one is down                           | 503    | `{"status":"degraded","database":"ok","redis":"error","gateway":"ok"}` |
| Graceful shutdown in progress             | 503    | `{"status":"shutting_down",…}`                                         |

Each dependency is pinged in parallel with a 2-second timeout. `gateway` is the WebSocket
gateway: `error` once it has stopped or when its Redis pub/sub subscriber can't answer a ping
(a failed subscription is retried on the next check). Failure details are logged, never
returned. Any other route returns `404` with the standard error body:
`{"error":{"code":"NOT_FOUND","message":"…","requestId":"…"}}`. Every response carries `X-Request-Id`.

### Accounts (`/api/v1/auth`)

Browsers reach these routes through the Frontend's `/api` proxy, so the session cookie
(`deal-empire.session_token`, HttpOnly) is first-party on the site's origin. Better Auth checks
the `Origin` of every state-changing request against `CORS_ORIGINS`.

Every non-GET request under `/api/v1` (auth included) also passes an origin check
(`src/middleware/origin-check.ts`): a request with an `Origin` outside `CORS_ORIGINS`, or a
browser request with no `Origin` but `Sec-Fetch-Site: cross-site`, gets `403 FORBIDDEN`. The
native app sends no `Origin`, so it passes. The path is matched case-insensitively (`/API/V1` is
checked too).

**Client IP.** Every request's client IP is resolved once (`src/middleware/client-ip.ts`) and
both the HTTP limiter and Better Auth's limiter key on it; Better Auth reads only the internal
header the server sets (`x-deal-empire-client-ip`, overwritten on every request, so a client
can't supply it) and never parses forwarded headers itself. The source, logged at startup:
`AUTH_IP_HEADER` when set (a CDN's single-IP header such as `cf-connecting-ip` or
`fly-client-ip`; only set it when the API is reachable only through that CDN); else
`X-Forwarded-For` when `TRUST_PROXY_HOPS` is above 0, trusting that many hops or, when
`TRUSTED_PROXY_CIDRS` lists them, exactly those proxy ranges; else the socket address.

The mobile app (`Application`) calls the API directly. Better Auth's Expo plugin
(`@better-auth/expo`) lets it keep the session cookie in the device keychain and send it as a
`Cookie` header on game routes too. Its deep-link scheme `dealempire://` is a trusted origin, and
outside production so are Expo Go's `exp://` links, so password-reset and Google redirects can
return to the app.

| Endpoint                                    | What it does                                                                                                                                                                                                                                                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/auth/providers`                | `{"emailPassword":true,"social":["google"]}`: the sign-in options turned on                                                                                                                                                                                                              |
| `POST /api/v1/auth/sign-up/email`           | `{name,email,password,callbackURL?}`; creates the account, signs the player in, and emails a verification link                                                                                                                                                                           |
| `POST /api/v1/auth/sign-in/email`           | `{email,password}`; `401 INVALID_EMAIL_OR_PASSWORD` on a mismatch                                                                                                                                                                                                                        |
| `POST /api/v1/auth/sign-in/social`          | `{provider:"google",callbackURL}`; returns the provider's consent URL                                                                                                                                                                                                                    |
| `GET`/`POST /api/v1/auth/callback/:id`      | OAuth provider callback; sets the session cookie and redirects to `callbackURL`                                                                                                                                                                                                          |
| `POST /api/v1/auth/request-password-reset`  | `{email,redirectTo}`; same answer whether or not the account exists; needs a Turnstile token when on; at most `auth.resetsPerEmailPerHour` (3) emails per address an hour                                                                                                                |
| `POST /api/v1/auth/send-verification-email` | `{email,callbackURL?}`; sends the verification link again (rate-limited like password resets)                                                                                                                                                                                            |
| `GET /api/v1/auth/verify-email`             | `?token=&callbackURL=`: the emailed link; marks the email verified and redirects to `callbackURL` (default `/`)                                                                                                                                                                          |
| `POST /api/v1/auth/reset-password`          | `{newPassword,token}`; revokes every session of that player                                                                                                                                                                                                                              |
| `GET /api/v1/auth/get-session`              | The signed-in player and session, or `null`                                                                                                                                                                                                                                              |
| `POST /api/v1/auth/sign-out`                | Ends the current session                                                                                                                                                                                                                                                                 |
| `GET /api/v1/auth/expo-authorization-proxy` | The Expo app's OAuth hop; `400 VALIDATION_ERROR` (standard body) unless `authorizationURL` is `https://accounts.google.com/…`                                                                                                                                                            |
| `POST /api/v1/auth/update-user`             | `{name?, image?}`; renames the signed-in player (1 to 32 characters, spaces tidied), else `400 INVALID_DISPLAY_NAME`; `image` may only be `null` or the player's own `/api/v1/avatars/<id>.<ext>?v=<10 hex>` path, else `400 INVALID_IMAGE` (upload with `/me/avatar/upload` + complete) |

These routes (except `/providers`) answer with Better Auth's own error body,
`{"code":"INVALID_EMAIL_OR_PASSWORD","message":"…"}`, not the standard one above. Every auth
route is rate-limited per IP and path in Redis (`auth:rate-limit:*`) by `auth.rateLimit` in
`platform_config` (`{ default, signIn, signUp, passwordReset }`, each `{ window: seconds, max }`;
defaults 10 s/100, 10 s/3, 10 s/3, 60 s/3, Better Auth's own). `signIn` also covers
`/change-password` and `/change-email`; `passwordReset` covers `/request-password-reset`. The
rule is read on every request, so a change applies within the config cache (no restart). Over
the limit returns `429` with Better Auth's body and an `X-Retry-After` header.
Passwords are hashed with scrypt; Google tokens are encrypted at rest. A Google sign-in never
joins an existing password account with the same email (it gets `account_not_linked`).

**Email.** Auth mail (verify + password reset) goes through Resend (`RESEND_API_KEY`). Sign-up
emails a verification link (Better Auth `emailVerification`, `sendOnSignUp`, link valid 1 hour)
but still signs the player straight in. Sign-up also records optional `newsletterConsent`
(unchecked by default; marketing only when the player opts in). `session.user.emailVerified`
says where they stand; Google accounts arrive verified. Unverified players can play free rooms,
the tutorial, and the Daily Deal (XP and streaks still count), but Coin tables and free Coin
grants (Comeback, daily login, match milestones, Daily Deal Coins) answer `403 EMAIL_NOT_VERIFIED`
(Daily Deal solves pay `reward.coins: 0`). Signing up with an email that already exists still
answers `422 USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`: Better Auth only gives a generic answer when
auto sign-in is off, which would change sign-up for everyone.

**Profile photos.** `users.image` is written only by the server: `/me/avatar/upload` + complete (or `DELETE /me/avatar`), or
a Google photo (`https://lh3.googleusercontent.com/…`) on a Google sign-up. A sign-up body's
`image` is dropped, and `update-user` refuses anything but `null` or the player's own avatar path.

**Session end.** Signing out, revoking a session, or resetting a password closes every WebSocket
the player has open, on every instance (close code `4001`; a client still signed in elsewhere
reconnects with a new ticket).

### Game (`/api/v1`, plus a WebSocket gateway on `WS_PORT`)

| Endpoint                          | What it does                                                                                                                                                                                                                                                        |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/catalogue`           | All 106 cards and 10 districts with names, values, and `art` keys (ETag, 5 min cache): each property has its own face (`art` is its id, e.g. `prop-harbor-lane-lantern-pier`); copies of other cards share one (`action-veto`, `money-1`)                           |
| `GET /api/v1/app/status`          | `{ minClientVersion, featureFlags }` from `platform_config`                                                                                                                                                                                                         |
| `GET /api/v1/me`                  | The signed-in player: `{ player: { id, name, image, emailVerified } }`                                                                                                                                                                                              |
| `POST /api/v1/me/avatar/upload`   | `{ contentType }` (`image/jpeg`\|`png`\|`webp`) → `{ uploadUrl, headers, key, maxBytes: 10485760 }`. With object storage, `uploadUrl` is an S3 presigned PUT; locally it is `PUT /me/avatar/raw`                                                                    |
| `PUT /api/v1/me/avatar/raw`       | Local storage only: raw image bytes (≤ 10 MB) with the `Content-Type` and `X-Upload-Key` from `/upload`                                                                                                                                                             |
| `POST /api/v1/me/avatar/complete` | `{ key }` from `/upload` → `{ image }`: `/api/v1/avatars/<userId>.webp?v=<hash>`. Re-encodes to WebP ≤ 512 px (EXIF dropped) under `<userId>/avatar/`, sets `users.image`                                                                                           |
| `DELETE /api/v1/me/avatar`        | Clears `users.image` and removes the photo → `{ image: null }`                                                                                                                                                                                                      |
| `GET /api/v1/avatars/:file`       | Serves `userId.webp` (or an older `.jpg`/`.png`) from Neon Object Storage (`AVATAR_BUCKET`); `public, max-age=31536000, immutable` only when `?v=` is the current version, else `no-cache`; `Cross-Origin-Resource-Policy: cross-origin` so other sites may show it |
| `GET /api/v1/rooms/options`       | Room choices from `platform_config` (time limits, turn timers, sizes, win goal, bot levels), plus `requireReady` and `emotes: { options, cooldownMs }`                                                                                                              |
| `POST /api/v1/rooms`              | `{ settings }` → `201 { room }`; validated against the options above; `settings.visibility` is `private` (default, code only) or `public`; `setsToWin` (2, 3, 4) and `cashToWin` (10, 15, 20 M) set the win goal                                                    |
| `GET /api/v1/rooms/public`        | `{ rooms: [{ code, host: { name, image }, seats: { taken, max, bots }, timeLimit, turnSeconds, teams, setsToWin, cashToWin, createdAt }] }`: open public lobbies (newest first, up to `rooms.publicListSize`, default 30; works signed out)                         |
| `GET /api/v1/rooms/:code`         | `{ room, summary }`: `room` (seats, player ids, settings) only for a signed-in player seated in it, else `null`; `summary` is the `GET /rooms/public` entry shape for anyone; `404 ROOM_NOT_FOUND`                                                                  |
| `POST /api/v1/realtime/ticket`    | `{ ticket, url, expiresInSeconds: 30 }`: a single-use ticket for `url` (`/ws?ticket=`)                                                                                                                                                                              |
| `GET /api/v1/me/stats`            | `{ stats }`: matches, wins, streaks, sets, best net worth, steals, Vetoes, collected, last 10 matches                                                                                                                                                               |
| `GET /api/v1/me/wallet`           | `{ wallet: { coins, shields, comeback: { available, coins, below } } }`: Coins and No-Coin-Loss Shields, summed from `currency_ledger`, and whether the Comeback grant is open                                                                                      |
| `POST /api/v1/me/wallet/comeback` | Claims the Comeback grant → `{ wallet }`; `403 EMAIL_NOT_VERIFIED` for an unverified email; `409 CONFLICT` unless the balance is under `below` and it wasn't claimed today (UTC)                                                                                    |

### Tutorial and Daily Deal (`/api/v1`)

Both are **puzzles**: a fixed table where you have one turn to reach a goal (`win`,
`collect { amount }`, `completeSets { count }`, `bank { amount }`, or `steal`). Bots answer any
prompt you open (Vetoes, payments); ending your turn before the goal fails the puzzle.

| Endpoint                          | What it does                                                                                                                                                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/tutorial`            | `{ lessons: [{ id, kind, title, brief, goal, hints }] }`, in teaching order (public, 5 min cache)                                                                                                                                             |
| `GET /api/v1/daily`               | `{ daily: { day, number, resetsAt, puzzle, attempts: { used, max }, solved, solvedAttempt, solvedMs, line, rewards, streak, coinsEarned, reward } }`; works signed out                                                                        |
| `GET /api/v1/daily/leaderboard`   | `{ day, solvers, entries: [{ rank, name, image, attempts, ms, coins, you }], me }`: the top 5 solvers (`daily.leaderboardSize`), fewest attempts then fastest; `me` is the caller's own row and rank when they solved but aren't in the top 5 |
| `POST /api/v1/puzzles`            | `{ kind: "tutorial", lessonId }` or `{ kind: "daily" }` → `201 { session, game }`; a Daily Deal start returns the day's session still in play (same `id`, no attempt used), else uses an attempt (`409 CONFLICT` when none are left)          |
| `POST /api/v1/puzzles/:id/intent` | `{ intent }` → `{ session, game }`; an illegal move is `422 ILLEGAL_MOVE`                                                                                                                                                                     |

`session` is `{ id, status: "playing" | "solved" | "failed", attempt, moves, puzzle, reward, guide }` and `game`
has the same shape as the WebSocket `game.state`, so clients reuse their table. The Daily Deal
is the same for everyone on a UTC day: the server plays seeded Shark-bot matches and keeps a
winning turn whose line still wins against the puzzle's bot replies. Attempts and solves are in
`daily_results`; `daily.attempts`, `daily.firstDay`, `daily.leaderboardSize`, and
`daily.rewards`, `daily.streak` are in `platform_config`. Sessions live in Redis (`puzzle:{id}`, 2 hours).

Each day's puzzle is built once for the whole fleet (`src/modules/puzzles/puzzles.daily.ts`): an
instance takes the build lock (`daily:puzzle:{day}:lock`, `SET NX`, 2 min), builds, and stores it
in `daily:puzzle:{day}` (4 days; `{ puzzle: null }` if no seed made one); the others poll for it,
and build it themselves (same seeds, same puzzle) if the lock holder hasn't finished in 15 s or
Redis is down. The build tries one seed at a time (each a few ms to ~30 ms) and yields to the
event loop between them, so requests keep flowing. Every instance warms today's and tomorrow's
puzzle at startup and hourly and keeps the last 4 days in memory.

**Guide.** In the tutorial, `session.guide` is `{ intent, say, step, steps }`: the lesson's next
scripted move that is legal right now (exactly as it appears in `game.legal`) and the coach's
line for it, so clients can highlight the card and choice to tap. It is null in the Daily Deal
and once a lesson ends.

**Coins** (`src/modules/puzzles/puzzles.rewards.ts`). The first solve of the day pays:

- **Base** for the attempts used that day (not the session's own number, so an earlier session
  can't solve at a better rate): `daily.rewards.attempts` (default 3,000 / 2,000 / 1,000).
- **Speed bonus**: up to `speedBonus` (1,000), in full at `fullSpeedSeconds` (30 s) or faster,
  shrinking evenly to 0 at `noSpeedSeconds` (5 min), rounded down to 10.
- **Streak**: the `daily.streak` timeline slot for today's streak (consecutive solved UTC days;
  default 250, 500, 750 + Shield, 1,000, 1,500, 2,000, 5,000 + Shield), repeating after day 7.
  Missing a day starts it over.

`rewards` in `GET /daily` is `{ attempts, speedBonus, fullSpeedSeconds, noSpeedSeconds }`;
`streak` is `{ current, solvedToday, timeline: [{ day, coins, shield, status }] }` with status
`claimed`, `earned` (today), `today` (solve to claim), or `upcoming`; `reward` (and the winning
move's `session.reward`) is `{ base, speed, streak, shield, streakDay, coins }`. The payout and
the solve are one transaction, and `currency_ledger` (append-only; unique on player, currency,
reason, reference) makes each grant pay out once.

**No-Coin-Loss Shield** (`currency` `shield` in the ledger). When a player loses a Coin table,
one Shield is used and their entry comes back (`coinTable.shieldRefund`); without a Shield the
entry stays in the pot. Leaving forfeits: a seat a bot finished (Away, or the player left) gets
no refund and keeps its Shield.

### Coin tables (`/api/v1`)

| Endpoint                           | What it does                                                                                                                                                                          |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/coin-tables`          | `{ enabled, tiers: [{ id, name, entry }], formats: [{ id, label, players, teams, timeLimit }] }` from `platform_config`; works signed out                                             |
| `GET /api/v1/coin-tables/queue`    | `{ queue }`: `{ status: "idle" }`, `{ status: "waiting", tier, format, joinedAt, waiting, players }`, or `{ status: "matched", tier, format, roomCode }`                              |
| `POST /api/v1/coin-tables/queue`   | `{ tier, format }` → `{ queue }`; `403 EMAIL_NOT_VERIFIED` for an unverified email, `409 NOT_ENOUGH_COINS` when the entry is more than the balance, `409 COIN_TABLES_OFF` when closed |
| `DELETE /api/v1/coin-tables/queue` | Leaves the queue → `{ queue: { status: "idle" } }` (a matched player stays in their match)                                                                                            |

Players queue per tier and size (`coin:queue:{tier}:{format}`, a Redis sorted set by join time;
tickets in `coin:ticket:{playerId}`, `coinTables.ticketTtlSeconds`, default 30 min; each player's rating in the `coin:rating:{tier}:{format}`
hash). Joining or polling tries to seat a table: one Lua script drops players whose ticket has
expired, then, oldest first, takes the first player who can fill a table with players who fit,
in join order, and removes them atomically. Two players fit when their ratings differ by at most
`coinTables.ratingWindow.points` (default 150), widened by `growthPerSecond` (default 5) for each
second the longer-waiting one has queued, and they've shared fewer than `coinTables.pairCapPerHour`
(default 3) tables in the last `coinTables.pairWindowSeconds` (default an hour; `coin:pair:{a}:{b}`,
a sorted set of match times expiring after that window, written once a table actually starts). When everyone fits, the longest-waiting players
are seated, as before; the window keeps widening, so nobody waits forever on rating alone. In
4x Teams, the split of the four players whose team rating sums are closest goes A, B, A, B.
Every entry is
taken in one database transaction (`coinTable.entry`); if anyone can no longer afford it,
nothing is taken, they leave the queue, and the rest go back. The matched players get a private
room with `room.coinTable = { tier, format, entry, pot }`, the format's time limit and teams,
and the match starts at once; clients see `matched` and open `/room/{roomCode}`. When it ends,
the pot goes to the winners still at the table (split evenly in Teams, any remainder to the
higher-ranked winner; Away seats never collect, so the best-placed seat still playing takes it),
losers with a Shield get their entry back, and the room is marked `finished` (no rematch). If
setting up the room fails before the match starts, every entry is refunded (`coinTable.void`).
Every payout (winners' shares, Shield refunds, or a void refund) is one database transaction
(`wallet.payout`), and each row is unique per player, currency, reason, and match, so a failed
payout writes nothing and settling the same match again pays nobody twice.

**Skill rating** (`coin_table_ratings`, one row per player per rated match, unique on both; the
latest row is the current rating, `coinTables.rating.initial`, default 1,200, before the first).
After the payout, each finished Coin table moves ratings once by Elo with K =
`coinTables.rating.kFactor` (default 32): pairwise against every opponent and averaged over them
(winners first, then standings; Away seats tie for last), or, in Teams, by team average against
team average. A rating failure is logged and never blocks a payout. Players who run low can claim the Comeback grant
(`wallet.comeback`, default 200 Coins once a UTC day while the balance is under 100).

### Daily rewards (`/api/v1`)

| Endpoint                              | What it does                                                                                                                                                                                    |
| ------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/v1/me/daily-rewards`        | `{ rewards: { day, resetsAt, login: { coins, claimed }, matches: { played, milestones: [{ matches, coins, claimed, ready }] }, ready } }` for today (UTC); `ready` counts what can be collected |
| `POST /api/v1/me/daily-rewards/claim` | `{ kind: "login" }` or `{ kind: "matches", matches }` → `{ coins, rewards }`; `403 EMAIL_NOT_VERIFIED` for an unverified email; `409 CONFLICT` if already collected or not reached yet          |

A login bonus (`rewards.dailyLogin`, default 200 Coins) once per UTC day, and Coins for finishing
3, 5, 7 and 10 matches in a day (`rewards.dailyMatches`, default 1,000 / 3,000 / 5,000 / 10,000). A match
counts only when it had two or more people (`matches.human_seats`) and the player's seat wasn't
Away at the end (`match_players.away`); bot-only tables don't count. Matches are counted from
`match_players.ended_at` (index `match_players_user_ended_idx`); grants go to `currency_ledger`
as `daily.login` (reference: the day) and `daily.matches` (reference: `day:matches`), so each pays
once.

### Progression (`/api/v1`)

| Endpoint                          | What it does                                                                                                                                                                                                                                     |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/v1/me/progress`         | `{ progress: { level, xp, floor, next, step, maxLevel, road: [{ level, coins, milestone }], achievements, pinned, maxPins, rank: { trophies, floor, tier, next } } }`; `road` is the next 12 levels; `maxPins` is `progress.maxPins` (default 3) |
| `PUT /api/v1/me/pins`             | `{ pinned: [achievementId] }` (up to `maxPins` earned) → `{ pinned }`                                                                                                                                                                            |
| `GET /api/v1/me/missions`         | `{ missions: { daily, weekly, rerollAvailable, resetsAt } }`; each mission is `{ period, slot, id, title, progress, target, coins, completed, claimed }`                                                                                         |
| `POST /api/v1/me/missions/claim`  | `{ period, slot }` → `{ coins, missions }`; `409 CONFLICT` if it isn't finished or is already claimed                                                                                                                                            |
| `POST /api/v1/me/missions/reroll` | `{ slot }` → `{ missions }`: swaps one unfinished daily mission, once a day                                                                                                                                                                      |
| `GET /api/v1/me/likes`            | `{ likes: { given: [playerId], remaining } }` for today                                                                                                                                                                                          |
| `POST /api/v1/players/:id/like`   | → `{ likes }`; once per player a day, `players.likesPerDay` a day (`409 CONFLICT` past it), never yourself                                                                                                                                       |
| `GET /api/v1/players/:id`         | `{ profile: { player, level, xp, matches, wins, bestStreak, biggestPot, favouriteDistrict, likes, medals, achievementsEarned, rank: { trophies, floor, tier, next } } }`; works signed out                                                       |

Every finished match (`progress.recordMatch`, from the match's `onFinished`) and every Daily Deal
solve feeds one idempotent transaction (`xp_ledger` is unique on player, reason, reference). A
seat a bot finished (Away, or the player left) earns its player nothing from that match:

- **XP** (`progress.xp`): finishing, winning, each completed set, steal, and Veto, capped per
  match; a Daily Deal solve adds `dailyDeal`.
- **Levels** (`progress.levels`): level _n_ needs `firstStepXp + stepGrowthXp × (n − 1)` more XP;
  each level up pays `coinsPerLevel × level` Coins (`level.reward`), more at the milestones.
- **Counters** (`player_counters`): matches, wins, sets, districts, steals, Vetoes, rent, Coin
  table wins, Daily Deals, likes. **Achievements** (`progress.achievements`) read them; each has
  three tiers (Bronze, Silver, Gold) that pay Coins once (`achievement`), and hidden ones show
  only once earned.
- **Rank trophies** (`ranks.trophies`, `ranks.tiers`): every finished match adds trophies
  (finish +5, win +30, Coin-table win +40, loss −15). Tiers are Bronze 0, Silver 400, Gold
  1,000, Diamond 2,000 and Legend 3,500; reaching one pays its Coins once (`rank.tier`) and makes
  it your floor, so you never drop below it. `progress.rank` and `profile.rank` are
  `{ trophies, floor, tier, next }`: `floor` is the trophy minimum of the best tier reached, and
  `tier` and `next` are `{ id, name, min, coins }` (`next` is `null` at the top tier).
- **Missions** (`progress.missions`): three daily and one weekly (ISO week) per player, picked
  deterministically from the pool for that period. They advance from the same counters; Coins are
  paid on claim (`mission`). A reroll takes a per-player advisory lock, so two at once use the
  day's one reroll once.

Every player has an account (email and password, or Google); there is no guest play. Sessions
are cached in a signed cookie for 30 s (Better Auth `cookieCache`), so most signed-in requests
skip the session query; a revoked session can keep working over HTTP for up to 30 s. Signed-in
routes return `401 UNAUTHORIZED` without a session. When `TURNSTILE_SECRET_KEY` is set, email
sign-up, log-in, and reset requests (`/sign-up/email`, `/sign-in/email`,
`/request-password-reset`) need a Cloudflare Turnstile token in the
`x-captcha-response` header (Better Auth's captcha plugin): a missing token is `400
MISSING_RESPONSE`, a rejected one `403 VERIFICATION_FAILED`.

**WebSocket** (`PUBLIC_WS_URL`, derived from `PUBLIC_URL` as `ws(s)://…/ws`): the ticket authenticates the
connection and the `Origin` must be in `CORS_ORIGINS`. Messages are JSON, validated with Zod
(`src/realtime/protocol.ts`), and each connection's messages run in order. Each connection may
send `realtime.messagesPerSecond` (a token bucket: `rate` 5 a second, `burst` 20) and have at
most `realtime.maxQueuedMessages` (20) waiting; going over either closes it with code `1008`. The
gateway offers
per-message deflate (`permessage-deflate`): browsers and React Native negotiate it automatically
and get compressed frames; a client that doesn't offer it gets plain ones.

- Client → server: `room.join { code }`, `room.leave`, `room.addBot { level }`,
  `room.removeSeat { seat }`, `room.moveSeat { seat, team, swapWith? }` (Teams: put a seat on
  team 0 or 1, swapping with `swapWith` when that team is full), `room.settings { settings }`,
  `room.start` (host only for the last five; in Teams each team needs two seats, and seats are
  reordered A, B, A, B at the start), `room.ready { ready: boolean }`, `game.emote { emote }`,
  `intent { intent }` (the engine's `Intent`), `back` ("I'm back" after being Away), `ping`.
- Server → client: `room.state { room }` (each `room.seats[]` has `ready: boolean`);
  `room.kicked { code }` (the host removed you; you're out of the room's updates);
  `game.emote { seat, emote }`; `game.state { matchId, view, legal, events, moments, seats, startedAt, deadlines }` with that seat's view, its legal moves (including `moveWild` / `moveUpgrade`, each one play, while plays remain), and the events it may see (in Teams, `view.players[mate].hand` and the teammate's drawn cards are included; opponents' hands never are); `error { code, message }`; `pong`.
- `moments` are the batch's big table moments (empty on snapshots): `takeover { seat, targetSeat, district }`,
  `vetoWar { seat, targetSeat, vetoes }`, `bigRent { seat, amount, payers }`, `setComplete { seat, district }`,
  `revenge { seat, targetSeat }`, `powerTurn { seat, sets }`, `comeback { seat }`.

**Lobby rules.** People join unready and bots are always ready. With `rooms.requireReady` on
(default), `room.start` fails with `PLAYERS_NOT_READY` ("Waiting for Rosa and Kai to get
ready") until every person but the host has sent `room.ready { ready: true }`; the host counts
as ready. Any settings change, and returning to the lobby after a match, unreadies everyone.
`room.removeSeat` on a person is a kick: they get `room.kicked`, and joining that room again
is refused for `rooms.kickBlockSeconds` (default 6 h; Redis set `room:{code}:kicked`).

**Joining.** `room.join` answers every refusal (no such room, full, already started, or kicked)
with the same `error { code: "ROOM_UNAVAILABLE", message: "That room isn't available. Check the
code and try again." }`, so codes can't be probed. A player gets `realtime.failedJoinsPerMinute`
(10) failed joins per minute (`realtime:join-failures:{playerId}`); after that every `room.join`
answers `RATE_LIMITED` until the minute ends. `game.emote` takes an id from `emotes.options` (default `gg`, `nice`,
`oops`, `wow`, `thinking`, `laugh`) from a seated player, at most once per
`emotes.cooldownMs` (default 3 s) per player and room (`emote:cooldown:{code}:{playerId}`);
otherwise `VALIDATION_ERROR`, `FORBIDDEN`, or `RATE_LIMITED`.

**Free rooms.** Every room that isn't a Coin table is free, with no daily limit. It starts once
it has `rooms.playerCounts.min` seats (default 2, bots included; Teams 2v2 needs exactly 4), up
to the room's `maxPlayers`, with any number of people.

Public rooms are indexed in a Redis sorted set (`rooms:public`, by creation time); a room stays
listed only while it is public, in the lobby, and has a free seat. A player whose lobby socket
closes and doesn't reconnect within `rooms.lobbyGraceSeconds` (default 15 s) loses their seat
(clients also send `room.leave` when they leave the room screen), and a lobby with no people left
is deleted at once. Each read drops entries older than the room TTL (6 h) and removes closed rooms
in one batch.

Live matches are JSON in Redis (`match:{id}`, compare-and-set on `version`). The event log is not
in that record: each save appends the batch's events to the list `match:{id}:log` in the same Lua
script as the compare-and-set (a lost race appends nothing; 24 h TTL like the record), so a move
rewrites only the small state document. Matches saved before the list existed keep their old
events in the record's `log` field, read first.

Timers (turn, prompt, match clock, bot moves, seat hold) are a Redis sorted set (`game:timers`)
polled every 250 ms. A poll leases due timers in one Lua script: they move to
`game:timers:leased` until `game.timerWorker.leaseSeconds` (default 30) from now, and are removed
once handled (acked). A timer whose handler fails or whose instance dies is put back when its lease
runs out and fires again (handlers are idempotent: a stale timer changes nothing). Each instance
handles up to `game.timerWorker.concurrency` (default 8) matches at once, one match's timers in
order. A turn
timer that runs out plays the turn; after `game.awayAfterIdleTurns` missed turns (or
`game.seatHoldSeconds` disconnected) the seat goes Away and a bot plays it until "I'm back".
Finished matches are written to `matches`, `match_players` (with each seat's steals, Vetoes,
and Mynt collected), and `match_events` (every engine event in order, read from the log list with
`LRANGE`, for replays and stats),
and the room returns to the lobby for a rematch.

**Several instances.** Each gateway keeps its own sockets and delivers room updates
(`room.state`, `game.state`, `game.emote`, `room.kicked`) to them at once, then publishes the
update on the Redis channel `realtime:rooms` (`{ from: instanceId, event }`, the room code
inside `event`). Every other instance listens on its own subscriber connection and delivers to
its sockets in that room; a message from itself is skipped, so one instance behaves exactly as
before. A subscriber that reconnects subscribes again. Known gap: the lobby grace only sees
reconnects to the same instance.

### Match history and replays (`/api/v1`)

Signed in only (`401 UNAUTHORIZED` otherwise). Only players who sat in a match can see it; anyone
else, an unknown id, or a malformed id gets `404 NOT_FOUND` (`"Match not found"`).

| Endpoint                         | What it does                                                                             |
| -------------------------------- | ---------------------------------------------------------------------------------------- |
| `GET /api/v1/me/matches`         | `?limit=&before=` → `{ matches: [MatchSummary], nextBefore }`, newest first (`no-store`) |
| `GET /api/v1/matches/:id`        | `{ match: MatchDetail }` (`no-store`)                                                    |
| `GET /api/v1/matches/:id/events` | `{ events: [{ seq, at, event }] }` in `seq` order, for replays (`private, max-age=3600`) |

`limit` defaults to `matches.pageSize.default` (20) and is capped at `matches.pageSize.max` (50);
below 1 is `400 VALIDATION_ERROR`. `nextBefore` is an opaque cursor (`null` on the last page); pass
it back as `before` (anything else is `400 VALIDATION_ERROR`). Ties on finish time are ordered by id.

```ts
MatchSummary = {
    id: string; roomCode: string;
    kind: "coinTable" | "publicRoom" | "privateRoom";
    teams: boolean; winReason: "goal" | "timeUp";
    startedAt: string; finishedAt: string; durationSeconds: number; turns: number; // ISO times
    you: { seat: number; won: boolean; place: number };
    coinTable: { entry: number; net: number } | null; // your entry and net Coins; null in rooms
    players: MatchPlayer[]; // by seat
};
MatchPlayer = {
    seat: number; playerId: string | null; name: string; isBot: boolean;
    team: 0 | 1 | null; won: boolean; place: number; netWorth: number; completeSets: number;
};
MatchDetail = Omit<MatchSummary, "players"> & {
    settings: {
        maxPlayers: number | null; timeLimit: "10m" | "15m" | "untilWin" | null;
        turnSeconds: number | null; responseSeconds: number | null;
        setsToWin: number | null; cashToWin: number | null;
        teams: boolean; visibility: "public" | "private";
    };
    players: (MatchPlayer & { bank: number; steals: number; vetoes: number; collected: number })[];
};
```

`place` is 1 for every winner (a shared time-up win or a Teams pair); the rest follow by net
worth, then complete sets, then bank. `playerId` is null for bots and deleted accounts. `team` is
set only in 4-seat Teams matches (seats alternate A, B, A, B). Settings fields a match was saved
without are `null`. `event` is the engine's `EngineEvent` (the WebSocket `game.state` events), as
the viewer saw it live: other seats' `cards.drawn` have `cardIds: []` (a Teams partner's stay).

### Rate limits

Every HTTP request except `GET /health` counts against two fixed one-minute windows in Redis, and
going over either one is refused:

1. **Overall:** `rate:http:player:{id}` when signed in, else `rate:http:ip:{ip}`, limited by
   `rateLimit.playerPerMinute` (600) or `rateLimit.ipPerMinute` (300).
2. **Per route:** `rate:http:route:{METHOD} {path}:{client}`, where `{client}` is a SHA-256 of the
   IP and `User-Agent`, and ids, file names, and any six-character segment that could be a room
   code (letters or digits, any case, except our own route words such as `avatar` or `public`)
   become `:id` (`GET /api/v1/matches/:id`, `GET /api/v1/rooms/:id`). `rateLimit.routePerMinute` sets the default (120) and per-route
   overrides (`POST /api/v1/puzzles/:id/intent` 240, `GET /api/v1/avatars/:id` 600,
   `POST /api/v1/me/avatar/upload` 10, `POST /api/v1/realtime/ticket` 30).

Over a limit returns `429` with a `Retry-After` header (seconds, readable cross-origin) and the
standard body:

```json
{
    "error": {
        "code": "RATE_LIMITED",
        "message": "Too many requests; try again in 42 seconds",
        "requestId": "…"
    }
}
```

If Redis is unreachable, requests are let through and a warning is logged. Behind a proxy, set
`AUTH_IP_HEADER`, or `TRUST_PROXY_HOPS` (and optionally `TRUSTED_PROXY_CIDRS`), so the client IP
is the caller's (see **Client IP** above).

A body over the parser's limit (480 KB under `/api/v1`) is `413 PAYLOAD_TOO_LARGE`, an unsupported
charset or encoding `415 UNSUPPORTED_MEDIA_TYPE`, and malformed or truncated JSON `400
VALIDATION_ERROR`, each logged at `warn`. Database errors are logged with only their SQLSTATE
code, constraint, and table, never `detail` or the query and its parameters.

**Shared config.** Instances read `platform_config` through a Redis snapshot (`config:snapshot`,
10 min TTL as a safety net) and keep it for 15 s in process. A write (migration seed or
`repository.writeGlobal`) updates PostgreSQL, rebuilds the snapshot, and publishes
`config:reload`, which makes every instance drop its cache, so changes apply everywhere at once
(within 15 s if the message is missed). Each instance also rebuilds the snapshot at startup, so
migration seeds take effect on deploy. Invalid or missing rows still fall back to the registry
default.

### Error codes

Every code in `ErrorCode` (`src/lib/errors.ts`). HTTP answers with the standard body
`{"error":{"code","message","requestId"}}`; the WebSocket sends the same code and message as
`error { code, message }`.

| Code                     | Status | Meaning                                                                                                             |
| ------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------- |
| `VALIDATION_ERROR`       | 400    | Invalid body, query, params, or WebSocket message; malformed or truncated JSON; the message names the field         |
| `UNAUTHORIZED`           | 401    | No session (`"Sign in first"`), or a missing or wrong admin token                                                   |
| `FORBIDDEN`              | 403    | Not allowed here: a cross-site origin, a host-only room action, an emote from someone not seated                    |
| `EMAIL_NOT_VERIFIED`     | 403    | Coin tables and free Coin grants need a verified email                                                              |
| `ROOM_KICKED`            | 403    | The host removed you from this room (`room.join` answers `ROOM_UNAVAILABLE` instead)                                |
| `NOT_FOUND`              | 404    | Unknown route, player, match, or config key                                                                         |
| `ROOM_NOT_FOUND`         | 404    | No room with that code (`GET /rooms/:code`; `room.join` answers `ROOM_UNAVAILABLE` instead)                         |
| `ROOM_UNAVAILABLE`       | 404    | `room.join` refused (no such room, full, started, or kicked), with one message so codes can't be probed             |
| `CONFLICT`               | 409    | The action doesn't fit the current state (already claimed, not reached, no match running, room changed too quickly) |
| `ROOM_FULL`              | 409    | Every seat is taken (`room.join` answers `ROOM_UNAVAILABLE` instead)                                                |
| `ROOM_STARTED`           | 409    | The match has already started (`room.join` answers `ROOM_UNAVAILABLE` instead)                                      |
| `PLAYERS_NOT_READY`      | 409    | `room.start` while `rooms.requireReady` is on and someone but the host isn't ready; the message names them          |
| `NOT_ENOUGH_COINS`       | 409    | The Coin table entry is more than the balance                                                                       |
| `COIN_TABLES_OFF`        | 409    | Coin tables are switched off in `platform_config`                                                                   |
| `PAYLOAD_TOO_LARGE`      | 413    | The body is over the parser's limit (480 KB under `/api/v1`)                                                        |
| `UNSUPPORTED_MEDIA_TYPE` | 415    | The body's charset or encoding isn't supported; send UTF-8 JSON                                                     |
| `ILLEGAL_MOVE`           | 422    | `POST /puzzles/:id/intent` with a move the rules don't allow; the message is the engine's reason                    |
| `RATE_LIMITED`           | 429    | Over an HTTP limit (with `Retry-After`), the failed-join limit, or the emote cooldown                               |
| `INTERNAL_ERROR`         | 500    | Anything unexpected; details are logged with the request ID, never returned                                         |

Better Auth routes under `/api/v1/auth` (except `/providers` and the Expo authorization proxy's
`400 VALIDATION_ERROR`) answer with Better Auth's own body, `{"code":"…","message":"…"}`, and
their own codes (`INVALID_EMAIL_OR_PASSWORD`, `USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL`,
`INVALID_DISPLAY_NAME`, `INVALID_IMAGE`, `MISSING_RESPONSE`, `VERIFICATION_FAILED`, …). A live
match's `intent` over the WebSocket answers `error` with the engine's code (`ILLEGAL_TARGET`,
`CARD_NOT_IN_BANK`, `MATCH_FINISHED`, …).

## Rules engine (`src/engine/`)

The whole card game as pure TypeScript: no I/O, enforced by ESLint. It plays the 106 cards in
[`docs/CARDS.md`](docs/CARDS.md); this section and the engine's own code are the rules reference.

- **Turn:** draw 2 (5 with an empty hand), then up to 3 plays: bank a card, place a property, or
  play an action; end with at most 7 cards in hand (`RULES` in `src/engine/config.ts`). Payments
  come from the bank and the table (Spectrum Wilds have no value); a player with nothing left
  pays nothing. Targets may answer an action with a Veto, and a Veto can be Vetoed back.
- **Sets:** a property joins a matching incomplete set or starts a new one; Quick Grab and Swap
  Meet only take properties outside complete sets; Hostile Takeover takes a complete set.
  Storefront and Skyscraper go on complete sets of upgradable districts (a Skyscraper needs a
  Storefront first). Moving a wild between districts or an upgrade between complete sets
  uses one of your three plays. When the draw pile runs out, the discard pile is shuffled into it.

- `createMatch({ matchId, seed, seats, settings })` shuffles with a seeded xoshiro128** RNG
  (stored in the state, so replays are exact), deals 5 each, and starts a random seat.
- `apply(state, seat, intent)` returns `{ ok: true, state, events }` or `{ ok: false, error }`
  and never mutates its input. `applySystem(state, { kind: "timeout" | "timeUp" })` is for timers.
- `projectView(state, seat)` and `filterEvents(events, seat)` give each seat only what it may
  see; `listLegalIntents(state, seat)` lists its moves (including paid `moveWild` /
  `moveUpgrade` while plays remain); `chooseIntent(level, view, legal, rng)` picks one for
  Easy, Normal, or Shark bots using only that view. `listPlayerIntents` is the same list.
- Bank now, place later: `bank` accepts Twin Wilds (not Spectrum);
  `place { cardId, setId? | asDistrict? }` spends one play to put a banked Storefront or
  Skyscraper on a complete set, or a banked Twin Wild into a district (`bank.placed` event);
  `moveUpgrade { cardId, setId }` spends one play to move an upgrade between your complete sets
  (`upgrade.moved`). A missing bank card is `CARD_NOT_IN_BANK`.
- Win goal (3 sets and 15M at once) and team assignments come in through `MatchSettings`, so the
  game service can pass `platform_config` values.
- `trackMoments(tracker, before, events, after)` turns each batch into big moments (Takeovers,
  Veto wars, big rents, revenge, power turns, comebacks); `buildScenario` builds exact tables for
  tests and tutorial lessons; `simulateDailyCandidate` finds Daily Deal positions.

`bun run test:engine` runs the engine tests with coverage; `bun run simulate [count]` plays
10,000 bot matches (default) and fails on any invariant problem.

## Architecture

```text
request → clientIp → logger (pino-http: request ID, redacted logs) → helmet → cors (allowlist) → originCheck (non-GET /api/v1) → /health → rateLimiter → /api/v1 (auth + feature routers) → 404 → errors
```

- Every feature is router → service → repository (`.cursor/rules/layering.mdc`); ESLint
  `no-restricted-imports` stops routers importing repositories or storage, services importing
  Express, and repositories importing services or routers. `src/server.ts` wires them together.
- Shared helpers: `src/lib/time.ts` (`DAY_MS`, `dayOf` for the UTC day, `nextUtcMidnight`) and
  `src/modules/players/bot-cast.ts` (the bot names and `/bots/*.jpg` portraits used by rooms,
  lessons, and the Daily Deal).

- `src/app.ts` builds the app from injected dependencies (`checkDatabase`, `checkRedis`), so tests
  run it with Supertest and fakes; it never opens a port.
- `src/server.ts` validates config, creates the PostgreSQL pool and Redis client, listens, and
  shuts down gracefully: stop accepting requests, drain keep-alive sockets, close the pool and Redis.

## Prerequisites

| Tool    | Version                 | Notes                                           |
| ------- | ----------------------- | ----------------------------------------------- |
| Bun     | ≥ 1.4.3                 | Runtime, package manager, test runner           |
| Node.js | 24 LTS (`.nvmrc`)       | Used by `drizzle-kit` and editor tooling        |
| Docker  | Engine 29+ with Compose | Local PostgreSQL 18.6 and Redis 8.10 containers |

## Local ports

Shared across the three repositories:

| Service                                                    | Port | URL                                            |
| ---------------------------------------------------------- | ---- | ---------------------------------------------- |
| Backend API (`Backend`)                                    | 6060 | [http://127.0.0.1:6060](http://127.0.0.1:6060) |
| Frontend (`Frontend`)                                      | 8000 | [http://localhost:8000](http://localhost:8000) |
| Expo / Metro dev server (`Application`, Android, iOS, web) | 8081 | [http://localhost:8081](http://localhost:8081) |
| PostgreSQL (local container)                               | 5432 | 127.0.0.1 only                                 |
| Redis (local container)                                    | 6379 | 127.0.0.1 only                                 |
| WebSocket gateway (`Backend`)                              | 6061 | `ws://127.0.0.1:6061/ws` (game)                |
| Frontend Playwright test server                            | 3100 | started by the Frontend's `test:e2e` script    |

## Setup

```bash
bun install
cp .env.example .env      # then replace every "replace_me…" with strong local passwords
bun run db:up             # starts PostgreSQL and Redis on 127.0.0.1 and waits until healthy
bun run db:roles          # creates the five database roles (see "Database roles" below)
bun run db:owner          # hands the tables to database_owner
bun run db:migrate        # applies committed migrations as database_owner
bun run dev               # http://127.0.0.1:6060, pretty logs, restarts on change
curl http://127.0.0.1:6060/health
```

The role passwords in `.env` must match the `database_*` URLs (`openssl rand -base64 32 | tr -d '/+='`
gives URL-safe ones). The committed `.env.test` holds the local Docker role passwords the tests use;
run `db:roles` with those same values, or point `.env.test` at yours.

## Environment

Validated by Zod in `src/config/env.ts`. The process exits listing the offending variable
**names** (never their values) if anything is missing or invalid.

| Variable                                                                                                                 | Required | Default                          | Purpose                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------------------------------------ | -------- | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                                                           | yes      |                                  | Game pool as `database_backend`: `postgresql://database_backend:password@host:5432/db`                                                                                                       |
| `AUTH_DATABASE_URL`                                                                                                      | yes      |                                  | Better Auth's pool as `database_authentication` (also the only writer of `users.image`)                                                                                                      |
| `AUTH_DATABASE_POOL_MAX`                                                                                                 |          | `4`                              | Max connections in Better Auth's pool                                                                                                                                                        |
| `ADMIN_DATABASE_URL`                                                                                                     |          |                                  | `database_admin`, for your own SQL tools only; never read by the server and refused in production                                                                                            |
| `DATABASE_BOOTSTRAP_URL`                                                                                                 |          |                                  | `db:roles` / `db:owner` only: the role that created the database (`app_user` locally, the Neon owner role); falls back to `DATABASE_URL_UNPOOLED`                                            |
| `DATABASE_OWNER_PASSWORD` / `DATABASE_BACKEND_PASSWORD` / `DATABASE_AUTHENTICATION_PASSWORD` / `DATABASE_ADMIN_PASSWORD` |          |                                  | Read by `db:roles` only; keep them in a password manager and the host's secret store                                                                                                         |
| `REDIS_URL`                                                                                                              | yes      |                                  | Docker Redis: `redis://:password@localhost:6379` locally, `redis://:password@redis:6379` on the VPS (`compose.prod.yaml`)                                                                    |
| `CORS_ORIGINS`                                                                                                           | yes      |                                  | Comma-separated exact origins, e.g. `http://localhost:8000`                                                                                                                                  |
| `NODE_ENV`                                                                                                               |          | `development`                    | `development`, `test`, or `production`                                                                                                                                                       |
| `HOST` / `PORT`                                                                                                          |          | `127.0.0.1` / `6060`             | Use `HOST=0.0.0.0` for physical-device testing or containers                                                                                                                                 |
| `LOG_LEVEL`                                                                                                              |          | `info`                           | `fatal` … `trace`, or `silent`                                                                                                                                                               |
| `DATABASE_POOL_MAX`                                                                                                      |          | `8`                              | Max game pool connections (each query and open transaction is cut off at 15 s)                                                                                                               |
| `DATABASE_SSL`                                                                                                           |          | `false`                          | `true` for managed databases (certificates always verified)                                                                                                                                  |
| `SHUTDOWN_TIMEOUT_MS`                                                                                                    |          | `10000`                          | Forced exit if graceful shutdown stalls                                                                                                                                                      |
| `BETTER_AUTH_SECRET`                                                                                                     | yes      |                                  | 32+ random characters; signs sessions (rotating it signs everyone out)                                                                                                                       |
| `RESEND_API_KEY`                                                                                                         | yes      |                                  | Resend API key (`re_…`) for verification and password-reset emails                                                                                                                           |
| `MAIL_FROM`                                                                                                              | yes      |                                  | Sender for auth emails; must be a verified Resend domain in production (locally `onboarding@resend.dev` is fine)                                                                             |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                                                                              |          |                                  | Google sign-in; set both or neither                                                                                                                                                          |
| `TURNSTILE_SECRET_KEY`                                                                                                   | prod     |                                  | Cloudflare Turnstile secret for email sign-up, log-in, and reset requests; empty = off                                                                                                       |
| `DATABASE_URL_UNPOOLED`                                                                                                  |          |                                  | Direct (non-pooler) URL as `database_owner`; `drizzle-kit` uses it for migrations. Never set it on the production API host                                                                   |
| `WS_PORT` / `PUBLIC_URL`                                                                                                 |          | `6061` / `http://127.0.0.1:6061` | Gateway listen port, and public http(s) origin; `PUBLIC_WS_URL` is derived (`ws(s)://…/ws`)                                                                                                  |
| `AWS_ACCESS_KEY_ID` / `AWS_SECRET_ACCESS_KEY` / `AWS_ENDPOINT_URL_S3` / `AWS_REGION`                                     | yes      |                                  | Neon Object Storage credentials from `neon env pull` (required; avatars are not stored on disk)                                                                                              |
| `AVATAR_BUCKET`                                                                                                          |          | `assets`                         | Bucket for profile photos (declared in `neon.ts`)                                                                                                                                            |
| `TRUST_PROXY_HOPS`                                                                                                       |          | `0`                              | Proxies in front of the API (load balancer, Frontend `/api` proxy) whose `X-Forwarded-For` is trusted for per-IP rate limits (Better Auth's included; 0 means forwarded headers are ignored) |
| `TRUSTED_PROXY_CIDRS`                                                                                                    |          |                                  | Comma-separated proxy IPs or CIDR ranges (e.g. `10.0.0.0/8, 2001:db8::/32`) trusted in `X-Forwarded-For` instead of a hop count; needs `TRUST_PROXY_HOPS` above 0                            |
| `AUTH_IP_HEADER`                                                                                                         |          |                                  | A CDN's single-IP header (`cf-connecting-ip`, `fly-client-ip`, `x-real-ip`) that wins over forwarded IPs; set only when the API can't be reached except through that CDN                     |

**Production checks** (`NODE_ENV=production`; the process refuses to start otherwise):
`TURNSTILE_SECRET_KEY` set; `CORS_ORIGINS` all `https://`; `PUBLIC_URL` `https://`;
`DATABASE_SSL=true`; `BETTER_AUTH_SECRET` not the `replace…` placeholder; `MAIL_FROM` a real
verified domain address (not `example.*`, `@localhost`, or `@resend.dev`); `ADMIN_DATABASE_URL`
unset; `AUTH_DATABASE_URL` different from `DATABASE_URL`. Before listening, the server also checks
the role behind each pool and exits if either is a superuser, has `BYPASSRLS`, owns tables, or can
become `neon_superuser` (development only logs a warning).

`CORS_ORIGINS` also lists the sites players sign in from: auth links and OAuth redirects use
the origin the player is on, as long as it's in this list.

**Google:** in Google Cloud Console create an OAuth client (Web application) with the authorized
redirect URI `<site origin>/api/v1/auth/callback/google`, e.g.
`http://localhost:8000/api/v1/auth/callback/google` locally.

`POSTGRES_*` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, `POSTGRES_PORT`) configure
local Compose Postgres only. `REDIS_PASSWORD` is required by both local and prod Compose Redis
(keep it in sync with `REDIS_URL`); `REDIS_PORT` is local-only (prod Redis is not published).
`DATABASE_URL_UNPOOLED`, `DATABASE_BOOTSTRAP_URL`, and the `DATABASE_*_PASSWORD` values are read
by `drizzle-kit` and the `db:*` scripts, not by the server. Use least-privilege credentials
outside local development.

## Commands

| Command                                   | What it does                                                       |
| ----------------------------------------- | ------------------------------------------------------------------ |
| `bun run dev`                             | Watch mode with pretty logs                                        |
| `bun run build` / `bun run start`         | Bundle to `dist/` (source maps) / run the bundle                   |
| `bun run check`                           | Format check, lint, unused code (Knip), typecheck, unit tests      |
| `bun run lint` / `bun run lint:fix`       | ESLint (type-aware, maintainability limits, comment style)         |
| `bun run lint:unused`                     | Knip: unused files, exports, dependencies                          |
| `bun run typecheck`                       | `tsc --noEmit`                                                     |
| `bun run test` / `bun run test:watch`     | Unit tests (`tests/unit`, no external services)                    |
| `bun run test:integration`                | Integration tests against real PostgreSQL and Redis                |
| `bun run test:engine`                     | Rules engine tests (`tests/unit/engine`) with coverage             |
| `bun run simulate [count]`                | Plays bot matches (default 10,000); fails on any invariant problem |
| `bun run format` / `bun run format:check` | Prettier write / verify                                            |
| `bun run prepare`                         | Installs the Husky git hooks (runs on `bun install`)               |

## Database, Redis, and migrations

| Command                                  | What it does                                                   |
| ---------------------------------------- | -------------------------------------------------------------- |
| `bun run db:up` / `bun run db:down`      | Start / stop PostgreSQL and Redis (PostgreSQL data is kept)    |
| `bun run db:generate --name=<verb_noun>` | Generate SQL from schema changes into `src/db/migrations/`     |
| `bun run db:roles`                       | Create or update the five database roles (idempotent)          |
| `bun run db:owner`                       | Hand every table and sequence to `database_owner` (idempotent) |
| `bun run db:migrate`                     | Apply pending migrations                                       |
| `bun run db:check`                       | Verify migration files are consistent                          |
| `bun run db:studio`                      | Local Drizzle Studio for inspection                            |
| `bun run db:push:local-only`             | **Local experiments only.** Pushes schema without a migration  |

Workflow: edit `src/db/schema/` → `db:generate` → **review the SQL** → `db:migrate` locally →
`test:integration` → commit schema + SQL + `meta/` together. `0000_baseline` is an intentional
no-op that anchors the journal; `0001_add_auth_tables` adds `users`, `sessions`, `accounts`
(one row per sign-in method), and `verifications`. Redis runs without persistence.

**Production migrations** run explicitly from a reviewed release, never from pull-request CI,
after a verified backup, with a written roll-forward or restore plan. Destructive changes are
split across releases (add → backfill → switch → drop). `docker compose down -v` deletes local
data irreversibly; do it only deliberately.

### Neon (hosted PostgreSQL and Object Storage)

`neon.ts` declares the Neon services: Lakebase Postgres and a private `assets` bucket for profile
photos. The workspace is linked to project `sweet-breeze-10851568`, branch `production` (`.neon`,
git-ignored). `neon deploy` applies `neon.ts` and pulls `DATABASE_URL` (pooled),
`DATABASE_URL_UNPOOLED` (direct), and the four `AWS_*` storage variables into `.env`. The pulled
database URLs are the project owner role's; the server needs the role URLs instead (`DATABASE_URL`
as `database_backend`, `AUTH_DATABASE_URL` as `database_authentication`, same `-pooler` host; see
**Database roles and row-level security**).

- The API keeps `node-postgres` on the pooled URL: it's a long-running Bun server, so one pool is
  reused across requests. `sslmode=require` is upgraded to `verify-full`, and because Neon's pooler
  drops startup parameters like `statement_timeout`, queries also time out client-side after 20 s.
- `db:migrate` (`drizzle-kit`) uses `DATABASE_URL_UNPOOLED` (as `database_owner`), since
  migrations need a direct connection.
- With the `AWS_*` variables set, profile photos go to the bucket as
  `<userId>/avatar/avatar.<ext>` (path-style S3) and are
  still served through `GET /api/v1/avatars/:file`. Older `avatars/<userId>.<ext>` keys stay
  readable until replaced.
- Work on a throwaway branch with `neon checkout dev-<topic> --create` (7-day TTL from `neon.ts`),
  then `neon checkout production` to go back. Tests always use the local Docker services:
  `bun test` loads the committed `.env.test` (localhost URLs and throwaway local role passwords) ahead of `.env`,
  and `tests/local-only.ts` (preloaded by `bunfig.toml` and imported by `tests/helpers.ts`)
  refuses to run if any database URL (`DATABASE_URL`, `AUTH_DATABASE_URL`,
  `DATABASE_URL_UNPOOLED`, `ADMIN_DATABASE_URL`, `DATABASE_BOOTSTRAP_URL`) or `REDIS_URL` isn't
  localhost.

### Database roles and row-level security

PostgreSQL row-level security (RLS) backs up the repositories' own `where user_id = …` filters;
[`docs/RLS.md`](docs/RLS.md) is the full design (access matrix, policies, rollout). The running
server never connects as a role that owns tables or skips RLS:

| Role                      | Login | Used by                                                                   | URL                     |
| ------------------------- | ----- | ------------------------------------------------------------------------- | ----------------------- |
| `database_owner`          | yes   | Migrations and backfills only, never the running server                   | `DATABASE_URL_UNPOOLED` |
| `database_backend`        | yes   | The API's game pool; switches into the two roles below                    | `DATABASE_URL`          |
| `database_authentication` | yes   | Better Auth's pool: `users`, `sessions`, `accounts`, `verifications` only | `AUTH_DATABASE_URL`     |
| `database_user`           | no    | A signed-in player's request (`withUser`)                                 | none                    |
| `database_admin`          | yes   | Admin API writes (`withAdmin`) and your own SQL work                      | `ADMIN_DATABASE_URL`    |

Every query runs inside `withUser` (the caller's rows only), `withSystem` (anything that decides
Coins or XP, or reads across players), or `withAdmin` from `src/db/context.ts`; without one, game
tables return no rows and refuse writes. ESLint flags `db.select/insert/update/delete/execute/transaction`
outside `src/db/`. The one exception is Better Auth's pool: Better Auth itself, and
`players.repository.ts` writing `users.image`, use it directly (that role sees only the sign-in
tables). The game roles can't read `users.email`, password hashes, OAuth tokens, or sessions;
`emailVerified` reaches the API through Better Auth's session.

Set up (or refresh) a database in this order, with the bootstrap role's URL in
`DATABASE_BOOTSTRAP_URL` and the four `DATABASE_*_PASSWORD` values set; both scripts are safe to
re-run and print the role and host they connect to (never the password) before changing anything:

```bash
bun run db:roles      # CREATE/ALTER ROLE for the five roles, from SQL (never the Neon console)
bun run db:owner      # tables, sequences, and the drizzle schema → database_owner
bun run db:migrate    # as database_owner (DATABASE_URL_UNPOOLED); 0029_enable_rls turns RLS on
bun run db:check
```

Roles created in the Neon console join `neon_superuser`, which defeats RLS; `db:roles` refuses to
continue if any `database_*` role can become it. Don't run `db:push:local-only` against a database
with RLS: it may drop the policies, which live only in `0029_enable_rls.sql`.

**Local Docker with a Neon `.env`.** Bun loads `.env` into every `bun` process, including the ones
`bun run` starts, but never overrides a variable that is already exported. Keep the local role
URLs in a git-ignored `.env.local-docker` (every database URL, the four passwords, and blank
`AWS_*` so uploads stay on disk) and export it in a subshell for each command:

```bash
(set -a; . ./.env.local-docker; set +a; bun run db:roles && bun run db:owner && bun run db:migrate)
(set -a; . ./.env.local-docker; set +a; bun run dev)
```

## Deploy

The API is a long-running Bun process (`bun run build`, then `bun run start`), not a serverless
function: it serves HTTP on `PORT` and the WebSocket gateway on `WS_PORT`, keeps PostgreSQL pools
open, and runs the timer worker. Any number of instances can run side by side; they share state
through Redis.

### VPS (GitHub Actions CD)

Push to `main` runs [`.github/workflows/cd.yml`](.github/workflows/cd.yml): it SCPs the repo to
`/root/Backend`, writes `.env` from GitHub environment secrets, then
`docker compose -f compose.prod.yaml up -d`. Create a GitHub Environment named `deploy` with:

| Secret                                                                            | Required                                         |
| --------------------------------------------------------------------------------- | ------------------------------------------------ |
| `VPS_HOST`, `VPS_PASSWORD`                                                        | yes                                              |
| `PUBLIC_URL` (e.g. `https://empiredeal.com`)                                      | yes — app derives `PUBLIC_WS_URL` (`wss://…/ws`) |
| `DATABASE_URL`, `AUTH_DATABASE_URL`                                               | yes — Neon; Redis runs in Docker on the VPS      |
| `CORS_ORIGINS`, `BETTER_AUTH_SECRET`, `RESEND_API_KEY`, `MAIL_FROM`               | yes                                              |
| `TURNSTILE_SECRET_KEY`                                                            | yes                                              |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`                                        | if Google sign-in                                |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_ENDPOINT_URL_S3`, `AWS_REGION` | yes — Neon Object Storage for avatars            |
| `ORIGIN_CERT`, `ORIGIN_KEY`                                                       | yes — Cloudflare Origin Certificate (PEM)        |

The workflow hardcodes `NODE_ENV=production`, `HOST=0.0.0.0`, ports `6060`/`6061`,
`DATABASE_SSL=true`, `TRUST_PROXY_HOPS=1`, and `AUTH_IP_HEADER=cf-connecting-ip` (Cloudflare).
`compose.prod.yaml` runs **redis** (internal), **api** (internal), and **nginx** on host
`80`/`443`: HTTP → API, `/ws` → WebSocket gateway, TLS with the origin cert. CD writes
`REDIS_URL=redis://:…@redis:6379` and a stable `REDIS_PASSWORD` under
`/root/.backend-redis-password` (not a GitHub secret). Local `compose.yaml` (Postgres/Redis)
is only for development.

#### Cloudflare → Backend VPS

Backend-only (Frontend DNS/hosting is separate). Example API host: `api.empiredeal.com`.

1. In Cloudflare, add the zone and point the registrar nameservers at Cloudflare.
2. **DNS → Records:** `A` (and `AAAA` if needed) for `api` → VPS public IP, **Proxied** (orange
   cloud). Do not point `@` here unless this VPS also serves the site.
3. **SSL/TLS → Overview:** **Full (strict)**. **Edge Certificates** → enable **Always Use HTTPS**.
4. **SSL/TLS → Origin Server → Create certificate** (Cloudflare Origin Certificate): include
   `api.empiredeal.com` (and `*.empiredeal.com` if you want). Paste the cert PEM into GitHub
   secret `ORIGIN_CERT` and the key PEM into `ORIGIN_KEY`. CD writes them to `certs/` on the VPS
   for the nginx container.
5. GitHub `PUBLIC_URL=https://api.empiredeal.com` (derives `wss://api.empiredeal.com/ws`). Set
   `CORS_ORIGINS` later to the Frontend/app https origins.
6. VPS firewall: allow `80`/`443`/`22` only. The API ports stay on the Docker network (not
   published), so `cf-connecting-ip` cannot be spoofed from the public internet.

- **Host:** `HOST=0.0.0.0` behind TLS on the API host above. `GET /health` is the health check
  (200 only when PostgreSQL, Redis, and the gateway answer; 503 while shutting down, so drain on
  503).
- **Redis:** the `redis` service in `compose.prod.yaml` on the same Docker network as `api`
  (password-required, no host ports, no disk persistence). Losing the container ends live rooms
  and matches. Locally use `bun run db:up` (`compose.yaml`) the same way.
- **Secrets:** set every variable in the host's secret store, never in the image. `DATABASE_URL`
  is the Neon `database_backend` pooled URL and `AUTH_DATABASE_URL` the `database_authentication`
  one, with `DATABASE_SSL=true`. Never put `DATABASE_URL_UNPOOLED` (owner), `ADMIN_DATABASE_URL`,
  `DATABASE_BOOTSTRAP_URL`, or the `DATABASE_*_PASSWORD` values on the API host.
- **Production env:** `NODE_ENV=production` turns on the **Production checks** above (Turnstile,
  `https://` origins, `wss://`, TLS mail, distinct pools, no admin database URL) and the startup
  role guard; the process won't start until they pass.
- **Client IP (CD defaults):** `AUTH_IP_HEADER=cf-connecting-ip` and `TRUST_PROXY_HOPS=1` for
  Cloudflare → nginx → API. Only change these if you leave Cloudflare.
- **Migrations:** run by hand from a reviewed release as `database_owner`
  (`DATABASE_URL_UNPOOLED`), never from CI or CD (CI only migrates its own disposable database) and
  never from the API host: take a Neon restore point
  or backup branch first, then `bun run db:migrate` and `bun run db:check`, then deploy the code.
  New roles or tables also need `db:roles` / `db:owner` with the bootstrap URL
  ([`docs/RLS.md`](docs/RLS.md)).

## Rollback

- **Code:** redeploy the previous release. Migrations only add or widen schema within a release
  (destructive changes are split across releases), so the previous code keeps working.
- **Database:** use Neon point-in-time restore to a timestamp before the change, or restore from a
  backup branch (`backup-pre-0026`, `backup-pre-rls`). Restoring loses writes made since, so prefer
  a roll-forward migration when the data is fine.
- **RLS:** redeploy the last release from before RLS with `DATABASE_URL` set to the owner URL.
  The owner ignores RLS, so no schema rollback is needed. The current release can't run as the
  owner in production (the startup role guard and the distinct-pools check refuse it); see the
  rollback note in [`docs/RLS.md`](docs/RLS.md).

## Debugging

With the recommended extensions (`.vscode/extensions.json`), use **Run and Debug**:
**Backend: debug server** (Bun debugger on `src/server.ts`) and **Backend: debug current test file**.
Search logs for a response's `X-Request-Id` to trace a request.

## Directory structure

```text
assets/                        static files shipped with the API (not under modules/)
└── brand/logo-mark.png        auth email mark (inlined locally; public URL `/brand/logo-mark.png`)
src/
├── app.ts / server.ts         app factory / process entry and shutdown
├── config/env.ts              Zod-validated configuration
├── db/
│   ├── client.ts              PostgreSQL pool factory (used for the game and Better Auth pools)
│   ├── context.ts             withUser / withSystem / withAdmin (RLS context)
│   ├── guard.ts               startup check of each pool's role
│   ├── schema/                Drizzle tables
│   └── migrations/            generated SQL + meta/ (plus reviewed custom SQL)
├── redis/                     client.ts, json-store.ts (rooms, matches), rate-limit-store.ts
├── engine/                    pure rules (no I/O): apply, legal, view, rules/, bots/, catalogue/, scenario, daily, simulate
├── modules/                   each feature uses router/, service/, repository/ (see layering.mdc)
│   ├── auth/                  Better Auth, hooks, emails, mailer, rate limits, display names, router/auth
│   ├── coin-tables/           matchmaking queue, rating, escrow and payout, router/coin-tables
│   ├── config/                platform_config registry (config.ops.ts), service/, repository/
│   ├── emotes/                emote list and per-player cooldown (service/ + repository/)
│   ├── game/                  match service, router/game (catalogue, /me, tickets)
│   ├── matches/               match history, detail, and replay events
│   ├── players/               player lookup, bot cast, avatar stores (WebP), repository/players (users.image)
│   ├── progress/              XP, levels, ranks, achievements, missions, likes, profiles
│   ├── puzzles/               tutorial lessons, Daily Deal, sessions, rewards
│   ├── rewards/               daily login bonus and matches-played milestones
│   ├── rooms/                 lobby service, rooms.settings.ts, rooms.seats.ts, router/rooms
│   ├── stats/                 /me/stats from match history
│   └── wallet/                /me/wallet Coins and Shields, Comeback grant
├── realtime/
│   ├── protocol.ts            WebSocket message schemas (the WS contract)
│   ├── gateway.ts             Bun WebSocket server (token bucket, queue cap)
│   ├── handlers.ts            client message handlers
│   ├── room-hub.ts            sockets per room on this instance
│   ├── fanout.ts              Redis pub/sub between instances
│   ├── service/               join-guard, tickets
│   ├── repository/            join-failures, tickets
│   └── token-bucket.ts        per-connection message rate
├── workers/timer.worker.ts    leased timers, bounded per-match concurrency
├── lib/                       errors.ts, logger.ts, loggable-error.ts, with-timeout.ts, time.ts (UTC day helpers)
├── middleware/                client-ip, request-logger, origin-check, rate-limit, rate-limit-key, require-player, error-handler (404 + errors)
└── routes/
    ├── health.ts              GET /health
    └── v1.ts                  mounts auth + every feature router under /api/v1
scripts/                       db-roles.ts, db-owner.ts (db-bootstrap.ts shared), simulate.ts
docs/                          CARDS.md (card catalogue), RLS.md (roles and row-level security)
tests/                         unit/ (engine/ included), integration/, helpers.ts, local-only.ts
```

## AI agent rules and skills

- `AGENTS.md` and `.cursor/rules/*.mdc`: core, security, TypeScript, code quality, comments,
  testing, Express architecture, API contracts, migrations, platform config, docs.
- `.agents/skills/` (pinned in `skills-lock.json`, reviewed before install):
  `supabase-postgres-best-practices` (supabase/agent-skills), plus `test-driven-development`,
  `systematic-debugging`, `verification-before-completion` (obra/superpowers).
- Restore after cloning: `bunx skills experimental_install`. Update: `bunx skills update -p`.

## Security practices

Secrets live only in `.env` (gitignored; `.env.test` is committed and holds only localhost URLs with throwaway local role passwords). Logs never include bodies, query strings, credential
headers, or connection strings. Health responses expose only `ok`/`error`. The local containers
(PostgreSQL, Redis) bind to 127.0.0.1, and Redis requires a password locally. Helmet and an exact-origin CORS allowlist are on;
allowlisted origins may send cookies (`GET`, `HEAD`, `POST`, `DELETE`) so the Expo app's web build
can call the API directly. Rate limits key on one resolved client IP (see **Client IP**), the
Expo authorization proxy only redirects to `accounts.google.com`, profile photos are re-encoded
server-side and only the server writes `users.image`, Coin tables and free Coins need a verified
email, and WebSocket floods and room-code guessing are capped. PostgreSQL row-level security and
least-privilege roles (see **Database roles and row-level security**) mean a query without a
player or system context sees nothing, and no runtime role can read auth secrets or rewrite a
ledger row.

## Quality gates

Husky's pre-commit hook blocks `.env` files (all but the committed `.env.example` and `.env.test`) and private keys, then runs lint-staged; commitlint (Conventional Commits) on the message, and typecheck +
unit tests on push. CI runs every check and the build, then creates the database roles, hands the
schema to `database_owner`, migrates as that role, and runs the integration tests as
`database_backend` / `database_authentication` against disposable PostgreSQL and Redis services,
with SHA-pinned actions and read-only permissions.
Dependabot opens grouped weekly updates.

## Troubleshooting

| Symptom                                                 | Fix                                                           |
| ------------------------------------------------------- | ------------------------------------------------------------- |
| `Invalid environment configuration` on start            | Fix the listed variables in `.env`                            |
| `/health` reports `database: error`                     | `bun run db:up`; check `DATABASE_URL` credentials             |
| `/health` reports `redis: error`                        | `bun run db:up`; check `REDIS_URL` matches `REDIS_PASSWORD`   |
| `/health` reports `gateway: error`                      | Check `WS_PORT` is free and Redis is up (pub/sub subscriber)  |
| Compose says `Set POSTGRES_PASSWORD` / `REDIS_PASSWORD` | Copy `.env.example` to `.env` and set them                    |
| Port 6060, 5432, or 6379 in use                         | Change `PORT` / `POSTGRES_PORT` / `REDIS_PORT` (and the URLs) |
| Browser CORS error                                      | Add the exact origin (scheme + host + port) to `CORS_ORIGINS` |

## License

[MIT](LICENSE).
