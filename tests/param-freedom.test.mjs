/**
 * 参数不被「限制死」：官方滑杆范围只作提醒，不阻止发送。
 *
 * 用户要求：步数这些由用户自己设置，我们不要把参数卡死。
 * 因此 `validateShared()` 只拦结构性问题（整数、64 倍数、枚举、≥1），
 * 官方范围交给 `sharedWarnings()` 变成一行提醒。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, validateShared, sharedWarnings } from '../js/api/payload.js';
import { getModel, OFFICIAL_RANGE } from '../js/config/models.js';
import { defaultSharedFor } from '../js/config/models.js';

const MODEL = getModel('nai-diffusion-5-curated');

function sharedOf(overrides = {}) {
  return { ...defaultSharedFor('nai-diffusion-5-curated'), ...overrides };
}

function payloadFor(overrides = {}) {
  return buildRequest({
    batch: { id: 'b', shared: sharedOf(overrides) },
    group: { id: 'g', prompt: '1girl', negative: 'blurry', characterSlots: [] },
    task: { id: 't', seed: 1 },
    lib: {},
  });
}

test('步数可以超官方上限：只提醒，不拦', () => {
  const payload = payloadFor({ steps: 80 });
  assert.equal(payload.parameters.steps, 80);
  assert.deepEqual(validateShared(sharedOf({ steps: 80 }), MODEL), []);
  assert.match(sharedWarnings(sharedOf({ steps: 80 }))[0], /步数 80/);
});

test('引导可以超官方上限：只提醒，不拦', () => {
  const payload = payloadFor({ scale: 12.5 });
  assert.equal(payload.parameters.scale, 12.5);
  assert.deepEqual(validateShared(sharedOf({ scale: 12.5 }), MODEL), []);
  assert.match(sharedWarnings(sharedOf({ scale: 12.5 }))[0], /引导 12\.5/);
});

test('尺寸可以超 2048（之前的硬上限已去掉）', () => {
  const payload = payloadFor({ width: 2176, height: 768 });
  assert.equal(payload.parameters.width, 2176);
  assert.deepEqual(validateShared(sharedOf({ width: 2176, height: 768 }), MODEL), []);
  // 官方尺寸桶最长边是 2944：2176 在范围内，不该提醒
  assert.deepEqual(sharedWarnings(sharedOf({ width: 2176, height: 768 })), []);
});

test('超过官方尺寸桶上限只提醒', () => {
  const warnings = sharedWarnings(sharedOf({ width: 3200, height: 768 }));
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /3200/);
  assert.match(warnings[0], /2944/);
  assert.deepEqual(validateShared(sharedOf({ width: 3200, height: 768 }), MODEL), []);
});

test('结构性问题仍然拦：非整数 / 非 64 倍数 / <1', () => {
  assert.ok(validateShared(sharedOf({ steps: 0 }), MODEL).length > 0);
  assert.ok(validateShared(sharedOf({ steps: 12.5 }), MODEL).length > 0);
  assert.ok(validateShared(sharedOf({ scale: 0.5 }), MODEL).length > 0);
  assert.ok(validateShared(sharedOf({ width: 100 }), MODEL).length > 0);
  assert.ok(validateShared(sharedOf({ width: 1000, height: 1216 }), MODEL).length > 0);
  assert.ok(validateShared(sharedOf({ sampler: 'nope' }), MODEL).length > 0);
});

test('默认参数不给任何提醒', () => {
  for (const id of ['nai-diffusion-5-curated', 'nai-diffusion-4-5-full', 'nai-diffusion-5-full-medium']) {
    assert.deepEqual(sharedWarnings(defaultSharedFor(id)), [], `${id} 默认值不该提醒`);
  }
  assert.equal(OFFICIAL_RANGE.maxSteps, 50);
  assert.equal(OFFICIAL_RANGE.maxScale, 10);
  assert.equal(OFFICIAL_RANGE.maxSide, 2944);
});
