import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateCache,
  loadSettings,
  saveSettings,
  loadCache,
  saveCache,
  clearCache,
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

  const saved = saveSettings({ title: 'ICAIC 2026', mode: 'icaic', scoreDirection: 'lower', startingScore: '100', unknownKey: 123 }, store);
  assert.equal(saved.title, 'ICAIC 2026');
  assert.equal(saved.mode, 'icaic');
  assert.equal(saved.scoreDirection, 'lower');
  assert.equal(saved.startingScore, '100');
  assert.equal(saved.subtitle, DEFAULT_SETTINGS.subtitle);
  assert.equal('unknownKey' in saved, false);

  const reloaded = loadSettings(store);
  assert.equal(reloaded.title, 'ICAIC 2026');
  assert.equal(reloaded.mode, 'icaic');
  assert.equal(reloaded.scoreDirection, 'lower');
  assert.equal(reloaded.startingScore, '100');
});

test('loadSettings migrates the old scoreSort setting to scoreDirection', () => {
  const store = memoryStorage();
  store.setItem('icaic-resolver:settings', JSON.stringify({ scoreSort: 'asc', startingScore: '100' }));
  assert.equal(loadSettings(store).scoreDirection, 'lower');
  store.setItem('icaic-resolver:settings', JSON.stringify({ scoreSort: 'desc' }));
  assert.equal(loadSettings(store).scoreDirection, 'higher');
  store.setItem('icaic-resolver:settings', JSON.stringify({ scoreSort: 'asc', scoreDirection: 'higher' }));
  assert.equal(loadSettings(store).scoreDirection, 'higher');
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
      submissions: [{ id: 1, participantId: 't1', problem: 'A', timeMs: 60000, verdict: 'OK', score: null }],
    };
    await saveCache(sample);
    assert.deepEqual(await loadCache(), sample);

    saveSettings({ title: 'Custom Title' });
    const state = await loadState();
    assert.equal(state.settings.title, 'Custom Title');
    assert.deepEqual(state.data, sample);

    await clearCache();
    assert.equal(await loadCache(), null);
  } finally {
    if (prev === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = prev;
  }
});
