import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fetchContestData } from '../lib/yandex.js';

function startMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, base: `http://127.0.0.1:${port}/api/public/v2` });
    });
  });
}

test('fetchContestData preserves virtual flag, standings metaData, and retries 429 with Retry-After', async () => {
  let subCalls = 0;
  const { server, base } = await startMockServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/api/public/v2/contests/99') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        name: 'Mock Cup',
        startTime: '2026-11-27T09:00:00Z',
        duration: 18000,
        freezeTime: 14400,
        standingsPlugin: 'acm',
        type: 'USUAL',
      }));
    }
    if (u.pathname === '/api/public/v2/contests/99/problems') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ problems: [{ alias: 'A', name: 'Alpha' }] }));
    }
    if (u.pathname === '/api/public/v2/contests/99/submissions') {
      subCalls++;
      if (subCalls === 1) {
        res.writeHead(429, { 'Retry-After': '0' });
        return res.end('rate limited');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        count: 3,
        submissions: [
          { id: 1, authorId: 10, author: 'Real', problemAlias: 'A', timeFromStart: 600000, verdict: 'OK' },
          { id: 2, authorId: 20, author: 'Virt', problemAlias: 'A', timeFromStart: 300000, verdict: 'OK' },
          { id: 3, authorId: 10, author: 'Real', problemAlias: 'A', verdict: 'WA' }, // no usable time
        ],
      }));
    }
    if (u.pathname === '/api/public/v2/contests/99/participants') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify([
        { id: 10, login: 'real', name: 'Real Team', isVirtualParticipation: false },
        { id: 20, login: 'virt', name: 'Virtual Team', isVirtualParticipation: true },
      ]));
    }
    if (u.pathname === '/api/public/v2/contests/99/standings') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        totalEntitiesCount: 1,
        rows: [
          { participantInfo: { id: 10, login: 'real', name: 'Real Team' }, placeFrom: [1], score: '1', metaData: ['1', '10'] },
        ],
      }));
    }
    res.writeHead(404);
    res.end();
  });

  try {
    const data = await fetchContestData('tok', '99', { base });
    assert.equal(subCalls, 2);
    assert.equal(data.submissions.length, 2);
    const virt = data.participants.find((p) => p.id === 20);
    const real = data.participants.find((p) => p.id === 10);
    assert.equal(virt.virtual, true);
    assert.equal(real.virtual, undefined);
    assert.deepEqual(data.yandexStandings, [{ participantId: 10, place: 1, score: '1 / 10' }]);
    assert.ok(data.warnings.some((w) => w.includes('1 virtual participation')));
    assert.ok(data.warnings.some((w) => w.includes('1 submission had no usable timestamp')));
  } finally {
    server.close();
  }
});
