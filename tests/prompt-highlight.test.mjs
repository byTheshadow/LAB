/**
 * 提示词语法高亮（只读，§3.4 第 5 项）+ 逐张下载清单。
 *
 * 高亮只测纯函数 `segmentPrompt()`：最重要的性质是**不丢字**
 * （片段拼回去必须等于原文），其次才是分类对不对。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { segmentPrompt, HIGHLIGHT_EXTREME_WEIGHT } from '../js/ui/prompt-highlight.js';
import { planDownloads } from '../js/ui/batch-download.js';

function kinds(result) {
  return result.segments.map((segment) => `${segment.kind}:${segment.text}`);
}

function joined(result) {
  return result.segments.map((segment) => segment.text).join('');
}

test('不丢字：各种写法拼回去都等于原文', () => {
  const samples = [
    '',
    'simple prompt',
    'artist:alpha, 1.1::artist:foo::, {artist:bar}, [artist:baz]',
    'a,{{b}},[[c]], 0.5::d::, -1.5::e::',
    'unclosed 1.1::artist:foo',
    '带中文的标签, 第二段',
    ',,,   ,',
    '1.1 ::spaced::',
    '5.5::extreme::',
    '{{{{deep}}}}',
    'a,b,c\n第二行',
  ];
  for (const sample of samples) {
    assert.equal(joined(segmentPrompt(sample)), sample, `样本：${JSON.stringify(sample)}`);
  }
});

test('数值权重与括号被标成语法，标签本体单独上色', () => {
  const result = segmentPrompt('1.1::artist:foo::');
  assert.deepEqual(kinds(result), ['syntax:1.1', 'syntax:::', 'tag:artist:foo', 'syntax:::']);
  assert.equal(result.tokens.length, 1);
  assert.ok(Math.abs(result.tokens[0].weight - 1.1) < 1e-9);
});

test('花括号 / 方括号：括号是语法，方向体现在权重上', () => {
  const up = segmentPrompt('{artist:bar}');
  assert.deepEqual(kinds(up), ['syntax:{', 'tag:artist:bar', 'syntax:}']);
  assert.ok(up.tokens[0].weight > 1);

  const down = segmentPrompt('[artist:bar]');
  assert.ok(down.tokens[0].weight < 1);
});

test('重复标签标成 dup（归一化比较，大小写与空格不影响）', () => {
  const result = segmentPrompt('Artist:Alpha, artist:alpha');
  assert.equal(result.duplicates.length, 1);
  const dupSegments = result.segments.filter((segment) => segment.kind === 'dup');
  assert.equal(dupSegments.length, 2);
  assert.equal(dupSegments.map((segment) => segment.text).join('|'), 'Artist:Alpha|artist:alpha');
});

test('极端权重标成 warn，并给出警告文案', () => {
  const result = segmentPrompt('5.5::artist:foo::');
  assert.equal(HIGHLIGHT_EXTREME_WEIGHT, 5);
  assert.equal(result.segments.some((segment) => segment.kind === 'warn' && segment.text === 'artist:foo'), true);
  assert.equal(result.warnings.some((item) => item.code === 'extreme-weight'), true);
});

test('未闭合 :: 有警告但不抛错，整段仍完整显示', () => {
  const text = '1.1::artist:foo';
  const result = segmentPrompt(text);
  assert.equal(joined(result), text);
  assert.equal(result.warnings.some((item) => item.code === 'unclosed-emphasis'), true);
});

test('逗号与空格留在 plain 片段里，不被吞掉', () => {
  const result = segmentPrompt('a, {b}, 1.2::c::');
  const plain = result.segments.filter((segment) => segment.kind === 'plain').map((segment) => segment.text).join('');
  assert.match(plain, /,\s/);
  assert.equal(joined(result), 'a, {b}, 1.2::c::');
  // 片段数应为：逗号分隔 + 三个 token 的语法/标签片段
  assert.ok(result.segments.length >= 6);
});

test('非字符串输入当空串处理', () => {
  assert.deepEqual(segmentPrompt(null).segments, []);
  assert.deepEqual(segmentPrompt(undefined).segments, []);
});

/* ---------------- 逐张下载清单 ---------------- */

const RESULTS = [
  { id: 'a', seed: 11, batchId: 'b1' },
  { id: 'b', seed: 11, batchId: 'b1' },
  { id: 'c', seed: 22, batchId: 'b2' },
  { id: 'd', seed: null, batchId: 'b2' },
];

test('逐张下载：按范围过滤，重名自动加序号', () => {
  const batch = planDownloads(RESULTS, { scope: 'batch', currentBatchId: 'b1' });
  assert.deepEqual(batch.map((item) => item.name), ['nai-11.png', 'nai-11-2.png']);

  const all = planDownloads(RESULTS, { scope: 'all' });
  assert.deepEqual(all.map((item) => item.name), ['nai-11.png', 'nai-11-2.png', 'nai-22.png', 'nai-image.png']);
});

test('逐张下载：清洁副本命名带 _clean', () => {
  const names = planDownloads(RESULTS, { scope: 'all', copy: 'clean' }).map((item) => item.name);
  assert.deepEqual(names, [
    'nai-11_clean.png',
    'nai-11_clean-2.png',
    'nai-22_clean.png',
    'nai-image_clean.png',
  ]);
  assert.equal(planDownloads([], { scope: 'all' }).length, 0);
});
