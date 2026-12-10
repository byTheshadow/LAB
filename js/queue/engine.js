/**
 * 批次/任务状态机。
 *
 * 只做纯逻辑：不碰 DOM、不碰 IndexedDB。请求通过注入的 `transport` 发出，
 * 落库通过注入的 `persistResult` 完成，等待通过注入的 `wait` 完成（测试里可控）。
 *
 * 状态机（启动包 §5.2）：
 *   queued → sending → done
 *                    ↘ failed    （已知错误，可单独重试）
 *                    ↘ unknown   （状态不明，停整批，不自动重发）
 *   queued → canceled            （取消未发送）
 *   sending → canceled           （主动停止；实际标 unknown）
 *
 * 失败策略（铁律 6）：
 *   401/402/403 → 停整批
 *   400         → 当前项失败 + 停整批
 *   429         → 暂停；不自动重试；用户点继续才恢复（任务保持 queued）
 *   500/网络/超时/取消 → unknown + 停整批
 *   刷新恢复     → 原 sending 标 unknown，队列 paused
 */

export const TaskStatus = {
  queued: 'queued',
  sending: 'sending',
  done: 'done',
  failed: 'failed',
  unknown: 'unknown',
  canceled: 'canceled',
};

export const BatchStatus = {
  draft: 'draft',
  running: 'running',
  paused: 'paused',
  done: 'done',
  stopped: 'stopped',
};

export function abortableSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const err = new Error('已取消等待');
      err.name = 'AbortError';
      reject(err);
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    function onAbort() {
      clearTimeout(timer);
      const err = new Error('已取消等待');
      err.name = 'AbortError';
      reject(err);
    }
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 刷新恢复：把上次没跑完的批次恢复成 paused，原 sending 标 unknown。 */
export function recoverInterrupted(batch, tasks) {
  let changed = false;
  for (const task of tasks) {
    if (task.status === TaskStatus.sending) {
      task.status = TaskStatus.unknown;
      task.error = { ...(task.error ?? {}), kind: 'interrupted', message: '刷新中断，状态不明' };
      changed = true;
    }
  }
  if (batch.status === BatchStatus.running) {
    batch.status = BatchStatus.paused;
    batch.pauseReason = 'interrupted';
    changed = true;
  }
  return changed;
}

export class QueueEngine {
  /**
   * @param {{
   *   transport: { send: (request: object, opts: { signal: AbortSignal, onEvent?: Function }) => Promise<any> },
   *   buildRequest: (task: object, batch: object) => object,
   *   persistResult?: (task: object, response: any, batch: object) => Promise<string|null>,
   *   persistTask?: (task: object, batch: object) => Promise<void>,
   *   wait?: (ms: number, signal: AbortSignal) => Promise<void>,
   *   now?: () => number,
   *   random?: () => number,
   *   onUpdate?: (state: object) => void,
   * }} options
   */
  constructor(options) {
    this.transport = options.transport;
    this.buildRequest = options.buildRequest;
    this.persistResult = options.persistResult ?? (async () => null);
    this.wait = options.wait ?? abortableSleep;
    this.now = options.now ?? (() => Date.now());
    this.random = options.random ?? Math.random;
    this.onUpdate = options.onUpdate ?? (() => {});
    this.onProgress = options.onProgress ?? (() => {});

    this.batch = null;
    this.tasks = [];
    this.mode = 'auto';
    this.running = false;
    this.paused = true;
    this.stopped = false;
    this.currentTaskId = null;
    this.nextAt = null;
    this.abortController = null;
    this.waitAbort = null;
    this.idlePromise = null;
    this.resolveIdle = null;
  }

  /** 等自动循环停下来（测试用）。 */
  waitForIdle() {
    return this.idlePromise ?? Promise.resolve();
  }

  /** 装载批次与任务（调用前请先跑 recoverInterrupted）。 */
  load(batch, tasks) {
    if (this.running) throw new Error('队列正在运行，不能重新装载');
    this.batch = batch;
    this.tasks = tasks.slice().sort((a, b) => a.index - b.index);
    this.mode = batch?.shared?.auto === false ? 'manual' : 'auto';
    this.running = false;
    this.paused = true;
    this.stopped = false;
    this.currentTaskId = null;
    this.nextAt = null;
    this.emit();
  }

