import test from 'node:test';
import assert from 'node:assert/strict';
import { expandTasks, resolveWardrobe, wardrobePool } from '../js/queue/plan.js';

const WARDROBES = [
  { id: 'w1', name: '冬装', tags: ['winter coat'] },
  { id: 'w2', name: '礼服', tags: ['formal dress'] },
  { id: 'w3', name: '制服', tags: ['school uniform'] },
];

function makeBatch(slotPatch = {}) {
  return {
    id: 'batch-wardrobe',
    shared: { seedMode: 'fixed', seed: 42 },
    groups: [{
      id: 'grp-1',
      prompt: '1girl',
      negative: '',
      count: 3,
      artistMode: 'none',
      characterSlots: [{
        id: 'slot-1',
        characterId: 'c1',
        wardrobeMode: 'random',
        wardrobeIds: ['w1', 'w2'],
        ...slotPatch,
      }],
    }],
  };
}

function sequence(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

test('随机衣柜池只返回仍存在且被勾选的衣柜', () => {
  assert.deepEqual(wardrobePool({ wardrobeIds: ['w2', 'gone', 'w1'] }, WARDROBES).map((item) => item.id), ['w1', 'w2']);
});

test('每张独立随机衣柜，并把单选结果写进任务槽位', () => {
  const tasks = expandTasks(makeBatch(), {
    wardrobes: WARDROBES,
    random: sequence([0.1, 0.9, 0.1]),
    id: (prefix) => `${prefix}-${Math.random()}`,
  });
  assert.deepEqual(tasks.map((task) => task.characterSlots[0].wardrobeIds), [['w1'], ['w2'], ['w1']]);
  assert.deepEqual(tasks.map((task) => task.characterSlots[0].wardrobeSource), ['random:w1', 'random:w2', 'random:w1']);
});

test('刷新读回任务不会重新抽衣柜', () => {
  let draws = 0;
  const tasks = expandTasks(makeBatch(), {
    wardrobes: WARDROBES,
    random: () => {
      draws += 1;
      return 0.9;
    },
  });
  const restored = JSON.parse(JSON.stringify(tasks));
  assert.equal(draws, 3);
  assert.deepEqual(restored[0].characterSlots[0].wardrobeIds, ['w2']);
  assert.equal(restored[0].characterSlots[0].wardrobeSource, 'random:w2');
});

test('随机衣柜池为空时回退为无衣柜手动结果', () => {
  const picked = resolveWardrobe(
    { wardrobeMode: 'random', wardrobeIds: ['gone'] },
    { wardrobes: WARDROBES, random: () => 0 },
  );
  assert.deepEqual(picked, { wardrobeIds: [], source: 'manual', warning: 'empty-pool' });
});

