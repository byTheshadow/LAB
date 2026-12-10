/**
 * Prompt Guidance Rescale（`cfg_rescale`，§3.4 第 4 项）。
 *
 * 核对（`验收/cfg_rescale-核对.md`）：
 * - 官方 UI：`min:0, max:1, step:.02`，默认 0；
 * - 只有模型能力位 `cfgRescale` 为真才发这个字段；
 * - 不支持的模型（V5 Medium）官方是**删除字段**，不是发 0。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest } from '../js/api/payload.js';
import {
  CFG_RESCALE,
  capability,
  defaultSharedFor,
  getModel,
  withEffort,
} from '../js/config/models.js';
import { sharedFromResult } from '../js/queue/clone.js';

const V5C = 'nai-diffusion-5-curated';
const V45F = 'nai-diffusion-4-5-full';
const MEDIUM = 'nai-diffusion-5-full-medium';

function payloadFor(modelId, overrides = {}) {
  return buildRequest({
    batch: { id: 'b', shared: { ...defaultSharedFor(modelId), ...overrides } },
    group: { id: 'g', prompt: 'cat', negative: '', characterSlots: [] },
    task: { id: 't', seed: 5 },
    lib: {},
  });
}

test('官方范围常量：0–1，步长 .02', () => {
  assert.deepEqual(CFG_RESCALE, { min: 0, max: 1, step: 0.02 });
  assert.equal(defaultSharedFor(V5C).cfgRescale, 0);
});

test('默认发 0（等于关闭）, 自定义值原样发', () => {
  assert.equal(payloadFor(V5C).parameters.cfg_rescale, 0);
  assert.equal(payloadFor(V5C, { cfgRescale: 0.42 }).parameters.cfg_rescale, 0.42);
  assert.equal(payloadFor(V45F, { cfgRescale: 1 }).parameters.cfg_rescale, 1);
});

test('能力位：V5 Full/Curated、V4.5、V4 支持；V5 Medium 不支持', () => {
  for (const id of [V5C, 'nai-diffusion-5-full', V45F, 'nai-diffusion-4-5-curated', 'nai-diffusion-4-full']) {
    assert.equal(capability(id, 'cfgRescale'), true, `${id} 应支持 cfg_rescale`);
  }
  assert.equal(capability(MEDIUM, 'cfgRescale'), false);
  assert.equal(capability('nai-diffusion-3', 'cfgRescale'), true);
});

test('不支持的模型：请求里没有 cfg_rescale 这个键（官方删字段）', () => {
  const payload = payloadFor(MEDIUM, { cfgRescale: 0.5 });
  assert.equal('cfg_rescale' in payload.parameters, false);
  assert.doesNotMatch(JSON.stringify(payload), /cfg_rescale/);
});

test('切到 Medium 会把 cfgRescale 归零；切回 High 不回填旧值', () => {
  const high = { ...defaultSharedFor('nai-diffusion-5-full'), cfgRescale: 0.6 };
  const medium = withEffort(high, 'medium');
  assert.equal(medium.cfgRescale, 0);
  const back = withEffort(medium, 'high');
  assert.equal(back.cfgRescale, 0, '回 High 用默认 0，避免把已失效的值偷偷带回来');
});

test('复跑：从快照还原 cfg_rescale，不支持的模型恒 0', () => {
  const shared = sharedFromResult({
    model: V5C,
    seed: 1,
    params: { cfg_rescale: 0.24, n_samples: 1 },
  });
  assert.equal(shared.cfgRescale, 0.24);

  const missing = sharedFromResult({ model: V5C, seed: 1, params: {} });
  assert.equal(missing.cfgRescale, 0);

  const medium = sharedFromResult({
    model: MEDIUM,
    seed: 1,
    params: { cfg_rescale: 0.24 },
  });
  assert.equal(medium.cfgRescale, 0);
});

test('非法值防御：非数字回 0', () => {
  assert.equal(payloadFor(V5C, { cfgRescale: 'abc' }).parameters.cfg_rescale, 0);
  assert.equal(payloadFor(V5C, { cfgRescale: NaN }).parameters.cfg_rescale, 0);
  // 超出 0–1 也照发（用户自由），不在这里悄悄夹紧
  assert.equal(payloadFor(V5C, { cfgRescale: 1.5 }).parameters.cfg_rescale, 1.5);
  assert.equal(getModel(V5C).cfgRescale, true);
});
