# CLAUDE.md

> Historical notes. For current architecture and commands, see [README.md](README.md) and [PROJECT_STATUS.md](PROJECT_STATUS.md).

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

"萌豚挑战" — a static single-page anime music quiz app. Users listen to 30-second song previews and guess which anime they're from. Game modes: guess the anime, guess the song title, guess the artist, mixed mode, plus multiplayer PK via Firebase.

## Running

No build step. Serve with any static HTTP server (ES modules require HTTP, not `file://`):

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`. Always test locally before pushing to GitHub Pages.

## Architecture

**5 core files, no framework, no bundler:**

- `index.html` — All views in one HTML (menu, lobby, room, game, leaderboard). Views toggled via `.hidden` class on direct children of `main.content`. Event delegation on `[data-action]` attributes. Bangumi import UI is in a `position:fixed` bottom bar, **outside** the view system — do NOT put interactive elements (inputs) inside `.container` or `.content`.
- `app.js` — ES module. All game logic, Firebase multiplayer, AniList API, iTunes API, YouTube API, sakura canvas, audio playback, custom songs CRUD, Bangumi index import.
- `songs.js` — Exports active `SONGS` array (315 entries / 232 anime), `ALL_ANIME`, `AVAILABLE_TYPES`, and `PK_SONGS`. Each song: `{ titleCN, title, anime, artist, type }`. `title` field is the iTunes search term and cache key. PK_SONGS preserves published room indices with null retired slots; never reuse slots or reorder SONGS, append new songs only.
- `legacy-covers.js` — Static HTTPS covers for all 232 original work IDs. Library and answer details prefer exact static covers; failed metadata lookups are not cached permanently. Pre-2020 additions and reviewed credit sources are in `candidates/pre2020-expansion.json`.
- `historical-ranks.js` — Bangumi annual/early TV heat order for historical browsing. Targets are 60 distinct anime per year (2011–2019) and 100 distinct anime through 2010, never 60/100 songs. Multiple OP/ED tracks do not increase the anime count. Preserve existing works outside the ranking.
- `library-presets.mjs` / `preset-ranks.js` — Three frozen popularity presets, stored as source `preset:beginner`, `preset:regular`, `preset:expert`. Applying a preset clears type/watched-only filters but preserves question count and saved follows/imports/mix. Keep original song references. Per-song selection and mistake-book UI/runtime were removed in v72; old selections migrate once to follows and old backups remain readable.
- `style.css` — All styles. CSS custom properties for theming. Note: `.container` must NOT use `overflow: hidden` (causes invisible text in inputs).
- `index_75323.json` — Pre-fetched Bangumi index #75323 (108 anime). Format: `{ total, items: [{ id, name, name_cn, date }] }`. Only this index has a bundled snapshot; public indexes use the official API.

## Input Field Critical Bug

**Do NOT place `<input>` elements inside `.container` or any element with `overflow: hidden` + `border-radius`.** This combination causes typed text to be invisible in Chrome/Edge (the input receives key events and `e.target.value` is correct, but text is not rendered visually). If you need an input, either:
- Place it outside `.container` (e.g., in a `position:fixed` bar)
- Or use only inline styles with no CSS class dependencies

## Key Systems

**Audio:** The quiz and library preview share fetchAudio. Confirmed Apple previews and video IDs are stored on the song. The smart resolver ranks iTunes, YouTube and Bilibili candidates; restricted modes are itunes-youtube and bilibili-only. Resolved results use a session Map keyed by song, artist, anime, theme and source preference. Playback failures can select a backup. User-rejected recordings are stored in rejected_audio_v1 and travel with personal backups. See README for the actual timing and fallback rules.

**Multiplayer:** Firebase Firestore (project: `animequiz-a16c1`). Anonymous auth. Rooms at `artifacts/{projectId}/public/data/rooms/{roomId}`. Real-time sync via `onSnapshot`.

**Anime metadata:** AniList GraphQL API (`https://graphql.anilist.co`) for cover images and romaji titles. Cached in `MemCache` (`anime_detail_cache_v1`).

**Bangumi links:** Bangumi API (`https://api.bgm.tv/search/subject/anime`) with CORS support. Also used: `https://api.bgm.tv/v0/indices/{id}/subjects` for index import (supports direct cross-origin reads).

**Filters (in Settings modal):**
- `filterState.years` — Set-based multi-select
- `filterState.type` — single-select (OP/ED/IN/null)
- `filterState.source` — `null` (all), `'builtin'` (only SONGS), `'custom'` (only custom)
- Applied via `getFilteredSongs()` → calls `getAllSongs()` which merges `SONGS` + `getCustomSongs()`

**Anti-repeat question selection:** `buildPlaylist(pool, n)` prefers tracks absent from the five most recent single-player rounds in `played_games_v1`, shuffles the selected tracks, and avoids starting with the last presented track when possible. `recordPresentedQuestion()` records tracks whose audio reached an answerable state.

