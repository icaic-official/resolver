// Generates a fake contest in the normalized cache format,
// so the resolver can be rehearsed without uploading real data.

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

const ADJ = ['Deep', 'Neural', 'Gradient', 'Sparse', 'Latent', 'Quantum', 'Recurrent', 'Greedy', 'Stochastic', 'Bayesian',
  'Convolutional', 'Adversarial', 'Residual', 'Attentive', 'Dropout', 'Tensor', 'Random', 'Hidden', 'Boosted', 'Federated'];
const NOUN = ['Owls', 'Transformers', 'Descent', 'Forests', 'Agents', 'Kernels', 'Bandits', 'Embeddings', 'Pandas', 'Vectors',
  'Layers', 'Heads', 'Tokens', 'Minds', 'Optimizers', 'Walkers', 'Gradients', 'Robots', 'Experts', 'Samplers'];
const PROBLEMS = ['Image Classification', 'Sentiment Analysis', 'Time Series', 'Recommender', 'Object Detection',
  'Text Generation', 'Graph Learning', 'Reinforcement Maze', 'Speech Commands', 'Tabular Regression'];

export function generateDemo(mode = 'icpc', { teams = 48, problems = 8, seed = 42 } = {}) {
  const rand = rng(seed + (mode === 'score' ? 1000 : mode === 'icaic' ? 2000 : 0));
  const duration = 5 * 3600;
  const freezeTime = 4 * 3600;
  const probs = Array.from({ length: problems }, (_, i) => {
    const base = {
      alias: String.fromCharCode(65 + i),
      name: PROBLEMS[i % PROBLEMS.length],
    };
    if (mode === 'icaic') {
      const lower = i % 3 === 2; // mix of higher-is-better and lower-is-better tasks
      if (lower) {
        base.direction = 'lower';
        base.baseline = 5.0;
        base.sc = 2.0;
      } else {
        base.direction = 'higher';
        base.baseline = 0.60;
        base.sc = 0.95;
      }
    }
    return base;
  });
  const difficulty = probs.map(() => 0.15 + rand() * 0.8);
  const used = new Set();
  const participants = [];
  for (let i = 0; i < teams; i++) {
    let name;
    do name = `${ADJ[Math.floor(rand() * ADJ.length)]} ${NOUN[Math.floor(rand() * NOUN.length)]}`; while (used.has(name));
    used.add(name);
    participants.push({ id: 1000 + i, login: `team${String(i + 1).padStart(2, '0')}`, name });
  }

  const submissions = [];
  let id = 1;
  const push = (pid, problem, timeSec, verdict, score) =>
    submissions.push({ id: id++, participantId: pid, problem, timeMs: Math.round(timeSec * 1000), verdict, testScore: score });

  for (const p of participants) {
    const skill = rand() ** 0.7;
    probs.forEach((pr, j) => {
      const d = difficulty[j];
      if (mode === 'icpc') {
        if (rand() > skill * 1.1 - d * 0.75 + 0.2) {
          // attempts but never solves (maybe)
          if (rand() < 0.5) {
            const n = 1 + Math.floor(rand() * 3);
            for (let k = 0; k < n; k++) push(p.id, pr.alias, 600 + rand() * (duration - 700), rand() < 0.8 ? 'WA' : 'TL', 0);
          }
          return;
        }
        let t = 300 + (d * 0.6 + (1 - skill) * 0.4 + rand() * 0.6) * duration * 0.85;
        t = Math.min(t, duration - 30);
        const fails = rand() < 0.45 ? Math.floor(rand() * 4) : 0;
        for (let k = 0; k < fails; k++) push(p.id, pr.alias, Math.max(60, t - (fails - k) * 400 * rand()), ['WA', 'WA', 'TL', 'RE', 'CE'][Math.floor(rand() * 5)], 0);
        push(p.id, pr.alias, t, 'OK', 1);
      } else if (mode === 'icaic') {
        if (rand() < 0.12) return;
        const n = 1 + Math.floor(rand() * 5);
        const times = Array.from({ length: n }, () => 300 + rand() * (duration - 400)).sort((a, b) => a - b);
        const span = Math.abs(pr.sc - pr.baseline);
        const targetFrac = Math.min(1.05, Math.max(-0.1, skill * 1.15 - d * 0.45 + rand() * 0.35));
        const scored = [];
        times.forEach((t, k) => {
          if (rand() < 0.12) {
            push(p.id, pr.alias, t, ['RE', 'TL', 'ML'][Math.floor(rand() * 3)], null);
            return;
          }
          const frac = targetFrac * (0.4 + 0.6 * ((k + 1) / n)) * (0.88 + rand() * 0.24);
          const clampRaw = (f) => Math.round((pr.direction === 'lower'
            ? Math.max(0.1, pr.baseline - f * span)
            : Math.min(1.0, Math.max(0, pr.baseline + f * span))) * 10000) / 10000;
          // The hidden test score differs a little from the public validation score.
          push(p.id, pr.alias, t, 'OK', clampRaw(frac * (0.94 + rand() * 0.12)));
          const sub = submissions[submissions.length - 1];
          sub.valScore = clampRaw(frac);
          sub.flagged = false;
          scored.push(sub);
        });
        // Each team flags its two best validation results per task for the final (test) ranking.
        const better = (a, b) => (pr.direction === 'lower' ? a.valScore - b.valScore : b.valScore - a.valScore);
        for (const sub of [...scored].sort(better).slice(0, 2)) sub.flagged = true;
      } else {
        // score mode: a few submissions with improving partial scores
        if (rand() < 0.12) return;
        const n = 1 + Math.floor(rand() * 5);
        let best = 0;
        const target = Math.min(100, Math.max(0, (skill * 1.2 - d * 0.5 + rand() * 0.4) * 100));
        const times = Array.from({ length: n }, () => 300 + rand() * (duration - 400)).sort((a, b) => a - b);
        times.forEach((t, k) => {
          const frac = (k + 1) / n;
          let sc = Math.round(Math.min(100, target * (0.4 + 0.6 * frac) * (0.85 + rand() * 0.3)) * 10) / 10;
          if (rand() < 0.15) sc = 0;
          best = Math.max(best, sc);
          push(p.id, pr.alias, t, sc >= 100 ? 'OK' : sc > 0 ? 'PT' : 'WA', sc);
        });
      }
    });
  }
  submissions.sort((a, b) => a.timeMs - b.timeMs);
  submissions.forEach((s, i) => (s.id = i + 1));

  const data = {
    source: 'demo',
    contestId: `demo-${mode}`,
    fetchedAt: new Date().toISOString(),
    contest: {
      name: mode === 'icpc' ? 'Demo AI Cup — ICPC rules' : mode === 'icaic' ? 'Demo ICAIC — ICAIC rules' : 'Demo AI Cup — Scoring rules',
      startTime: '2026-11-27T09:00:00Z',
      duration,
      freezeTime,
      standingsPlugin: mode === 'icpc' ? 'acm' : mode === 'icaic' ? 'icaic' : 'scoring',
      type: 'USUAL',
    },
    problems: probs,
    participants,
    submissions,
    warnings: ['This is generated demo data.'],
  };

  return data;
}