  get total() {
    return this.tasks.length;
  }

  get completed() {
    return this.tasks.filter(
      (t) => t.status === TaskStatus.done || t.status === TaskStatus.failed,
    ).length;
  }

  /** 给 UI 用的快照。 */
  getState() {
    return {
      batch: this.batch,
      tasks: this.tasks,
      mode: this.mode,
      running: this.running,
      paused: this.paused,
      stopped: this.stopped,
      currentTaskId: this.currentTaskId,
      nextAt: this.nextAt,
      total: this.total,
      completed: this.completed,
    };
  }

  emit() {
    this.onUpdate(this.getState());
  }

  intervalMs() {
    const shared = this.batch?.shared ?? {};
    if (shared.intervalMode === 'random') {
      return 1000 + Math.floor(this.random() * 4001); // 1–5s
    }
    const sec = Number.isFinite(shared.intervalSec) ? shared.intervalSec : 2;
    return Math.max(0, sec) * 1000;
  }

  nextQueued() {
    return this.tasks.find((t) => t.status === TaskStatus.queued) ?? null;
  }

  setTaskStatus(task, status, patch = {}) {
    task.status = status;
    Object.assign(task, patch);
    this.emit();
  }

  /** 开始（自动模式跑循环；手动模式只发下一张）。 */
  start() {
    if (!this.batch) throw new Error('还没有装载批次');
    if (this.running) return false;
    this.stopped = false;
    this.paused = false;
    if (this.mode === 'manual') return this.advanceOnce();
    void this.runLoop();
    return true;
  }

  /** 用户点「继续」：清掉 429/暂停原因，接着跑。 */
  resume() {
    if (!this.batch) return false;
    this.stopped = false;
    this.paused = false;
    if (this.mode === 'manual') return this.advanceOnce();
    if (this.running) {
      this.emit();
      return true;
    }
    void this.runLoop();
    return true;
  }

  /** 暂停：当前这张完成后停（间隔等待也会被打断）。 */
  pause(reason = 'user') {
    if (!this.batch) return;
    this.paused = true;
    this.batch.status = BatchStatus.paused;
    this.batch.pauseReason = reason;
    this.nextAt = null;
    this.waitAbort?.abort();
    this.emit();
  }

  /** 停止：中止当前 + 清空未发送；当前标 unknown。 */
  stop() {
    if (!this.batch) return;
    this.stopped = true;
    this.paused = true;
    this.nextAt = null;
    this.batch.status = BatchStatus.stopped;
    this.batch.pauseReason = 'user_stop';

    this.abortController?.abort();
    this.waitAbort?.abort();

    for (const task of this.tasks) {
      if (task.status === TaskStatus.queued) {
        task.status = TaskStatus.canceled;
      }
    }
    this.emit();
  }

  /** 只重试失败项（unknown 不参与）。 */
  retryFailed() {
    if (!this.batch) return 0;
    let count = 0;
    for (const task of this.tasks) {
      if (task.status === TaskStatus.failed) {
        task.status = TaskStatus.queued;
        task.error = null;
        count += 1;
      }
    }
    if (count > 0) {
      this.stopped = false;
      this.batch.status = BatchStatus.paused;
      this.batch.pauseReason = 'retry';
      this.emit();
    }
    return count;
  }

  /** 手动推进：发一张，然后回到 paused。 */
  async advanceOnce() {
    if (!this.batch) throw new Error('还没有装载批次');
    if (this.running || this.currentTaskId) return false;
    const task = this.nextQueued();
    if (!task) return false;
    this.stopped = false;
    this.paused = false;
    this.batch.status = BatchStatus.running;
    await this.sendOne(task);
    if (!this.stopped) {
      this.paused = true;
      this.batch.status = BatchStatus.paused;
    }
    this.emit();
    return true;
  }

