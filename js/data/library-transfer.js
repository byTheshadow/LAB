/**
 * 库的 JSON 备份 / 恢复（画师串 / 角色 / 衣柜 / 固定标签）。
 *
 * 分工：
 * - 纯函数负责：分类型解析、字段归一、内容签名、幂等合并；
 * - importLibraryData 负责：把合并结果写回 IndexedDB（db 可注入，方便测试）。
 *
 * 幂等口径（同一份备份导入两次不会翻倍）：
 * 1. id 已存在 → 跳过（不覆盖本地已有条目，保护用户后来的编辑）；
 * 2. 同类型 + 同内容签名已存在 → 跳过（换个 id 的同一份内容也不重复）；
 * 3. 其余保留原 id（若有）写入；没有 id 的按类型生成新 id。
 * 历史结果保存的是当时的快照文本，库导入不会改动它们。
 */

import { listLibrary, putMany, newId, STORE } from './db.js';
import { normalizeTags } from './artists.js';
import { normalizeWardrobeGender } from '../config/wardrobes.js';

export const LIBRARY_TYPES = ['artists', 'characters', 'wardrobes', 'fragments'];

export const LIBRARY_TYPE_LABELS = {
  artists: '画师串',
  characters: '角色',
  wardrobes: '衣柜',
  fragments: '固定标签',
};

export const LIBRARY_EXPORT_META = {
  app: '绘境实验室',
  kind: 'library',
  version: 1,
};

const ID_PREFIX = {
  artists: 'art',
  characters: 'chr',
  wardrobes: 'wrd',
  fragments: 'frg',
};

function trimmed(value) {
  return String(value ?? '').trim();
}

