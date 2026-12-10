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
const UNIVERSITIES = ['National University of Singapore', 'University of Tokyo', 'Seoul National University', 'Tsinghua University',
  'University of Melbourne', 'IIT Bombay', 'Nanyang Technological University', 'KAIST', 'Peking University', 'University of Hong Kong'];
const PROBLEMS = ['Image Classification', 'Sentiment Analysis', 'Time Series', 'Recommender', 'Object Detection',
  'Text Generation', 'Graph Learning', 'Reinforcement Maze', 'Speech Commands', 'Tabular Regression'];

export function generateDemo({ teams = 48, problems = 4, seed = 42 } = {}) {
  const rand = rng(seed + 2000);
  const duration = 5 * 3600;
  const probs = Array.from({ length: problems }, (_, i) => {
    const lower = i % 3 === 2; // mix of higher-is-better and lower-is-better tasks
    const base = {
      alias: String.fromCharCode(65 + i),
      name: PROBLEMS[i % PROBLEMS.length],
      ...(lower ? { direction: 'lower', baseline: 5.0, sc: 2.0 } : { direction: 'higher', baseline: 0.60, sc: 0.95 }),
    };
    return base;
  });
  const difficulty = probs.map(() => 0.15 + rand() * 0.8);
  const uniRand = rng(seed + 3000); // own stream, so the rest of the demo stays as it was
  const used = new Set();
  const participants = [];
  for (let i = 0; i < teams; i++) {
    let name;
    do name = `${ADJ[Math.floor(rand() * ADJ.length)]} ${NOUN[Math.floor(rand() * NOUN.length)]}`; while (used.has(name));
    used.add(name);
    const p = { id: 1000 + i, login: `team${String(i + 1).padStart(2, '0')}`, name };
    // Most demo teams name a university; the column is optional.
    if (uniRand() < 0.8) p.university = UNIVERSITIES[Math.floor(uniRand() * UNIVERSITIES.length)];
    participants.push(p);
  }

  const submissions = [];
  let id = 1;
  const push = (pid, problem, timeSec, verdict, testScore) =>
    submissions.push({ id: id++, participantId: pid, problem, timeMs: Math.round(timeSec * 1000), verdict, testScore, valScore: null, flagged: false });

  for (const p of participants) {
    const skill = rand() ** 0.7;
    probs.forEach((pr, j) => {
      const d = difficulty[j];
      {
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
          scored.push(sub);
        });
        // Each team flags its two best validation results per task for the final (test) ranking.
        const better = (a, b) => (pr.direction === 'lower' ? a.valScore - b.valScore : b.valScore - a.valScore);
        for (const sub of [...scored].sort(better).slice(0, 2)) sub.flagged = true;
      }
    });
  }
  submissions.sort((a, b) => a.timeMs - b.timeMs);
  submissions.forEach((s, i) => (s.id = i + 1));

  const data = {
    source: 'demo',
    contestId: 'demo-icaic',
    fetchedAt: new Date().toISOString(),
    contest: { name: 'Demo ICAIC', startTime: '2026-11-27T09:00:00Z', duration },
    problems: probs,
    participants,
    submissions,
    warnings: ['This is generated demo data.'],
  };

  return data;
}
