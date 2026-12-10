import test from 'node:test';
import assert from 'node:assert/strict';
import { artistPool, resolveArtist, expandTasks } from '../js/queue/plan.js';
import { TaskStatus } from '../js/queue/engine.js';

const ARTISTS = [
  { id: 'a1', name: 'A1', text: 'artist:one' },
  { id: 'a2', name: 'A2', text: 'artist:two' },
  { id: 'a3', name: 'A3', text: 'artist:three' },
];

function makeBatch(groupPatch = {}, sharedPatch = {}) {
  return {
    id: 'batch-1',
    shared: { seedMode: 'fixed', seed: 42, ...sharedPatch },
    groups: [
      {
        id: 'grp-1',
        prompt: '1girl',
        negative: '',
        count: 3,
        artistMode: 'random',
        artistIds: ['a1', 'a2'],
        artistText: '',
        characterSlots: [],
        ...groupPatch,
      },
    ],
  };
}

function sequence(values) {
  let i = 0;
  return () => values[Math.min(i++, values.length - 1)];
}

test('随机抽签：每张各抽一次，抽中的串都在勾选池里', () => {
  const batch = makeBatch();
  const tasks = expandTasks(batch, {
    artists: ARTISTS,
    random: sequence([0.1, 0.9, 0.1]),
    id: (prefix) => `${prefix}-${Math.random().toString(36).slice(2, 8)}`,
  });

  const poolTexts = new Set(['artist:one', 'artist:two']);
  assert.equal(tasks.length, 3);
  for (const task of tasks) {
    assert.ok(poolTexts.has(task.artistText), `不在池里：${task.artistText}`);
    assert.match(task.artistSource, /^random:a[12]$/);
    assert.equal(task.status, TaskStatus.queued);
    assert.equal(task.batchId, 'batch-1');
    assert.equal(task.groupId, 'grp-1');
  }
  // 0.1 * 2 → a1；0.9 * 2 → a2；再回到 0.1 → a1
  assert.deepEqual(tasks.map((task) => task.artistText), ['artist:one', 'artist:two', 'artist:one']);
  assert.deepEqual(tasks.map((task) => task.artistSource), ['random:a1', 'random:a2', 'random:a1']);
  assert.deepEqual(tasks.map((task) => task.seed), [42, 42, 42]);
});

test('随机抽签：只抽勾选池，不会抽到未勾选条目', () => {
  const tasks = expandTasks(makeBatch({ artistIds: ['a3'] }), {
    artists: ARTISTS,
    random: () => 0.99,
  });
  assert.deepEqual(tasks.map((task) => task.artistText), ['artist:three', 'artist:three', 'artist:three']);
  assert.deepEqual(tasks.map((task) => task.artistSource), ['random:a3', 'random:a3', 'random:a3']);
});

test('抽签池为空：回退手动并给 empty-pool 提示', () => {
  const group = { artistMode: 'random', artistIds: [], artistText: 'artist:manual' };
  const picked = resolveArtist(group, 0, { artists: ARTISTS, random: () => 0 });
  assert.equal(picked.text, 'artist:manual');
  assert.equal(picked.source, 'manual');
  assert.equal(picked.warning, 'empty-pool');

  const tasks = expandTasks(makeBatch({ artistIds: [], artistText: 'artist:manual' }), {
    artists: ARTISTS,
    random: () => 0,
  });
  assert.deepEqual(tasks.map((task) => task.artistText), [
    'artist:manual',
    'artist:manual',
    'artist:manual',
  ]);
  assert.deepEqual(tasks.map((task) => task.artistSource), ['manual', 'manual', 'manual']);
});

test('library 模式仍按张轮换，none 不取任何串', () => {
  const tasks = expandTasks(makeBatch({ artistMode: 'library' }), { artists: ARTISTS });
  assert.deepEqual(tasks.map((task) => task.artistText), [
    'artist:one',
    'artist:two',
    'artist:one',
  ]);
  assert.deepEqual(tasks.map((task) => task.artistSource), ['library:a1', 'library:a2', 'library:a1']);

  const none = expandTasks(makeBatch({ artistMode: 'none', artistText: 'artist:ignored' }), {
    artists: ARTISTS,
  });
  assert.ok(none.every((task) => task.artistText === '' && task.artistSource === 'none'));
});

test('抽签结果随任务落库，刷新后仍是同一串（不重抽）', () => {
  const batch = makeBatch();
  let draws = 0;
  const tasks = expandTasks(batch, {
    artists: ARTISTS,
    random: () => {
      draws += 1;
      return draws % 2 === 1 ? 0.1 : 0.9;
    },
  });
  assert.equal(draws, 3);

  // 模拟 IndexedDB 写入/读回：任务对象本身带快照，恢复时不会再调用抽签。
  const restored = JSON.parse(JSON.stringify(tasks));
  assert.deepEqual(
    restored.map((task) => [task.artistText, task.artistSource]),
    tasks.map((task) => [task.artistText, task.artistSource]),
  );
  assert.equal(draws, 3);
  assert.equal(restored[0].artistText, 'artist:one');
  assert.equal(restored[0].artistSource, 'random:a1');
});

test('artistPool 只返回仍存在且被勾选的条目，顺序跟库一致', () => {
  const pool = artistPool({ artistIds: ['a3', 'a1', 'gone'] }, ARTISTS);
  assert.deepEqual(pool.map((artist) => artist.id), ['a1', 'a3']);
  assert.deepEqual(artistPool({ artistIds: [] }, ARTISTS), []);
});

test('固定 seed 模式用共享 seed；随机模式每张不同', () => {
  const fixed = expandTasks(makeBatch({ artistMode: 'none' }, { seedMode: 'fixed', seed: 7 }), {
    artists: ARTISTS,
  });
  assert.deepEqual(fixed.map((task) => task.seed), [7, 7, 7]);

  const random = expandTasks(makeBatch({ artistMode: 'none' }, { seedMode: 'random' }), {
    artists: ARTISTS,
    random: sequence([0.1, 0.5, 0.9, 0.2, 0.4, 0.6]),
  });
  assert.equal(new Set(random.map((task) => task.seed)).size, 3);
  assert.ok(random.every((task) => task.seed >= 0 && task.seed <= 4294967295));
});
