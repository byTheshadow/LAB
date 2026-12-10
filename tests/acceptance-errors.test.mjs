/**
 * §3.4 第 1 项「真实 Key 验收清单」里不依赖真 Key 的部分：
 *
 * 用**真实引擎 + 真实 Nai 客户端 + mock 服务**跑错误路径，锁住
 *   - 401 / 402 的文案与「整批停下」；
 *   - 429 的文案、任务退回队列、不自动重试、点继续后重发同一张；
 *   - 停止（取消）在 2 秒内生效，当前张标 unknown。
 *
 * 队列单测里这些分支用的是 fake transport；这里补齐「HTTP 状态 → NaiError →
 * 队列状态机」的真实链路，避免两侧各自绿灯但拼起来不对。
 */

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../tools/serve.mjs';
import { createNaiClient } from '../js/api/nai.js';
import { buildRequest } from '../js/api/payload.js';
import { defaultSharedFor } from '../js/config/models.js';
import { QueueEngine, TaskStatus, BatchStatus } from '../js/queue/engine.js';

let server = null;
let base = '';

before(async () => {
  server = await startServer({ port: 0 });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
});

function makeBatch(model = 'nai-diffusion-5-curated', overrides = {}) {
  return {
    id: 'b-e2e',
    name: 'e2e',
    status: BatchStatus.draft,
    shared: { ...defaultSharedFor(model), auto: true, intervalMode: 'fixed', intervalSec: 0, ...overrides },
    groups: [{ id: 'g1', prompt: '1girl, rain, bookstore', negative: 'blurry', characterSlots: [] }],
  };
}

function makeTasks(count) {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    batchId: 'b-e2e',
    groupId: 'g1',
    index: i,
    status: TaskStatus.queued,
    seed: 1000 + i,
  }));
}

function makeClient(proxyUrl = '') {
  return createNaiClient({
    getSettings: () => ({ apiBaseUrl: base, proxyUrl, token: 'pst-test-token' }),
    timeoutMs: 8000,
  });
}

/** 建一个「真实客户端当 transport」的引擎；返回引擎与调用记录。 */
function makeEngine({ proxyUrl = '', tasks = makeTasks(1), batch = makeBatch() } = {}) {
  const client = makeClient(proxyUrl);
  const calls = [];
  const engine = new QueueEngine({
    transport: {
      send: (request, options) => {
        calls.push(request);
        return client.generate(request, options);
      },
    },
    buildRequest: (task, batchArg, group) =>
      buildRequest({ batch: batchArg, group, task, lib: {} }),
    persistResult: async (task) => `r-${task.id}`,
  });
  engine.load(batch, tasks);
  return { engine, calls, batch, tasks };
}

async function waitFor(predicate, { timeoutMs = 5000, stepMs = 10 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true;
    await new Promise((resolve) => setTimeout(resolve, stepMs));
  }
  return false;
}

test('401：real 链路 → 当前项 failed、整批停止、文案指向换 Key', async () => {
  const { engine, batch, tasks } = makeEngine({ proxyUrl: `${base}/proxy?fail=401&url={url}`, tasks: makeTasks(3) });
  engine.start();
  await engine.waitForIdle();

  assert.equal(tasks[0].status, TaskStatus.failed);
  assert.equal(tasks[0].error.kind, 'auth');
  assert.equal(tasks[0].error.status, 401);
  assert.match(tasks[0].error.message, /401/);
  assert.match(tasks[0].error.message, /重新粘贴 Key/);
  assert.equal(batch.pauseReason, 'auth');
  assert.equal(batch.status, BatchStatus.stopped);
  // 后面两张没被发出去，也没被吞成 canceled（可重试失败项后再继续）。
  assert.deepEqual(tasks.slice(1).map((t) => t.status), [TaskStatus.queued, TaskStatus.queued]);
});

test('402：real 链路 → 整批停止、文案指向订阅 / Anlas', async () => {
  const { engine, batch, tasks } = makeEngine({ proxyUrl: `${base}/proxy?fail=402&url={url}`, tasks: makeTasks(2) });
  engine.start();
  await engine.waitForIdle();

  assert.equal(tasks[0].status, TaskStatus.failed);
  assert.equal(tasks[0].error.kind, 'payment');
  assert.match(tasks[0].error.message, /402/);
  assert.match(tasks[0].error.message, /订阅|Anlas/);
  assert.equal(batch.pauseReason, 'payment');
  assert.equal(batch.status, BatchStatus.stopped);
});

test('429：任务退回队列、整批暂停；点继续后重发同一张（同 seed）', async () => {
  const { engine, calls, batch, tasks } = makeEngine({
    proxyUrl: `${base}/proxy?fail=429&url={url}`,
    tasks: makeTasks(2),
  });
  engine.start();
  await engine.waitForIdle();

  assert.equal(calls.length, 1, '429 之后不应自动重试');
  assert.equal(tasks[0].status, TaskStatus.queued, '被限流的那张退回队列，等用户点继续');
  assert.equal(tasks[0].error.kind, 'rate_limit');
  assert.match(tasks[0].error.message, /429/);
  assert.equal(batch.pauseReason, 'rate_limit');
  assert.equal(batch.status, BatchStatus.paused);

  engine.resume();
  await engine.waitForIdle();

  assert.equal(calls.length, 2, '继续后只发一次');
  assert.equal(calls[0].seed, calls[1].seed, '重发的是同一张（seed 未变）');
  assert.equal(calls[1].input, calls[0].input);
});

test('500：real 链路 → unknown 并停批，不自动重发', async () => {
  const { engine, calls, batch, tasks } = makeEngine({ proxyUrl: `${base}/proxy?fail=500&url={url}`, tasks: makeTasks(2) });
  engine.start();
  await engine.waitForIdle();

  assert.equal(calls.length, 1);
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(batch.status, BatchStatus.stopped);
  assert.equal(batch.pauseReason, 'server');
});

test('停止：生成中点停止，2 秒内落到 unknown 并停批', async () => {
  const { engine, batch, tasks } = makeEngine({
    proxyUrl: `${base}/proxy?delay=4000&url={url}`,
    tasks: makeTasks(2),
  });
  engine.start();
  const sending = await waitFor(() => tasks[0].status === TaskStatus.sending);
  assert.ok(sending, '应该进入 sending');

  const t0 = Date.now();
  engine.stop();
  await engine.waitForIdle();
  const elapsed = Date.now() - t0;

  assert.ok(elapsed < 2000, `停止应在 2 秒内生效，实际 ${elapsed}ms`);
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(tasks[0].error.kind, 'aborted');
  assert.equal(tasks[1].status, TaskStatus.canceled, '未发送的清成 canceled');
  assert.equal(batch.status, BatchStatus.stopped);
});
