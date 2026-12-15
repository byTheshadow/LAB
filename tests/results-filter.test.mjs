/**
 * 结果筛选 / 搜索（§3.7 第 3 项）：纯函数。
 *
 * 浏览器里的筛选栏、胶片与查看器联动在 `tools/results-filter-check.mjs` 里跑真实 UI。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  RESULT_DATE_RANGES,
  RESULT_MODEL_UNKNOWN,
  dateRangeBounds,
  emptyResultFilter,
  filterResults,
  isFilterActive,
  resultGroupKey,
  resultGroupLabel,
  resultGroupOptions,
  resultMatchesFilter,
  resultModelOptions,
} from '../js/queue/results-filter.js';

const NOW = new Date(2026, 11, 15, 12, 0, 0).getTime();

function ts(month, day, hour = 0, minute = 0) {
  return new Date(2026, month, day, hour, minute, 0, 0).getTime();
}

function result(overrides = {}) {
  return {
    id: 'res-1',
    batchId: 'batch-1',
    groupId: 'grp-a',
    taskId: 'task-1',
    seed: 111,
    model: 'nai-diffusion-5-full',
    promptRaw: '1girl, red sky',
    promptSubmitted: '1girl, red sky, very aesthetic',
    negative: 'lowres, bad hands',
    artistText: 'artist:foo',
    promptPrefix: 'global style',
    createdAt: ts(11, 15, 9),
    ...overrides,
  };
}

const BATCHES = [
  { id: 'batch-1', name: '第一批', groups: [{ id: 'grp-a' }, { id: 'grp-b' }] },
  { id: 'batch-2', name: '第二批', groups: [{ id: 'grp-c' }] },
];

test('emptyResultFilter：默认全空 / all，且每次是新的对象', () => {
  const a = emptyResultFilter();
  assert.deepEqual(a, { query: '', group: 'all', model: 'all', date: 'all' });
  const b = emptyResultFilter();
  assert.notEqual(a, b);
  a.group = 'x';
  assert.equal(b.group, 'all');
});

test('isFilterActive：空白查询不算筛选，其余任一条件都算', () => {
  assert.equal(isFilterActive(emptyResultFilter()), false);
  assert.equal(isFilterActive({ ...emptyResultFilter(), query: '   ' }), false);
  assert.equal(isFilterActive({ ...emptyResultFilter(), query: '1girl' }), true);
  assert.equal(isFilterActive({ ...emptyResultFilter(), group: 'batch-1::grp-a' }), true);
  assert.equal(isFilterActive({ ...emptyResultFilter(), model: 'nai-diffusion-5-full' }), true);
  assert.equal(isFilterActive({ ...emptyResultFilter(), date: 'today' }), true);
  assert.equal(isFilterActive(null), false);
});

test('RESULT_DATE_RANGES：四档，value 唯一', () => {
  assert.deepEqual(
    RESULT_DATE_RANGES.map((item) => item.value),
    ['all', 'today', '7d', '30d'],
  );
  assert.equal(new Set(RESULT_DATE_RANGES.map((item) => item.value)).size, 4);
});

test('resultGroupKey：批次 + 组；缺一个也能用，全缺为空串', () => {
  assert.equal(resultGroupKey({ batchId: 'b1', groupId: 'g1' }), 'b1::g1');
  assert.equal(resultGroupKey({ batchId: '', groupId: 'g1' }), '::g1');
  assert.equal(resultGroupKey({ batchId: 'b1', groupId: undefined }), 'b1::');
  assert.equal(resultGroupKey({}), '');
  assert.equal(resultGroupKey(null), '');
});

test('resultGroupLabel：能解析批次时写「批次名 · 字母组」，否则写已删除批次', () => {
  assert.equal(resultGroupLabel({ batchId: 'batch-1', groupId: 'grp-a' }, BATCHES), '第一批 · A 组');
  assert.equal(resultGroupLabel({ batchId: 'batch-1', groupId: 'grp-b' }, BATCHES), '第一批 · B 组');
  assert.equal(resultGroupLabel({ batchId: 'batch-2', groupId: 'grp-c' }, BATCHES), '第二批 · A 组');
  assert.equal(resultGroupLabel({ batchId: 'gone', groupId: 'grp-x' }, BATCHES), '已删除批次 · 组 grp-x');
  assert.match(resultGroupLabel({ batchId: 'gone', groupId: 'group-abcdef123456' }, BATCHES), /…123456$/);
  assert.match(resultGroupLabel({ batchId: 'batch-1', groupId: 'grp-gone' }, BATCHES), /^第一批 · 组 /);
  assert.equal(resultGroupLabel({ batchId: 'batch-1', groupId: 'grp-a' }, null), '已删除批次 · 组 grp-a');
});

test('resultGroupOptions：按出现顺序去重，组 key 带批次不会串', () => {
  const list = [
    result({ batchId: 'batch-1', groupId: 'grp-b' }),
    result({ batchId: 'batch-1', groupId: 'grp-a' }),
    result({ batchId: 'batch-1', groupId: 'grp-a' }),
    result({ batchId: 'batch-2', groupId: 'grp-a' }),
  ];
  const options = resultGroupOptions(list, BATCHES);
  assert.deepEqual(options.map((item) => item.value), [
    'batch-1::grp-b',
    'batch-1::grp-a',
    'batch-2::grp-a',
  ]);
  assert.deepEqual(options.map((item) => item.label), ['第一批 · B 组', '第一批 · A 组', '第二批 · 组 grp-a']);
});

test('resultModelOptions：去重、labelFor 生效、缺模型归到空串选项', () => {
  const list = [
    result({ model: 'm1' }),
    result({ model: 'm2' }),
    result({ model: 'm1' }),
    result({ model: undefined }),
  ];
  const options = resultModelOptions(list, (model) => `模型:${model || '空'}`);
  assert.deepEqual(options, [
    { value: 'm1', label: '模型:m1' },
    { value: 'm2', label: '模型:m2' },
    { value: RESULT_MODEL_UNKNOWN, label: '模型:空' },
  ]);
  assert.deepEqual(resultModelOptions([result({ model: '' })]), [
    { value: RESULT_MODEL_UNKNOWN, label: '未知模型' },
  ]);
});

test('dateRangeBounds：今天 / 最近 7 天 / 最近 30 天按本地自然日切，含今天', () => {
  const today = dateRangeBounds('today', NOW);
  assert.deepEqual(today, { start: ts(11, 15), end: ts(11, 16) });

  const week = dateRangeBounds('7d', NOW);
  assert.deepEqual(week, { start: ts(11, 9), end: ts(11, 16) });

  const month = dateRangeBounds('30d', NOW);
  assert.deepEqual(month, { start: new Date(2026, 10, 16, 0, 0, 0, 0).getTime(), end: ts(11, 16) });

  assert.equal(dateRangeBounds('all', NOW), null);
  assert.equal(dateRangeBounds('nonsense', NOW), null);
});

test('filterResults：默认返回全部且保持顺序，不改入参', () => {
  const list = [result({ id: 'a' }), result({ id: 'b' })];
  const copy = [...list];
  const out = filterResults(list, emptyResultFilter(), { now: NOW });
  assert.deepEqual(out.map((item) => item.id), ['a', 'b']);
  assert.deepEqual(list, copy);
  assert.deepEqual(filterResults(null, emptyResultFilter()), []);
  assert.deepEqual(filterResults(undefined, emptyResultFilter()), []);
});

test('查询：匹配 seed / 正向 / 负向 / 画师串 / 全局词 / 模型，忽略大小写', () => {
  const item = result({ seed: 987654, promptRaw: 'Blue Sky', artistText: 'artist:Foo', promptPrefix: 'global style' });
  const hit = (query) => resultMatchesFilter(item, { ...emptyResultFilter(), query }, { now: NOW });
  assert.equal(hit('987654'), true);
  assert.equal(hit('BLUE sky'), true);
  assert.equal(hit('lowres'), true);
  assert.equal(hit('ARTIST:foo'), true);
  assert.equal(hit('global style'), true);
  assert.equal(hit('nai-diffusion-5-full'), true);
  assert.equal(hit('不存在'), false);
  assert.equal(hit('   '), true);
});

test('查询：多个词是 AND（都要命中）', () => {
  const item = result();
  assert.equal(resultMatchesFilter(item, { ...emptyResultFilter(), query: '1girl lowres' }, { now: NOW }), true);
  assert.equal(resultMatchesFilter(item, { ...emptyResultFilter(), query: '1girl 不存在' }, { now: NOW }), false);
});

test('按组：用 batchId + groupId 精确匹配，不同批里的同 groupId 不串', () => {
  const a = result({ id: 'a', batchId: 'batch-1', groupId: 'grp-a' });
  const b = result({ id: 'b', batchId: 'batch-2', groupId: 'grp-a' });
  const out = filterResults([a, b], { ...emptyResultFilter(), group: 'batch-1::grp-a' }, { now: NOW });
  assert.deepEqual(out.map((item) => item.id), ['a']);
});

test('按模型：精确匹配；空模型也能被筛出来', () => {
  const list = [
    result({ id: 'a', model: 'm1' }),
    result({ id: 'b', model: 'm2' }),
    result({ id: 'c', model: undefined }),
  ];
  assert.deepEqual(
    filterResults(list, { ...emptyResultFilter(), model: 'm2' }, { now: NOW }).map((item) => item.id),
    ['b'],
  );
  assert.deepEqual(
    filterResults(list, { ...emptyResultFilter(), model: RESULT_MODEL_UNKNOWN }, { now: NOW }).map(
      (item) => item.id,
    ),
    ['c'],
  );
  assert.equal(filterResults(list, { ...emptyResultFilter(), model: 'all' }, { now: NOW }).length, 3);
});

test('按日期：今天 / 7 天 / 30 天的边界（含 start、不含下一天零点）', () => {
  const list = [
    result({ id: 'today-start', createdAt: ts(11, 15, 0, 0) }),
    result({ id: 'today-late', createdAt: ts(11, 15, 23, 59) }),
    result({ id: 'yesterday', createdAt: ts(11, 14, 23, 59) }),
    result({ id: 'seven-start', createdAt: ts(11, 9, 0, 0) }),
    result({ id: 'seven-before', createdAt: ts(11, 8, 23, 59) }),
    result({ id: 'thirty-start', createdAt: new Date(2026, 10, 16, 0, 0, 0, 0).getTime() }),
    result({ id: 'thirty-before', createdAt: new Date(2026, 10, 15, 23, 59, 0, 0).getTime() }),
    result({ id: 'tomorrow', createdAt: ts(11, 16, 0, 0) }),
    result({ id: 'no-time', createdAt: undefined }),
    result({ id: 'bad-time', createdAt: 'not-a-date' }),
  ];
  const ids = (date) =>
    filterResults(list, { ...emptyResultFilter(), date }, { now: NOW }).map((item) => item.id);

  assert.deepEqual(ids('today'), ['today-start', 'today-late']);
  assert.deepEqual(ids('7d'), ['today-start', 'today-late', 'yesterday', 'seven-start']);
  assert.deepEqual(ids('30d'), [
    'today-start',
    'today-late',
    'yesterday',
    'seven-start',
    'seven-before',
    'thirty-start',
  ]);
  assert.equal(ids('all').length, list.length);
});

test('组合条件：查询 + 组 + 模型 + 日期同时成立', () => {
  const list = [
    result({ id: 'a' }),
    result({ id: 'b', model: 'other' }),
    result({ id: 'c', groupId: 'grp-b' }),
    result({ id: 'd', createdAt: ts(11, 1) }),
    result({ id: 'e', promptRaw: 'cat', promptSubmitted: 'cat' }),
  ];
  const filter = {
    query: '1girl',
    group: 'batch-1::grp-a',
    model: 'nai-diffusion-5-full',
    date: '7d',
  };
  assert.deepEqual(
    filterResults(list, filter, { now: NOW }).map((item) => item.id),
    ['a'],
  );
});
