/**
 * §3.4 第 2 项：V5 Effort（medium / high）。
 *
 * 核对结论（`验收/V5-Effort-核对.md`）：Effort **不是请求字段**，是「用哪个模型 ID」：
 *   High   → nai-diffusion-5-full
 *   Medium → nai-diffusion-5-full-medium（官方 fixedSettings：14 步 / k_euler_ancestral / UC Heavy）
 * 所以这里断言的是「请求体差异来自模型 ID」，不是新增字段。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  defaultSharedFor,
  effortLevelOf,
  effortModelFor,
  hasEffort,
  listModels,
  withEffort,
  EFFORT_LEVELS,
} from '../js/config/models.js';
import { buildRequest } from '../js/api/payload.js';

const HIGH = 'nai-diffusion-5-full';
const MEDIUM = 'nai-diffusion-5-full-medium';

function payloadFor(modelId, sharedOverrides = {}) {
  const shared = { ...defaultSharedFor(modelId), ...sharedOverrides };
  return buildRequest({
    batch: { id: 'b', shared },
    group: { id: 'g', prompt: '1girl, rain', negative: 'blurry', characterSlots: [] },
    task: { id: 't', seed: 123456 },
    lib: {},
  });
}

test('Effort 只是模型 ID：请求体里没有 effort 字段', () => {
  for (const modelId of [HIGH, MEDIUM]) {
    const payload = payloadFor(modelId);
    assert.equal('effort' in payload, false);
    assert.equal('effort' in payload.parameters, false);
    assert.doesNotMatch(JSON.stringify(payload), /"effort/i);
  }
});

test('Medium：独立模型 ID + 官方锁死 14 步 / k_euler_ancestral / UC heavy', () => {
  const payload = payloadFor(MEDIUM);
  assert.equal(payload.model, MEDIUM);
  assert.equal(payload.parameters.steps, 14);
  assert.equal(payload.parameters.sampler, 'k_euler_ancestral');
  assert.equal(payload.parameters.ucPresetId, 'heavy');
  // 同一 family：V5 不发 noise_schedule，仍发 straight_alpha。
  assert.equal('noise_schedule' in payload.parameters, false);
  assert.equal(payload.parameters.straight_alpha, true);
  // 负向仍带 Heavy UC 前缀；V5 Full 是 Full 系，会加 nsfw 前缀。
  assert.match(payload.parameters.negative_prompt, /^nsfw, lowres, artistic error/);
});

test('High：23 步，其余字段与 Medium 同构（唯一例外是 cfg_rescale）', () => {
  const high = payloadFor(HIGH);
  const medium = payloadFor(MEDIUM);
  assert.equal(high.model, HIGH);
  assert.equal(high.parameters.steps, 23);
  assert.equal(high.parameters.sampler, 'k_euler_ancestral');
  // 官方 Medium 的 fixedSettings 里 cfgRescale:false → 官方删字段，我们同样不发。
  assert.equal('cfg_rescale' in high.parameters, true);
  assert.equal('cfg_rescale' in medium.parameters, false);
  const highKeys = Object.keys(high.parameters).filter((key) => key !== 'cfg_rescale').sort();
  assert.deepEqual(Object.keys(medium.parameters).sort(), highKeys, '除 cfg_rescale 外字段集合一致');
});

test('两档只在模型 ID 与步数上不同（同 prompt / seed / 尺寸）', () => {
  const high = payloadFor(HIGH);
  const medium = payloadFor(MEDIUM);
  assert.equal(high.input, medium.input);
  assert.equal(high.parameters.seed, medium.parameters.seed);
  assert.equal(high.parameters.width, medium.parameters.width);
  assert.equal(high.parameters.height, medium.parameters.height);
  assert.equal(high.parameters.negative_prompt, medium.parameters.negative_prompt);
  assert.notEqual(high.model, medium.model);
  assert.notEqual(high.parameters.steps, medium.parameters.steps);
});

test('hasEffort / effortLevelOf / effortModelFor 只认 V5 Full 两档', () => {
  assert.equal(hasEffort(HIGH), true);
  assert.equal(hasEffort(MEDIUM), true);
  assert.equal(effortLevelOf(HIGH), 'high');
  assert.equal(effortLevelOf(MEDIUM), 'medium');
  assert.equal(effortModelFor(HIGH, 'medium'), MEDIUM);
  assert.equal(effortModelFor(MEDIUM, 'high'), HIGH);

  for (const id of ['nai-diffusion-5-curated', 'nai-diffusion-4-5-full', 'nai-diffusion-3']) {
    assert.equal(hasEffort(id), false, `${id} 没有 Effort`);
    assert.equal(effortLevelOf(id), null);
    assert.equal(effortModelFor(id, 'medium'), null);
  }
  assert.equal(effortModelFor(HIGH, 'turbo'), null);
  assert.deepEqual(EFFORT_LEVELS, ['medium', 'high']);
});

test('withEffort：只换模型与锁死项，保留尺寸 / 引导 / 质量 / seed / 间隔 / 透明', () => {
  const high = {
    ...defaultSharedFor(HIGH),
    width: 1024,
    height: 1024,
    scale: 5.5,
    qualityPresetId: 'light',
    transparent: true,
    seedMode: 'fixed',
    seed: 42,
    intervalMode: 'random',
    intervalSec: 3,
    cfgRescale: 0.4,
  };

  const medium = withEffort(high, 'medium');
  assert.equal(medium.model, MEDIUM);
  assert.equal(medium.steps, 14);
  assert.equal(medium.ucPresetId, 'heavy');
  assert.equal(medium.width, 1024);
  assert.equal(medium.height, 1024);
  assert.equal(medium.scale, 5.5);
  assert.equal(medium.qualityPresetId, 'light');
  assert.equal(medium.transparent, true);
  assert.equal(medium.seedMode, 'fixed');
  assert.equal(medium.seed, 42);
  assert.equal(medium.intervalMode, 'random');
  assert.equal(high.steps, 23, '不改原对象');
  // Medium 不支持 cfg_rescale，切过去归零
  assert.equal(medium.cfgRescale, 0);

  const back = withEffort(medium, 'high');
  assert.equal(back.model, HIGH);
  assert.equal(back.steps, 23, '回 High 用该模型默认步数');
  assert.equal(back.width, 1024);

  // 同一档再切一次：返回原对象，不做无谓改动。
  assert.equal(withEffort(back, 'high'), back);
  // 没有 Effort 的模型：原样返回。
  const curated = defaultSharedFor('nai-diffusion-5-curated');
  assert.equal(withEffort(curated, 'medium'), curated);
});

test('withEffort：自定义步数不会被 Medium 吃掉，切回 High 要还原', () => {
  const custom = { ...defaultSharedFor(HIGH), steps: 38 };
  const medium = withEffort(custom, 'medium');
  assert.equal(medium.steps, 14, 'Medium 走官方固定值');
  assert.equal(medium.stepsBeforeLock, 38, '先把你填的步数记下来');

  const back = withEffort(medium, 'high');
  assert.equal(back.steps, 38, '切回 High 应还原，而不是重置成 23');

  // 没有记录时回 High 仍用默认值
  const plain = withEffort(defaultSharedFor(MEDIUM), 'high');
  assert.equal(plain.steps, 23);
});

test('模型下拉不重复列 Medium（避免两个入口）', () => {
  const ids = listModels().map((model) => model.id);
  assert.equal(ids.includes(MEDIUM), false);
  assert.equal(ids.includes(HIGH), true);
  assert.deepEqual(ids, [...new Set(ids)], '模型列表不应有重复项');

  const withVariants = listModels({ includeEffortVariants: true }).map((model) => model.id);
  assert.equal(withVariants.includes(MEDIUM), true);
});
