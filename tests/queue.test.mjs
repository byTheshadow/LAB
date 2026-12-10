import test from 'node:test';
import assert from 'node:assert/strict';
import {
  QueueEngine,
  TaskStatus,
  BatchStatus,
  recoverInterrupted,
} from '../js/queue/engine.js';

function makeBatch(overrides = {}) {
  return {
    id: 'b1',
    name: 'test',
    status: BatchStatus.draft,
    shared: {
      model: 'nai-diffusion-5-curated',
      auto: true,
      intervalMode: 'fixed',
      intervalSec: 2,
      ...overrides,
    },
    groups: [{ id: 'g1', prompt: 'x', negative: '', characterSlots: [] }],
  };
}

function makeTasks(count, batchId = 'b1') {
  return Array.from({ length: count }, (_, i) => ({
    id: `t${i}`,
    batchId,
    groupId: 'g1',
    index: i,
    status: TaskStatus.queued,
    seed: 1000 + i,
  }));
}

function makeEngine({ batch = makeBatch(), tasks = makeTasks(6), handler, wait } = {}) {
  const calls = [];
  const waits = [];
  const state = { active: 0, maxActive: 0 };

  const transport = {
    async send(request, { signal }) {
      calls.push(request);
      state.active += 1;
      state.maxActive = Math.max(state.maxActive, state.active);
      try {
        return await handler(request, { signal, calls: calls.length });
      } finally {
        state.active -= 1;
      }
    },
  };

  const engine = new QueueEngine({
    transport,
    buildRequest: (task) => ({ taskId: task.id, seed: task.seed }),
    persistResult: async (task) => `r-${task.id}`,
    wait:
      wait ??
      (async (ms, signal) => {
        waits.push(ms);
        if (signal?.aborted) {
          const err = new Error('aborted');
          err.name = 'AbortError';
          throw err;
        }
      }),
    now: () => 1000,
    random: () => 0,
  });

  engine.load(batch, tasks);
  return { engine, batch, tasks, calls, waits, state };
}

function okResponse(id) {
  return { blob: new Blob(['x']), mime: 'image/png', correlationId: `c-${id}` };
}

function failWith(kind, message = kind) {
  return Object.assign(new Error(message), { kind });
}

async function until(predicate, tries = 100) {
  for (let i = 0; i < tries; i += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  throw new Error('等待条件超时');
}

test('自动模式：6 张顺序跑完，始终 1 个在途', async () => {
  const { engine, tasks, calls, waits, state, batch } = makeEngine({
    handler: async (request) => okResponse(request.taskId),
  });

  engine.start();
  await engine.waitForIdle();

  assert.equal(calls.length, 6);
  assert.equal(state.maxActive, 1);
  assert.deepEqual(tasks.map((t) => t.status), Array(6).fill(TaskStatus.done));
  assert.equal(waits.length, 5);
  assert.deepEqual(waits, [2000, 2000, 2000, 2000, 2000]);
  assert.equal(batch.status, BatchStatus.done);
  assert.equal(tasks[0].resultId, 'r-t0');
});

test('间隔随机模式：1–5 秒', async () => {
  const engineHolder = makeEngine({
    batch: makeBatch({ intervalMode: 'random' }),
    tasks: makeTasks(3),
    handler: async (request) => okResponse(request.taskId),
  });
  engineHolder.engine.random = () => 0;
  engineHolder.engine.start();
  await engineHolder.engine.waitForIdle();
  assert.deepEqual(engineHolder.waits, [1000, 1000]);
});

test('暂停：当前张完成后停，不再发下一张', async () => {
  const { engine, tasks, calls, batch } = makeEngine({
    handler: async (request, ctx) => {
      engine.pause('user');
      return okResponse(request.taskId);
    },
  });

  engine.start();
  await engine.waitForIdle();

  assert.equal(calls.length, 1);
  assert.equal(tasks[0].status, TaskStatus.done);
  assert.equal(tasks[1].status, TaskStatus.queued);
  assert.equal(batch.status, BatchStatus.paused);
});

test('间隔等待中点暂停：等待被打断，不发下一张', async () => {
  const waits = [];
  const { engine, calls, batch } = makeEngine({
    handler: async (request) => okResponse(request.taskId),
    wait: (ms, signal) =>
      new Promise((resolve, reject) => {
        waits.push(ms);
        signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });

  engine.start();
  await until(() => waits.length === 1);
  engine.pause('user');
  await engine.waitForIdle();

  assert.equal(calls.length, 1);
  assert.equal(batch.status, BatchStatus.paused);
});

test('停止：中止当前、未发送标 canceled、当前标 unknown', async () => {
  const { engine, tasks, calls, batch } = makeEngine({
    handler: (request, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          const err = new Error('aborted');
          err.name = 'AbortError';
          reject(err);
        });
      }),
  });

  engine.start();
  await until(() => tasks[0].status === TaskStatus.sending);
  engine.stop();
  await engine.waitForIdle();

  assert.equal(calls.length, 1);
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.deepEqual(
    tasks.slice(1).map((t) => t.status),
    Array(5).fill(TaskStatus.canceled),
  );
  assert.equal(batch.status, BatchStatus.stopped);
});

