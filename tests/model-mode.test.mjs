/**
 * Anime / Furry 模式（§3.4 第 3 项）。
 *
 * 核对结论（`验收/Anime-Furry-核对.md`）：模式**不是请求字段**。
 * 官方只在 `hasFurryMode` 的模型上、且模式为 furry 时，给正向最前面加 `fur dataset, `；
 * Anime 不加任何标签。负向、质量词、透明后缀都不受影响。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, composePositiveText, applyModelModeTag } from '../js/api/payload.js';
import { defaultSharedFor, getModel, MODEL_MODES, capability } from '../js/config/models.js';
import { sharedFromResult } from '../js/queue/clone.js';

function payloadOf({ model = 'nai-diffusion-5-curated', shared = {}, group = {} } = {}) {
  return buildRequest({
    batch: { id: 'b', shared: { ...defaultSharedFor(model), ...shared } },
    group: { id: 'g', prompt: 'cat, sitting', negative: 'blurry', characterSlots: [], ...group },
    task: { id: 't', seed: 7 },
    lib: {},
  });
}

test('能力位：V5 / V4.5 / V4 有 Furry 模式，V3 系没有', () => {
  for (const id of [
    'nai-diffusion-5-full',
    'nai-diffusion-5-curated',
    'nai-diffusion-5-full-medium',
    'nai-diffusion-4-5-full',
    'nai-diffusion-4-5-curated',
    'nai-diffusion-4-full',
    'nai-diffusion-4-curated-preview',
  ]) {
    assert.equal(capability(id, 'hasFurryMode'), true, `${id} 应有 Furry 模式`);
  }
  for (const id of ['nai-diffusion-3', 'nai-diffusion-furry-3']) {
    assert.equal(capability(id, 'hasFurryMode'), false, `${id} 不应有 Furry 模式`);
  }
});

test('Furry：正向最前面加 fur dataset，且同时写进 v4_prompt', () => {
  const payload = payloadOf({ shared: { modelMode: 'furry', qualityPresetId: 'standard' } });
  assert.ok(payload.input.startsWith('fur dataset, cat, sitting'), payload.input);
  assert.equal(payload.parameters.v4_prompt.caption.base_caption, payload.input);
  assert.match(payload.input, /very aesthetic, masterpiece, no text$/);
});

test('Anime：不加任何标签（默认值）', () => {
  const payload = payloadOf({ shared: { modelMode: 'anime' } });
  assert.ok(payload.input.startsWith('cat, sitting'), payload.input);
  assert.doesNotMatch(payload.input, /dataset/i);
  assert.equal(defaultSharedFor('nai-diffusion-5-curated').modelMode, 'anime');
});

test('标签在画师串之前，质量词仍在最后', () => {
  const text = composePositiveText({
    model: getModel('nai-diffusion-5-curated'),
    artistText: 'artist:alpha',
    prompt: 'cat',
    qualityPresetId: 'standard',
    modelMode: 'furry',
  });
  assert.equal(text, 'fur dataset, artist:alpha, cat, very aesthetic, masterpiece, no text');
});

test('透明背景：顺序是 dataset → 正文 → transparent → 质量词', () => {
  const text = composePositiveText({
    model: getModel('nai-diffusion-5-curated'),
    prompt: 'cat',
    qualityPresetId: 'standard',
    transparent: true,
    modelMode: 'furry',
  });
  assert.equal(
    text,
    'fur dataset, cat, transparent background, very aesthetic, masterpiece, no text',
  );
});

test('已经以 fur dataset / background dataset 开头时不重复加', () => {
  const model = getModel('nai-diffusion-5-curated');
  assert.equal(
    composePositiveText({ model, prompt: 'fur dataset, cat', modelMode: 'furry' }),
    'fur dataset, cat',
  );
  assert.equal(
    composePositiveText({ model, prompt: 'background dataset, cat', modelMode: 'furry' }),
    'background dataset, cat',
  );
  // 大小写不敏感（防手打变体）
  assert.equal(
    applyModelModeTag('Fur dataset, cat', model, 'furry'),
    'Fur dataset, cat',
  );
});

test('没有 Furry 能力的模型：强行传 furry 也不加标签', () => {
  const text = composePositiveText({
    model: getModel('nai-diffusion-3'),
    prompt: 'cat',
    modelMode: 'furry',
  });
  assert.equal(text, 'cat');
  assert.equal(applyModelModeTag('', getModel('nai-diffusion-5-curated'), 'furry'), 'fur dataset');
});

test('Furry 不影响负向与参数', () => {
  const furry = payloadOf({ shared: { modelMode: 'furry', ucPresetId: 'heavy' } });
  const anime = payloadOf({ shared: { modelMode: 'anime', ucPresetId: 'heavy' } });
  assert.equal(furry.parameters.negative_prompt, anime.parameters.negative_prompt);
  assert.equal(furry.parameters.steps, anime.parameters.steps);
  assert.equal(furry.parameters.n_samples, anime.parameters.n_samples);
  assert.equal(furry.model, anime.model);
  // 只有 input 变了
  assert.notEqual(furry.input, anime.input);
  assert.equal(MODEL_MODES.join(','), 'anime,furry');
});

test('复跑：从提交文本反推当时是不是 furry', () => {
  const shared = sharedFromResult({
    model: 'nai-diffusion-5-curated',
    seed: 1,
    promptSubmitted: 'fur dataset, cat, very aesthetic, masterpiece, no text',
    params: {},
  });
  assert.equal(shared.modelMode, 'furry');

  const plain = sharedFromResult({
    model: 'nai-diffusion-5-curated',
    seed: 1,
    promptSubmitted: 'cat, very aesthetic, masterpiece, no text',
    params: {},
  });
  assert.equal(plain.modelMode, 'anime');

  // V3 没有 Furry 模式：即便文本像，也收回 anime
  const v3 = sharedFromResult({
    model: 'nai-diffusion-3',
    seed: 1,
    promptSubmitted: 'fur dataset, cat',
    params: {},
  });
  assert.equal(v3.modelMode, 'anime');
});
