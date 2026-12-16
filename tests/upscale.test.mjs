/**
 * 独立放大（upscale，§3.7 官方能力）：协议客户端 + mock 服务。
 *
 * 核对记录见 `验收/放大-核对.md`：POST /ai/upscale，字段 image / model / declared_blur_sigma，
 * 固定 4×，响应是 ZIP（image*.png）。真实浏览器点击流程在 `tools/upscale-check.mjs`。
 */

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

import { startServer } from '../tools/serve.mjs';
import { createNaiClient, NaiError } from '../js/api/nai.js';
import { createZip } from '../js/image/zip.js';

// 1×1 透明 PNG；客户端与 mock 只需要能读 IHDR 的真实 PNG。
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

let server = null;
let base = '';

before(async () => {
  server = await startServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

function pngBlob() {
  return new Blob([PNG_1X1], { type: 'image/png' });
}

function makeClient({ proxyUrl = '', timeoutMs = 5000, fetchImpl } = {}) {
  return createNaiClient({
    getSettings: () => ({
      apiBaseUrl: proxyUrl ? 'https://image.novelai.net' : base,
      proxyUrl,
      token: 'pst-test-token',
    }),
    timeoutMs,
    fetchImpl,
  });
}

test('直连 mock：upscale 返回 ZIP 里的 4× PNG', async () => {
  const result = await makeClient().upscale(pngBlob());
  assert.equal(result.images.length, 1);
  assert.equal(result.mime, 'image/png');
  assert.equal(result.images[0].mime, 'image/png');
  assert.deepEqual(result.images[0].imageSize, { width: 4, height: 4 });
  assert.deepEqual(result.imageSize, { width: 4, height: 4 });
  assert.equal(result.correlationId.length, 6);
  assert.equal(result.viaProxy, false);
  assert.ok(result.url.endsWith('/ai/upscale'));
});

test('走代理模板：upscale 也经过 proxyUrl', async () => {
  const result = await makeClient({ proxyUrl: `${base}/proxy?url={url}` }).upscale(pngBlob());
  assert.equal(result.viaProxy, true);
  assert.deepEqual(result.imageSize, { width: 4, height: 4 });
});

test('请求字段严格是 image + request JSON，不带 scale 与尺寸', async () => {
  let seen = null;
  const fakeFetch = async (url, init) => {
    seen = { url, init };
    const zip = createZip([{ name: 'image.png', data: new Uint8Array(PNG_1X1) }]);
    return new Response(zip, { status: 200, headers: { 'content-type': 'application/zip' } });
  };
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: 'https://example.test', proxyUrl: '', token: 'test-key' }),
    fetchImpl: fakeFetch,
  });

  const result = await client.upscale(pngBlob());
  assert.equal(result.imageSize.width >= 1, true);
  assert.match(String(seen.url), /\/ai\/upscale$/);
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.cache, 'no-store');
  assert.equal(seen.init.mode, 'cors');
  assert.match(seen.init.headers.Authorization, /^Bearer test-key$/);
  assert.ok(seen.init.headers['x-correlation-id']);
  assert.ok(seen.init.headers['x-initiated-at']);

  const form = seen.init.body;
  assert.ok(form instanceof FormData);
  assert.deepEqual([...form.keys()].sort(), ['image', 'request']);
  const request = JSON.parse(await form.get('request').text());
  assert.deepEqual(request, {
    image: 'image',
    model: 'nai-diffusion-5-curated',
    declared_blur_sigma: 0,
  });
  const uploaded = form.get('image');
  assert.ok(uploaded instanceof Blob);
  assert.equal(uploaded.type, 'image/png');
  assert.equal(uploaded.size, PNG_1X1.length);
  assert.equal(form.get('scale'), null);
  assert.equal(form.get('width'), null);
  assert.equal(form.get('height'), null);
});

test('402 映射为 payment（真实 mock 失败注入 + 代理）', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?fail=402&url={url}` });
  await assert.rejects(client.upscale(pngBlob()), (error) => {
    assert.ok(error instanceof NaiError);
    assert.equal(error.kind, 'payment');
    assert.equal(error.status, 402);
    assert.match(error.message, /402/);
    assert.ok(error.correlationId);
    return true;
  });
});

test('响应 ZIP 里没有 image*.png 时给 format 错误', async () => {
  const fakeFetch = async () =>
    new Response(createZip([{ name: 'readme.txt', data: new TextEncoder().encode('nope') }]), {
      status: 200,
      headers: { 'content-type': 'application/zip' },
    });
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: 'https://example.test', proxyUrl: '', token: 't' }),
    fetchImpl: fakeFetch,
  });
  await assert.rejects(client.upscale(pngBlob()), (error) => {
    assert.ok(error instanceof NaiError);
    assert.equal(error.kind, 'format');
    assert.match(error.message, / image\*\.png/);
    return true;
  });
});

test('非 PNG 输入直接拒绝，不发请求', async () => {
  let called = false;
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: 'https://example.test', proxyUrl: '', token: 't' }),
    fetchImpl: async () => {
      called = true;
      return new Response('{}', { status: 200 });
    },
  });
  const notPng = new Blob([new Uint8Array([1, 2, 3, 4, 5])], { type: 'application/octet-stream' });
  await assert.rejects(client.upscale(notPng), (error) => {
    assert.ok(error instanceof NaiError);
    assert.equal(error.kind, 'input');
    assert.match(error.message, /只支持 PNG/);
    return true;
  });
  assert.equal(called, false);
});

test('没有 Key 时直接 auth 错误', async () => {
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, proxyUrl: '', token: '' }),
  });
  await assert.rejects(client.upscale(pngBlob()), (error) => {
    assert.equal(error.kind, 'auth');
    return true;
  });
});