test('401：当前项 failed，停批，未发送保持 queued', async () => {
  const { engine, tasks, batch } = makeEngine({
    handler: async () => {
      throw failWith('auth', 'Token 无效');
    },
  });

  engine.start();
  await engine.waitForIdle();

  assert.equal(tasks[0].status, TaskStatus.failed);
  assert.equal(tasks[0].error.kind, 'auth');
  assert.equal(tasks[1].status, TaskStatus.queued);
  assert.equal(batch.status, BatchStatus.stopped);
  assert.equal(batch.pauseReason, 'auth');
});

test('429：任务退回 queued，整批暂停，不自动重试', async () => {
  let calls = 0;
  const { engine, tasks, batch } = makeEngine({
    handler: async () => {
      calls += 1;
      throw failWith('rate_limit', '并发限制');
    },
  });

  engine.start();
  await engine.waitForIdle();

  assert.equal(calls, 1);
  assert.equal(tasks[0].status, TaskStatus.queued);
  assert.equal(tasks[0].error.kind, 'rate_limit');
  assert.equal(batch.status, BatchStatus.paused);
  assert.equal(batch.pauseReason, 'rate_limit');
});

test('400：当前项 failed 且停批', async () => {
  const { engine, tasks, batch } = makeEngine({
    handler: async () => {
      throw failWith('bad_request', '参数错误');
    },
  });
  engine.start();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.failed);
  assert.equal(batch.status, BatchStatus.stopped);
});

test('500 / 网络：unknown，停批，不自动重发', async () => {
  const { engine, tasks, batch } = makeEngine({
    handler: async () => {
      throw failWith('server', '上游错误');
    },
  });
  engine.start();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(tasks[1].status, TaskStatus.queued);
  assert.equal(batch.status, BatchStatus.stopped);
});

test('只重试失败项：failed 回队列，unknown 不动', async () => {
  let failKind = 'bad_request';
  const { engine, tasks } = makeEngine({
    handler: async (request) => {
      if (failKind) throw failWith(failKind, '错误');
      return okResponse(request.taskId);
    },
  });

  engine.start();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.failed);

  failKind = null;
  const retried = engine.retryFailed();
  assert.equal(retried, 1);
  assert.equal(tasks[0].status, TaskStatus.queued);

  engine.resume();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.done);
});

test('unknown 不参与批量重试', async () => {
  const { engine, tasks } = makeEngine({
    handler: async () => {
      throw failWith('server', '上游错误');
    },
  });
  engine.start();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(engine.retryFailed(), 0);
});

test('手动推进模式：一次只发一张', async () => {
  const { engine, tasks, calls, batch } = makeEngine({
    batch: makeBatch({ auto: false }),
    tasks: makeTasks(3),
    handler: async (request) => okResponse(request.taskId),
  });

  await engine.start();
  assert.equal(calls.length, 1);
  assert.equal(tasks[0].status, TaskStatus.done);
  assert.equal(tasks[1].status, TaskStatus.queued);
  assert.equal(batch.status, BatchStatus.paused);

  await engine.start();
  assert.equal(calls.length, 2);
  assert.equal(tasks[1].status, TaskStatus.done);
});

test('刷新恢复：sending → unknown，running → paused', () => {
  const batch = { status: BatchStatus.running };
  const tasks = [
    { status: TaskStatus.sending },
    { status: TaskStatus.queued },
    { status: TaskStatus.done },
  ];
  const changed = recoverInterrupted(batch, tasks);
  assert.equal(changed, true);
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(tasks[1].status, TaskStatus.queued);
  assert.equal(batch.status, BatchStatus.paused);
});

test('刷新恢复：没有在跑就不动', () => {
  const batch = { status: BatchStatus.paused };
  const tasks = [{ status: TaskStatus.queued }];
  assert.equal(recoverInterrupted(batch, tasks), false);
  assert.equal(tasks[0].status, TaskStatus.queued);
});

test('落库失败：任务标 unknown 并停批', async () => {
  const { engine, tasks, batch } = makeEngine({
    handler: async (request) => okResponse(request.taskId),
  });
  engine.persistResult = async () => {
    throw new Error('IndexedDB 挂了');
  };
  engine.start();
  await engine.waitForIdle();
  assert.equal(tasks[0].status, TaskStatus.unknown);
  assert.equal(tasks[0].error.kind, 'storage');
  assert.equal(batch.status, BatchStatus.stopped);
});
