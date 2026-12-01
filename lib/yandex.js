// Client for the Yandex Contest Public API v2.
// Spec: https://api.contest.yandex.net/api/public/swagger-ui.html
//       (OpenAPI JSON: https://api.contest.yandex.net/api/public/v2/api-docs?group=v2)
//
// Auth: header `Authorization: OAuth <token>`; the token comes from an app created at
// https://oauth.yandex.ru/client/new/ with the `contest:submit` and/or `contest:manage` scope.
// Listing *all* submissions of a contest requires the token owner to be a contest admin.

export const API_BASE = 'https://api.contest.yandex.net/api/public/v2';

export class YandexApiError extends Error {
  constructor(message, status, path) {
    super(message);
    this.status = status;
    this.path = path;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function createClient(token, { base = API_BASE, log = () => {} } = {}) {
  if (!token) throw new Error('No Yandex OAuth token configured');

  async function get(path, query = {}) {
    const url = new URL(base + path);
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, String(x)));
      else url.searchParams.set(k, String(v));
    }
    for (let attempt = 0; ; attempt++) {
      let res;
      try {
        res = await fetch(url, {
          headers: { Authorization: `OAuth ${token}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(30000),
        });
      } catch (e) {
        if (attempt < 3) { await sleep(1000 * 2 ** attempt); continue; }
        throw new YandexApiError(`Network error for ${path}: ${e.message}`, 0, path);
      }
      if ((res.status === 429 || res.status >= 500) && attempt < 4) {
        let waitMs = 1000 * 2 ** attempt;
        const ra = res.headers?.get('retry-after');
        if (ra) {
          const secs = Number(ra);
          if (Number.isFinite(secs) && secs >= 0) waitMs = Math.min(30000, Math.max(500, secs * 1000));
          else {
            const at = Date.parse(ra);
            if (Number.isFinite(at)) waitMs = Math.min(30000, Math.max(500, at - Date.now()));
          }
        }
        log(`HTTP ${res.status} for ${path}, retrying in ${Math.round(waitMs)}ms`);
        await sleep(waitMs);
        continue;
      }
      if (!res.ok) {
        const body = await res.text().catch(() => '');
        const hint = {
          400: 'bad request (for standings: "standings are not generated")',
          401: 'OAuth header missing or token invalid/expired',
          403: 'token owner lacks permission (is it a contest admin? does the token have the right scope?)',
          404: 'contest not found',
        }[res.status] || '';
        throw new YandexApiError(
          `HTTP ${res.status} for ${path}${hint ? ` — ${hint}` : ''}${body ? `: ${body.slice(0, 300)}` : ''}`,
          res.status, path,
        );
      }
      return res.json();
    }
  }

  return {
    get,
    contest: (id) => get(`/contests/${id}`),
    problems: (id) => get(`/contests/${id}/problems`, { locale: 'en' }),
    participants: (id) => get(`/contests/${id}/participants`),
    submissionsPage: (id, page, pageSize) => get(`/contests/${id}/submissions`, { page, pageSize }),
    standingsPage: (id, page, pageSize, forJudge) =>
      get(`/contests/${id}/standings`, { page, pageSize, forJudge, locale: 'en' }),
  };
}

async function fetchAllSubmissions(client, contestId, log) {
  const pageSize = 100;
  const all = [];
  const seen = new Set();
  for (let page = 1; page <= 10000; page++) {
    const res = await client.submissionsPage(contestId, page, pageSize);
    const batch = res.submissions || [];
    let fresh = 0;
    for (const s of batch) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      all.push(s);
      fresh++;
    }
    log(`submissions page ${page}: ${batch.length} (total ${all.length}/${res.count ?? '?'})`);
    if (batch.length < pageSize || fresh === 0) break;
    if (typeof res.count === 'number' && all.length >= res.count) break;
  }
  return all;
}

async function fetchAllStandings(client, contestId, forJudge, log) {
  const pageSize = 100;
  const rows = [];
  for (let page = 1; page <= 1000; page++) {
    const res = await client.standingsPage(contestId, page, pageSize, forJudge);
    const batch = res.rows || [];
    rows.push(...batch);
    log(`standings page ${page}: ${batch.length} rows`);
    if (batch.length < pageSize) break;
    if (typeof res.totalEntitiesCount === 'number' && rows.length >= res.totalEntitiesCount) break;
  }
  return rows;
}

function toMs(iso) {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : null;
}

/**
 * Downloads everything the resolver needs and returns the normalized cache object
 * (see README "Cache format").
 */
export async function fetchContestData(token, contestId, { base = API_BASE, log = () => {} } = {}) {
  const client = createClient(token, { base, log });
  const warnings = [];

  log(`fetching contest ${contestId}`);
  const contest = await client.contest(contestId);
  const problemsRes = await client.problems(contestId);
  const rawSubs = await fetchAllSubmissions(client, contestId, log);

  let participants = [];
  try {
    participants = await client.participants(contestId);
    log(`participants: ${participants.length}`);
  } catch (e) {
    warnings.push(`Could not list participants (needs contest:manage scope + admin rights): ${e.message}. Team names are taken from submissions/standings instead.`);
  }

  let standingsRows = null;
  for (const forJudge of [true, false]) {
    try {
      standingsRows = await fetchAllStandings(client, contestId, forJudge, log);
      if (!forJudge) warnings.push('Standings were fetched without forJudge=true, so the Yandex comparison may itself be frozen.');
      break;
    } catch (e) {
      if (!forJudge) warnings.push(`Could not fetch Yandex standings for comparison: ${e.message}`);
    }
  }

  // Merge participant info from every source.
  const byId = new Map();
  const addP = (p) => {
    if (!p || p.id == null) return;
    const cur = byId.get(p.id) || { id: p.id };
    byId.set(p.id, {
      ...cur,
      login: cur.login || p.login || '',
      name: cur.name || p.name || '',
      startTime: cur.startTime || p.startTime || null,
      virtual: Boolean(cur.virtual || p.isVirtualParticipation),
    });
  };
  participants.forEach(addP);
  (standingsRows || []).forEach((r) => addP(r.participantInfo));
  rawSubs.forEach((s) => addP({ id: s.authorId, login: s.author, name: s.author }));

  const contestStart = toMs(contest.startTime);
  let skippedNoTime = 0;
  const submissions = rawSubs.map((s) => {
    let timeMs = typeof s.timeFromStart === 'number' ? s.timeFromStart : null;
    if (timeMs == null) {
      const p = byId.get(s.authorId);
      const start = toMs(p?.startTime) ?? contestStart;
      const at = toMs(s.submissionTime);
      if (start != null && at != null) timeMs = at - start;
    }
    return {
      id: s.id,
      participantId: s.authorId,
      problem: s.problemAlias,
      timeMs,
      verdict: s.verdict ?? '',
      score: typeof s.score === 'number' ? s.score : null,
    };
  }).filter((s) => {
    if (s.timeMs == null) { skippedNoTime++; return false; }
    return true;
  });
  if (skippedNoTime > 0) {
    warnings.push(`${skippedNoTime} submission${skippedNoTime === 1 ? '' : 's'} had no usable timestamp and ${skippedNoTime === 1 ? 'was' : 'were'} skipped.`);
  }

  const virtualCount = [...byId.values()].filter((p) => p.virtual).length;
  if (virtualCount > 0) {
    warnings.push(`${virtualCount} virtual participation${virtualCount === 1 ? '' : 's'} found (excluded by default; toggle "Include virtual participations" if needed).`);
  }

  const authors = new Set(submissions.map((s) => s.participantId));
  if (submissions.length > 0 && authors.size === 1) {
    warnings.push('All submissions belong to one participant. If that is you, the token owner is probably NOT a contest admin, so only your own submissions are visible.');
  }

  return {
    source: 'yandex',
    contestId: String(contestId),
    fetchedAt: new Date().toISOString(),
    contest: {
      name: contest.name || `Contest ${contestId}`,
      startTime: contest.startTime || null,
      duration: contest.duration ?? null,
      freezeTime: contest.freezeTime ?? null,
      standingsPlugin: contest.standingsPlugin || null,
      type: contest.type || null,
    },
    problems: (problemsRes.problems || []).map((p) => ({ alias: p.alias, name: p.name || p.alias })),
    participants: [...byId.values()].map(({ id, login, name, virtual }) => (virtual ? { id, login, name, virtual: true } : { id, login, name })),
    submissions,
    yandexStandings: standingsRows
      ? standingsRows.map((r) => ({
          participantId: r.participantInfo?.id,
          place: r.placeFrom?.[0] ?? null,
          score: Array.isArray(r.metaData) && r.metaData.length ? r.metaData.join(' / ') : (r.score ?? null),
        }))
      : null,
    warnings,
  };
}
