/**
 * 中栏顶部：队列状态条。
 *
 * 只回答四件事：跑到哪、下一张什么时候、当前这张什么状态、还能按什么。
 * 任务明细用一排 chip 表示，不抢画面。
 */

import { h, clear, statusLabel, formatSeconds } from './dom.js';

const PAUSE_TEXT = {
  rate_limit: '429 并发限制，已暂停；不会自动重试，点「继续」再发',
  auth: '401 Key 无效或过期，整批已停',
  payment: '402 订阅 / Anlas 不足，整批已停',
  forbidden: '403 无权限，整批已停',
  bad_request: '400 参数错误，当前项失败并停批',
  user: '已暂停：当前这张完成后停',
  user_stop: '已停止：当前张标记为状态不明，未发送的已取消',
  interrupted: '刷新中断：队列已暂停，原来发送中的那张标记为状态不明',
  storage: '图片已收到但落库失败，已停批',
  retry: '已重新排队失败项，等待继续',
  manual: '手动推进：每次只发一张',
};

function resolvedCount(tasks) {
  return tasks.filter((task) =>
    ['done', 'failed', 'unknown', 'canceled'].includes(task.status),
  ).length;
}

export function createQueueView(app) {
  const root = h('div', { class: 'queuebar' });
  let timer = null;

  function state() {
    return app.state.engineState;
  }

  function startTicker() {
    if (timer) return;
    timer = setInterval(() => {
      const node = root.querySelector('[data-role="next"]');
      if (!node) return;
      const snapshot = state();
      if (!snapshot?.nextAt) {
        node.textContent = '';
        return;
      }
      const remain = snapshot.nextAt - Date.now();
      node.textContent = remain > 0 ? `下一张 ${formatSeconds(remain)}` : '下一张：马上';
    }, 250);
  }

  function statusOf(snapshot) {
    const batch = app.state.batch;
    const status = batch?.status ?? 'draft';
    const live = Boolean(snapshot?.running) || (snapshot?.tasks ?? []).some((task) => task.status === 'sending');
    if (live) return { label: 'AUTO', cls: 'is-live' };
    if (status === 'paused') return { label: batch?.pauseReason === 'rate_limit' ? '429 暂停' : '已暂停', cls: 'is-paused' };
    if (status === 'stopped') return { label: '已停止', cls: 'is-bad' };
    if (status === 'done') return { label: '已完成', cls: 'is-done' };
    if (status === 'draft') return { label: '待开始', cls: '' };
    return { label: statusLabel(status), cls: '' };
  }

  function buildChips(tasks) {
    const strip = h('div', { class: 'task-chips', role: 'list', 'aria-label': '任务列表' });
    for (const task of tasks) {
      const artist = task.artistText ? `画师 ${task.artistText}` : '无画师串';
      const samples = Number(task.samples) || 1;
      const sampleNote = samples > 1 ? ` · 该请求 ${samples} 张` : '';
      strip.appendChild(
        h(
          'span',
          {
            class: `task-chip st-${task.status}`,
            role: 'listitem',
            title: `#${task.index + 1} · ${statusLabel(task.status)}${
              task.error?.message ? `：${task.error.message}` : ''
            } · ${artist}${sampleNote} · seed ${task.seed ?? '—'}`,
          },
          String(task.index + 1).padStart(2, '0'),
        ),
      );
    }
    return strip;
  }

  /** 随机抽签的预抽结果：开始后、发送前就能看到每张会抽到谁。 */
  function buildDrawLine(tasks) {
    const drawn = tasks.filter((task) => String(task.artistSource ?? '').startsWith('random:'));
    if (drawn.length === 0) return null;
    return h(
      'div',
      { class: 'q-artists', 'aria-label': '随机抽签预抽结果' },
      '预抽画师：',
      drawn
        .map((task) => `${String(task.index + 1).padStart(2, '0')} ${task.artistText || '（空）'}`)
        .join(' · '),
    );
  }

  function buildWardrobeDrawLine(tasks) {
    const wardrobes = new Map((app.state.library?.wardrobes ?? []).map((item) => [item.id, item.name]));
    const drawn = [];
    for (const task of tasks) {
      const randomNames = (task.characterSlots ?? [])
        .map((slot) => String(slot.wardrobeSource ?? '').startsWith('random:')
          ? wardrobes.get(slot.wardrobeIds?.[0]) ?? slot.wardrobeIds?.[0]
          : null)
        .filter(Boolean);
      if (randomNames.length > 0) {
        drawn.push(`${String(task.index + 1).padStart(2, '0')} ${randomNames.join(' / ')}`);
      }
    }
    if (drawn.length === 0) return null;
    return h('div', { class: 'q-artists', 'aria-label': '随机衣柜预抽结果' }, '预抽衣柜：', drawn.join(' · '));
  }

  function lastErrorMessage(tasks) {
    const failedTask = tasks.find((task) => task.error?.message);
    if (!failedTask) return '';
    const correlation = failedTask.error?.correlationId
      ? `（correlation ${failedTask.error.correlationId}）`
      : '';
    return `${failedTask.error.message}${correlation}`;
  }

  function noteOf(tasks, snapshot) {
    const batch = app.state.batch;
    const failed = tasks.filter((task) => task.status === 'failed').length;
    const unknown = tasks.filter((task) => task.status === 'unknown').length;
    const detail = lastErrorMessage(tasks);

    if (batch?.pauseReason && PAUSE_TEXT[batch.pauseReason]) {
      const isBad = ['auth', 'payment', 'forbidden', 'bad_request', 'storage'].includes(batch.pauseReason);
      const base = PAUSE_TEXT[batch.pauseReason];
      const showDetail = detail && !['user', 'user_stop', 'interrupted', 'retry', 'manual'].includes(batch.pauseReason);
      return { text: showDetail ? `${base}：${detail}` : base, cls: isBad ? 'is-bad' : 'is-warn' };
    }
    if (unknown > 0) {
      return {
        text: `${unknown} 张状态不明：不会自动重发，单独重跑前请确认可能重复扣费${detail ? `。最后一条：${detail}` : ''}`,
        cls: 'is-warn',
      };
    }
    if (failed > 0) {
      return {
        text: `${failed} 张失败：可以「只重试失败项」，unknown 不参与${detail ? `。最后一条：${detail}` : ''}`,
        cls: 'is-bad',
      };
    }
    if (snapshot?.running) {
      return {
        text: `同一时间只有 1 个请求在途；每张落库后等待 ${batch?.shared?.intervalMode === 'random' ? '1–5 秒' : `${batch?.shared?.intervalSec ?? 2} 秒`}`,
        cls: '',
      };
    }
    return { text: '', cls: '' };
  }

  function render() {
    clear(root);
    startTicker();

    const snapshot = state();
    const tasks = snapshot?.tasks ?? app.state.tasks ?? [];
    const total = tasks.length;
    const resolved = resolvedCount(tasks);
    const failed = tasks.filter((task) => task.status === 'failed').length;
    const running = Boolean(snapshot?.running);
    const status = statusOf(snapshot);
    const percent = total === 0 ? 0 : Math.round((resolved / total) * 100);
    const live = status.cls === 'is-live';

    const controls = h(
      'div',
      { class: 'q-actions' },
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          disabled: !running,
          onclick: () => app.actions.pauseQueue(),
        },
        '暂停',
      ),
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          disabled: !running,
          onclick: () => app.actions.stopQueue(),
        },
        '停止',
      ),
      failed > 0 && !running
        ? h(
            'button',
            {
              class: 'btn ghost small',
              type: 'button',
              onclick: () => app.actions.retryFailed(),
            },
            `重试失败 ${failed}`,
          )
        : null,
      snapshot?.mode === 'manual' && !running
        ? h(
            'button',
            {
              class: 'btn ghost small',
              type: 'button',
              disabled: !tasks.some((task) => task.status === 'queued'),
              onclick: () => app.actions.advanceOne(),
            },
            '手动一张',
          )
        : null,
    );

    const note = noteOf(tasks, snapshot);

    root.appendChild(
      h(
        'div',
        { class: 'q-row' },
        h('span', { class: `q-status ${status.cls}`.trim() }, h('span', { class: 'dot' }), status.label),
        h('span', { class: 'q-count' }, `${resolved} / ${total}`),
        h('div', { class: `q-progress ${live ? 'is-live' : ''}`.trim() }, h('b', { style: { width: `${percent}%` } })),
        h('span', { class: 'q-next', 'data-role': 'next' }, ''),
        controls,
      ),
    );

    if (total > 0) root.appendChild(buildChips(tasks));

    const draws = total > 0 ? buildDrawLine(tasks) : null;
    if (draws) root.appendChild(draws);

    const wardrobeDraws = total > 0 ? buildWardrobeDrawLine(tasks) : null;
    if (wardrobeDraws) root.appendChild(wardrobeDraws);

    if (note.text) {
      root.appendChild(h('div', { class: `queue-note ${note.cls}`.trim() }, note.text));
    }
  }

  return { el: root, render };
}
