# Consensus: Current Implementation

A real-time party game about reading the room. Players answer questions, then predict what the group said. Points go to whoever best understands the crowd.

---

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | Next.js (App Router), React |
| Styling | Tailwind CSS v4 |
| Real-time | PartyServer on Cloudflare Durable Objects (WebSocket server) |
| Database | Supabase (Postgres) |
| Frontend deploy | Vercel |
| Server deploy | Cloudflare Workers (`npm run deploy:party`) |

---

## Project Structure

```
src/
  app/
    page.tsx                        # Landing page: host or join
    layout.tsx                      # Root layout, metadata
    register/page.tsx               # Host registration: name entry, room code generation
    host/[roomCode]/
      page.tsx                      # Host lobby: settings, player list, question prep
      game/page.tsx                 # Host game controls (skip, pause, advance)
      summary/page.tsx              # Post-game summary for host
    play/[roomCode]/
      page.tsx                      # Player join / nickname entry
      game/page.tsx                 # Player game screen (mobile)
    tv/[roomCode]/
      page.tsx                      # TV lobby screen (QR code, player list)
      game/page.tsx                 # TV display screen (questions, results, podium)
    api/
      register/route.ts             # POST: create host record, generate room code
      room/[code]/route.ts          # GET: check room existence (Supabase + party server)
      room/[code]/deactivate/route.ts  # POST: mark room inactive in Supabase (host token required)
  lib/
    types.ts                        # Client/server protocol types (GameState, messages, etc.)
    scoring.ts                      # Scoring, Double Down, Final Chance Boost (pure functions)
    screenZoom.ts                   # Per-screen (TV / host) zoom storage + boot script
    useCountdown.ts                 # Shared phase countdown hook
    podium.ts                       # Final podium placement (handles ties)
    prompts.ts                      # Question banks (General, Coworkers, Hot Seat) + metadata
    theme.ts                        # Design tokens (colors, bg classes, button variants)
    useParty.ts                     # PartySocket WebSocket hook
    supabase.ts                     # Supabase client (service role, server-only)
party/
  index.ts                          # Durable Object wrapper: storage, alarms, Supabase writes
  room.ts                           # GameRoom: all game logic (platform-free, unit-tested)
tests/                              # `npm test`: scoring + game engine tests (node:test)
docs/
  CURRENT_IMPLEMENTATION.md        # This file
  DATABASE.md                      # Supabase table schemas and write timeline
  FUTURE_FEATURES.md               # Planned features
  GAME_DESIGN.md                   # Game design notes
  SOUNDS.md                        # Audio notes
```

---

## Routes

| URL | Who sees it |
|-----|------------|
| `/` | Landing: host or join a game |
| `/register` | Host: enter name, get room code |
| `/host/[roomCode]` | Host: lobby settings and player management |
| `/host/[roomCode]/game` | Host: in-game controls (skip, pause, kick, advance) |
| `/host/[roomCode]/summary` | Host: post-game breakdown per round |
| `/play/[roomCode]` | Player: nickname entry |
| `/play/[roomCode]/game` | Player: game screen on phone |
| `/tv/[roomCode]` | TV: lobby with QR code |
| `/tv/[roomCode]/game` | TV: shared display (questions, results, leaderboard, podium) |
| `/how-to-play` | Rules page |

---

## Game Phases

```
lobby → [question_submission] → countdown → phase1 → phase2 → phase3 → leaderboard → … → ended
```

| Phase | Description |
|-------|-------------|
| `lobby` | Players join, host configures settings |
| `question_submission` | Players submit questions (player mode only) |
| `countdown` | 3-slide rules animation + 3-2-1 countdown (~14s) |
| `phase1` | Answer the question (hidden from others) |
| `phase2` | Predict the group's result |
| `phase3` | Reveal + scoring |
| `leaderboard` | Between-round standings with animated rank shuffle |
| `ended` | Game Over animation → podium |

