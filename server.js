// Small dependency-free server: serves the resolver UI, stores settings, and imports + caches
// uploaded contest submissions and optional final leaderboard parity files.
import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildUploadedContest, parseLeaderboardCsv, SUBMISSIONS_TEMPLATE, LEADERBOARD_TEMPLATE } from './lib/import.js';
import { generateDemo } from './lib/demo.js';
import { loadSettings, saveSettings, publicSettings, loadCache, saveCache } from './lib/store.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const PASSWORD = process.env.ADMIN_PASSWORD || '';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(isObj ? JSON.stringify(body) : body);
}

async function readBody(req, limit = 50 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw Object.assign(new Error('Invalid JSON'), { status: 400 });
  }
}

function authorized(req) {
  if (!PASSWORD) return true;
  const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
  if (!m) return false;
  const pass = Buffer.from(m[1], 'base64').toString().split(':').slice(1).join(':');
  const a = Buffer.from(pass);
  const b = Buffer.from(PASSWORD);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validateCache(d) {
  if (!d || typeof d !== 'object') return 'not an object';
  if (!d.contest || !Array.isArray(d.problems) || !Array.isArray(d.submissions)) return 'missing contest/problems/submissions';
  if (!Array.isArray(d.participants)) d.participants = [];
  return null;
}

async function serveStatic(req, res, pathname) {
  if (pathname === '/') pathname = '/index.html';
  if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';
  const file = path.normalize(path.join(PUBLIC, pathname));
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden');
  try {
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  } catch {
    send(res, 404, 'Not found');
  }
}

async function handleApi(req, res, pathname) {
  const method = req.method;

  if (pathname === '/api/state' && method === 'GET') {
    const [settings, data] = await Promise.all([loadSettings(), loadCache()]);
    return send(res, 200, { settings: publicSettings(settings), data });
  }

  if (pathname === '/api/settings' && method === 'POST') {
    const body = await readBody(req, 1024 * 1024);
    const s = await saveSettings(body);
    return send(res, 200, { settings: publicSettings(s) });
  }

  if (pathname === '/api/upload' && method === 'POST') {
    const body = await readBody(req);
    if (typeof body.submissionsCsv !== 'string' || !body.submissionsCsv.trim()) {
      return send(res, 400, { error: 'Please select a submissions CSV file to upload.' });
    }
    try {
      const data = buildUploadedContest(body.submissionsCsv, body.leaderboardCsv || '', {
        contestName: body.contestName || '',
        durationMinutes: body.durationMinutes ?? null,
      });
      await saveCache(data);
      return send(res, 200, { ok: true, summary: summarize(data) });
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  }

  if (pathname === '/api/leaderboard' && method === 'POST') {
    const body = await readBody(req);
    const current = await loadCache();
    if (!current) return send(res, 400, { error: 'Upload submissions or load a contest before attaching a parity leaderboard.' });
    if (body.clear) {
      const next = { ...current, expectedStandings: null };
      delete next.yandexStandings;
      await saveCache(next);
      return send(res, 200, { ok: true, summary: summarize(next) });
    }
    if (typeof body.leaderboardCsv !== 'string' || !body.leaderboardCsv.trim()) {
      return send(res, 400, { error: 'Please select a final leaderboard CSV file.' });
    }
    try {
      const lb = parseLeaderboardCsv(body.leaderboardCsv);
      const baseWarnings = (current.warnings || []).filter((w) => !w.startsWith('Leaderboard line '));
      const next = {
        ...current,
        expectedStandings: lb.rows,
        warnings: [...baseWarnings, ...lb.warnings],
      };
      delete next.yandexStandings;
      await saveCache(next);
      return send(res, 200, { ok: true, summary: summarize(next), leaderboardWarnings: lb.warnings });
    } catch (e) {
      return send(res, 400, { error: e.message });
    }
  }

  if (pathname === '/api/template/submissions' && method === 'GET') {
    return send(res, 200, SUBMISSIONS_TEMPLATE, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="submissions-template.csv"',
    });
  }

  if (pathname === '/api/template/leaderboard' && method === 'GET') {
    return send(res, 200, LEADERBOARD_TEMPLATE, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="leaderboard-template.csv"',
    });
  }

  if (pathname === '/api/demo' && method === 'POST') {
    const body = await readBody(req, 1024);
    const mode = body.mode === 'icaic' ? 'icaic' : body.mode === 'score' ? 'score' : 'icpc';
    const data = generateDemo(mode);
    await saveCache(data);
    return send(res, 200, { ok: true, summary: summarize(data) });
  }

  if (pathname === '/api/cache' && method === 'GET') {
    const data = await loadCache();
    if (!data) return send(res, 404, { error: 'No cached data' });
    const name = `resolver-cache-${String(data.contestId || 'contest').replace(/[^\w-]/g, '_')}.json`;
    return send(res, 200, data, { 'Content-Disposition': `attachment; filename="${name}"` });
  }

  if (pathname === '/api/cache' && method === 'POST') {
    const data = await readBody(req);
    const err = validateCache(data);
    if (err) return send(res, 400, { error: `Invalid cache file: ${err}` });
    data.importedAt = new Date().toISOString();
    await saveCache(data);
    return send(res, 200, { ok: true, summary: summarize(data) });
  }

  return send(res, 404, { error: 'Unknown endpoint' });
}

function summarize(d) {
  return {
    contest: d.contest?.name,
    problems: d.problems?.length,
    participants: d.participants?.length,
    submissions: d.submissions?.length,
    expectedStandings: (d.expectedStandings || d.yandexStandings || []).length,
    fetchedAt: d.fetchedAt,
    warnings: d.warnings || [],
  };
}

const server = http.createServer(async (req, res) => {
  try {
    if (!authorized(req)) {
      return send(res, 401, 'Authentication required', { 'WWW-Authenticate': 'Basic realm="resolver"' });
    }
    const { pathname } = new URL(req.url, 'http://x');
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname);
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
    let decoded;
    try {
      decoded = decodeURIComponent(pathname);
    } catch {
      return send(res, 400, 'Bad request');
    }
    return await serveStatic(req, res, decoded);
  } catch (e) {
    console.error(e);
    if (!res.headersSent) send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Resolver running at http://localhost:${PORT}  (admin: http://localhost:${PORT}/admin)`);
  if (!PASSWORD) console.log('Tip: set ADMIN_PASSWORD to require a password (the cached results are a spoiler!).');
});
