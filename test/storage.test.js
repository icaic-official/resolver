import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateCache,
  loadSettings,
  saveSettings,
  loadCache,
  saveCache,
  clearCache,
  loadUpload,
  saveUpload,
  loadState,
} from '../public/js/storage.js';
import { DEFAULT_SETTINGS } from '../public/js/model.js';

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

test('validateCache checks required fields and normalizes missing participants', () => {
  assert.match(validateCache(null), /not an object/);
  assert.match(validateCache({}), /missing contest/);
  const ok = { contest: { name: 'X' }, problems: [], submissions: [] };
  assert.equal(validateCache(ok), null);
  assert.deepEqual(ok.participants, []);
});

test('loadSettings and saveSettings merge with defaults and ignore unknown keys', () => {
  const store = memoryStorage();
  assert.deepEqual(loadSettings(store), DEFAULT_SETTINGS);

  const saved = saveSettings({ titleOverride: 'ICAIC 2026', freezeMinutes: '04:00:00', unknownKey: 123 }, store);
  assert.equal(saved.titleOverride, 'ICAIC 2026');
  assert.equal(saved.freezeMinutes, '04:00:00');
  assert.equal(saved.subtitleOverride, DEFAULT_SETTINGS.subtitleOverride);
  assert.equal('unknownKey' in saved, false);

  const reloaded = loadSettings(store);
  assert.equal(reloaded.titleOverride, 'ICAIC 2026');
  assert.equal(reloaded.freezeMinutes, '04:00:00');
});

test('saveCache / loadCache / clearCache / loadState work via localStorage fallback when IndexedDB is absent', async () => {
  const prev = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    assert.equal(await loadCache(), null);

    const sample = {
      contest: { name: 'Client Cached Contest' },
      problems: [{ alias: 'A', name: 'A' }],
      participants: [{ id: 't1', login: 't1', name: 'Team 1' }],
      submissions: [{ id: 1, participantId: 't1', problem: 'A', timeMs: 60000, verdict: 'OK', testScore: 0.8, valScore: 0.82, flagged: true }],
    };
    await saveCache(sample);
    assert.deepEqual(await loadCache(), sample);

    saveSettings({ titleOverride: 'Custom Title' });
    const state = await loadState();
    assert.equal(state.settings.titleOverride, 'Custom Title');
    assert.deepEqual(state.data, sample);

    await clearCache();
    assert.equal(await loadCache(), null);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
});

test('saveUpload / loadUpload keep one upload per contest type, apart from the contest being played', async () => {
  const prev = globalThis.localStorage;
  globalThis.localStorage = memoryStorage();
  try {
    assert.equal(await loadUpload('team'), null);
    const team = { contest: { name: 'T' }, problems: [], participants: [], submissions: [], fileName: 'team.json' };
    const indiv = { contest: { name: 'I' }, problems: [], participants: [], submissions: [], fileName: 'indiv.json' };
    await saveUpload('team', team);
    await saveUpload('individual', indiv);
    assert.deepEqual(await loadUpload('team'), team);
    assert.deepEqual(await loadUpload('individual'), indiv);
    assert.equal(await loadCache(), null);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
});
