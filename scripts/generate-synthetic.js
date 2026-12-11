// Generates synthetic rehearsal data for both contests: one submissions JSON per contest
// (individual and team, three tasks A-C each) and one Scicomm Reference Scores CSV holding
// the baseline and SC rows of both. Deterministic: the same seed always gives the same files.
//
//   node scripts/generate-synthetic.js [seed]
//
// Writes data/synthetic-individual-submissions.json, data/synthetic-team-submissions.json and
// data/synthetic-reference-scores.csv.

import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'data');
const SEED = Number(process.argv[2] ?? 2026);
const DURATION = 5 * 3600; // seconds
const FREEZE = 4 * 3600; // scoreboard freeze at 04:00:00

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Baseline (Min) and Scientific Committee (SC) results per task, on validation and test data.
// Raw metrics: on lower-is-better tasks the SC score is below the Min score.
const TASKS = {
  individual: [
    { alias: 'A', name: 'Wildlife Camera Traps', metric: 'accuracy', direction: 'higher', valMin: 0.6120, valSc: 0.9050, testMin: 0.6015, testSc: 0.8930, decimals: 4 },
    { alias: 'B', name: 'Traffic Speed Forecasting', metric: 'MAE (km/h)', direction: 'lower', valMin: 8.420, valSc: 3.150, testMin: 8.610, testSc: 3.280, decimals: 3 },
    { alias: 'C', name: 'Toxic Comment Detection', metric: 'macro-F1', direction: 'higher', valMin: 0.5480, valSc: 0.8260, testMin: 0.5390, testSc: 0.8175, decimals: 4 },
  ],
  team: [
    { alias: 'A', name: 'Satellite Crop Mapping', metric: 'mean IoU', direction: 'higher', valMin: 0.4730, valSc: 0.7810, testMin: 0.4655, testSc: 0.7720, decimals: 4 },
    { alias: 'B', name: 'Energy Demand Forecasting', metric: 'RMSE (MW)', direction: 'lower', valMin: 142.60, valSc: 61.35, testMin: 148.90, testSc: 64.10, decimals: 2 },
    { alias: 'C', name: 'Medical Question Answering', metric: 'exact match', direction: 'higher', valMin: 0.3820, valSc: 0.7140, testMin: 0.3710, testSc: 0.7025, decimals: 4 },
  ],
};

const FIRST = ['Aiko', 'Minh', 'Priya', 'Lucas', 'Sofia', 'Haruto', 'Ji-woo', 'Arjun', 'Mei', 'Rafael', 'Nadia', 'Tomás',
  'Linh', 'Kenji', 'Amara', 'Wei', 'Isabel', 'Daniyar', 'Siti', 'Mateo', 'Yuna', 'Omar', 'Chloe', 'Ravi', 'Hana',
  'Felix', 'Anika', 'Bao', 'Leila', 'Kai', 'Zara', 'Ivan', 'Nguyen', 'Elif', 'Rohan', 'Sakura', 'Dmitri', 'Ayesha'];
const LAST = ['Tanaka', 'Nguyen', 'Sharma', 'Oliveira', 'Rossi', 'Sato', 'Kim', 'Patel', 'Chen', 'Silva', 'Rahman',
  'García', 'Tran', 'Watanabe', 'Okafor', 'Zhang', 'Fernández', 'Abenov', 'Aziz', 'López', 'Park', 'Haddad', 'Martin',
  'Iyer', 'Suzuki', 'Weber', 'Gupta', 'Pham', 'Karimi', 'Yamamoto', 'Ali', 'Petrov', 'Le', 'Yılmaz', 'Das', 'Mori'];
const UNIVERSITIES = ['National University of Singapore', 'University of Tokyo', 'Seoul National University',
  'Tsinghua University', 'University of Melbourne', 'IIT Bombay', 'Nanyang Technological University', 'KAIST',
  'Peking University', 'University of Hong Kong', 'Vietnam National University', 'Universiti Malaya',
  'Chulalongkorn University', 'University of São Paulo', 'Nazarbayev University', 'Bilkent University'];
const TEAMS = [
  ['sg', 'Merlion Neural'], ['jp', 'Sakura Gradients'], ['cn', 'Jade Transformers'], ['kr', 'Hanok Heads'],
  ['in', 'Monsoon Models'], ['vn', 'Lotus Latents'], ['my', 'Petronas Pixels'], ['th', 'Elephant Embeddings'],
  ['id', 'Komodo Kernels'], ['ph', 'Jeepney Agents'], ['au', 'Wombat Weights'], ['nz', 'Kiwi Classifiers'],
  ['br', 'Samba Samplers'], ['kz', 'Steppe Optimizers'], ['tr', 'Bosphorus Bandits'], ['de', 'Pretzel Priors'],
  ['fr', 'Baguette Boosters'], ['us', 'Eagle Encoders'], ['ca', 'Maple Minds'], ['mx', 'Cactus Convolutions'],
  ['ng', 'Baobab Bayesians'], ['eg', 'Pyramid Pooling'],
];

