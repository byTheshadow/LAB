import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../tools/serve.mjs';
import { buildGenerationForm, createNaiClient } from '../js/api/nai.js';
import { buildRequest, PayloadError } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { clampVibeValue, vibeCacheKey, vibeTransferSupport } from '../js/config/vibe.js';

let server;
let base;

before(async () => {
  server = await startServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

function vibeBatch(overrides = {}) {
  return {
    id: 'vibe-batch',
    shared: {
      ...defaultSharedFor('nai-diffusion-4-5-full'),
      vibeEncoding: 'bW9jay12aWJl',
      vibeInformationExtracted: 0.7,
      vibeStrength: 0.65,
      ...overrides,
    },
  };
}

function vibePayload(overrides = {}) {
  return buildRequest({
    batch: vibeBatch(overrides),
    group: { id: 'g', prompt: 'rainy street', negative: '', characterSlots: [] },
    task: { id: 't', seed: 1234 },
    lib: {},
  });
}

function client() {
  return createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, token: 'pst-test-token' }),
    timeoutMs: 5000,
  });
}

test('Vibe 配置：只开放 V4 / V4.5，缓存键包含模型与 Information Extracted', () => {
  assert.ok(vibeTransferSupport('nai-diffusion-4-full'));
  assert.ok(vibeTransferSupport('nai-diffusion-4-5-curated'));
  assert.equal(vibeTransferSupport('nai-diffusion-5-curated'), null);
  assert.equal(clampVibeValue(0.72, 'informationExtracted'), 0.7);
  assert.equal(vibeCacheKey({ sourceHash: 'abc', modelId: 'm', informationExtracted: 0.7 }), 'abc|m|0.7|');
});

test('Vibe payload：编码与 strength 进入官方 reference_image_multiple 字段', () => {
  const payload = vibePayload();
  assert.equal(payload.action, 'generate');
  assert.deepEqual(payload.parameters.reference_image_multiple, ['bW9jay12aWJl']);
  assert.deepEqual(payload.parameters.reference_strength_multiple, [0.65]);
  assert.equal(payload.parameters.n_samples, 1);
});

test('Vibe 不与图生图混用，V5 也拒绝', () => {
  assert.throws(
    () => vibePayload({ imageBlob: new Blob([new Uint8Array([1])], { type: 'image/png' }) }),
    PayloadError,
  );
  assert.throws(
    () => buildRequest({
      batch: {
        id: 'v5',
        shared: { ...defaultSharedFor('nai-diffusion-5-curated'), vibeEncoding: 'bW9jay12aWJl' },
      },
      group: { id: 'g', prompt: 'x', negative: '', characterSlots: [] },
      task: { id: 't', seed: 1 },
      lib: {},
    }),
    /Vibe Transfer/,
  );
});

test('Vibe multipart：把编码变成 ref_multiple_0，并带 cache_secret_key', async () => {
  const payload = vibePayload();
  const form = await buildGenerationForm(payload);
  const request = JSON.parse(await form.get('request').text());
  assert.equal(request.parameters.reference_image_multiple, undefined);
  assert.equal(request.parameters.reference_image_multiple_cached.length, 1);
  assert.equal(request.parameters.reference_image_multiple_cached[0].data, 'ref_multiple_0');
  assert.match(request.parameters.reference_image_multiple_cached[0].cache_secret_key, /^[0-9a-f]{64}$/);
  assert.equal((await form.get('ref_multiple_0').arrayBuffer()).byteLength, 9);
});

test('Vibe 编码端点：multipart 返回编码 Blob，随后生成链路接受缓存引用', async () => {
  const nai = client();
  const encoded = await nai.encodeVibe({
    imageBlob: new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' }),
    informationExtracted: 0.7,
    model: 'nai-diffusion-4-5-full',
  });
  assert.match(encoded.encoding, /^[A-Za-z0-9+/]+=*$/);
  const result = await nai.generate(vibePayload({ vibeEncoding: encoded.encoding }));
  assert.equal(result.mime, 'image/png');
});
