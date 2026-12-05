# ICPC-style Contest Resolver

A small, dependency-free web app that imports contest submission data and plays it back as an ICPC-style
resolver for a prize ceremony. The board starts at the frozen standings, and frozen submissions are revealed
one by one from the bottom up. Teams move up as they gain places, and each prize winner gets a full-screen
award card once their place is final.

Designed to work with **any competition platform** using a fixed CSV/TSV upload format (easy to produce from
Yandex Contest exports or custom scripts), with an **optional final leaderboard upload** for automated parity
checking before the live presentation.

No dependencies. It needs only Node.js 18 or newer.

```bash
npm start                 # http://localhost:3000  (admin: http://localhost:3000/admin)
ADMIN_PASSWORD=secret npm start   # recommended: the cached results are spoilers
npm test
```

## Upload format (CSV / TSV)

Both comma-separated (`.csv`) and tab-separated (`.tsv`) UTF-8 files are supported. Starter templates can be
downloaded directly from `/admin` (`/api/template/submissions` and `/api/template/leaderboard`).

### 1. Submissions CSV (required)

Header columns (case-insensitive, any column order):

| Column | Required | Description |
|---|---|---|
| `login` | Yes | Unique participant/team identifier (maps to Yandex Contest `login` / `author`). |
| `problem` | Yes | Problem alias (e.g. `A`, `B`, `C`). |
| `time` | Yes | Time from contest start: `HH:MM:SS` (e.g. `01:23:45`), plain seconds (e.g. `5025`), or explicit units (`5025000ms`, `5025s`, `83.75m`). |
| `verdict` | Yes | Submission verdict (`OK`/`AC`, `WA`, `TL`, `ML`, `RE`, `CE`, `PT`, etc.; Yandex full-name verdicts like `CompilationError` are also recognized). |
| `score` | No | Numeric score for scoring/IOI contests (leave blank for ICPC). |
| `name` | No | Team/participant display name (defaults to `login`). |
| `country` (or `flag`) | No | Optional 2-letter ISO country code (e.g. `SG`, `JP`) or flag emoji displayed next to the team name. |
| `id` | No | Submission ID for tie-breaking same-timestamp runs (defaults to row order). |
| `virtual` | No | `true`/`1`/`yes` for virtual participations (excluded by default). |

Example:

```csv
id,login,name,country,problem,time,verdict,score
1,team01,Gradient Descenders,SG,A,00:15:30,WA,
2,team01,Gradient Descenders,SG,A,00:24:10,OK,
3,team02,Neural Owls,JP,A,00:31:00,OK,
4,team02,Neural Owls,JP,B,04:12:05,OK,
5,team01,Gradient Descenders,SG,B,04:35:00,OK,
```

### 2. Final leaderboard CSV (optional, for parity checking)

Upload the official final standings to verify that the resolver's replayed final standings match 100% before
going on stage.

| Column | Required | Description |
|---|---|---|
| `place` (or `rank`) | Yes | Final rank (integer, e.g. `1`, `2`; tie ranges like `2-3` are accepted as `2`). |
| `login` | Yes | Participant/team identifier matching `login` in the submissions CSV. |
| `name` | No | Display name (shown if the team is missing from computed standings). |
| `country` (or `flag`) | No | Optional 2-letter ISO country code or flag emoji (also backfills teams missing a country in the submissions CSV). |
| `solved` | No | Number of problems solved (ICPC mode). |
| `penalty` | No | Total penalty (ICPC mode). |
| `score` | No | Total score (Scoring mode; also used as `solved` in ICPC mode if `solved` is omitted). |

Example:

```csv
place,login,name,country,solved,penalty,score
1,team02,Neural Owls,JP,2,283,
2,team01,Gradient Descenders,SG,2,319,
```

### Transforming from Yandex Contest exports

Yandex Contest submission exports (whether CSV/TSV from the admin panel or JSON from scripts) map directly:

