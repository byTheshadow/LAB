import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGenerationForm } from '../js/api/nai.js';
import { buildRequest } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { IMG2IMG } from '../js/config/img2img.js';
import { batchFromResult } from '../js/queue/clone.js';

const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x01, 0x02, 0x03]);

function imageBlob() {
  return new Blob([IMAGE_BYTES], { type: 'image/png' });
}

function makeBatch(overrides = {}) {
  return {
    id: 'batch-img2img',
    name: 'img2img test',
    shared: { ...defaultSharedFor('nai-diffusion-5-curated'), ...overrides },
    groups: [
      {
        id: 'group-img2img',
        prompt: 'rainy street',
        negative: 'blurry',
        count: 1,
        artistMode: 'none',
        artistText: '',
        characterSlots: [],
      },
    ],
  };
}

function makeTask() {
  return { id: 'task-img2img', groupId: 'group-img2img', index: 0, seed: 123 };
}

test('普通生成不带 image 时仍使用 generate action', () => {
  const batch = makeBatch();
  const request = buildRequest({ batch, group: batch.groups[0], task: makeTask() });
  assert.equal(request.action, 'generate');
  assert.equal(request.parameters.image, undefined);
  assert.equal(request.parameters.strength, undefined);
  assert.equal(request.parameters.noise, undefined);
});

test('图生图 payload 使用底图、范围值，并固定单张请求', () => {
  const source = imageBlob();
  const batch = makeBatch({
    imageBlob: source,
    img2imgStrength: 1.5,
    img2imgNoise: -0.2,
    samplesPerRequest: 4,
  });
  const request = buildRequest({ batch, group: batch.groups[0], task: makeTask() });

  assert.equal(request.action, 'img2img');
  assert.equal(request.parameters.image, source);
  assert.equal(request.parameters.strength, IMG2IMG.strength.max);
  assert.equal(request.parameters.noise, IMG2IMG.noise.min);
  assert.equal(request.parameters.n_samples, 1);
});

test('生成变体 payload 保留 3 张请求，不被图生图单张保护逻辑覆盖', () => {
  const source = imageBlob();
  const batch = makeBatch({
    imageBlob: source,
    variation: true,
    samplesPerRequest: 3,
    img2imgStrength: 0.8,
    img2imgNoise: 0.1,
  });
  const request = buildRequest({ batch, group: batch.groups[0], task: makeTask() });

  assert.equal(request.action, 'img2img');
  assert.equal(request.parameters.n_samples, 3);
  assert.equal(request.parameters.strength, 0.8);
  assert.equal(request.parameters.noise, 0.1);
});

test('图生图 multipart 把 image 作为独立分片，并在 request 中引用 image', async () => {
  const payload = {
    input: 'rainy street',
    model: 'nai-diffusion-5-curated',
    action: 'img2img',
    parameters: { image: imageBlob(), strength: 0.7, noise: 0 },
  };
  const form = await buildGenerationForm(payload);
  const requestPart = form.get('request');
  const imagePart = form.get('image');

  assert.ok(requestPart instanceof Blob);
  assert.ok(imagePart instanceof Blob);
  assert.deepEqual(new Uint8Array(await imagePart.arrayBuffer()), IMAGE_BYTES);

  const request = JSON.parse(await requestPart.text());
  assert.equal(request.action, 'img2img');
  assert.equal(request.parameters.image, 'image');
  assert.equal(request.parameters.strength, 0.7);
  assert.equal(request.parameters.noise, 0);
});

test('从结果发起图生图：保留来源 ID，默认值可被覆盖且不修改原结果', () => {
  const source = imageBlob();
  const result = {
    id: 'result-origin',
    batchId: 'batch-origin',
    groupId: 'group-origin',
    taskId: 'task-origin',
    model: 'nai-diffusion-5-curated',
    seed: 456,
    width: 832,
    height: 1216,
    promptRaw: 'rainy street',
    promptSubmitted: 'rainy street, very aesthetic',
    negative: 'blurry',
    params: {
      width: 832,
      height: 1216,
      steps: 28,
      scale: 5,
      sampler: 'k_euler_ancestral',
      qualityPresetId: 'standard',
      ucPresetId: 'heavy',
      negative_prompt: 'blurry',
      n_samples: 1,
    },
  };

  const cloned = batchFromResult(result, {
    mode: 'copy',
    imageBlob: source,
    img2img: { strength: 0.42, noise: 0.18 },
    id: (kind) => `new-${kind}`,
  });

  assert.equal(cloned.origin.kind, 'img2img');
  assert.equal(cloned.origin.action, 'img2img');
  assert.equal(cloned.origin.resultId, result.id);
  assert.equal(cloned.shared.imageBlob, source);
  assert.equal(cloned.shared.imageSourceResultId, result.id);
  assert.equal(cloned.shared.img2imgStrength, 0.42);
  assert.equal(cloned.shared.img2imgNoise, 0.18);
  assert.equal(cloned.shared.samplesPerRequest, 1);
  assert.equal(result.params.image, undefined);
});

test('生成变体使用图生图语义并固定官方默认 Strength / Noise', () => {
  const source = imageBlob();
  const result = {
    id: 'result-variation-origin',
    batchId: 'batch-origin',
    groupId: 'group-origin',
    taskId: 'task-origin',
    model: 'nai-diffusion-5-curated',
    seed: 789,
    width: 832,
    height: 1216,
    promptRaw: 'portrait, warm light',
    negative: 'blurry',
    params: {
      width: 832,
      height: 1216,
      steps: 28,
      scale: 5,
      sampler: 'k_euler_ancestral',
      qualityPresetId: 'standard',
      ucPresetId: 'heavy',
      negative_prompt: 'blurry',
      n_samples: 1,
    },
  };

  const variation = batchFromResult(result, {
    mode: 'copy',
    imageBlob: source,
    img2img: { strength: 0.8, noise: 0.1 },
    variation: true,
    id: (kind) => `new-${kind}`,
  });

  assert.equal(variation.name, '生成变体 · seed 789');
  assert.equal(variation.origin.kind, 'variation');
  assert.equal(variation.origin.action, 'img2img');
  assert.equal(variation.origin.variation, true);
  assert.equal(variation.shared.variation, true);
  assert.equal(variation.shared.imageSourceResultId, result.id);
  assert.equal(variation.shared.img2imgStrength, 0.8);
  assert.equal(variation.shared.img2imgNoise, 0.1);
  assert.equal(variation.shared.samplesPerRequest, 3);
});
