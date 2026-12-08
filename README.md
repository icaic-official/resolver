# ICPC-style Contest Resolver

A small, dependency-free static web app that imports contest submission data in the browser and plays it back as an
ICPC-style resolver for a prize ceremony. The board starts at the beginning of the contest (teams in alphabetical
order, every result hidden) or at a freeze time you choose, and hidden submissions are revealed one by one from the
bottom up. Teams move up as they gain places, and each prize winner gets a full-screen award card
once their place is final.

Designed to work with **any competition platform** using a fixed CSV/TSV upload format (easy to produce from Yandex
Contest exports or custom scripts).

No backend and no runtime dependencies. Everything runs client-side in the browser—uploaded CSV/JSON files and settings
are cached locally in the browser (`IndexedDB` + `localStorage`), so the app can be hosted directly on **GitHub Pages**
or any static file host.

## Deployment (GitHub Pages)

This repository includes `.github/workflows/pages.yml`, which automatically deploys `public/` to GitHub Pages on every
push to `main`.

To run locally for development (optional, uses Node.js 18+ only as a static file server):

```bash
npm start                 # http://localhost:3000  (admin: http://localhost:3000/admin.html)
npm test
```

## Upload format (CSV / TSV)

Both comma-separated (`.csv`) and tab-separated (`.tsv`) UTF-8 files are supported.

### Submissions CSV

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

### Transforming from Yandex Contest exports

Yandex Contest submission exports (whether CSV/TSV from the admin panel or JSON from scripts) map directly:

- `author` / `login` → `login`
- `problemAlias` → `problem`
- `timeFromStart` (ms) → append `ms` (e.g. `5025000ms`), divide by 1000 for seconds, or format as `HH:MM:SS`
- `verdict` → `verdict` (Yandex codes and full names work as-is)
- `score` → `score`

## Presentation workflow

1. Open `admin.html`. Load your **Submissions CSV** (or a cached JSON file) and configure the title, subtitle,
   scoring mode, score direction (Scoring mode only), and optionally a **Freeze time** (`HH:MM:SS`, `HH:MM`, or minutes from contest
   start). With no freeze time the resolver starts from the start of the contest: all teams are tied, listed
   alphabetically, and every submission is revealed during the ceremony. With a freeze time it starts from the
   standings at that time, with submissions at or after it hidden until revealed. Data is parsed and cached locally
   in your browser—nothing is sent to a server.
2. Open the resolver (`index.html`) on the projector in the same browser and press **F11** for fullscreen.

| Key | Action |
|---|---|
| Space / → / Enter / click | next step (reveal one frozen cell, show or dismiss an award) |
| ← / Backspace | undo |
| F | instantly resolve everything below the award zone (stops before any reveal that could land in an award place) |
| A | autoplay on/off (pauses at each award) |
| R R | restart |
| Esc | dismiss award or stop autoplay |

Progress is saved in the browser's `localStorage`, so an accidental reload resumes where you left off.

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
* **Scoring**: sum of the best score per problem, with the **Score direction** set on the admin page:
  * **Ascending** (default, higher is better): every problem starts at `0`, the best submission is the highest one,
    `#1` is the highest total and the last place the lowest.
  * **Descending** (lower is better, for loss/error values): every team starts every problem at the **Starting score**
    set on the admin page (required, must not be `0`), the best submission is the lowest one, `#1` is the lowest
    total and the last place the highest. A submission worse than the starting score does not change it. The resolver
    refuses to start until a starting score is set.

  Ties share a place, or are optionally broken by the earlier time of the last improvement. A problem counts as
  "full" at the best score anyone achieved on it. The direction applies to Scoring mode only; ICPC and ICAIC
  define their own ordering.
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
  * The ranking always puts the higher normalized total first. The admin page's **Score direction** and
    **Starting score** do not apply: a lower-is-better metric is declared per task (`lower`) and negated before
    normalization, as the rules specify.
* Submissions still being judged, or after the contest end (upsolving), are ignored.

## Layout

* `public/`: static site deployed to GitHub Pages
  * `public/index.html`, `public/js/app.js`, `public/resolver.css`: the presentation screen
  * `public/admin.html`, `public/js/admin.js`, `public/admin.css`: the admin page
  * `public/js/import.js`: client-side CSV/TSV parser and importer for contest submissions
  * `public/js/storage.js`: client-side settings (`localStorage`) and contest cache (`IndexedDB` with `localStorage` fallback)
  * `public/js/model.js`: scoring and the resolver state machine (shared by the browser and tests)
  * `public/js/demo.js`: demo contest generator
  * `public/fonts/`: Sofia Sans Condensed (SIL OFL), bundled so the screen looks the same offline
* `server.js`: optional zero-dependency static file server for local development
* `.github/workflows/pages.yml`: GitHub Actions workflow to deploy `public/` to GitHub Pages
* `data/`: example submissions CSV files
