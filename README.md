# ICPC-style resolver for Yandex Contest

A small web app that downloads a contest's results from **Yandex Contest** and caches them. It then plays them
back as an ICPC resolver for a prize ceremony. The board starts at the frozen standings, and frozen
submissions are revealed one by one from the bottom up. Teams move up as they gain places, and each prize
winner gets a full-screen award card once their place is final.

No dependencies. It needs only Node.js 18 or newer.

```bash
npm start                 # http://localhost:3000  (admin: http://localhost:3000/admin)
ADMIN_PASSWORD=secret npm start   # recommended: the cached results are spoilers
npm test
```

## Getting results from Yandex Contest

The app uses the official **Yandex Contest Public API v2**:
`https://api.contest.yandex.net/api/public/v2`. Its Swagger UI is
`https://api.contest.yandex.net/api/public/swagger-ui.html`.

| What | Endpoint | Used for |
|---|---|---|
| Contest info | `GET /contests/{id}` | name, `startTime`, `duration`, **`freezeTime`**, `standingsPlugin` (acm / scoring / ioi …) |
| Problems | `GET /contests/{id}/problems` | aliases and names (columns) |
| Submissions | `GET /contests/{id}/submissions?page=&pageSize=` | every run: `authorId`, `problemAlias`, `verdict`, `score`, `timeFromStart` (ms) |
| Participants | `GET /contests/{id}/participants` | logins and names (needs `contest:manage`) |
| Standings | `GET /contests/{id}/standings?forJudge=true` | official, unfrozen standings, shown next to the preview so you can compare |

The public standings are frozen, so the resolver does not use them. It **replays every submission**
to compute both the frozen board (submissions before the freeze) and the final board.

### Token

1. **Use an account that is an administrator of the contest.** Without admin rights, `/submissions`
   returns only that account's own runs.
2. Create an OAuth app at <https://oauth.yandex.ru/client/new/>. Choose platform "Web services" with redirect URI
   `https://oauth.yandex.ru/verification_code`, and add the access right **`contest:manage`** (optionally `contest:submit`).
3. Sign in as the admin account and open
   `https://oauth.yandex.ru/authorize?response_type=token&client_id=<ClientID>`. Copy the token.
4. Paste it into the admin page, or set `YANDEX_TOKEN=...` in the environment. The server sends it as
   `Authorization: OAuth <token>`. The token is stored only in `data/settings.json` (gitignored) and is
   never sent to the browser.

## Presentation workflow

1. Open `/admin`. Enter the contest ID (the number in `contest.yandex.ru/contest/<ID>/`) and the token,
   then click **Fetch results from Yandex**. You can also run `npm run fetch` from a terminal.
2. Check the warnings and the **Preview** (final standings, compared with the official Yandex standings).
   Adjust the settings: rules (auto-detected), freeze time if the contest had none, awards, excluded jury
   accounts, and display names.
3. Optionally **Export cache JSON** as a backup. You can import it on the presentation machine to run
   fully offline.
4. Open `/` on the projector and press **F11** for fullscreen.

| Key | Action |
|---|---|
| Space / → / Enter / click | next step (reveal one frozen cell, show or dismiss an award) |
| ← / Backspace | undo |
| F | instantly resolve everything below the award zone (stops before any reveal that could land in an award place) |
| A | autoplay on/off (pauses at each award) |
| R R | restart |
| H | show/hide the key help |

Progress is saved in the browser's localStorage, so an accidental reload resumes where you left off.

### Awards

One award per line: `place[-place]: Title #color`, for example:

```
1: 1st Place #f5c542
2: 2nd Place #c9d1dc
3: 3rd Place #d08a4a
4-10: Honorable Mention #6ea8ff
```

### Rules

* **ICPC**: problems solved, then penalty (solve minute + 20 per earlier rejected attempt). Compilation
  errors are ignored unless you enable counting them. Equal solved and penalty share a place.
* **Scoring**: sum of the best score per problem. Ties share a place, or are optionally broken by the
  earlier time of the last improvement. A problem counts as "full" at the highest score anyone achieved on it.
* Submissions still being judged, or after the contest end (upsolving), are ignored. You can include
  post-end submissions in the settings.
* The freeze comes from the contest's `freezeTime`. If the contest had no freeze, set "Freeze time" in the
  admin page, for example 240 for the last hour of a 5-hour contest.

## Cache format

`data/cache.json` (the previous one is kept as `cache.previous.json`):

```jsonc
{
  "source": "yandex", "contestId": "12345", "fetchedAt": "…",
  "contest": { "name": "…", "startTime": "…", "duration": 18000, "freezeTime": 14400, "standingsPlugin": "acm" },
  "problems": [{ "alias": "A", "name": "…" }],
  "participants": [{ "id": 1, "login": "team01", "name": "…" }],
  "submissions": [{ "id": 1, "participantId": 1, "problem": "A", "timeMs": 123456, "verdict": "OK", "score": 100 }],
  "yandexStandings": [{ "participantId": 1, "place": 1, "score": "…" }],
  "warnings": []
}
```

You can build this file from any other source and import it on the admin page.

## Layout

* `server.js`: static files plus a JSON API (`/api/state`, `/api/settings`, `/api/refresh`, `/api/demo`, `/api/cache`)
* `lib/yandex.js`: Yandex Contest API client and normalization
* `lib/store.js`: settings and cache on disk (`DATA_DIR`, default `./data`)
* `lib/demo.js`: demo contest generator
* `public/js/model.js`: scoring and the resolver state machine (shared by the browser and the tests)
* `public/js/app.js`, `public/resolver.css`: the presentation screen
* `public/fonts/`: Sofia Sans Condensed (SIL OFL), bundled so the screen looks the same offline
* `public/admin.html`, `public/js/admin.js`: the admin page