**Game modes & hints:**
- `startMode(mode)` starts single-player with `gameMode` = `'anime'` / `'song'` / `'artist'` / `'mixed'`.
- Each question sets `guessType` (`'anime'` / `'song'` / `'artist'`) — fixed by mode, random in mixed, always `'anime'` in PK.
- `getGuessValue(q, guessType)` extracts the target answer; `buildWrongOptions(q, guessType)` builds 3 distractors — for song mode it excludes same-anime and same-artist songs (relaxed to same-anime only when pool is short), artist mode draws from the ALL_ARTISTS equivalent pool, anime mode from ALL_ANIME.
- `renderHintBar()` / `useHint()` — two hints per question, labels adapt to guessType (`song` → artist/anime hints, `artist` → title/anime hints). Scoring multiplier: `hintMult` starts at 1, one hint ×0.6, both hints ×0.36. Hints disabled in review mode and in PK.
- `recordModeLabel()` stamps the mode into the leaderboard entry (`g` field) and answer history (`guessType` / `correctValue`).

**Library auto-update:**
- `npm run discover` writes `candidates/YYYY-MM.json` and `candidates/YYYY-MM.md` for review. See the README for the separate interactive Bangumi-based updater.
- `.github/workflows/update-library.yml` runs on manual dispatch, skips published quarters before fetching, and opens a review PR for a complete, unpublished quarter.
- Seasonal discovery defaults to Bangumi TV heat, up to30 anime candidates, retaining all regular OP/ED tracks. Missing metadata stays documented without forced replacements. Ranking snapshots are in candidates/*-expansion.json.
- Publish reviewed quarters in `seasonal-pools.js` and `seasonal-covers.js`. Keep the index order in `songs.js` for multiplayer and update the affected module cache versions.

**Custom Song Library:**
- Stored in localStorage (`custom_songs_v1`)
- Import via Bangumi index: accepts a public directory ID or URL and reads anime subjects from the Bangumi API
- Import from JSON file: `importCustomSongsFile(file)`
- Export to JSON: `exportCustomSongs()`
- Each song: `{ title, titleCN, anime, artist, year, type }`

**Bangumi Index Import:**
1. For 75323 only, prefer the bundled snapshot. Otherwise read the official index subjects API with `type=2`, advancing by the returned row count.
2. Reuse published OP/ED tracks with the exact Bangumi subject ID. For other anime, use AniList and iTunes (up to 5 search matches).
3. Save new tracks to the personal library and show counts.

**Bilibili (B站) Audio Source:**
- Node proxy (`bili-proxy.mjs`, zero deps, Node built-ins only) — listens on 127.0.0.1:8765
- Start: double-click `启动B站代理.bat` or `node bili-proxy.mjs` (must be running for B站 mode)
- Frontend auto-probes `127.0.0.1:8765` on load (`probeLocalProxy()` in app.js); if reachable, `window.BILI_WORKER_URL` switches to it automatically. Manual override via settings → B站代理地址 (localStorage `bili_proxy_url_v1`). Saved `localhost` values are normalized for compatibility.
- Endpoints (compatible with the Vercel `/api/search` contract): `/api/search?q=xxx` (video search), `/api/search?bvid=xxx` (view + playurl DASH audio, durl fallback), `/stream?url=` (CDN audio pipe with Referer header)
- Why it exists: the default Vercel proxy (anime-song-gamma.vercel.app) runs from overseas IPs and B站 WAF rejects its playurl requests (`no audio stream`), so 仅B站 mode failed for every song. Local proxy runs from the user's own IP → no WAF block.
- Failure hinting in app.js: `biliProxyState.reason` is `proxy-down` (network) or `no-stream` (Vercel WAF reject); 仅B站 mode shows actionable guidance on first failure.
- B站 returns DASH audio streams (M4A/AAC) playable via `<audio>` element
- B站 audio URLs expire quickly — never cached long-term in audioCache
- Default `BILI_WORKER_URL` = `https://anime-song-gamma.vercel.app` (Vercel Serverless `/api/search`), overridden by local proxy when running

**MemCache:** In-memory Map wrapping localStorage for O(1) reads:
```js
const audioCache = new MemCache('audio_cache_v3', 500, 24*60*60*1000);
const animeDetailCache = new MemCache('anime_detail_cache_v1', 300);
const youtubeCache = new MemCache('youtube_cache_v1', 200);
const bilibiliCache = new MemCache('bilibili_cache_v1', 200, 24*60*60*1000);
const bilibiliAudioCache = new MemCache('bilibili_audio_cache_v1', 200, 5*60*1000);
```

**Keyboard Shortcuts:**
- `1-4`: select answer option (only during gameplay, when not locked and no detail/settings open)
- `Space`: play/pause
- `Escape`: close modals
- All shortcuts skip when `document.activeElement` is `INPUT` or `TEXTAREA`

## Song Data

When adding songs, maintain the format exactly. The `title` field is used as the iTunes search term and cache key. Run `npm run validate` to verify fields, duplicates, type legality and cache version consistency:

```bash
npm run validate
```

## Deployment

GitHub Pages via `gh` CLI. After push, wait for build:
```bash
gh api repos/Yuki3303-a11y/anime-song/pages | grep status
```

## Proxy

- App: no proxy needed for users
- Dev CLI (curl/git push): may need `http://127.0.0.1:7897` (Clash Verge)
- Git push: `git -c http.proxy=http://127.0.0.1:7897 -c https.proxy=http://127.0.0.1:7897 push`
