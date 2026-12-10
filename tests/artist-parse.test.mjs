import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseArtistString,
  splitTopLevel,
  formatWeight,
  WEIGHT_FACTOR,
} from '../js/artists/parse.js';

function closeTo(actual, expected, epsilon = 1e-9) {
  assert.ok(
    Math.abs(actual - expected) < epsilon,
    `期望权重 ${expected}，实际 ${actual}`,
  );
}

test('只按顶层逗号切：括号内与 1.5:: 内的逗号不切', () => {
  const source = '1.1::artist:foo::, {artist:bar, artist:baz}, [artist:qux]';
  const { tokens } = parseArtistString(source);

  assert.deepEqual(
    tokens.map((token) => token.text),
    ['artist:foo', 'artist:bar, artist:baz', 'artist:qux'],
  );
  closeTo(tokens[0].weight, 1.1);
  assert.equal(tokens[0].depth, 0);
  closeTo(tokens[1].weight, WEIGHT_FACTOR);
  assert.equal(tokens[1].depth, 1);
  closeTo(tokens[2].weight, 1 / WEIGHT_FACTOR);
  assert.equal(tokens[2].depth, -1);

  // 数值权重里的逗号也不切。
  const numeric = parseArtistString('1.2::artist:a, artist:b::, tag');
  assert.deepEqual(numeric.tokens.map((token) => token.text), ['artist:a, artist:b', 'tag']);
  closeTo(numeric.tokens[0].weight, 1.2);
});

test('验收样例：顺序 / 权重 / 重复与手算一致', () => {
  const source = 'artist:alpha, 1.1::artist:foo::, {artist:bar}, artist:alpha';
  const { tokens, duplicates } = parseArtistString(source);

  assert.deepEqual(
    tokens.map((token) => token.text),
    ['artist:alpha', 'artist:foo', 'artist:bar', 'artist:alpha'],
  );
  closeTo(tokens[0].weight, 1);
  closeTo(tokens[1].weight, 1.1);
  closeTo(tokens[2].weight, 1.05);
  closeTo(tokens[3].weight, 1);

  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].normalized, 'artist:alpha');
  assert.deepEqual(duplicates[0].indices, [0, 3]);
  assert.deepEqual(duplicates[0].texts, ['artist:alpha', 'artist:alpha']);
});

test('括号方向与叠加：{} 增大、[] 减小，与数值权重相乘', () => {
  const { tokens } = parseArtistString('{{tag}}, [tag], {1.5::tag::}, {{1.5::tag::}}');

  closeTo(tokens[0].weight, WEIGHT_FACTOR ** 2);
  assert.equal(tokens[0].depth, 2);

  closeTo(tokens[1].weight, 1 / WEIGHT_FACTOR);
  assert.equal(tokens[1].depth, -1);

  closeTo(tokens[2].weight, 1.5 * WEIGHT_FACTOR);
  closeTo(tokens[3].weight, 1.5 * WEIGHT_FACTOR ** 2);
});

test('负数数值权重保留', () => {
  const { tokens, warnings } = parseArtistString('-1.5::tag::');
  closeTo(tokens[0].weight, -1.5);
  assert.equal(warnings.length, 0);
});

test('重复项：小写 + 去首尾空格后比较', () => {
  const { tokens, duplicates } = parseArtistString('Artist:Alpha, artist:alpha , {ARTIST:ALPHA}');
  assert.equal(tokens.length, 3);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].normalized, 'artist:alpha');
  assert.deepEqual(duplicates[0].indices, [0, 1, 2]);
});

test('未闭合 :: 给警告，不抛异常', () => {
  const source = '1.1::artist:foo';
  const result = parseArtistString(source);
  assert.equal(result.tokens.length, 1);
  assert.equal(result.tokens[0].text, 'artist:foo');
  closeTo(result.tokens[0].weight, 1.1);
  assert.ok(result.warnings.some((item) => item.code === 'unclosed-emphasis'));

  assert.doesNotThrow(() => parseArtistString('1.1::artist:foo, {artist:bar}'));
  assert.doesNotThrow(() => parseArtistString('::::'));
  assert.doesNotThrow(() => parseArtistString(null));
});

test('数字没紧贴 ::、极端权重、空标签都有警告', () => {
  const loose = parseArtistString('1.5 ::tag::');
  assert.ok(loose.warnings.some((item) => item.code === 'weight-not-tight'));
  assert.equal(loose.tokens.length, 1);
  closeTo(loose.tokens[0].weight, 1.5);

  const extreme = parseArtistString('9::tag::');
  assert.ok(extreme.warnings.some((item) => item.code === 'extreme-weight'));

  const empty = parseArtistString('artist:a, , {}, 1.2::::');
  assert.deepEqual(empty.tokens.map((token) => token.text), ['artist:a']);
  assert.ok(empty.warnings.filter((item) => item.code === 'empty-tag').length >= 3);
});

test('start / end 指向原文区间，且原文不被修改', () => {
  const source = ' 1.1::artist:foo::, {artist:bar} ';
  const before = source;
  const { tokens } = parseArtistString(source);

  assert.equal(source, before);
  assert.equal(source.slice(tokens[0].start, tokens[0].end), '1.1::artist:foo::');
  assert.equal(source.slice(tokens[1].start, tokens[1].end), '{artist:bar}');
});

test('空输入返回空结构', () => {
  const result = parseArtistString('');
  assert.deepEqual(result.tokens, []);
  assert.deepEqual(result.duplicates, []);
  assert.deepEqual(result.warnings, []);
});

test('splitTopLevel 保留原始区间', () => {
  const source = 'a, {b, c}, d';
  const segments = splitTopLevel(source).map(([start, end]) => source.slice(start, end));
  assert.deepEqual(segments, ['a', ' {b, c}', ' d']);
});

test('权重格式化：1 不显示，其余最多 4 位小数', () => {
  assert.equal(formatWeight(1), '');
  assert.equal(formatWeight(1.05), '×1.05');
  assert.equal(formatWeight(1 / 1.05), '×0.9524');
  assert.equal(formatWeight(-1.5), '×-1.5');
});
