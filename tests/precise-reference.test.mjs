import test from 'node:test';
import assert from 'node:assert/strict';

import { buildGenerationForm } from '../js/api/nai.js';
import { buildRequest } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { batchFromResult } from '../js/queue/clone.js';

const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x42, 0x24, 0x18]);

function imageBlob() {
  return new Blob([IMAGE_BYTES], { type: 'image/png' });
}

function makeBatch(model, overrides = {}) {
  return {
    id: 'batch-reference',
    shared: {
      ...defaultSharedFor(model),
      referenceImageBlob: imageBlob(),
      preciseReferenceType: 'character',
      preciseReferenceStrength: 0.7,
      preciseReferenceFidelity: 0.6,
      preciseReferencePreferSameOutfit: true,
      ...overrides,
    },
    groups: [{
      id: 'group-reference',
      prompt: 'portrait in a garden',
      negative: 'blurry',
      count: 1,
      artistMode: 'none',
      artistText: '',
      characterSlots: [],
    }],
  };
}

function task() {
  return { id: 'task-reference', groupId: 'group-reference', index: 0, seed: 321 };
}

test('V5 Precise Reference 使用 strength、Prefer same outfit 与单张参考图', () => {
  const batch = makeBatch('nai-diffusion-5-curated');
  const request = buildRequest({ batch, group: batch.groups[0], task: task() });

  assert.equal(request.action, 'generate');
  assert.equal(request.parameters.n_samples, 1);
  assert.deepEqual(request.parameters.director_reference_strength_values, [0.7]);
  assert.equal(request.parameters.director_reference_descriptions[0].caption.base_caption, 'characterMainOutfit');
  assert.deepEqual(request.parameters.director_reference_information_extracted, [1]);
  assert.equal(request.parameters.director_reference_secondary_strength_values, undefined);
  assert.equal(request.parameters.director_reference_images[0], batch.shared.referenceImageBlob);
});

test('V4.5 Precise Reference 使用 strength、Fidelity 的互补 secondary strength', () => {
  const batch = makeBatch('nai-diffusion-4-5-curated', {
    preciseReferenceType: 'characterAndStyle',
    preciseReferenceStrength: 0.8,
    preciseReferenceFidelity: 0.6,
  });
  const request = buildRequest({ batch, group: batch.groups[0], task: task() });

  assert.equal(request.model, 'nai-diffusion-4-5-curated');
  assert.deepEqual(request.parameters.director_reference_strength_values, [0.8]);
  assert.deepEqual(request.parameters.director_reference_secondary_strength_values, [0.4]);
  assert.equal(request.parameters.director_reference_descriptions[0].caption.base_caption, 'characterAndStyle');
});

test('Precise Reference multipart 使用 director_ref_0 分片与 cached 引用', async () => {
  const form = await buildGenerationForm({
    input: 'portrait in a garden',
    model: 'nai-diffusion-5-curated',
    action: 'generate',
    parameters: { director_reference_images: [imageBlob()], n_samples: 1 },
  });
  const requestPart = form.get('request');
  const referencePart = form.get('director_ref_0');
  assert.ok(requestPart instanceof Blob);
  assert.deepEqual(new Uint8Array(await referencePart.arrayBuffer()), IMAGE_BYTES);
  const request = JSON.parse(await requestPart.text());
  assert.deepEqual(request.parameters.director_reference_images_cached, [{ data: 'director_ref_0' }]);
  assert.equal(request.parameters.director_reference_images, undefined);
});

test('从已有结果发起参考图：保存来源与 V5/V4.5 参数，不修改原结果', () => {
  const result = {
    id: 'result-reference-origin',
    batchId: 'batch-origin',
    groupId: 'group-origin',
    taskId: 'task-origin',
    model: 'nai-diffusion-5-curated',
    seed: 456,
    width: 832,
    height: 1216,
    promptRaw: 'portrait in a garden',
    promptSubmitted: 'portrait in a garden, very aesthetic',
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
  const source = imageBlob();
  const cloned = batchFromResult(result, {
    mode: 'copy',
    referenceImageBlob: source,
    preciseReference: {
      type: 'characterAndStyle',
      strength: 2.25,
      preferSameOutfit: true,
    },
    id: (kind) => `new-${kind}`,
  });

  assert.equal(cloned.origin.kind, 'precise-reference');
  assert.equal(cloned.origin.action, 'generate');
  assert.equal(cloned.origin.resultId, result.id);
  assert.equal(cloned.shared.referenceImageBlob, source);
  assert.equal(cloned.shared.referenceSourceResultId, result.id);
  assert.equal(cloned.shared.preciseReferenceType, 'characterAndStyle');
  assert.equal(cloned.shared.preciseReferenceStrength, 2.25);
  assert.equal(cloned.shared.preciseReferencePreferSameOutfit, true);
  assert.equal(cloned.shared.samplesPerRequest, 1);
  assert.equal(result.params.director_reference_images, undefined);
});

test('Precise Reference 拒绝不支持的 V4 模型', () => {
  const batch = makeBatch('nai-diffusion-4-curated-preview');
  assert.throws(
    () => buildRequest({ batch, group: batch.groups[0], task: task() }),
    /不支持 Precise Reference/,
  );
});