---

## Question Types

| Type | Phase 1 | Phase 2 Prediction |
|------|---------|--------------------|
| `binary` | Tap YES or NO | How many said YES? (0–N slider) |
| `multiple_choice` | Pick one of 2–4 options | Which option was most popular? |
| `scale` | Drag a slider (1–10) | What was the group average? (0.1 step) |

Question character limits: 60 chars for question text, 25 chars per MC option.

---

## Question Modes

Three modes, selected per game in the lobby:

| Mode | Description |
|------|-------------|
| **Game** | Built-in question bank, shuffled each game. Host picks a category. |
| **Players** | Players submit questions during a collection phase before the game. Host can delete, choose shuffle order, then begin. |
| **Host** | Host enters all questions in the lobby before locking, via a form or CSV paste. Host can reorder (or randomize) before starting. |

### Question Banks (Game mode)

| Bank | Questions | Vibe |
|------|-----------|------|
| General | ~212 | Mixed: relationships, preferences, would-you-rather |
| Coworkers | ~37 | Work-safe, office-friendly |
| Hot Seat | ~57 | Spicy, party-appropriate |

Banks live in `src/lib/prompts.ts` as `PROMPTS_BY_BANK`. `BANK_META` holds display labels, emojis, and descriptions.

### CSV Format (Host mode)

```
type,text,opt1,opt2,opt3,opt4,labelLow,labelHigh
binary,Can you swim?
scale,How spicy do you like food?,,,,,Mild,Nuclear
mc,Best pizza topping?,Pepperoni,Mushrooms,Pineapple,Plain
```

Types: `binary`, `scale`, `mc`. Validate before import; overflow rows are discarded with a warning.

---

## Scoring

Max base score per round: **1,000 points**.

### Yes / No
`max(0, round(1000 − 2000 × |guess − actual| / N))`

Degrades linearly: you reach 0 when you're off by 50% of N.

### Scale (1–10)
`max(0, round(1000 − 250 × diff²))`

Off by 2.0 or more = 0 points. Steep quadratic drop.

### Multiple Choice
`max(0, round(1125 − 500 × winner_votes / N))` for a correct guess, 0 if wrong.

Rarer winning answers score higher. Ties: any tied winner counts as correct.

All scoring lives in `src/lib/scoring.ts` (pure functions, unit-tested in `tests/scoring.test.ts`).

### Bonuses
Each bonus adds another 1× of the base score: `roundMultiplier()` returns
`1 + doubled + finalRound + underdog`, so any one bonus is 2×, two are 3×, all three 4×.

- **Double Down**: one use per game per player, submitted in Phase 2. Doubles any score, no minimum.
- **Last round**: the final question, announced by a 5 s `final_round` phase.
- **Final Chance Boost** (`underdogs` in code): see below.

### Final Chance Boost
On by default (`start_game.comebackBoost`). In the last `clamp(ceil(totalRounds/4), 2, 4)` rounds
(`comebackFromRound`), the server snapshots last place (bottom two with 6+ players, ties included,
3+ players required) into `GameState.underdogs` at the start of each round. It adds 1× to their
round score (2× on its own). Recorded per round in `RoundResult.underdogs`.

---

## Database (Supabase)

Four tables. All writes are non-blocking and happen at game end. See `docs/DATABASE.md` for full schema.

| Table | When written |
|-------|-------------|
| `hosts` | On registration (before game) |
| `games` | At game end |
| `game_rounds` | At game end (batched) |
| `custom_questions` | At game end: player mode and host mode only |

`hosts` rows are swept to `active: false` after 24 hours on the next registration call.

---

## Auth / Session Model

No traditional auth. Security is token-based:

- **Host token**: 32-char `crypto.randomBytes` (base64url) string generated at registration, stored in `localStorage` and in Supabase `hosts.host_token`. Required to join as host or rejoin after disconnect.
- **Room code**: 4-letter consonant code (`crypto.randomInt`), checked for active uniqueness before generation.
- **Deactivate**: `POST /api/room/[code]/deactivate` requires `{ hostToken }` matching the room's active `hosts` row.
- **Host slot**: joining with the host's nickname always requires a valid, active host token (also when the host is disconnected).
- **Local dev without Supabase**: with `SUPABASE_URL` unset, `next dev` issues room codes without a database, and the party server accepts hosts only when `DEV_ALLOW_UNVERIFIED_HOSTS=1`. Neither applies to production builds/deploys.
- **Player session**: nickname + room code stored in `localStorage`. Rejoin is allowed within a 10-minute grace window after disconnect.
- **Duplicate tab detection**: `BroadcastChannel` ping/pong on player page; server-side connection check on host page.

---

## Server (`party/index.ts` + `party/room.ts`)

`party/index.ts` is a thin PartyServer (Cloudflare Durable Object) wrapper: it loads/saves the room
snapshot to Durable Object storage after every change and arms a DO alarm for the next deadline
(phase timer, countdown, rejoin grace). `party/room.ts` (`GameRoom`) holds all game logic with no
Cloudflare imports, so it is unit-tested directly in `tests/room.test.ts`. Key responsibilities:

- Room lifecycle: join, rejoin, lock, disband, play again
- Host token validation via Supabase on join and rejoin
- Phase transitions with alarm-backed deadlines (phase1, phase2 auto-advance) that survive restarts
- Timers: every `game` message carries `serverNow`; screens estimate their clock offset from it
  (`src/lib/serverClock.ts`) and count down on the server's clock. The round-1 intro and the
  last-round announcement are timed from `phaseEndsAt` (`src/lib/timing.ts`), so the TV, phones
  and host stay in step even if a screen joins late or reloads. Answers are accepted for 0.5 s
  (`ANSWER_GRACE_MS`) after the time shown on screen runs out
- "Everyone answered" waits up to 15 s (`ANSWER_WAIT_MS`) for a dropped phone, then skips it, so a dead phone can't stall a round but a Wi-Fi blip doesn't cost anyone their answer; nobody is skipped while paused
- Message validation: answers/predictions must fit the prompt type; messages over 64 KB are dropped
- Storing `phase1Answers` and `phase2Predictions` per player
- Computing `actualResult` and per-player `scores` at end of phase2
- Building `leaderboard` with `total`, `roundScore`, `rank`
- Player kick, pause/resume timer, skip question
- Question submission management (player mode), question deletion (host)
- 10-minute rejoin grace period: disconnected players stay in lobby as greyed-out; host disconnect broadcasts `host_disconnected` to players
- Deactivating room in Supabase on explicit disband or host timeout
- Saving game data to Supabase at game end

---

## Theme (`src/lib/theme.ts`)

All design tokens in one place. Key colors:

| Token | Value | Use |
|-------|-------|-----|
| `bgPage` | `#081c48` | Page background |
| `bgSurface` | `bg-[#0d1e54]` | Card background |
| `textYellow` | `text-[#f6dc53]` | Titles, CTAs |
| `textCyan` | `#4dd9d2` | YES, success |
| `textRed` | `text-[#e03060]` | NO, danger |
| `textPrimary` | `text-[#7862FF]` | Purple accent |
| `textMuted` | `text-[#6b80b8]` | Secondary text |

---

## State Persistence

- `localStorage`: host name, host token, host session (room code), player session (room code + nickname)
- `sessionStorage`: game settings (numQuestions, timings, mode) saved on lock, restored on next game
- Supabase: host records and completed game data
- Durable Object storage: live game state (`room` key), so a deploy or eviction mid-game resumes where it left off; deleted once the room is empty and idle
- Per-screen zoom: `consensus_zoom_tv` / `consensus_zoom_host` in `localStorage` (TV and host each keep their own size; `?zoom=150` on a URL sets it)
