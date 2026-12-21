# Changelog

## Unreleased

### Scoring: bonuses add up
- Double Down doubles any score: no 750 minimum, and it can no longer cost you points (500 becomes 1000)
- The Underdog Boost is now the **Final Chance Boost**: 2× instead of ×1.5, with simpler wording and no emoji ("Final Chance Boost - gives the last place players 2× points automatically")
- Each bonus adds another 1× of the base score: Double Down, the last round and the Final Chance Boost. Any two make 3×, all three make 4× (before, they multiplied, up to ×4.5)
- Phones show a single "N× points" card after each round that lists which bonuses applied
- The Double Down toggle and last-round banner show each player's real total (×4 for a boosted player in the last round), and boosted players see the boost during the last-round announcement too

### Writing
- No em dashes anywhere: app text, docs and code comments (rule added to `AGENTS.md`)

## 2026-12-20: Comeback mechanics, synced timers, persistent rooms

### Last round: double points
- Before the final question (every game, any length) the TV, phones and host show a 5 s "LAST ROUND: worth double points" announcement
- The final question scores ×2; a successful Double Down on it pays ×3 (not ×4); a missed one still scores 0; the Underdog Boost still stacks (×1.5)
- Final-round chips on the TV and phones during the question, a "last round up next" note on the leaderboard, markers in the host summary

### Timer sync
- Timers run on the server's clock: every update carries the server time and each screen corrects for its own clock being off (TVs and laptops can drift by seconds)
- The round-1 intro (rules slides, 3‑2‑1) is timed from the server's countdown, so a TV that opens late or reloads joins at the right slide instead of being cut off; phones and the host show the same 3‑2‑1 / seconds left
- An answer tapped as the timer hits 0 still counts (0.5 s grace for network delay); if one arrives too late, the phone now says "You missed this round" instead of showing a prediction form that would be ignored
- No more one-frame flash of an empty timer when a phase starts

### Register
- "Create Room" stays busy until the host page appears, so it can't be clicked twice during the navigation

### Underdog Boost (comeback mechanic)
- In the final quarter of the game (2–4 rounds), last place (or the bottom two with 6+ players) earns ×1.5 points; ties at the cutoff all qualify, anyone tied for the lead doesn't
- Stacks with Double Down (×3 on a hit). Needs 3+ players. Host can turn it off with the new "Comeback" toggle in the lobby (on by default)
- Phones show the boosted player a banner; the TV calls out underdogs during Phase 1/2, marks 🔥 rows on the leaderboard and previews who's boosted next round; the summary marks boosted rounds

### Double Down
- Now matches the rules: a base score of 750+ is doubled, anything less scores 0 (previously any non-zero score was doubled, so it had no downside)

### TV / host zoom
- TV and host screens each keep their own zoom level (Cmd/Ctrl +/−/0, Ctrl+scroll, or the on-screen pill), saved per screen; `?zoom=150` sets it from the URL
- TV layout sizes converted from px to rem so everything scales with the zoom

### Reliability
- Game state is saved to Durable Object storage and timers use DO alarms, so a deploy or eviction mid-game no longer wipes the room
- A dropped phone holds the round for at most 15 s (instead of the full timer), then "everyone answered" skips it; never while the host has paused. Kicked/expired players are removed from the round and the leaderboard re-ranks
- Reloading a phone mid-round no longer locks the player out of answering (answered state now comes from the server)
- Host questions mode: games with ~20+ long questions no longer silently fail to start (message cap 2 KB → 64 KB); invalid questions now show an error on the host screen
- Host summary built from server-side history, so it survives a host refresh
- Final podium: after a tie for 1st, the 3rd-place player was missing (and players tied beyond the podium vanished); the TV's 3rd-place step was too short for its label
- Server validates answers and predictions against the prompt type

### Security
- Host tokens and room codes use `crypto` randomness
- Room deactivation requires the host token
- Host token check requires an active room; reclaiming a disconnected host's slot now requires the token

### Developer
- `npm test`: unit tests for scoring, the podium and the game engine (`tests/`, Node's built-in test runner)
- Game engine split into `party/room.ts` (no Cloudflare deps); protocol types consolidated in `src/lib/types.ts`
- Local play without Supabase (`SUPABASE_URL` unset + `DEV_ALLOW_UNVERIFIED_HOSTS=1` on the party server)
- Lint clean (0 errors, 0 warnings); TV join QR uses the current origin

### Question Banks
- Added three question banks: **General** (existing 212 questions), **Coworkers** (37 work-safe questions), **Hot Seat** (57 spicy questions)
- Category picker appears in the lobby when "Game" mode is selected
- Bank selection persists through Play Again
- `getPromptsForGame` now takes an optional `bank` parameter; round cap is derived from the selected bank's actual size (fixes potential `totalRounds` mismatch for smaller banks)

### Host Questions Mode
- New "Questions by: Host" mode: host enters all questions in the lobby before locking
- **Form tab**: one-at-a-time entry with type selector (Yes/No, Scale, Multi), inline validation, Enter-to-add
- **CSV Paste tab**: paste multiple questions at once; Validate shows per-row errors with line numbers; overflow rows shown struck-through before import with a discard warning
- CSV format: `type,text,opt1,opt2,opt3,opt4,labelLow,labelHigh`, with types `binary`, `scale`, `mc`
- Randomize question order toggle (off = play in entry order)
- Reducing the question count setting trims the queue immediately
- Host questions saved to `custom_questions` table at game end (same as player questions)

### Player Questions Mode
- Added **Randomize question order** toggle on the host's question collection screen (previously always shuffled)

### Host Lobby UI
- Mode descriptions: a one-sentence explanation updates below the "Questions by" buttons based on current selection
- "Questions by" toggle now has 3 options: Game / Players / Host

### Database
- Added `host_token NOT NULL` constraint and `idx_hosts_room_code_active` index to Supabase
- `custom_questions` now written for both `player_questions` and `host_questions` modes
- `reset_to_lobby` now correctly clears `hostQuestions` server-side

### Bug Fixes
- Fixed duplicate tab detection missing from the host game page
- Fixed `handleSkipQuestion` and `canSkip` declared but unused in host game page
- Fixed CSV ID collision on rapid re-import (now uses per-call random nonce)
- Fixed `host_token` column nullability in Supabase (`NOT NULL` constraint added after backfill)
- Fixed room sweep using `PROMPTS.length` cap instead of per-bank size for non-general banks

---

## 2026-06-24: Rejoin & Active Status

- Fixed host rejoin logic: server broadcasts `host_reconnected` when host returns within grace period
- Fixed player rejoin: `duplicate_tab` detection added to host lobby
- Fixed `active` status not being set correctly on room deactivation
- 2-hour game sweep: rooms older than 24h are swept to `active: false` on next registration

---

## 2026-06-23: Room Direct Access & Database Integration

- Added Supabase integration: `hosts`, `games`, `game_rounds`, `custom_questions` tables
- Host token authentication: 32-char token generated at registration, validated on every host join/rejoin
- Room direct-access guard: `/host/[roomCode]` checks Supabase active flag and PartyKit host presence before allowing entry
- `/api/room/[code]/deactivate` endpoint for explicit room teardown
- PartyKit deactivates room in Supabase on host timeout (10-min grace period)
- Fixed first-join logic: removed `isFirst` host auto-promotion; host status now requires explicit `isHost: true` + valid token
