import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../tools/serve.mjs';
import {
  createNaiClient,
  NaiError,
  normalizeSubscription,
  readPngSize,
  createCorrelationId,
} from '../js/api/nai.js';
import { buildRequest } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { countPngChunks, readPngChunks, stripPngMetadata } from '../js/image/png-clean.js';
import { readPngTextChunks } from '../js/image/png-meta.js';

let server = null;
let base = '';

before(async () => {
  server = await startServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

function payload() {
  return buildRequest({
    batch: { id: 'b', shared: defaultSharedFor('nai-diffusion-5-curated') },
    group: { id: 'g', prompt: '1girl, rain, bookstore', negative: 'blurry', characterSlots: [] },
    task: { id: 't', seed: 123456 },
    lib: {},
  });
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

test('直连：连接测试解析订阅', async () => {
  const client = makeClient();
  const account = await client.testConnection();
  assert.equal(account.tier, 3);
  assert.equal(account.tierLabel, 'Opus');
  assert.equal(account.active, true);
  assert.equal(account.anlas, 9500);
  assert.equal(account.usagePercent, 82);
  assert.equal(account.correlationId.length, 6);
  assert.equal(account.viaProxy, false);
});

test('直连：generate 走 multipart，解出最终 PNG', async () => {
  const client = makeClient();
  const events = [];
  const result = await client.generate(payload(), { onEvent: (event) => events.push(event.event_type) });
  assert.equal(result.mime, 'image/png');
  assert.ok(result.blob.size > 1000);
  assert.deepEqual(events, ['intermediate', 'intermediate', 'intermediate', 'final']);
  assert.deepEqual(result.imageSize, { width: 384, height: 576 });
  assert.ok(result.genId.startsWith('mock-'));
});

test('代理模板：连接测试与出图都走代理', async () => {
  const proxy = `${base}/proxy?url={url}`;
  const client = makeClient({ proxyUrl: proxy });
  const account = await client.testConnection();
  assert.equal(account.tier, 3);
  assert.equal(account.viaProxy, true);

  const result = await client.generate(payload());
  assert.equal(result.mime, 'image/png');
  assert.equal(result.viaProxy, true);
});

test('429 映射为 rate_limit', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?fail=429&url={url}` });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.ok(error instanceof NaiError);
    assert.equal(error.kind, 'rate_limit');
    assert.equal(error.status, 429);
    assert.match(error.message, /429/);
    return true;
  });
});

test('401 映射为 auth', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?fail=401&url={url}` });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'auth');
    return true;
  });
});

test('400 映射为 bad_request，并带上游 message', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?fail=400&url={url}` });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'bad_request');
    assert.match(error.message, /mock error 400/);
    return true;
  });
});

test('流没有 final：映射为 stream 错误', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?no_final=1&url={url}` });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'stream');
    assert.match(error.message, /没有收到 final/);
    return true;
  });
});

test('error 事件：映射为 server 错误', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?error_event=1&url={url}` });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'server');
    assert.match(error.message, /上游错误事件/);
    return true;
  });
});

test('主动取消：映射为 aborted', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?delay=3000&url={url}` });
  const controller = new AbortController();
  setTimeout(() => controller.abort(), 60);
  await assert.rejects(client.generate(payload(), { signal: controller.signal }), (error) => {
    assert.equal(error.kind, 'aborted');
    return true;
  });
});

test('超时：映射为 timeout', async () => {
  const client = makeClient({ proxyUrl: `${base}/proxy?hang=1&url={url}`, timeoutMs: 120 });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'timeout');
    return true;
  });
});

test('网络不可达：映射为 network 并提示代理/CORS', async () => {
  const client = createNaiClient({
    getSettings: () => ({
      apiBaseUrl: 'http://127.0.0.1:1',
      proxyUrl: '',
      token: 'pst-test-token',
    }),
    timeoutMs: 2000,
  });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'network');
    assert.match(error.message, /代理|CORS/);
    return true;
  });
});

test('没有 Key 时直接拒绝', async () => {
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, proxyUrl: '', token: '' }),
  });
  await assert.rejects(client.generate(payload()), (error) => {
    assert.equal(error.kind, 'auth');
    return true;
  });
});

