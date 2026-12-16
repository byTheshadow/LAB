import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGenerationForm } from '../js/api/nai.js';
import { buildRequest } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { INPAINT } from '../js/config/inpaint.js';
import { batchFromResult } from '../js/queue/clone.js';

const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x10, 0x20, 0x30]);
const MASK_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xaa, 0xbb, 0xcc]);

function blob(bytes) {
  return new Blob([bytes], { type: 'image/png' });
}

function makeBatch(overrides = {}) {
  return {
    id: 'batch-inpaint',
    shared: {
      ...defaultSharedFor('nai-diffusion-5-curated'),
      imageMode: 'infill',
      imageBlob: blob(IMAGE_BYTES),
      maskBlob: blob(MASK_BYTES),
      inpaintStrength: 0.55,
      ...overrides,
    },
    groups: [{
      id: 'group-inpaint',
      prompt: 'replace the hand with a flower',
      negative: 'blurry',
      count: 1,
      artistMode: 'none',
      artistText: '',
      characterSlots: [],
    }],
  };
}

const task = { id: 'task-inpaint', groupId: 'group-inpaint', index: 0, seed: 789 };

test('局部重绘 payload 使用 infill、对应 inpainting 模型、image 和 mask', () => {
  const batch = makeBatch();
  const request = buildRequest({ batch, group: batch.groups[0], task });
  assert.equal(request.action, 'infill');
  assert.equal(request.model, 'nai-diffusion-4-5-curated-inpainting');
  assert.equal(request.parameters.image, batch.shared.imageBlob);
  assert.equal(request.parameters.mask, batch.shared.maskBlob);
  assert.equal(request.parameters.inpaintImg2ImgStrength, 0.55);
  assert.deepEqual(request.parameters.img2img, { strength: 0.55, color_correct: true });
  assert.equal(request.parameters.n_samples, 1);
});

test('Strength=1 时保留官方默认字段，不额外发送 img2img 覆盖', () => {
  const batch = makeBatch({ inpaintStrength: INPAINT.strength.default });
  const request = buildRequest({ batch, group: batch.groups[0], task });
  assert.equal(request.parameters.inpaintImg2ImgStrength, 1);
  assert.equal(request.parameters.img2img, undefined);
});

test('局部重绘 multipart 同时发送 image / mask 分片，并在 JSON 中引用字段名', async () => {
  const form = await buildGenerationForm({
    input: 'replace the hand',
    model: 'nai-diffusion-4-5-curated-inpainting',
    action: 'infill',
    parameters: { image: blob(IMAGE_BYTES), mask: blob(MASK_BYTES), inpaintImg2ImgStrength: 0.55 },
  });
  const requestPart = form.get('request');
  const imagePart = form.get('image');
  const maskPart = form.get('mask');
  assert.ok(requestPart instanceof Blob);
  assert.deepEqual(new Uint8Array(await imagePart.arrayBuffer()), IMAGE_BYTES);
  assert.deepEqual(new Uint8Array(await maskPart.arrayBuffer()), MASK_BYTES);
  const request = JSON.parse(await requestPart.text());
  assert.equal(request.action, 'infill');
  assert.equal(request.parameters.image, 'image');
  assert.equal(request.parameters.mask, 'mask');
});

test('从结果发起局部重绘：保存遮罩和 Strength 溯源，不修改原结果', () => {
  const result = {
    id: 'result-origin',
    batchId: 'batch-origin',
    groupId: 'group-origin',
    taskId: 'task-origin',
    model: 'nai-diffusion-5-curated',
    seed: 456,
    width: 832,
    height: 1216,
    promptRaw: 'replace the hand',
    promptSubmitted: 'replace the hand, very aesthetic',
    negative: 'blurry',
    params: {
      width: 832,
      height: 1216,
      steps: 23,
      scale: 7,
      sampler: 'k_euler_ancestral',
      qualityPresetId: 'standard',
      ucPresetId: 'heavy',
      negative_prompt: 'blurry',
      n_samples: 1,
    },
  };
  const mask = blob(MASK_BYTES);
  const cloned = batchFromResult(result, {
    mode: 'copy',
    imageBlob: blob(IMAGE_BYTES),
    maskBlob: mask,
    imageMode: 'infill',
    inpaintStrength: 0.55,
    id: (kind) => `new-${kind}`,
  });

  assert.equal(cloned.origin.kind, 'infill');
  assert.equal(cloned.origin.action, 'infill');
  assert.equal(cloned.origin.resultId, result.id);
  assert.equal(cloned.shared.imageMode, 'infill');
  assert.equal(cloned.shared.maskBlob, mask);
  assert.equal(cloned.shared.inpaintStrength, 0.55);
  assert.equal(cloned.shared.samplesPerRequest, 1);
  assert.equal(result.params.mask, undefined);
});
