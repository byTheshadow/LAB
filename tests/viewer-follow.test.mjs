/**
 * 查看器「跟随 / 钉住」（问题 3）与「点组行跟随」（问题 1）的状态机测试。
 *
 * 这里测的是 `js/queue/results-index.js` 的纯逻辑：谁决定查看器显示哪一条结果。
 * 不覆盖真实 DOM 渲染与鼠标事件——那些在 §9.3 的第 25–27 条人工/浏览器验收里。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FOLLOW_AUTO,
  FOLLOW_PINNED,
  latestResult,
  latestResultOfGroup,
  normalizeFollow,
  reduceViewer,
} from '../js/queue/results-index.js';

/** 造一条结果；createdAt 显式给，方便断言「按时间而不是按数组顺序」。 */
function res(id, groupId, createdAt) {
  return { id, groupId, createdAt, seed: 1 };
}

/** 模拟 `main.js` 的 persistResult：前插 + 逐张喂给状态机。 */
function addResult(viewer, results, result) {
  results.unshift(result);
  return reduceViewer(viewer, { type: 'result-added', result });
}

test('latestResult：按 createdAt 取最新，不依赖数组顺序', () => {
  const list = [res('old', 'g1', 100), res('new', 'g2', 300), res('mid', 'g1', 200)];
  assert.equal(latestResult(list).id, 'new');
  assert.equal(latestResult([]), null);
  assert.equal(latestResult(null), null);
  assert.equal(latestResult([null, res('only', 'g1', 1)]).id, 'only');
});

test('latestResult：同一毫秒的三张 → 数组里靠前的那张（= 这次请求的最后一张）', () => {
  // persistResult 是前插：三张同 createdAt 时数组顺序是 res2 / res1 / res0
  const sameMs = 1_700_000_000_000;
  assert.equal(latestResult([res('res2', 'g1', sameMs), res('res1', 'g1', sameMs), res('res0', 'g1', sameMs)]).id, 'res2');
});

test('latestResultOfGroup：只挑该组，空组 / 空 groupId 返回 null', () => {
  const list = [res('b2', 'gb', 400), res('a2', 'ga', 300), res('b1', 'gb', 200), res('a1', 'ga', 100)];
  assert.equal(latestResultOfGroup(list, 'ga').id, 'a2');
  assert.equal(latestResultOfGroup(list, 'gb').id, 'b2');
  assert.equal(latestResultOfGroup(list, 'gc'), null, '还没跑过的组要落回空态，不能报错');
  assert.equal(latestResultOfGroup(list, ''), null);
  assert.equal(latestResultOfGroup([], 'ga'), null);
});

test('auto：每张结果落库都跟着走（A → B → C）', () => {
  const results = [];
  let viewer = { follow: FOLLOW_AUTO, selectedResultId: null };

  viewer = addResult(viewer, results, res('a1', 'ga', 100));
  assert.equal(viewer.selectedResultId, 'a1');
  viewer = addResult(viewer, results, res('b1', 'gb', 200));
  assert.equal(viewer.selectedResultId, 'b1', '旧代码在这一步会停在 a1（问题 3 的回归点）');
  viewer = addResult(viewer, results, res('c1', 'gc', 300));
  assert.equal(viewer.selectedResultId, 'c1');
  assert.equal(viewer.follow, FOLLOW_AUTO);
});

test('auto + 一次请求 3 张：循环里逐张进来，最终停在最后一张，不回闪', () => {
  const sameMs = 1_700_000_000_000;
  const results = [res('a1', 'ga', 50)];
  let viewer = { follow: FOLLOW_AUTO, selectedResultId: 'a1' };

  for (const id of ['batch2-0', 'batch2-1', 'batch2-2']) {
    viewer = addResult(viewer, results, res(id, 'gb', sameMs));
    assert.equal(viewer.selectedResultId, id);
  }
  assert.equal(viewer.selectedResultId, 'batch2-2', '一次进来三张也要停在最后一张');
  assert.equal(latestResultOfGroup(results, 'gb').id, 'batch2-2');
});

