/**
 * A/B 对比（§3.7 第 4 项）：纯函数。
 *
 * 真实弹窗、下拉切换、交换 A/B 与图片并排由 `tools/compare-check.mjs` 在浏览器里跑。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { COMPARE_ROWS, compareResults } from '../js/queue/results-compare.js';

function result(overrides = {}) {
  return {
    id: 'a',
    seed: 111,
    model: 'nai-diffusion-5-full',
    promptRaw: '1girl, red sky',
    negative: 'lowres',
    artistText: 'artist:foo',
    promptPrefix: 'global style',
    width: 832,
    height: 1216,
    qualityPresetId: 'standard',
    ucPresetId: 'heavy',
    params: { sampler: 'k_euler_ancestral', steps: 23, scale: 7 },
    createdAt: 1000,
    ...overrides,
  };
}

test('COMPARE_ROWS：字段 key 唯一，覆盖提示词 / 模型 / seed / 采样器 / 步数 / 引导', () => {
  const keys = COMPARE_ROWS.map((row) => row.key);
  assert.equal(new Set(keys).size, keys.length);
  for (const key of ['prompt', 'negative', 'artist', 'prefix', 'model', 'seed', 'size', 'sampler', 'steps', 'scale', 'quality']) {
    assert.ok(keys.includes(key), `缺少字段 ${key}`);
  }
  assert.equal(COMPARE_ROWS.length, 11);
});

test('相同结果：same = true，differing 为空', () => {
  const a = result();
  const b = result({ id: 'b' });
  const cmp = compareResults(a, b);
  assert.equal(cmp.ready, true);
  assert.equal(cmp.same, true);
  assert.deepEqual(cmp.differing, []);
  assert.deepEqual(cmp.differingKeys, []);
  assert.equal(cmp.rows.length, COMPARE_ROWS.length);
});

test('只差 seed：只报 Seed 一项不同', () => {
  const cmp = compareResults(result(), result({ seed: 222 }));
  assert.equal(cmp.same, false);
  assert.deepEqual(cmp.differing, ['Seed']);
  assert.deepEqual(cmp.differingKeys, ['seed']);
  const row = cmp.rows.find((item) => item.key === 'seed');
  assert.deepEqual({ a: row.a, b: row.b, same: row.same }, { a: '111', b: '222', same: false });
});

test('模型行用 modelLabel 渲染；没有传 labelFor 就退回模型 id', () => {
  const labeled = compareResults(result(), result({ model: 'other-model' }), {
    modelLabel: (model) => (model === 'nai-diffusion-5-full' ? 'V5 Full' : '其他模型'),
  });
  const modelRow = labeled.rows.find((item) => item.key === 'model');
  assert.equal(modelRow.a, 'V5 Full');
  assert.equal(modelRow.b, '其他模型');
  assert.ok(labeled.differing.includes('模型'));

  const raw = compareResults(result(), result({ model: 'other-model' }));
  assert.equal(raw.rows.find((item) => item.key === 'model').a, 'nai-diffusion-5-full');
});

test('采样器 / 步数 / 引导任一变化都被标出', () => {
  const sampler = compareResults(result(), result({ params: { sampler: 'k_dpmpp_2m', steps: 23, scale: 7 } }));
  assert.deepEqual(sampler.differingKeys, ['sampler']);
  const steps = compareResults(result(), result({ params: { sampler: 'k_euler_ancestral', steps: 30, scale: 7 } }));
  assert.deepEqual(steps.differingKeys, ['steps']);
  const scale = compareResults(result(), result({ params: { sampler: 'k_euler_ancestral', steps: 23, scale: 5 } }));
  assert.deepEqual(scale.differingKeys, ['scale']);
});

test('缺 params / 缺字段：显示 ——，两边都缺算相同', () => {
  const cmp = compareResults(result({ params: null }), result({ params: undefined }));
  assert.equal(cmp.same, true);
  for (const key of ['sampler', 'steps', 'scale']) {
    const row = cmp.rows.find((item) => item.key === key);
    assert.equal(row.a, '—');
    assert.equal(row.b, '—');
  }

  const partial = compareResults(result({ params: {} }), result());
  assert.deepEqual(partial.differingKeys, ['sampler', 'steps', 'scale']);
});

test('提示词 / 负向 / 画师串 / 全局词各自的差异都能被识别', () => {
  const cases = [
    ['promptRaw', 'prompt', '正向提示词'],
    ['negative', 'negative', '负向提示词'],
    ['artistText', 'artist', '画师串'],
    ['promptPrefix', 'prefix', '全局正向词'],
  ];
  for (const [field, key, label] of cases) {
    const cmp = compareResults(result(), result({ [field]: 'changed' }));
    assert.deepEqual(cmp.differingKeys, [key], `${field} 应只报 ${key}`);
    assert.deepEqual(cmp.differing, [label]);
  }
});

test('尺寸与质量 / UC 档：变化时都按行报出', () => {
  const size = compareResults(result(), result({ width: 1024, height: 1024 }));
  assert.deepEqual(size.differingKeys, ['size']);
  assert.equal(size.rows.find((row) => row.key === 'size').a, '832 × 1216');
  assert.equal(size.rows.find((row) => row.key === 'size').b, '1024 × 1024');

  const quality = compareResults(result(), result({ ucPresetId: 'light' }));
  assert.deepEqual(quality.differingKeys, ['quality']);
  assert.equal(quality.rows.find((row) => row.key === 'quality').a, 'standard / heavy');
  assert.equal(quality.rows.find((row) => row.key === 'quality').b, 'standard / light');
});

test('多个字段不同：differing 按字段表顺序排列', () => {
  const cmp = compareResults(
    result(),
    result({ promptRaw: 'cat', model: 'other', seed: 222, params: { sampler: 'k_dpmpp_2m', steps: 30, scale: 5 } }),
  );
  assert.deepEqual(cmp.differingKeys, ['prompt', 'model', 'seed', 'sampler', 'steps', 'scale']);
});

test('缺一条或两条结果：ready=false，不抛异常', () => {
  for (const [a, b] of [[null, result()], [result(), null], [null, null], [undefined, undefined]]) {
    const cmp = compareResults(a, b);
    assert.deepEqual(cmp, { ready: false, rows: [], differing: [], differingKeys: [], same: false });
  }
});
