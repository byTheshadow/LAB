import test from 'node:test';
import assert from 'node:assert/strict';
import { cloneBatchDraft } from '../js/queue/plan.js';

function makeIds(prefix = 'n') {
  let i = 0;
  return (kind = 'id') => `${prefix}-${kind}-${++i}`;
}

function makeSource() {
  return {
    id: 'batch-old',
    name: '夜景',
    status: 'done',
    pauseReason: null,
    shared: { model: 'nai-diffusion-5-curated', width: 832, height: 1216, seedMode: 'fixed', seed: 9 },
    groups: [
      {
        id: 'grp-old',
        prompt: '1girl, night',
        negative: 'blurry',
        count: 2,
        artistMode: 'library',
        artistText: '',
        artistIds: ['a1', 'a2'],
        characterSlots: [{ id: 's1', characterId: 'c1', wardrobeIds: ['w1'], fragmentIds: ['f1'] }],
      },
    ],
  };
}

test('再跑一批：继承组与参数，id 全部换新，旧批次不被修改', () => {
  const source = makeSource();
  const before = JSON.stringify(source);
  const clone = cloneBatchDraft(source, { id: makeIds(), now: () => 777 });

  assert.equal(JSON.stringify(source), before);
  assert.notEqual(clone.id, source.id);
  assert.notEqual(clone.groups[0].id, source.groups[0].id);
  assert.equal(clone.status, 'draft');
  assert.equal(clone.name, '夜景 · 再跑');
  assert.equal(clone.createdAt, 777);
  assert.deepEqual(clone.shared, source.shared);
  assert.notEqual(clone.shared, source.shared);
  assert.equal(clone.groups[0].prompt, '1girl, night');
  assert.equal(clone.groups[0].count, 2);
  assert.equal(clone.groups[0].artistMode, 'library');
  assert.deepEqual(clone.origin, { kind: 'rerun', batchId: 'batch-old' });
});

test('再跑一批：数组字段是深拷贝，改副本不影响原批次', () => {
  const source = makeSource();
  const clone = cloneBatchDraft(source, { id: makeIds() });

  clone.groups[0].artistIds.push('a3');
  clone.groups[0].characterSlots[0].wardrobeIds.push('w2');
  clone.groups[0].characterSlots[0].fragmentIds.push('f2');

  assert.deepEqual(source.groups[0].artistIds, ['a1', 'a2']);
  assert.deepEqual(source.groups[0].characterSlots[0].wardrobeIds, ['w1']);
  assert.deepEqual(source.groups[0].characterSlots[0].fragmentIds, ['f1']);
});

test('再跑一批：空的手动画师串收成 none；没有组时补一个空组', () => {
  const source = makeSource();
  source.groups.unshift({
    id: 'grp-empty',
    prompt: 'x',
    negative: '',
    count: 1,
    artistMode: 'manual',
    artistText: '   ',
    artistIds: [],
    characterSlots: [],
  });
  const clone = cloneBatchDraft(source, { id: makeIds() });
  assert.equal(clone.groups[0].artistMode, 'none');

  const empty = cloneBatchDraft({ id: 'b', name: '', shared: {}, groups: [] }, { id: makeIds() });
  assert.equal(empty.groups.length, 1);
  assert.equal(empty.groups[0].artistMode, 'none');
  assert.equal(empty.groups[0].count, 1);
});
