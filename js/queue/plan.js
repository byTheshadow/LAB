/**
 * 批次展开：把组变成逐张任务，并在**发送前**决定每张用哪条画师串。
 *
 * 抽签规则（PRODUCT.md §5.2、启动包 §3.1 A）：
 * - `random`：从组里勾选的库条目中独立抽一次；`count > 1` 时每张各抽一次。
 * - 抽中的结果写进任务的 `artistText`，来源写 `random:<id>`；任务一旦展开就不再重抽，
 *   刷新/继续/重试都用任务上已有的快照。
 * - 勾选池为空（没选或条目已被删）时回退到 `manual`，并给出 `empty-pool` 提示；
 *   UI 在开始前会把组改成 `manual`，这里再兜一层，保证不会静默变成「无画师串」。
 *
 * 纯逻辑：不碰 DOM / IndexedDB，随机源与 id 生成器都可注入，方便单测。
 */

import { LIMITS } from '../config/models.js';
import { newId } from '../data/db.js';
import { BatchStatus, TaskStatus } from './engine.js';
import { matchesWardrobeFilter } from '../config/wardrobes.js';

/** 组里勾选、且仍然存在的库条目。顺序跟随库的顺序，保证轮换稳定。 */
export function artistPool(group, artists = []) {
  const ids = new Set(Array.isArray(group?.artistIds) ? group.artistIds : []);
  if (ids.size === 0) return [];
  return (Array.isArray(artists) ? artists : []).filter((artist) => ids.has(artist.id));
}

/** 角色槽位里勾选、且仍存在的衣柜，顺序跟随衣柜库。 */
export function wardrobePool(slot, wardrobes = []) {
  const ids = new Set(Array.isArray(slot?.wardrobeIds) ? slot.wardrobeIds : []);
  if (ids.size === 0) return [];
  return (Array.isArray(wardrobes) ? wardrobes : []).filter(
    (wardrobe) => ids.has(wardrobe.id) && matchesWardrobeFilter(wardrobe.gender, slot?.wardrobeGender ?? 'all'),
  );
}

/** 为一个角色槽位决定本张图使用的衣柜。随机结果写入任务快照，不在重试时重抽。 */
export function resolveWardrobe(slot, { wardrobes = [], random = Math.random } = {}) {
  const mode = slot?.wardrobeMode ?? 'manual';
  const pool = wardrobePool(slot, wardrobes);
  if (mode === 'random') {
    if (pool.length === 0) {
      return { wardrobeIds: [], source: 'manual', warning: 'empty-pool' };
    }
    const roll = Math.floor(Number(random()) * pool.length);
    const picked = pool[Math.min(pool.length - 1, Math.max(0, roll))];
    return { wardrobeIds: [picked.id], source: `random:${picked.id}`, warning: null };
  }
  return { wardrobeIds: pool.length > 0 ? [pool[0].id] : [], source: 'manual', warning: null };
}

/** 复制角色槽位并写入本张任务实际使用的衣柜。 */
export function resolveCharacterSlots(slots = [], wardrobes = [], random = Math.random) {
  return (Array.isArray(slots) ? slots : []).map((slot) => {
    const resolved = resolveWardrobe(slot, { wardrobes, random });
    return { ...slot, wardrobeIds: resolved.wardrobeIds, wardrobeSource: resolved.source };
  });
}

/**
 * 一张图用哪条画师串。
 * @returns {{ text: string, source: string, ids: string[], warning: string|null }}
 */
export function resolveArtist(group, taskIndex, { artists = [], random = Math.random } = {}) {
  const mode = group?.artistMode ?? 'manual';
  const pool = artistPool(group, artists);

  if (mode === 'none') {
    return { text: '', source: 'none', ids: [], warning: null };
  }

  if (mode === 'random') {
    if (pool.length === 0) {
      return {
        text: group?.artistText ?? '',
        source: 'manual',
        ids: [],
        warning: 'empty-pool',
      };
    }
    const roll = Math.floor(Number(random()) * pool.length);
    const picked = pool[Math.min(pool.length - 1, Math.max(0, roll))];
    return { text: picked.text ?? '', source: `random:${picked.id}`, ids: [picked.id], warning: null };
  }

  if (mode === 'library' && pool.length > 0) {
    const picked = pool[taskIndex % pool.length];
    return { text: picked.text ?? '', source: `library:${picked.id}`, ids: [picked.id], warning: null };
  }

  return { text: group?.artistText ?? '', source: 'manual', ids: [], warning: null };
}

