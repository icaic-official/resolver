# ICAIC Contest Resolver

A small, dependency-free static web app that imports ICAIC contest submissions in the browser and plays them back
as a staged resolver for the closing ceremony: validation scores task by task, then the test scores of flagged
submissions, then the flagged submissions made after the scoreboard freeze one by one, then the best score on
each task, and finally the medals.

Scoring follows the [ICAIC contest rules](https://icaic-official.github.io/docs/contest-rules.html).

No backend and no runtime dependencies. Everything runs client-side in the browser—uploaded JSON/CSV files and settings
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

## Upload format (JSON)

The submissions file is a UTF-8 JSON array with one object per submission. Field names are
case-insensitive and may come in any order. Values may be strings, numbers or booleans; a missing
field or `null` counts as blank.

| Field | Required | Description |
|---|---|---|
| `runId` | No | Submission ID for ordering same-timestamp runs (defaults to the order in the file). |
| `login` | Yes | Unique participant/team identifier. |
| `name` | No | Display name (defaults to `login`). |
| `problem` | Yes | Task alias (e.g. `A`, `B`, `C`). Tasks are shown in alphabetical order. |
| `chosen` | No | `true` (or `1`/`"yes"`) when the submission is chosen for final scoring: at most two per participant and task (rules 2.7); a file with more is refused, and the admin page warns of tasks a participant submitted to with none chosen. |
| `privateScore` | No | Raw metric on the hidden test set. Only counts for chosen submissions. |
| `publicScore` | No | Raw metric on the validation set (the public leaderboard value during the contest). |
| `verdict` | Yes | Yandex Contest's verdict. Only `OK` is an accepted run, whose `privateScore` counts; `WA`, `TL`, `ML`, `RE`, `PE`, `CE` and similar are failed runs (their `publicScore` still counts for the validation stages, as on the public leaderboard); runs still being judged are ignored. A verdict that is not Yandex Contest's is counted as a failed run, and the admin page lists it. |
| `timeFromStart` | Yes | Time from contest start: `"HH:MM:SS"` (e.g. `"01:23:45"`), plain seconds (e.g. `5025`), or explicit units (`5025000ms`, `5025s`, `83.75m`). It is also the submission time the ranking counts (rules 2.8), which breaks ties on the total test score. Other fields, such as `usedTimeMillis`, are ignored. |
| `virtual` | No | `true` (or `1`/`"yes"`) for virtual participations (excluded). |

Internally `runId` is the submission `id`, `chosen` is `flagged`, `privateScore` is `testScore`,
`publicScore` is `valScore`, `timeFromStart` is `time`; the rest of this document uses the internal names.

Example:

```json
[
  { "runId": 1, "login": "team01", "name": "Gradient Descenders", "problem": "A", "chosen": true, "privateScore": 0.8125, "publicScore": 0.8400, "verdict": "OK", "timeFromStart": "00:24:10" },
  { "runId": 2, "login": "team02", "name": "Neural Owls", "problem": "A", "chosen": true, "privateScore": 0.9010, "publicScore": 0.8850, "verdict": "OK", "timeFromStart": "00:31:00" },
  { "runId": 3, "login": "team01", "name": "Gradient Descenders", "problem": "A", "chosen": false, "privateScore": 0.7900, "publicScore": 0.8600, "verdict": "OK", "timeFromStart": "03:02:00" },
  { "runId": 4, "login": "team01", "name": "Gradient Descenders", "problem": "A", "chosen": true, "privateScore": 0.8800, "publicScore": 0.8700, "verdict": "OK", "timeFromStart": "04:35:00" }
]
```

`data/icaic-demo-submissions.json` is a complete example. A previously cached contest file (a JSON
object rather than an array) is also accepted.

For rehearsals, `data/synthetic-individual-submissions.json` (36 participants) and
`data/synthetic-team-submissions.json` (22 teams) hold synthetic contests on three tasks A–C each, with
`data/synthetic-reference-scores.csv` as their reference scores (both contests in one file). Use a freeze
time of `05:00:00` and a duration of `06:00:00`. Regenerate them with `node scripts/generate-synthetic.js [seed]`.

### Scicomm Reference Scores (CSV / TSV)

A second file, loaded in the last step of the admin page's set-up popup, gives the baseline (`Min_Score`)
and Scientific Committee (`SC_Score`) results that the scores are normalized against, one row per task and contest,
separately for the validation and the test data. One file holds the tasks of both the team and the individual
contest; the resolver uses the rows of the contest type chosen in the popup's first step.

| Column | Required | Description |
|---|---|---|
| `ps_letter` | Yes | Task alias, matching `problem` in the submissions JSON (case-insensitive). |
| `contest` | Yes | `team` or `individual`: the contest the task belongs to. `practice` rows are ignored. |
| `ps_name` | No | Task name, shown in the admin page's table and in the tooltip of a best-score badge. |
| `direction (better)` | Yes | `higher` or `lower`: which raw metric values are better. |
| `Min_Score (validation)`, `SC_Score (validation)` | Yes | Baseline and SC metric on the validation data; normalize `publicScore`. |
| `Min_Score (test)`, `SC_Score (test)` | Yes | Baseline and SC metric on the test data; normalize `privateScore`. |

Scores are raw metrics, like the submission scores: on a lower-is-better task the SC score is below the Min
score. (A lower-is-better row written already negated, in the rules' higher-is-better form, is also accepted.)
The SC score must beat the Min score on both data sets, otherwise the file is rejected.

```csv
ps_letter,contest,ps_name,direction (better),Min_Score (validation),SC_Score (validation),Min_Score (test),SC_Score (test)
A,team,Image Classification,higher,0.60,0.95,0.58,0.93
B,team,Tabular Regression,lower,5.0,2.0,5.2,2.1
A,individual,Text Classification,higher,0.70,0.90,0.68,0.88
P,practice,Warm-up,higher,0,1,0,1
```

The reference scores are stored with the settings in the browser, so they stay in place when another
submissions file is loaded; **No reference scores** in the popup clears them.

## Presentation workflow

1. Open `admin.html`. Its board shows what the resolver has loaded (`-` where nothing is loaded yet). Press
   **Set up contest** (**Change contest** once one is loaded) and go through the popup's three steps; nothing
   is saved until **Finish**, and **Cancel** leaves everything as it was:
   1. **Contest**: the type (Team or Individual), the header and the subheader, prefilled with `ICAIC <year>`
      and `Team Contest` / `Individual Contest`. The name column reads "Team" or "Participant" to match.
   2. **Submissions**: the **Submissions JSON** of that contest (or a cached contest JSON file), with the
      **Freeze time** (the scoreboard freeze) and the **Contest duration** (`HH:MM:SS`, `HH:MM`, or minutes
      from contest start). The file is checked as soon as it is picked.
   3. **Reference scores**: the **Scicomm Reference Scores** CSV, which may hold both contests, or no
      reference scores. The rows of the chosen contest are shown and checked against the tasks of the
      submissions before finishing.

   Every step starts from what was entered before and offers **Use the previous upload**: the last
   submissions file of each contest type is kept, so switching between the individual and the team contest
   needs no new upload, and the reference scores stay until another file replaces them.
   Data is parsed and cached locally in your browser—nothing is sent to a server.
   The **Contest duration** drives the **Time Left** clock in the
   resolver's header: it follows the contest time of the latest revealed submission. On the press that
   goes to a submission the board first scrolls to its participant, and then the clock counts down to
   the submission's time (0.3 seconds); once the last submission is revealed the clock disappears and the words
   **Contest Over** take its place, for the best scores and the medals too. It is full with an hour or more left. Its colour goes from green (an hour or more left)
   through orange (30 minutes) to red (15 minutes), and it flashes red in the last 15 minutes.
   Submissions after the end are dropped.
2. Open the resolver (`index.html`) on the projector in the same browser and press **F11** for fullscreen.

| Key | Action |
|---|---|
| Space / → / Enter / click | next step |
| ← / Backspace | undo |
| scroll wheel | scroll the leaderboard up / down (the next step snaps back) |
| F | skip to the flagged standings, then past the remaining reveals |
| + / − / 0 | bigger / smaller / default text in the leaderboard rows (remembered by the browser) |
| A | autoplay on/off |
| R R | restart |
| Esc | stop autoplay |
| V | record a video of the run (see [Recording](#recording)); again to stop early |
| M | music and sound effects / sound effects only / sound off (remembered by the browser), when Sound is on in the admin page |

By hand, the best scores and the medals advance on Space only. Autoplay runs through them by itself: it
pauses on each task's highlighted column, finds its best scorer, and after the last one shows the medals.

The admin page shows, with the loaded data, about how long autoplay takes from the first stage to the
medals (see [Pacing](#pacing)). Most of it is the reveals, whose number follows the freeze time.

The middle of the header shows the current phase (Alphabetical Order; Pre-Scoreboard Freeze: Task A,
Tasks A + B, ...; After Scoreboard Freeze; Final Standings once the last submission is shown), under it the data set the board shows (Unnormalised Validation Set,
Normalised Validation Set or Normalised Test Set). Once the test scores are shown, the bottom of the screen
has a bar that fills as the reveals go and, at its right, how many reveals are left (then that all are
revealed). With the medals the bar grows across the whole width, with Final Standings written inside it.

The resolver plays music it composes as it goes, synthesized in the browser (no audio files); see
[Music](#music). It is silent unless **Sound** is checked in the Debug card of the admin page (off by default;
an open resolver tab follows the checkbox). The browser only plays sound after the first key press or click on the page.

When a revealed submission moves a participant, the board stays on that participant's new position until the
next step; a participant moving down takes its new place number before it slides down. Rows going up are
outlined green and rows going down red while they move, here and in the whole-board stages.

Progress is saved in the browser's `localStorage`, so an accidental reload resumes where you left off.

### Recording

**V** records the run as a video: the browser asks which tab to share (choose the resolver's own,
which it offers first), and autoplay then runs from where the resolver stands to the medals. The
music is recorded with it when Sound is on. The recording stops by itself once the medals' confetti has
left the screen and the board has stood for a second (the same end as `make video`), or on **V** again or when the sharing is stopped from the browser's bar,
and the file downloads. In Chrome and Edge it is an MP4 that PowerPoint and the players of Windows and
macOS take as it is: H.264 at a constant 60 frames a second, no larger than 1920x1080 (the tab is scaled
to fit, its shape kept), AAC sound, with its index at the front; the page encodes it with WebCodecs and
writes the file itself (`public/js/record.js`), a frame the capture missed being the one before it again.
Other browsers record what their MediaRecorder can (a fragmented MP4 or a WebM, at a varying frame rate),
which a presentation may need converted. A 16:9 window, or fullscreen (**F11**), gives exactly 1920x1080.
V is a live capture of the screen: for a frame-exact video, use `make video` (below). Nothing on the
board shows that it records; the tab's title starts with ● REC.

### Rendering the video headless (`make video`)

`scripts/record-video.js` renders the same run to an MP4 without a screen, on macOS or Linux: from the
board as it stands, autoplay to the medals, to the end V stops at. It needs `npm install`, ffmpeg on the
PATH and Google Chrome (or Playwright's Chromium with `--browser chromium`). The page runs on a clock of its
own (`scripts/page-clock.js`): every frame is the page exactly 1/fps later, however long the picture takes,
so the video plays exactly as the browser would, never drops a frame, and comes out the same at 30 or 60
fps. The render is slower or faster than real time depending on the machine; it renders slices in parallel
and checks that each is where a dry run was before joining them.

```sh
make video ARGS="--type team --submissions team-contest.json --reference ICAIC26-constants.csv \
  --freeze 05:00:00 --duration 06:00:00 --out team.mp4"
```

Its options are the admin page's and the presenter's: `--type`, `--submissions`, `--reference`, `--freeze`,
`--duration`, `--title`, `--subtitle`, `--debug`, `--sound` (off by default, as on the admin page), the rows'
`--text-size` in percent (as + and −), and the screen's `--scale`; then `--width`, `--height`, `--fps`
(default 60), `--lead`, `--tail`, `--crf`, `--jobs`, `--max-minutes` and `--browser`. The input is checked as
the admin page checks it, with the same messages; `--help` lists them all. With `--sound`, the music's cues
are logged with the page's clock and played afterwards by the same music engine on an
`OfflineAudioContext`, so the sound is in step with the picture. The file is made for PowerPoint and
the usual players: H.264 High at level 4.2 (1920x1080 at 60 fps; a larger `--width` or `--scale` goes past
what older Windows decoders take), TV range BT.709, AAC, with its index at the front.

### Debug mode

The **Debug mode** checkbox on the admin page makes the resolver show, at every stage, each participant's
normalized `valScore` under every task cell and a **Val total** column with their sum over all tasks. These
are the validation scores of the flagged submissions of the whole contest, those after the freeze included
(the highest `valScore` among a participant's flagged submissions on the task): the values behind the
validation order of the test stages: the order in which participants sharing a rank are listed, and that of
those still without a flagged result. (The validation stages themselves
show the best scores at the freeze, flagged or not, so the two can differ.)
Every score in a task cell also has the raw one it was normalized from to its right, in smaller type: the
`valScore` beside the validation score, and beside the cell's own score the `valScore` (validation stages) or
the `testScore` (test stages) of the submission behind it. The cell's tooltip says which is which.
In the test stages each result also has, in blue after its raw score, the submission time (from the contest start) of the submission it
comes from (struck through when the score is `0`, as that time is not counted), and a **Time** column after
the Score has their total: the submission time that breaks ties on the score.
Each row has a copy button after the participant's name, which copies that row as the board shows it at
the current step: place, name, per task the score, its raw score, its submission time in ms, the validation score and
its raw score, then the Val total, the Score, and the total submission time in ms. **Copy all** in the header copies every row in the order of the board, under a line
of column titles. The values are tab-separated, for pasting into a spreadsheet, and the numbers are at full
precision rather than the 4 decimals on screen; a result still to be revealed is `?`.
It applies as soon as it is toggled, also to a resolver tab that is already open, and keeps
the current step. A "Debug" tag under the title marks it; turn it off before presenting.

### Stages

Each press of Space is one step:

1. **Start**: participants in alphabetical order, no scores, no places, no total.
2. **Task A, raw**: the unnormalized `valScore` of the first task from submissions before the freeze. Everyone
   is reordered at once and places appear. No total is shown.
3. **Task A, normalized**: the same scores normalized to `0–100`; everyone is reordered at once.
4. **Task B, C, ...**: one step per further task shows its normalized `valScore`; everyone is reordered at once
   by the sum of the normalized validation scores shown so far. The sum itself is not displayed.
5. **Flagged standings**: the board switches to test scores. Participants with a flagged submission before the
   freeze move to the top, ordered by their actual total at the freeze (their highest normalized `testScore`
   among those submissions per task). The **Score** column appears for them. The others wait below in
   validation order (by the validation scores of their flagged submissions, those after the freeze included),
   with `?` on tasks where a flagged result is still to come.
6. **Reveals**: flagged submissions made after the freeze, in chronological order across all tasks, two
   steps each: the first moves to the participant and highlights the task's cell, the second reveals the
   score (undo on a highlighted cell only moves the highlight back), quickly when little changes and slowly
   for a long jump or a landing near the top (see [Pacing](#pacing)). A participant's result on a task is always the highest `testScore` among their flagged submissions:
   a revealed submission with a higher test score than the result they hold replaces it, and one without is
   skipped, whatever its `valScore` (a result never goes down). A participant's first flagged result on a task
   is always shown, even when it scores `0`.
   A result on the board that a submission still to be revealed replaces is shown with its score on the moving
   striped background of a `?` cell; the result that counts in the end is solid.
7. **Best scores**: two steps per task, in task order. The first goes to the top of the board and highlights
   the task's column; the second runs a light down the column from the top row, slowing as it goes and
   scrolling the board along, to the participant with the overall best final score on that task (the highest
   on the board on a tie), who is spotlit (all of them on a tie), and a gold hexagon badge with the task letter and a star pops in
   next to their name. Undo on a highlighted column only removes the highlight. Badges stack. Tasks where nobody scored above `0` are skipped.
8. **Medals**: the final standings with gold, silver and bronze. Each medal's rows are tinted in its colour
   and joined by one block down their left edge that names the medal.

The validation stages (2–4) are a presentation choice, not a ranking of the rules: on Yandex Contest the
validation leaderboard is raw, per task (rules 2.7). To build up to the final standings, the resolver
normalizes the validation scores as the test scores are (rules 2.8) and combines the tasks one at a time,
so that the board ends the validation stages on the scale the normalized test scores then replace.

The whole-board steps (2–5) each play in four moves, with a short pause between them: the board flies quickly
from top to bottom over the standings as they are; flies back up, each row's new scores
popping out at irregular intervals as it passes; sorts into the new order while scrolling down, the rows that
change place lifting out, gliding to their new spots over the length of the scroll, and settling back in; and
scrolls back up over the new rankings. A step that leaves every row in its place ends once the scores are
shown. Pops are tinted by the change in the row's score: green when it went up,
red when it went down, stronger the bigger the change (single-submission reveals are tinted the same way).

### Pacing

The ceremony is short, so a step takes as long as it is worth (`public/js/pacing.js`). A whole-board step takes
about 9 seconds for 36 participants (about 13 for 80).

Every reveal still takes two presses: the first moves to the participant, whose cell pulses, and the second
shows the score. What follows the second press takes the same time for every reveal (`REVEAL_MS`): the cell
pulses on for 0.18 seconds, the score pops out and stands on its own for 0.22, the overtaken rows take their
new place numbers for 0.11, and the row climbs. It climbs at one steady speed, 32 ms a row (`ROW_MS`), so a
jump of 5 places takes 0.16 seconds, one of 30 about a second, and only the length of the climb tells a long
jump from a short one.

These are set so that a run of 103 reveals finishes comfortably in seven minutes: about a minute of pops and
climbs and a little over another of going to the participants (0.4 seconds of scroll and 0.3 of the clock
each), which leaves well over a second for each of a reveal's two presses. Raise them for a more leisurely
show.

Every reveal also has an excitement from 0 to 1, which the music and autoplay's pauses follow: the greatest of
how far the participant climbs (logarithmic: the first places count the most and a jump over 60% of the board
is full); where it lands, if it overtakes anyone and ends on a medal place (0.35 on place 12, rising to 1 on
place 1); and half the size of the score change (a full task, 100 points, is 0.5). Autoplay waits 1.2 seconds
on each participant before revealing, then a fraction of a second after a dull reveal and up to half a second
after the biggest ones.

### Music

`public/js/music.js` is a step sequencer that makes up a minor-key score from where the resolver stands, and
plays what happens on the board as part of that score rather than as sound effects over it.

* **Suspense builds with the resolver.** The alphabetical order has only a quiet pad and a few bell notes.
  Every validation stage, the flagged standings and then every reveal raise the intensity, which adds layers
  (a pulsing bass, a heartbeat kick, ticking hats, an arpeggio, a backbeat, tremolo strings), quickens the
  tempo from 70 to 116 beats per minute, raises the volume, and moves the key up a semitone four times on
  the way. A jump in the resolver (fast forward, undo) is eased in over a few seconds.
* **A selected reveal holds its breath.** The first press of a reveal moves the groove onto a suspended
  dominant chord, where it stays until the second press. Nothing cuts out: the groove keeps its place in the
  bar and thins a little over four seconds, while a ticking clock and tremolo strings fade in.
  What a hold adds also fades out slowly after its reveal has landed, and the next selection builds on
  whatever is left, so quick reveals in a row keep their suspense instead of starting over each time.
* **The reveal scales with the jump.** The new score pops as two rising notes (a dull knock when it changed
  nothing). When the participant climbs, a riser and a drum roll build while the row moves, and every row it
  overtakes plays a plucked note, each a step higher up the scale and slowing down with the row, so that the
  run arrives on the tonic exactly as the row lands: a bell, a chord, a boom and a cymbal, where the groove
  picks up again. How long the run is, how high it ends, and how loud the riser, the roll and the landing are
  all follow the size of the jump (logarithmically, so the first places count the most; a jump over 60% of
  the board is full strength): one place is two quiet notes, a jump over half the board the loudest moment
  of the show, with timpani under the roll. Landing in first place adds a flourish. A reveal that overtakes
  nobody lets the tension drain away instead.
* **Whole-board stages.** The fly over the standings is a harp run; each row showing its new score is a
  plucked note that rises with the board, louder the bigger the change (an octave lower and duller when the
  score went down). While the rows sort, the groove hangs on the dominant and the rows that move the furthest (twelve at
  most) each get a voice at the pitch of their position, the top of the board highest: a cluster while they
  hang lifted, gliding up or down with their rows, and settling on the notes of the tonic chord as the rows
  settle into the new order.
* **Best scores and medals.** The scan down a task's column climbs the scale to the best scorer; the medals
  resolve everything to the major key, where the music stays.

**M** switches between music with effects, effects only (the board's sounds without the score under them),
and silence.

### Scoring rules

* Raw metrics are converted to higher-is-better (`raw` for `higher`, `-raw` for `lower`) and normalized linearly
  to `0–100` ([contest rules](https://icaic-official.github.io/docs/contest-rules.html) 2.8) using `Reference_Score = Min_Score + 0.9 × (SC_Score - Min_Score)`,
  `Max_Score = max(Reference_Score, Max_Submission)`, and
  `Norm_Score = clamp(100 × (Submission_Score - Min_Score) / (Max_Score - Min_Score), 0, 100)`.
* `Max_Submission` is the best validation score before the freeze for the validation stages, and the best test
  score among **all flagged** submissions of the contest for the test stages (so test scores do not shift
  while submissions are revealed). The validation order of the test stages uses the best validation score among
  the flagged submissions of the whole contest.
* `Min_Score` and `SC_Score` come from the Scicomm Reference Scores: the validation pair for the validation
  stages and the test pair for the test stages.
* Without reference scores for a task, its raw value is used as `0–100` points (the admin page says so).
* Only flagged submissions count towards the final ranking; there is no automatic selection. A task score is the
  highest normalized test score among the participant's flagged submissions on that task, those after the
  freeze included, whatever their `valScore` (the earlier one if two have the same test score; between submissions that normalize to the same score, such
  as two below the baseline that both get `0`, the raw score debug mode shows is the best of them). Failed or
  unscored flagged submissions
  receive `0` points. A failed run's `valScore` counts for the validation stages and the validation order, as
  on the public leaderboard; its `testScore` never counts. Excluded participants are left out of normalization, and
  so are unflagged submissions on the test side.
* Full IEEE 754 double precision is used for normalization, summation, ranking and medal boundaries; scores
  display to 4 decimal places.
* The resolver follows the rules, except that the validation stages are a presentation (see
  [Stages](#stages)). On ICAIC 2026's data the final places and scores match the official results.
* Participants are ranked by higher full-precision total test score, then lower total submission time
  (rules 2.8): the sum, across the tasks that beat the baseline, of the time from the contest start
  until the submission the task score comes from (`timeFromStart`). Other tasks contribute no time, and failed
  submissions add none.
* Remaining ties share a rank, and the ranks they take up are skipped after them: two participants tied
  after five others are both shown as `6`, and the next participant is 8th. Participants whose test total
  is `0` have no task that beats the baseline, so no time: they all share one rank.
  Nothing else breaks a tie. Participants sharing a rank are only listed in the order of their validation
  score: the sum of each task's best normalized `valScore` among the participant's flagged submissions of
  the whole contest, those after the freeze included (unflagged submissions do not count), then the lower
  total time of those submissions, then the earliest of them.
* **Medals** (rules 3.1): 4 gold, 4 silver and 4 bronze by final rank, i.e. places 1–4, 5–8 and 9–12.
  Participants still tied across a medal boundary all receive the higher medal (a medal goes by the first
  place of their range), so the counts can exceed 4.
  Participants without any flagged result are unranked and receive no medal.
* While the results are being revealed, a participant's time depends on how much of them is shown:
  * no result on the board yet (`–` or `?` on every task): below the ranked participants, by their validation
    score (that of their flagged submissions, see above); the same validation score shares a place;
  * some or all results shown: by the total test score so far, then the total submission time of the
    results counted so far.
* Submissions still being judged, or at or after the contest end (rules 2.7: submissions made before the
  deadline), are ignored.

## Layout

* `public/`: static site deployed to GitHub Pages
  * `public/index.html`, `public/js/app.js`, `public/resolver.css`: the presentation screen
  * `public/admin.html`, `public/js/admin.js`, `public/admin.css`: the admin page
  * `public/js/import.js`: client-side submissions JSON and reference scores CSV/TSV importers
  * `public/js/checks.js`: checks of the settings and reference scores, shared by the admin page and the video render
  * `public/js/storage.js`: client-side settings (`localStorage`) and contest cache (`IndexedDB` with `localStorage` fallback)
  * `public/js/model.js`: scoring and the staged resolver (shared by the browser and tests)
  * `public/js/music.js`: the procedural music (Web Audio)
  * `public/js/pacing.js`: how long each step takes, and the admin page's estimate
  * `public/js/demo.js`: demo contest generator
  * `public/fonts/`: Sofia Sans Condensed (SIL OFL), bundled so the screen looks the same offline
* `server.js`: optional zero-dependency static file server for local development
* `scripts/record-video.js`, `scripts/page-clock.js`: the headless video render (`make video`)
* `.github/workflows/pages.yml`: GitHub Actions workflow to deploy `public/` to GitHub Pages
* `data/`: example submissions JSON
