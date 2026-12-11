// Client-side persistence for settings (localStorage) and cached contest data (IndexedDB with localStorage fallback).
import { DEFAULT_SETTINGS } from './model.js';

const SETTINGS_KEY = 'icaic-resolver:settings';
const CACHE_FALLBACK_KEY = 'icaic-resolver:cache';
const DB_NAME = 'icaic-resolver';
const DB_VERSION = 1;
const STORE_NAME = 'kv';
const CACHE_RECORD_KEY = 'contest';

export function validateCache(d) {
  if (!d || typeof d !== 'object') return 'not an object';
  if (!d.contest || !Array.isArray(d.problems) || !Array.isArray(d.submissions)) {
    return 'missing contest/problems/submissions';
  }
  if (!Array.isArray(d.participants)) d.participants = [];
  return null;
}

export function loadSettings(storage = globalThis.localStorage) {
  let saved = {};
  try {
    const raw = storage?.getItem(SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') saved = parsed;
    }
  } catch { /* ignore corrupted storage */ }

  const next = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in saved) next[key] = saved[key];
  }
  return next;
}

export function saveSettings(patch, storage = globalThis.localStorage) {
  const cur = loadSettings(storage);
  const next = { ...cur };
  if (patch && typeof patch === 'object') {
    for (const key of Object.keys(DEFAULT_SETTINGS)) {
      if (key in patch) next[key] = patch[key];
    }
  }
  storage?.setItem(SETTINGS_KEY, JSON.stringify(next));
  return next;
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'));
  });
}

async function idbGet(key) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  } finally {
    db.close();
  }
}

async function idbSet(key, value) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
    });
  } finally {
    db.close();
  }
}

async function idbDelete(key) {
  const db = await openDb();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

async function readRecord(key, fallbackKey) {
  try {
    const val = await idbGet(key);
    if (val) return val;
  } catch { /* fall back to localStorage */ }

  try {
    const raw = globalThis.localStorage?.getItem(fallbackKey);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function writeRecord(key, fallbackKey, data) {
  try {
    await idbSet(key, data);
    try { globalThis.localStorage?.removeItem(fallbackKey); } catch { /* ignore */ }
    return;
  } catch { /* fall back to localStorage */ }

  try {
    globalThis.localStorage?.setItem(fallbackKey, JSON.stringify(data));
  } catch {
    throw new Error('Could not save contest data in browser storage (quota exceeded or storage blocked).');
  }
}

/** The contest the resolver plays. */
export const loadCache = () => readRecord(CACHE_RECORD_KEY, CACHE_FALLBACK_KEY);
export const saveCache = (data) => writeRecord(CACHE_RECORD_KEY, CACHE_FALLBACK_KEY, data);

export async function clearCache() {
  try { await idbDelete(CACHE_RECORD_KEY); } catch { /* ignore */ }
  try { globalThis.localStorage?.removeItem(CACHE_FALLBACK_KEY); } catch { /* ignore */ }
}

// The last submissions upload of each contest type ('individual', 'team'), kept beside the contest
// the resolver plays so that the admin page can offer it again when the type is switched back.
const uploadKey = (type) => `upload:${type === 'individual' ? 'individual' : 'team'}`;
export const loadUpload = (type) => readRecord(uploadKey(type), `${CACHE_FALLBACK_KEY}:${uploadKey(type)}`);
export const saveUpload = (type, data) => writeRecord(uploadKey(type), `${CACHE_FALLBACK_KEY}:${uploadKey(type)}`, data);

export async function loadState() {
  const [settings, data] = await Promise.all([
    Promise.resolve(loadSettings()),
    loadCache(),
  ]);
  return { settings, data };
}
