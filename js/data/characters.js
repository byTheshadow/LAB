/**
 * 角色 / 衣柜 / 固定标签 CRUD。
 *
 * 三类东西形状相近（名称 + 标签 + 备注），用同一个工厂；
 * 角色多一个 `defaultNegative`（只进该角色的 char_caption，不参与整图 UC 前缀）。
 */

import { STORE, listLibrary, putLibrary, deleteLibrary, get, newId } from './db.js';
import { normalizeTags } from './artists.js';
import { normalizeWardrobeGender } from '../config/wardrobes.js';

function createEntity(storeName, prefix, build) {
  return {
    async list() {
      return listLibrary(storeName);
    },
    async getItem(id) {
      return get(storeName, id);
    },
    async save(input = {}) {
      const existing = input.id ? await get(storeName, input.id) : null;
      const now = Date.now();
      const entity = {
        id: existing?.id ?? newId(prefix),
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        ...build(input, existing),
      };
      if (!entity.name) entity.name = '未命名';
      await putLibrary(storeName, entity);
      return entity;
    },
    async remove(id) {
      return deleteLibrary(storeName, id);
    },
  };
}

const characters = createEntity(STORE.characters, 'chr', (input, existing) => ({
  name: String(input.name ?? existing?.name ?? '').trim(),
  bodyTags: normalizeTags(input.bodyTags ?? existing?.bodyTags ?? []),
  defaultNegative: String(input.defaultNegative ?? existing?.defaultNegative ?? '').trim(),
  notes: String(input.notes ?? existing?.notes ?? '').trim(),
}));

const wardrobes = createEntity(STORE.wardrobes, 'wrd', (input, existing) => ({
  name: String(input.name ?? existing?.name ?? '').trim(),
  gender: normalizeWardrobeGender(input.gender ?? existing?.gender),
  tags: normalizeTags(input.tags ?? existing?.tags ?? []),
  notes: String(input.notes ?? existing?.notes ?? '').trim(),
}));

const fragments = createEntity(STORE.fragments, 'frg', (input, existing) => ({
  name: String(input.name ?? existing?.name ?? '').trim(),
  tags: normalizeTags(input.tags ?? existing?.tags ?? []),
  notes: String(input.notes ?? existing?.notes ?? '').trim(),
}));

export const listCharacters = () => characters.list();
export const getCharacter = (id) => characters.getItem(id);
export const saveCharacter = (input) => characters.save(input);
export const deleteCharacter = (id) => characters.remove(id);

export const listWardrobes = () => wardrobes.list();
export const saveWardrobe = (input) => wardrobes.save(input);
export const deleteWardrobe = (id) => wardrobes.remove(id);

export const listFragments = () => fragments.list();
export const saveFragment = (input) => fragments.save(input);
export const deleteFragment = (id) => fragments.remove(id);

/** 构造一次 payload 需要的库快照。 */
export async function loadLibrarySnapshot() {
  const [characterList, wardrobeList, fragmentList] = await Promise.all([
    characters.list(),
    wardrobes.list(),
    fragments.list(),
  ]);
  return { characters: characterList, wardrobes: wardrobeList, fragments: fragmentList };
}
