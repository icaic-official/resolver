// Persists settings and the cached contest data on disk under ./data.
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DEFAULT_SETTINGS } from '../public/js/model.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DATA_DIR = process.env.DATA_DIR || path.join(ROOT, 'data');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const CACHE_FILE = path.join(DATA_DIR, 'cache.json');

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

async function writeJson(file, value) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(value, null, 1));
    await fs.rename(tmp, file);
  } catch (e) {
    await fs.unlink(tmp).catch(() => {});
    throw e;
  }
}

export async function loadSettings() {
  const saved = (await readJson(SETTINGS_FILE)) || {};
  const next = { ...DEFAULT_SETTINGS };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in saved) next[key] = saved[key];
  }
  return next;
}

export async function saveSettings(patch) {
  const cur = await loadSettings();
  const next = { ...cur };
  for (const key of Object.keys(DEFAULT_SETTINGS)) {
    if (key in patch) next[key] = patch[key];
  }
  await writeJson(SETTINGS_FILE, next);
  return loadSettings();
}

export function publicSettings(s) {
  return { ...s };
}

export const loadCache = () => readJson(CACHE_FILE);

export async function saveCache(data) {
  const prev = await readJson(CACHE_FILE);
  if (prev) await writeJson(path.join(DATA_DIR, 'cache.previous.json'), prev);
  await writeJson(CACHE_FILE, data);
}