function timestamp(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function timestampOrNull(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function useCountOf(value) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

export function emptyLibraryPayload() {
  return { artists: [], characters: [], wardrobes: [], fragments: [] };
}

/**
 * 把一个条目归一成库里的标准形状；不是对象就返回 null。
 * 类型未知同样返回 null，避免坏数据混进库。
 */
export function normalizeLibraryItem(type, raw, { now = Date.now() } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = raw.id == null ? '' : String(raw.id).trim();
  const base = {
    ...(id ? { id } : {}),
    name: trimmed(raw.name),
    notes: trimmed(raw.notes),
    createdAt: timestamp(raw.createdAt, now),
    updatedAt: timestamp(raw.updatedAt, now),
  };

  if (type === 'artists') {
    const body = trimmed(raw.text);
    return {
      ...base,
      name: base.name || body.slice(0, 24) || '未命名画师串',
      text: body,
      tags: normalizeTags(raw.tags),
      lastUsedAt: timestampOrNull(raw.lastUsedAt),
      useCount: useCountOf(raw.useCount),
    };
  }
  if (type === 'characters') {
    return {
      ...base,
      name: base.name || '未命名',
      bodyTags: normalizeTags(raw.bodyTags),
      defaultNegative: trimmed(raw.defaultNegative),
    };
  }
  if (type === 'wardrobes') {
    return {
      ...base,
      name: base.name || '未命名',
      gender: normalizeWardrobeGender(raw.gender),
      tags: normalizeTags(raw.tags),
    };
  }
  if (type === 'fragments') {
    return {
      ...base,
      name: base.name || '未命名',
      tags: normalizeTags(raw.tags),
    };
  }
  return null;
}

/** 内容签名：不含 id / 时间戳，用来识别「同一份内容换个 id」。 */
export function libraryItemKey(type, item) {
  const normalized = normalizeLibraryItem(type, item, { now: 0 });
  if (!normalized) return '';
  if (type === 'artists') {
    return JSON.stringify(['artists', normalized.name, normalized.text, normalized.notes, normalized.tags]);
  }
  if (type === 'characters') {
    return JSON.stringify([
      'characters',
      normalized.name,
      normalized.bodyTags,
      normalized.defaultNegative,
      normalized.notes,
    ]);
  }
  if (type === 'wardrobes') {
    return JSON.stringify(['wardrobes', normalized.name, normalized.gender, normalized.tags, normalized.notes]);
  }
  return JSON.stringify(['fragments', normalized.name, normalized.tags, normalized.notes]);
}

/**
 * 解析任意形态的库 JSON：
 * - `{ artists, characters, wardrobes, fragments }`（导出文件 / 多类型文件）；
 * - 裸数组 → 归到 `fallbackType`（当前页签）；
 * - 缺的类型当作空数组，非数组字段忽略。
 */
export function parseLibraryPayload(parsed, { fallbackType = 'artists' } = {}) {
  const out = emptyLibraryPayload();
  if (Array.isArray(parsed)) {
    if (LIBRARY_TYPES.includes(fallbackType)) out[fallbackType] = parsed.slice();
    return out;
  }
  if (parsed && typeof parsed === 'object') {
    for (const type of LIBRARY_TYPES) {
      if (Array.isArray(parsed[type])) out[type] = parsed[type].slice();
    }
  }
  return out;
}

export function buildLibraryExport(library = {}, { now = Date.now() } = {}) {
  const out = {
    app: LIBRARY_EXPORT_META.app,
    kind: LIBRARY_EXPORT_META.kind,
    version: LIBRARY_EXPORT_META.version,
    exportedAt: new Date(now).toISOString(),
  };
  for (const type of LIBRARY_TYPES) {
    const items = Array.isArray(library?.[type]) ? library[type] : [];
    out[type] = items
      .filter((item) => item && typeof item === 'object')
      .map((item) => JSON.parse(JSON.stringify(item)));
  }
  return out;
}

export function serializeLibraryExport(library, options = {}) {
  return JSON.stringify(buildLibraryExport(library, options), null, 2);
}

/** 导出文件名：`绘境-库-YYYYMMDD-HHmm.json`。 */
export function libraryExportFileName(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `绘境-库-${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(
    date.getHours(),
  )}${pad(date.getMinutes())}.json`;
}

/**
 * 单类型合并（纯函数，不改 existing / incoming）。
 * 返回：需要写入的新条目 `items`，以及 added / skipped / invalid 计数。
 */
export function mergeLibraryType(
  type,
  existingItems = [],
  incomingItems = [],
  { idFactory = (prefix) => newId(prefix), now = Date.now() } = {},
) {
  const existingIds = new Set();
  const existingKeys = new Set();
  for (const item of Array.isArray(existingItems) ? existingItems : []) {
    if (!item || typeof item !== 'object') continue;
    if (item.id != null && String(item.id).trim()) existingIds.add(String(item.id).trim());
    const key = libraryItemKey(type, item);
    if (key) existingKeys.add(key);
  }

  const items = [];
  const seenKeys = new Set();
  let skipped = 0;
  let invalid = 0;

  for (const raw of Array.isArray(incomingItems) ? incomingItems : []) {
    const normalized = normalizeLibraryItem(type, raw, { now });
    if (!normalized) {
      invalid += 1;
      continue;
    }
    const key = libraryItemKey(type, normalized);
    const id = normalized.id ?? '';
    if (id && existingIds.has(id)) {
      skipped += 1;
      continue;
    }
    if (existingKeys.has(key) || seenKeys.has(key)) {
      skipped += 1;
      continue;
    }
    const nextId = id || idFactory(ID_PREFIX[type] ?? 'lib');
    items.push({ ...normalized, id: nextId });
    existingIds.add(nextId);
    seenKeys.add(key);
  }

  return { items, added: items.length, skipped, invalid };
}

const defaultLibraryDb = {
  list: (storeName) => listLibrary(storeName),
  putMany: (storeName, items) => putMany(storeName, items),
};

/**
 * 把一份库 JSON 合并进本地库。
 * `payload` 可以是导出对象、单类型数组或裸数组（裸数组按 fallbackType 归档）。
 * 返回每类与合计的 added / skipped / invalid 计数。
 */
export async function importLibraryData(
  payload,
  { fallbackType = 'artists', db = defaultLibraryDb, idFactory, now = Date.now() } = {},
) {
  const parsed = parseLibraryPayload(payload, { fallbackType });
  const summary = {
    artists: { added: 0, skipped: 0, invalid: 0 },
    characters: { added: 0, skipped: 0, invalid: 0 },
    wardrobes: { added: 0, skipped: 0, invalid: 0 },
    fragments: { added: 0, skipped: 0, invalid: 0 },
    added: 0,
    skipped: 0,
    invalid: 0,
  };

  for (const type of LIBRARY_TYPES) {
    const incoming = parsed[type];
    if (incoming.length === 0) continue;
    const storeName = STORE[type] ?? type;
    const existing = await db.list(storeName);
    const merged = mergeLibraryType(type, existing, incoming, { idFactory, now });
    if (merged.items.length > 0) await db.putMany(storeName, merged.items);
    summary[type] = { added: merged.added, skipped: merged.skipped, invalid: merged.invalid };
    summary.added += merged.added;
    summary.skipped += merged.skipped;
    summary.invalid += merged.invalid;
  }

  return summary;
}
