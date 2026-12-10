/**
 * 一次请求 1–4 张（n_samples）：展开、请求体、结果落库、真实链路。
 *
 * 上限按**结果图** 30 张算（用户 2026-12-10 确认）：
 * `Σ 组张数 × 每次张数 ≤ 30`。
 */

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../tools/serve.mjs';
import { buildRequest, PayloadError } from '../js/api/payload.js';
import { createNaiClient } from '../js/api/nai.js';
import { defaultSharedFor, LIMITS } from '../js/config/models.js';
import { expandTasks, countImages, samplesPerRequest } from '../js/queue/plan.js';
import { QueueEngine, TaskStatus } from '../js/queue/engine.js';
import { sharedFromResult } from '../js/queue/clone.js';

function makeBatch({ samples = 1, counts = [1], model = 'nai-diffusion-5-curated' } = {}) {
  return {
    id: 'b1',
    name: 'multi',
    status: 'draft',
    shared: {
      ...defaultSharedFor(model),
      samplesPerRequest: samples,
      auto: true,
      intervalMode: 'fixed',
      intervalSec: 0,
    },
    groups: counts.map((count, index) => ({
      id: `g${index}`,
      prompt: '1girl',
      negative: '',
      count,
      artistMode: 'none',
      artistText: '',
      artistIds: [],
      characterSlots: [],
    })),
  };
}

test('samplesPerRequest：缺省 / 越界 / 非法都收成 1–4 的整数', () => {
  assert.equal(samplesPerRequest({}), 1);
  assert.equal(samplesPerRequest({ samplesPerRequest: 0 }), 1);
  assert.equal(samplesPerRequest({ samplesPerRequest: 3 }), 3);
  assert.equal(samplesPerRequest({ samplesPerRequest: 9 }), 4);
  assert.equal(samplesPerRequest({ samplesPerRequest: 2.5 }), 1);
  assert.equal(samplesPerRequest({ samplesPerRequest: '3' }), 3);
  assert.equal(LIMITS.maxSamplesPerRequest, 4);
});

test('countImages：Σ 组张数 × 每次张数', () => {
  assert.equal(countImages(makeBatch({ samples: 1, counts: [3, 2] })), 5);
  assert.equal(countImages(makeBatch({ samples: 4, counts: [3, 2] })), 20);
  assert.equal(countImages({ groups: [] }), 0);
  // 30 张上限的例子：3 组 × 2 次 × 4 张 = 24 张，仍在限内
  assert.equal(countImages(makeBatch({ samples: 4, counts: [2, 2, 2] })), 24);
  // 10 组 × 4 张 = 40 张，超限
  assert.ok(countImages(makeBatch({ samples: 4, counts: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] })) > LIMITS.maxImages);
});

test('展开任务：每个任务带上 samples，请求数不变', () => {
  const batch = makeBatch({ samples: 3, counts: [2] });
  const tasks = expandTasks(batch, { random: () => 0.5 });
  assert.equal(tasks.length, 2, '请求数还是 2');
  assert.deepEqual(tasks.map((task) => task.samples), [3, 3]);
  assert.equal(countImages(batch), 6);
});

test('请求体：n_samples 取自任务上的 samples', () => {
  const batch = makeBatch({ samples: 3 });
  const task = { id: 't', seed: 7, samples: 3 };
  const payload = buildRequest({ batch, group: batch.groups[0], task, lib: {} });
  assert.equal(payload.parameters.n_samples, 3);
  // 默认（没有 samples 字段）仍是 1
  const one = buildRequest({ batch: makeBatch({ samples: 1 }), group: batch.groups[0], task: { id: 't', seed: 7 }, lib: {} });
  assert.equal(one.parameters.n_samples, 1);
});

test('请求体：n_samples 越界直接报错，不悄悄改数值', () => {
  const batch = makeBatch();
  for (const samples of [0, 5, 2.5]) {
    assert.throws(
      () => buildRequest({ batch, group: batch.groups[0], task: { id: 't', seed: 7, samples }, lib: {} }),
      (error) => error instanceof PayloadError && /每次请求张数/.test(error.message),
    );
  }
});

test('引擎：一个任务落多条结果 → resultIds 按顺序记下', async () => {
  const batch = makeBatch({ samples: 2 });
  const tasks = makeBatchTasks();
  const engine = new QueueEngine({
    transport: {
      send: async () => ({ images: [{ sampIx: 0 }, { sampIx: 1 }] }),
    },
    buildRequest: () => ({ ok: true }),
    persistResult: async () => ['r-a', 'r-b'],
    wait: async () => {},
  });
  engine.load(batch, tasks);
  engine.start();
  await engine.waitForIdle();

  assert.equal(tasks[0].status, TaskStatus.done);
  assert.deepEqual(tasks[0].resultIds, ['r-a', 'r-b']);
  assert.equal(tasks[0].resultId, 'r-a');
  assert.equal(tasks[0].sampleCount, 2);
});

test('引擎：persistResult 返回单值时仍然兼容', async () => {
  const batch = makeBatch();
  const tasks = makeBatchTasks();
  const engine = new QueueEngine({
    transport: { send: async () => ({}) },
    buildRequest: () => ({ ok: true }),
    persistResult: async () => 'r-only',
    wait: async () => {},
  });
  engine.load(batch, tasks);
  engine.start();
  await engine.waitForIdle();
  assert.deepEqual(tasks[0].resultIds, ['r-only']);
  assert.equal(tasks[0].resultId, 'r-only');
});

test('复跑：从快照还原「每次请求张数」', () => {
  const shared = sharedFromResult({ model: 'nai-diffusion-5-curated', seed: 1, params: { n_samples: 3 } });
  assert.equal(shared.samplesPerRequest, 3);
  const one = sharedFromResult({ model: 'nai-diffusion-5-curated', seed: 1, params: {} });
  assert.equal(one.samplesPerRequest, 1);
});

function makeBatchTasks() {
  return [
    {
      id: 't0',
      batchId: 'b1',
      groupId: 'g0',
      index: 0,
      status: TaskStatus.queued,
      seed: 1,
    },
  ];
}

/* ---------------- 真实链路（mock 服务） ---------------- */

let server = null;
let base = '';

before(async () => {
  server = await startServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

test('mock 链路：n_samples=3 时收到 3 张，sampIx 0/1/2', async () => {
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, proxyUrl: '', token: 'pst-test-token' }),
    timeoutMs: 8000,
  });
  const batch = makeBatch({ samples: 3 });
  const payload = buildRequest({
    batch,
    group: batch.groups[0],
    task: { id: 't', seed: 42, samples: 3 },
    lib: {},
  });
  const result = await client.generate(payload);
  assert.equal(result.images.length, 3);
  assert.deepEqual(result.images.map((item) => item.sampIx), [0, 1, 2]);
  assert.equal(result.blob.size, result.images[0].blob.size, '兼容字段仍指向第一张');
});

test('mock 链路：n_samples=1 时只有 1 张', async () => {
  const client = createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, proxyUrl: '', token: 'pst-test-token' }),
    timeoutMs: 8000,
  });
  const batch = makeBatch({ samples: 1 });
  const payload = buildRequest({ batch, group: batch.groups[0], task: { id: 't', seed: 42 }, lib: {} });
  const result = await client.generate(payload);
  assert.equal(result.images.length, 1);
  assert.equal(result.imageSize.width, 384);
});