test('pinned：主动挑图后新结果不再抢画面', () => {
  const results = [res('a1', 'ga', 100), res('a2', 'ga', 110)];
  let viewer = { follow: FOLLOW_AUTO, selectedResultId: 'a2' };

  viewer = reduceViewer(viewer, { type: 'pin', resultId: 'a1' });
  assert.deepEqual(viewer, { follow: FOLLOW_PINNED, selectedResultId: 'a1' });

  viewer = addResult(viewer, results, res('b1', 'gb', 200));
  assert.equal(viewer.selectedResultId, 'a1', '钉住后 B 完成也不该换图');
  viewer = addResult(viewer, results, res('b2', 'gb', 210));
  assert.equal(viewer.selectedResultId, 'a1');
  assert.equal(viewer.follow, FOLLOW_PINNED);
});

test('pin 不带 resultId：只切模式，不动当前选中', () => {
  const viewer = reduceViewer({ follow: FOLLOW_AUTO, selectedResultId: 'a1' }, { type: 'pin' });
  assert.deepEqual(viewer, { follow: FOLLOW_PINNED, selectedResultId: 'a1' });
});

test('select-group：点组行 = 回到 auto + 该组最新一张（问题 1）', () => {
  const results = [res('c1', 'gc', 300), res('b1', 'gb', 200), res('a1', 'ga', 100), res('a2', 'ga', 150)];
  // 钉在 C 上时点 A 组
  let viewer = { follow: FOLLOW_PINNED, selectedResultId: 'c1' };
  viewer = reduceViewer(viewer, { type: 'select-group', results, groupId: 'ga' });
  assert.deepEqual(viewer, { follow: FOLLOW_AUTO, selectedResultId: 'a2' }, '要显示 A 组最新那张');

  // 空组：清空选中不报错
  viewer = reduceViewer(viewer, { type: 'select-group', results, groupId: 'g-empty' });
  assert.deepEqual(viewer, { follow: FOLLOW_AUTO, selectedResultId: null });
});

test('select-group 之后点组行再跑新结果：又回到跟随', () => {
  const results = [res('b1', 'gb', 200)];
  let viewer = { follow: FOLLOW_PINNED, selectedResultId: 'b1' };
  viewer = reduceViewer(viewer, { type: 'select-group', results, groupId: 'gb' });
  assert.equal(viewer.follow, FOLLOW_AUTO);
  viewer = addResult(viewer, results, res('c1', 'gc', 300));
  assert.equal(viewer.selectedResultId, 'c1');
});

test('follow：显式恢复跟随，立刻显示全历史最新', () => {
  const results = [res('c1', 'gc', 300), res('b1', 'gb', 200)];
  const viewer = reduceViewer({ follow: FOLLOW_PINNED, selectedResultId: 'b1' }, { type: 'follow', results });
  assert.deepEqual(viewer, { follow: FOLLOW_AUTO, selectedResultId: 'c1' });
});

test('selection-lost：钉住的那张被删 / 被容量淘汰 → 落到剩下的最新并回到 auto', () => {
  const results = [res('b1', 'gb', 200), res('a1', 'ga', 100)];
  const viewer = reduceViewer({ follow: FOLLOW_PINNED, selectedResultId: 'gone' }, { type: 'selection-lost', results });
  assert.deepEqual(viewer, { follow: FOLLOW_AUTO, selectedResultId: 'b1' });

  const empty = reduceViewer({ follow: FOLLOW_PINNED, selectedResultId: 'gone' }, { type: 'selection-lost', results: [] });
  assert.deepEqual(empty, { follow: FOLLOW_AUTO, selectedResultId: null });
});

test('脏数据兜底：未知 follow 当 auto，未知动作原样返回', () => {
  assert.equal(normalizeFollow('pinned'), FOLLOW_PINNED);
  assert.equal(normalizeFollow('weird'), FOLLOW_AUTO);
  assert.equal(normalizeFollow(undefined), FOLLOW_AUTO);

  const viewer = reduceViewer({ follow: 'weird', selectedResultId: 'x' }, { type: 'nope' });
  assert.deepEqual(viewer, { follow: FOLLOW_AUTO, selectedResultId: 'x' });

  // 旧批次 / 旧 localStorage 里没有 follow 字段
  const old = reduceViewer({}, { type: 'result-added', result: res('a1', 'ga', 1) });
  assert.deepEqual(old, { follow: FOLLOW_AUTO, selectedResultId: 'a1' });
});