- `author` / `login` → `login`
- `problemAlias` → `problem`
- `timeFromStart` (ms) → append `ms` (e.g. `5025000ms`), divide by 1000 for seconds, or format as `HH:MM:SS`
- `verdict` → `verdict` (Yandex codes and full names work as-is)
- `score` → `score`

## Presentation workflow

1. Open `/admin`. Upload your **Submissions CSV** and optionally your **Final leaderboard CSV**, along with
   an optional contest name and duration.
2. Check the **Parity check** banner and **Preview** table in Section 4. Adjust settings (scoring rules,
   freeze time, penalty, CE handling, excluded jury accounts, display names) until parity passes cleanly.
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
| Esc | dismiss award or stop autoplay |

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
* **ICAIC** (`mode: "icaic"`): implements the [ICAIC contest scoring rules](https://icaic-official.github.io/docs/contest-rules.html):
  * Raw metrics are converted to higher-is-better (`raw` for `higher`, `-raw` for `lower`) and normalized linearly
    to `0–100` using `Reference_Score = Min_Score + 0.9 × (SC_Score - Min_Score)`,
    `Max_Score = max(Reference_Score, Max_Submission)`, and
    `Norm_Score = clamp(100 × (Submission_Score - Min_Score) / (Max_Score - Min_Score), 0, 100)`.
  * Configure per-task `direction`, `baseline`, and `sc` via `icaicTasks` (e.g. `A: higher 0.60 0.95` / `B: lower 5 2`)
    or on problem entries in cache JSON.
  * Failed or non-finite submissions receive `0` points and are excluded from normalization. Excluded/disqualified
    participants are excluded from normalization.
  * Optional `selected`, `test_score`, and `test_verdict` CSV columns enable Section 2.7 two-submission selection
    (up to 2 explicit selections, auto-filled by highest validation score breaking ties in favor of later submissions)
    and test-set normalization across selected submissions only.
  * Full IEEE 754 double precision is used for normalization, summation, and ranking; scores display to 4 decimal places.
  * Ties are broken by lower total submission time summed across tasks that beat the baseline (using the earlier
    submission if two earn the same task score; other tasks and failed runs add no time). Remaining ties share a rank.
* Submissions still being judged, or after the contest end (upsolving), are ignored. You can include
  post-end submissions in the settings.
* Set **Freeze time, minutes from start** in the admin page (for example `240` for the last hour of a
  5-hour contest).

## Cache format

`data/cache.json` (the previous one is kept as `cache.previous.json`):

```jsonc
{
  "source": "upload", "contestId": "icaic-2026", "fetchedAt": "…",
  "contest": { "name": "…", "startTime": null, "duration": 18000, "freezeTime": null, "standingsPlugin": "acm" },
  "problems": [{ "alias": "A", "name": "A" }],
  "participants": [{ "id": "team01", "login": "team01", "name": "…" }],
  "submissions": [{ "id": 1, "participantId": "team01", "problem": "A", "timeMs": 123456, "verdict": "OK", "score": null }],
  "expectedStandings": [{ "place": 1, "login": "team01", "name": "…", "solved": 2, "penalty": 319, "score": null }],
  "warnings": []
}
```

## Layout

* `server.js`: static files plus a JSON API (`/api/state`, `/api/settings`, `/api/upload`, `/api/leaderboard`, `/api/template/*`, `/api/demo`, `/api/cache`)
* `lib/import.js`: CSV/TSV parser and importer for submissions and optional parity leaderboards
* `lib/store.js`: settings and cache on disk (`DATA_DIR`, default `./data`)
* `lib/demo.js`: demo contest generator
* `public/js/model.js`: scoring, parity checking, and the resolver state machine (shared by the browser and tests)
* `public/js/app.js`, `public/resolver.css`: the presentation screen
* `public/fonts/`: Sofia Sans Condensed (SIL OFL), bundled so the screen looks the same offline
* `public/admin.html`, `public/js/admin.js`: the admin page