function fixedSeedOf(shared, maxSeed) {
  const seed = Number(shared?.seed);
  if (!Number.isInteger(seed) || seed < 0) return 0;
  return Math.min(seed, maxSeed);
}

/** 一次请求要几张（1–4）。旧批次没有这个字段时退回 1。 */
export function samplesPerRequest(shared) {
  const raw = Number(shared?.samplesPerRequest);
  if (!Number.isInteger(raw) || raw < 1) return 1;
  return Math.min(LIMITS.maxSamplesPerRequest, raw);
}

/** 整批会产出多少张结果图（`Σ 组张数 × 每次张数`）。 */
export function countImages(batch) {
  const shared = batch?.shared ?? {};
  const samples = samplesPerRequest(shared);
  const groups = Array.isArray(batch?.groups) ? batch.groups : [];
  return groups.reduce((sum, group) => {
    const count = Math.max(1, Math.min(LIMITS.maxPerGroup, Number(group?.count) || 1));
    return sum + count * samples;
  }, 0);
}

/**
 * 展开整批任务。调用时机是「点开始」之后、第一次发送之前，
 * 因此所有随机抽签与 seed 都是预抽好的、可回查的。
 */
export function expandTasks(
  batch,
  { artists = [], wardrobes = [], random = Math.random, id = newId, maxSeed = LIMITS.maxSeed } = {},
) {
  const tasks = [];
  const groups = Array.isArray(batch?.groups) ? batch.groups : [];
  const shared = batch?.shared ?? {};
  const fixedSeed = fixedSeedOf(shared, maxSeed);
  const samples = samplesPerRequest(shared);
  let index = 0;

  for (const group of groups) {
    const count = Math.max(1, Math.min(LIMITS.maxPerGroup, Number(group.count) || 1));
    for (let i = 0; i < count; i += 1) {
      const artist = resolveArtist(group, i, { artists, random });
      tasks.push({
        id: id('task'),
        batchId: batch.id,
        groupId: group.id,
        index,
        seed: shared.seedMode === 'fixed' ? fixedSeed : Math.floor(random() * (maxSeed + 1)),
        samples,
        status: TaskStatus.queued,
        artistText: artist.text,
        artistSource: artist.source,
        artistIds: artist.ids,
        characterSlots: resolveCharacterSlots(group.characterSlots, wardrobes, random),
        promptRaw: group.prompt ?? '',
        promptSubmitted: '',
        negative: group.negative ?? '',
        paramsSnapshot: null,
        correlationId: null,
        resultId: null,
        error: null,
        startedAt: null,
        finishedAt: null,
      });
      index += 1;
    }
  }

  return tasks;
}

function emptyGroup(id) {
  return {
    id: id('grp'),
    prompt: '',
    negative: '',
    count: 1,
    artistMode: 'none',
    artistText: '',
    artistIds: [],
    characterSlots: [],
  };
}

/**
 * 「再跑一批」：把批次复制成新的草稿批次，组 / 参数 / 画师串 / 角色槽都继承，
 * 所有 id 换新；空的手动画师串收成 none，避免右栏撑着一块空输入框。
 * 纯逻辑，不落库；调用方负责 saveBatch + 切换。
 */
export function cloneBatchDraft(source, { id = newId, now = () => Date.now(), suffix = '再跑' } = {}) {
  const groups = (source?.groups ?? []).map((group) => {
    const next = {
      ...group,
      id: id('grp'),
      artistIds: Array.isArray(group.artistIds) ? [...group.artistIds] : [],
      characterSlots: Array.isArray(group.characterSlots)
        ? group.characterSlots.map((slot) => ({
            ...slot,
            wardrobeIds: Array.isArray(slot.wardrobeIds) ? [...slot.wardrobeIds] : [],
            fragmentIds: Array.isArray(slot.fragmentIds) ? [...slot.fragmentIds] : [],
          }))
        : [],
    };
    if (next.artistMode === 'manual' && !String(next.artistText ?? '').trim()) {
      next.artistMode = 'none';
    }
    return next;
  });

  const stamp = now();
  return {
    id: id('batch'),
    name: `${source?.name || '未命名批次'} · ${suffix}`,
    createdAt: stamp,
    updatedAt: stamp,
    status: BatchStatus.draft,
    pauseReason: null,
    shared: { ...(source?.shared ?? {}) },
    groups: groups.length > 0 ? groups : [emptyGroup(id)],
    origin: { kind: 'rerun', batchId: source?.id ?? null },
  };
}