  async runLoop() {
    if (this.running) return;
    this.running = true;
    this.idlePromise = new Promise((resolve) => {
      this.resolveIdle = resolve;
    });
    this.batch.status = BatchStatus.running;
    this.batch.pauseReason = null;
    this.emit();

    try {
      while (!this.paused && !this.stopped) {
        const task = this.nextQueued();
        if (!task) break;

        await this.sendOne(task);
        if (this.paused || this.stopped) break;
        if (!this.nextQueued()) break;

        const waitMs = this.intervalMs();
        this.nextAt = this.now() + waitMs;
        this.emit();

        const controller = new AbortController();
        this.waitAbort = controller;
        try {
          await this.wait(waitMs, controller.signal);
        } catch (error) {
          if (error?.name !== 'AbortError') throw error;
        } finally {
          this.waitAbort = null;
          this.nextAt = null;
        }
      }
    } finally {
      this.running = false;
      this.abortController = null;
      this.nextAt = null;

      if (!this.stopped) {
        const pending = this.nextQueued();
        if (!pending) {
          this.paused = true;
          this.batch.status = BatchStatus.done;
        } else if (!this.paused) {
          // 收尾的瞬间用户点了继续：再开一轮，别把按钮吞掉。
          queueMicrotask(() => void this.runLoop());
        } else {
          this.batch.status = BatchStatus.paused;
        }
      }

      this.emit();
      this.resolveIdle?.();
      this.resolveIdle = null;
      this.idlePromise = null;
    }
  }

  /** 发一张，并把结果/错误落到状态机上。 */
  async sendOne(task) {
    const batch = this.batch;
    const group = batch.groups.find((g) => g.id === task.groupId) ?? null;
    const controller = new AbortController();
    this.abortController = controller;
    this.currentTaskId = task.id;
    task.startedAt = this.now();
    task.status = TaskStatus.sending;
    task.error = null;
    this.emit();

    try {
      const request = this.buildRequest(task, batch, group);
      const response = await this.transport.send(request, {
        signal: controller.signal,
        onEvent: (event) => {
          // 中间帧进度：交给 UI，不改变任务状态。
          this.onProgress?.(task, event);
        },
      });

      let resultIds = [];
      try {
        const persisted = await this.persistResult(task, response, batch);
        resultIds = Array.isArray(persisted) ? persisted.filter(Boolean) : [persisted].filter(Boolean);
      } catch (error) {
        task.status = TaskStatus.unknown;
        task.error = {
          kind: 'storage',
          message: `图片已收到但落库失败：${error?.message ?? error}`,
        };
        task.finishedAt = this.now();
        this.stopped = true;
        batch.status = BatchStatus.stopped;
        return;
      }

      // 一次请求可以出多张：全存一条 result，任务上按顺序记 resultIds。
      task.resultIds = resultIds;
      task.resultId = resultIds[0] ?? null;
      task.sampleCount = Array.isArray(response?.images) ? response.images.length : 1;
      task.finishedAt = this.now();
      task.correlationId = response?.correlationId ?? null;
      task.status = TaskStatus.done;
      this.emit();
      return;
    } catch (error) {
      this.handleFailure(task, error);
    } finally {
      this.currentTaskId = null;
      this.abortController = null;
      this.emit();
    }
  }

  handleFailure(task, error) {
    const batch = this.batch;
    const kind = error?.kind ?? 'unknown';
    task.finishedAt = this.now();
    task.error = {
      kind,
      message: error?.message ?? String(error),
      status: error?.status ?? null,
      correlationId: error?.correlationId ?? null,
    };
    task.correlationId = error?.correlationId ?? null;

    if (kind === 'rate_limit') {
      // 429：任务退回 queued，整批暂停，等用户点继续。
      task.status = TaskStatus.queued;
      this.paused = true;
      batch.status = BatchStatus.paused;
      batch.pauseReason = 'rate_limit';
      this.abortController = null;
      this.emit();
      return;
    }

    if (kind === 'auth' || kind === 'payment' || kind === 'forbidden') {
      task.status = TaskStatus.failed;
      this.stopped = true;
      batch.status = BatchStatus.stopped;
      batch.pauseReason = kind;
      this.emit();
      return;
    }

    if (kind === 'bad_request') {
      task.status = TaskStatus.failed;
      this.stopped = true;
      batch.status = BatchStatus.stopped;
      batch.pauseReason = 'bad_request';
      this.emit();
      return;
    }

    // 500 / 网络 / 超时 / 主动取消 / 流截断 / 未知：状态不明，停批，不自动重发。
    task.status = TaskStatus.unknown;
    this.stopped = true;
    batch.status = BatchStatus.stopped;
    batch.pauseReason = kind;
    this.emit();
  }
}
