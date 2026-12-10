/**
 * 画师串库 CRUD。
 *
 * 一条画师串 = 名称 + 正文 + 备注 + 标签 + 使用统计。
 * 组里只存 id 或临时文本；结果里存的是**当时的快照文本**，不随库改动而变。
 */

import { STORE, listLibrary, putLibrary, deleteLibrary, get, newId } from './db.js';

export function normalizeTags(tags) {
  const list = Array.isArray(tags) ? tags : String(tags ?? '').split(',');
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const tag = String(raw ?? '').trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    out.push(tag);
  }
  return out;
}

export async function listArtists() {
  return listLibrary(STORE.artists);
}

export async function getArtist(id) {
  return get(STORE.artists, id);
}

export async function saveArtist(input = {}) {
  const existing = input.id ? await get(STORE.artists, input.id) : null;
  const now = Date.now();
  const text = String(input.text ?? '').trim();
  let name = String(input.name ?? '').trim();
  if (!name) name = text.slice(0, 24) || '未命名画师串';

  const artist = {
    id: existing?.id ?? newId('art'),
    name,
    text,
    notes: String(input.notes ?? '').trim(),
    tags: normalizeTags(input.tags),
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
    lastUsedAt: existing?.lastUsedAt ?? null,
    useCount: existing?.useCount ?? 0,
  };

  await putLibrary(STORE.artists, artist);
  return artist;
}

export async function deleteArtist(id) {
  return deleteLibrary(STORE.artists, id);
}

/** 每张图用掉一条画师串时调用，只更新统计。 */
export async function touchArtists(ids = []) {
  const now = Date.now();
  for (const id of ids) {
    const artist = await get(STORE.artists, id);
    if (!artist) continue;
    artist.useCount = Number(artist.useCount ?? 0) + 1;
    artist.lastUsedAt = now;
    await putLibrary(STORE.artists, artist);
  }
}