const pad = (n) => String(n).padStart(2, '0');
const hms = (sec) => `${pad(Math.floor(sec / 3600))}:${pad(Math.floor(sec / 60) % 60)}:${pad(Math.floor(sec) % 60)}`;
const round = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

function participantsFor(contest, rand) {
  if (contest === 'team') {
    return TEAMS.map(([code, name]) => ({ login: `icaic_${code}`, name, skill: rand() ** 0.6 }));
  }
  const used = new Set();
  return Array.from({ length: 36 }, (_, i) => {
    let name;
    do name = `${FIRST[Math.floor(rand() * FIRST.length)]} ${LAST[Math.floor(rand() * LAST.length)]}`; while (used.has(name));
    used.add(name);
    return {
      login: `ind${pad(i + 1)}`,
      name,
      university: UNIVERSITIES[Math.floor(rand() * UNIVERSITIES.length)],
      skill: rand() ** 0.6,
    };
  });
}

function generate(contest, seed) {
  const rand = rng(seed);
  const tasks = TASKS[contest];
  const people = participantsFor(contest, rand);
  const difficulty = tasks.map(() => 0.2 + rand() * 0.5);
  const raw = [];

  for (const p of people) {
    tasks.forEach((task, j) => {
      if (rand() < 0.08) return; // skipped the task entirely
      // Fraction of the way from the baseline (0) to the SC result (1) this participant ends up at.
      const target = Math.min(1.0, Math.max(-0.1, p.skill * 1.05 - difficulty[j] * 0.45 + (rand() - 0.4) * 0.3));
      const n = 2 + Math.floor(rand() * 7);
      const times = Array.from({ length: n }, () => 600 + rand() * (DURATION - 700)).sort((a, b) => a - b);
      const scored = [];
      times.forEach((t, k) => {
        if (rand() < 0.1) {
          raw.push({ login: p.login, name: p.name, university: p.university, problem: task.alias, t, verdict: ['RE', 'TL', 'ML', 'WA'][Math.floor(rand() * 4)] });
          return;
        }
        const progress = 0.35 + 0.65 * ((k + 1) / n) ** 0.7;
        const val = target * progress * (0.92 + rand() * 0.12);
        // The hidden test set disagrees a little with validation; overfitting late runs drift more.
        const test = val + (rand() - 0.5) * 0.08 - (rand() < 0.2 ? rand() * 0.15 : 0);
        const toRaw = (f, min, sc) => round(min + f * (sc - min), task.decimals);
        const sub = {
          login: p.login, name: p.name, university: p.university, problem: task.alias, t, verdict: 'OK',
          publicScore: toRaw(val, task.valMin, task.valSc),
          privateScore: toRaw(test, task.testMin, task.testSc),
          val,
        };
        raw.push(sub);
        scored.push(sub);
      });
      // Up to two chosen submissions per task: usually the best on validation, sometimes a hunch.
      const byVal = [...scored].sort((a, b) => b.val - a.val);
      const picks = rand() < 0.75 ? byVal.slice(0, 2) : [byVal[0], byVal[Math.floor(rand() * byVal.length)]];
      for (const s of picks) if (s) s.chosen = true;
    });
  }

  raw.sort((a, b) => a.t - b.t);
  return raw.map((s, i) => {
    const out = { runId: i + 1, login: s.login, name: s.name };
    if (s.university) out.university = s.university;
    Object.assign(out, {
      problem: s.problem,
      chosen: !!s.chosen,
      privateScore: s.privateScore ?? null,
      publicScore: s.publicScore ?? null,
      verdict: s.verdict,
      timeFromStart: hms(s.t),
    });
    return out;
  });
}

function referencesCsv() {
  const header = 'ps_letter,contest,ps_name,direction (better),Min_Score (validation),SC_Score (validation),Min_Score (test),SC_Score (test)';
  const rows = [];
  for (const contest of ['team', 'individual']) {
    for (const t of TASKS[contest]) {
      rows.push([t.alias, contest, t.name, t.direction, t.valMin, t.valSc, t.testMin, t.testSc].join(','));
    }
  }
  return `${header}\n${rows.join('\n')}\n`;
}

mkdirSync(OUT, { recursive: true });
const write = (file, text) => {
  writeFileSync(join(OUT, file), text);
  console.log(`wrote data/${file}`);
};
const json = (subs) => `[\n${subs.map((s) => `  ${JSON.stringify(s)}`).join(',\n')}\n]\n`;
write('synthetic-individual-submissions.json', json(generate('individual', SEED)));
write('synthetic-team-submissions.json', json(generate('team', SEED + 1)));
write('synthetic-reference-scores.csv', referencesCsv());
console.log(`freeze time for rehearsal: ${hms(FREEZE)}, contest duration: ${hms(DURATION)}`);