test('第三方 Key 不要求 pst- 前缀', async () => {
  const client = createNaiClient({
    getSettings: () => ({
      apiBaseUrl: base,
      proxyUrl: '',
      token: 'third-party-key-123',
    }),
  });
  const account = await client.testConnection();
  assert.equal(account.tier, 3);
  assert.equal(account.tierLabel, 'Opus');
});

test('mock 拒绝非 multipart 请求', async () => {
  const response = await fetch(`${base}/ai/generate-image-stream`, {
    method: 'POST',
    headers: { Authorization: 'Bearer pst-test-token' },
    body: '{"input":"x"}',
  });
  assert.equal(response.status, 400);
  const json = await response.json();
  assert.match(json.message, /multipart/);
});

test('mock 的 CORS 头', async () => {
  const response = await fetch(`${base}/user/subscription`, { method: 'OPTIONS' });
  assert.equal(response.status, 204);
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
  assert.match(response.headers.get('access-control-allow-headers'), /Authorization/);
});

test('normalizeSubscription 防御式解析', () => {
  assert.equal(normalizeSubscription({ tier: 1, active: true }).tierLabel, 'Tablet');
  assert.equal(normalizeSubscription({ trainingStepsLeft: 123 }).anlas, 123);
  assert.equal(
    normalizeSubscription({ trainingStepsLeft: { fixedTrainingStepsLeft: 9500, purchasedTrainingSteps: 500 } }).anlas,
    10000,
  );
  assert.equal(normalizeSubscription({}).anlas, null);
  assert.equal(normalizeSubscription({ usage: { percent: 42 } }).usagePercent, 42);
  assert.equal(normalizeSubscription({ usage: 42 }).usagePercent, 42);
  assert.equal(normalizeSubscription({}).usagePercent, null);
});

test('readPngSize 只认 PNG', () => {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, 832);
  view.setUint32(20, 1216);
  assert.deepEqual(readPngSize(bytes), { width: 832, height: 1216 });
  assert.equal(readPngSize(new Uint8Array([1, 2, 3])), null);
});

test('correlation id 是 6 位小写字母数字', () => {
  for (let i = 0; i < 20; i += 1) {
    assert.match(createCorrelationId(), /^[a-z0-9]{6}$/);
  }
});

/** 按出现顺序拼出全部 IDAT 数据（用来断言清洁副本的像素字节没被动过）。 */
function idatBytes(bytes) {
  const idats = readPngChunks(bytes).filter((chunk) => chunk.type === 'IDAT');
  const total = idats.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of idats) {
    out.set(bytes.subarray(chunk.start, chunk.end), offset);
    offset += chunk.end - chunk.start;
  }
  return out;
}

test('mock 出图带 NAI 风格元数据；清洁副本去掉全部文本块、IDAT 逐字节不变', async () => {
  const client = makeClient();
  const result = await client.generate(payload());
  const original = new Uint8Array(await result.blob.arrayBuffer());

  // 1) mock 图要真的带 Software / Source / Comment 三个 tEXt（否则这条测试等于空转）
  const originalChunks = await readPngTextChunks(original);
  assert.ok(countPngChunks(original) >= 3, `原始图应带文本块，实际 ${countPngChunks(original)}`);
  const comment = originalChunks.find((chunk) => chunk.keyword === 'Comment');
  assert.ok(comment, '原始图应有 Comment 文本块');
  assert.match(comment.text, /rain, bookstore/, 'Comment 里应有 prompt');

  // 2) 清洁副本：文本块 0 个，提示词彻底没了
  const clean = stripPngMetadata(original);
  assert.equal(countPngChunks(clean), 0);
  assert.equal((await readPngTextChunks(clean)).length, 0);

  // 3) 像素与其余块逐字节不变，尺寸不变
  assert.deepEqual([...idatBytes(clean)], [...idatBytes(original)]);
  assert.deepEqual(readPngSize(original), { width: 384, height: 576 });
  assert.deepEqual(readPngSize(clean), { width: 384, height: 576 });

  // 4) 原图 Blob 没被改（清洁是纯函数，出的是新字节）
  assert.ok(countPngChunks(new Uint8Array(await result.blob.arrayBuffer())) >= 3);
});
