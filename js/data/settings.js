/**
 * 本地设置与 Key。
 *
 * - 设置、是否记住 Key、自动队列风险确认：localStorage
 * - Key：记住 → localStorage；不记住 → sessionStorage（关标签页即丢）
 * - 存储被禁用时退化为内存（只在本次会话有效），不抛异常打断页面。
 */

import { OFFICIAL_BASE_URL } from '../config/models.js';

const SETTINGS_KEY = 'nai-studio:settings:v1';
const TOKEN_KEY = 'nai-studio:token';
const CONFIRM_KEY = 'nai-studio:auto-queue-confirmed:v1';

// 只保存能跨批次复用的共用参数；底图、遮罩、参考图等 Blob / 一次性来源不进入默认值。
const SHARED_DEFAULT_FIELDS = [
  'model',
  'width',
  'height',
  'steps',
  'scale',
  'cfgRescale',
  'sampler',
  'qualityPresetId',
  'ucPresetId',
  'seedMode',
  'seed',
  'intervalMode',
  'intervalSec',
  'samplesPerRequest',
  'auto',
  'transparent',
  'modelMode',
  'promptPrefix',
];

export const DEFAULT_SETTINGS = {
  apiBaseUrl: OFFICIAL_BASE_URL,
  proxyUrl: '',
  rememberKey: true,
  intervalPref: 'fixed',
  intervalSec: 2,
};

const memory = new Map();

function readStorage(storage) {
  try {
    return storage ?? null;
  } catch {
    return null;
  }
}

function storageGet(storage, key) {
  const target = readStorage(storage);
  if (!target) return memory.get(key) ?? null;
  try {
    const value = target.getItem(key);
    return value ?? null;
  } catch {
    return memory.get(key) ?? null;
  }
}

function storageSet(storage, key, value) {
  const target = readStorage(storage);
  memory.set(key, value);
  if (!target) return;
  try {
    target.setItem(key, value);
  } catch {
    /* 空间满 / 被禁用：内存里已经有了 */
  }
}

function storageRemove(storage, key) {
  memory.delete(key);
  const target = readStorage(storage);
  if (!target) return;
  try {
    target.removeItem(key);
  } catch {
    /* 忽略 */
  }
}

function local() {
  return globalThis.localStorage ?? null;
}

function session() {
  return globalThis.sessionStorage ?? null;
}

export function loadSettings() {
  const raw = storageGet(local(), SETTINGS_KEY);
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw);
    return { ...DEFAULT_SETTINGS, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(patch) {
  const next = { ...loadSettings(), ...(patch ?? {}) };
  storageSet(local(), SETTINGS_KEY, JSON.stringify(next));
  return next;
}

export function loadSharedDefaults(modelId) {
  const defaults = loadSettings().sharedDefaults;
  const value = defaults && typeof defaults === 'object' ? defaults[modelId] : null;
  return value && typeof value === 'object' ? { ...value } : {};
}

export function saveSharedDefaults(modelId, shared) {
  if (!modelId || !shared || typeof shared !== 'object') return {};
  const snapshot = {};
  for (const field of SHARED_DEFAULT_FIELDS) {
    if (shared[field] !== undefined) snapshot[field] = shared[field];
  }
  const settings = loadSettings();
  const sharedDefaults = settings.sharedDefaults && typeof settings.sharedDefaults === 'object'
    ? { ...settings.sharedDefaults }
    : {};
  sharedDefaults[modelId] = snapshot;
  saveSettings({ sharedDefaults });
  return snapshot;
}

export function getToken() {
  return storageGet(local(), TOKEN_KEY) ?? storageGet(session(), TOKEN_KEY) ?? '';
}

/** 写 Key；remember=false 时只进 sessionStorage，并清掉 localStorage 里的旧值。 */
export function setToken(token, { remember = true } = {}) {
  const value = (token ?? '').trim();
  if (!value) {
    clearToken();
    return '';
  }
  if (remember) {
    storageSet(local(), TOKEN_KEY, value);
    storageRemove(session(), TOKEN_KEY);
  } else {
    storageSet(session(), TOKEN_KEY, value);
    storageRemove(local(), TOKEN_KEY);
  }
  saveSettings({ rememberKey: remember });
  return value;
}

export function clearToken() {
  storageRemove(local(), TOKEN_KEY);
  storageRemove(session(), TOKEN_KEY);
}

/** 遮罩显示：前 8 位…后 4 位（不假设 Key 的格式）。 */
export function maskToken(token) {
  const value = (token ?? '').trim();
  if (!value) return '';
  if (value.length <= 10) return `${value.slice(0, 3)}…`;
  return `${value.slice(0, 8)}…${value.slice(-4)}`;
}

export function isAutoQueueConfirmed() {
  return storageGet(local(), CONFIRM_KEY) === '1';
}

export function setAutoQueueConfirmed(confirmed) {
  if (confirmed) storageSet(local(), CONFIRM_KEY, '1');
  else storageRemove(local(), CONFIRM_KEY);
}
