/**
 * 工作台左栏：批次 + 组列表。
 *
 * 组是“选择 + 摘要”，编辑在右栏（params.js）。这样中栏的画面永远是主角，
 * 左栏只回答“这一批有哪几组、多少张”。
 */

import { h, clear, icon, ICONS, statusLabel } from './dom.js';
import { LIMITS } from '../config/models.js';
import { countImages, samplesPerRequest } from '../queue/plan.js';

export function createBatchView(app) {
  const root = h('div', { class: 'panel batch-panel' });

  function totalOf(batch) {
    return batch.groups.reduce((sum, group) => sum + (Number(group.count) || 0), 0);
  }

  function artistLabel(group) {
    if (group.artistMode === 'none') return '无画师串';
    if (group.artistMode === 'library' || group.artistMode === 'random') {
      const names = (group.artistIds ?? [])
        .map((id) => app.state.library.artists.find((artist) => artist.id === id)?.name)
        .filter(Boolean);
      if (group.artistMode === 'random') {
        return names.length > 0 ? `随机：${names.join(' / ')}` : '随机（池为空）';
      }
      return names.length > 0 ? names.join(' / ') : '未选库';
    }
    return (group.artistText ?? '').trim() || '未填画师串';
  }

  function buildHead(batch) {
    const locked = Boolean(app.state.engineRunning);
    return h(
      'div',
      { class: 'panel-head' },
      h('h2', { class: 'panel-title' }, '批次'),
      h('div', { class: 'spacer' }),
      h(
        'button',
        {
          class: 'icon-btn',
          type: 'button',
          title: locked ? '运行中不能删除批次，先停止' : '删除当前批次（结果图保留）',
          'aria-label': '删除当前批次',
          disabled: locked,
          onclick: () => app.actions.deleteBatch(),
        },
        icon(ICONS.trash, { size: 14 }),
      ),
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          title: locked ? '运行中不能新建批次，先停止' : '新建批次',
          disabled: locked,
          onclick: () => app.actions.newBatch(),
        },
        icon(ICONS.plus, { size: 13 }),
        '新建',
      ),
    );
  }

  function buildBody(batch) {
    const body = h('div', { class: 'batch-body' });
    const locked = Boolean(app.state.engineRunning);

    const nameInput = h('input', {
      type: 'text',
      value: batch.name ?? '',
      placeholder: '批次名称',
      'aria-label': '批次名称',
      oninput: (event) => {
        batch.name = event.target.value;
        app.actions.scheduleDraftSave();
      },
    });
    body.appendChild(h('div', { class: 'batch-name' }, nameInput));

    const batches = app.state.batches?.length ? app.state.batches : [batch];
    const select = h(
      'select',
      {
        class: 'batch-select',
        title: locked ? '运行中不能切换批次，先停止' : '切换历史批次',
        'aria-label': '切换历史批次',
        disabled: locked,
        onchange: (event) => app.actions.switchBatch(event.target.value),
      },
      batches.map((item) =>
        h(
          'option',
          { value: item.id, selected: item.id === batch.id },
          `${item.name || '未命名'} · ${statusLabel(item.id === batch.id ? batch.status : item.status)}`,
        ),
      ),
    );
    body.appendChild(h('div', { class: 'batch-switch' }, select));

    const total = countImages(batch);
    const requests = totalOf(batch);
    const samples = samplesPerRequest(batch.shared);
    const over = total > LIMITS.maxImages;
    body.appendChild(
      h(
        'div',
        { class: 'batch-stats' },
        h('b', {}, String(batch.groups.length)),
        '组',
        h('span', { class: 'dot-sep' }, '·'),
        h('b', {}, String(total)),
        '张',
        h('span', { class: 'muted' }, samples > 1 ? `/ ${LIMITS.maxImages}（${requests} 请求 × ${samples}）` : `/ ${LIMITS.maxImages}`),
        over ? h('span', { class: 'error-text' }, '超出上限') : null,
      ),
    );

    const list = h('div', { class: 'group-list' });
    const selectedId = app.state.selectedGroupId ?? batch.groups[0]?.id ?? null;

    batch.groups.forEach((group, index) => {
      const letter = String.fromCharCode(65 + index);
      const selected = group.id === selectedId;

      const row = h(
        'div',
        {
          class: `group-row ${selected ? 'is-on' : ''}`.trim(),
          role: 'button',
          tabindex: '0',
          'aria-pressed': selected ? 'true' : 'false',
          'aria-label': `${letter} 组，${group.count ?? 1} 张`,
          onclick: () => app.actions.selectGroup(group.id),
          onkeydown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault();
              app.actions.selectGroup(group.id);
            }
          },
        },
        h('span', { class: 'group-letter' }, letter),
        h(
          'span',
          { class: 'group-main' },
          h(
            'span',
            { class: `group-prompt ${group.prompt?.trim() ? '' : 'is-empty'}`.trim() },
            group.prompt?.trim() || '未填写 prompt',
          ),
          h(
            'span',
            { class: 'group-meta' },
            h('span', { class: 'mono' }, `×${group.count ?? 1}`),
            h('span', { class: 'dot-sep' }, '·'),
            h('span', { class: 'tag-inline', title: artistLabel(group) }, artistLabel(group)),
            (group.characterSlots?.length ?? 0) > 0
              ? h('span', { class: 'dot-sep' }, '·')
              : null,
            (group.characterSlots?.length ?? 0) > 0
              ? h('span', {}, `角色 ${group.characterSlots.length}`)
              : null,
          ),
        ),
        h(
          'button',
          {
            class: 'icon-btn group-del',
            type: 'button',
            disabled: locked,
            'aria-label': `删除 ${letter} 组`,
            title: locked ? '运行中不能删组，先停止' : '删除这一组',
            onclick: (event) => {
              event.stopPropagation();
              app.actions.removeGroup(group.id);
            },
          },
          icon(ICONS.trash, { size: 14 }),
        ),
      );
      list.appendChild(row);
    });

    if (batch.groups.length === 0) {
      list.appendChild(h('div', { class: 'empty' }, '还没有组。加一组，写第一条 prompt。'));
    }

    body.appendChild(list);

    body.appendChild(
      h(
        'button',
        {
          class: 'add-group',
          type: 'button',
          disabled: locked || batch.groups.length >= LIMITS.maxGroups,
          onclick: () => app.actions.addGroup(),
        },
        `+ 添加一组（${batch.groups.length}/${LIMITS.maxGroups}）`,
      ),
    );

    return body;
  }

  function buildFoot(batch) {
    return h(
      'div',
      { class: 'batch-foot' },
      h('span', { class: 'pill' }, statusLabel(batch.status)),
      h('div', { class: 'spacer' }),
      h('span', {}, '点组编辑 prompt / 角色'),
    );
  }

  function render() {
    const batch = app.state.batch;
    clear(root);
    if (!batch) {
      root.appendChild(h('div', { class: 'panel-body' }, h('div', { class: 'empty' }, '正在读取本地批次…')));
      return;
    }
    root.appendChild(buildHead(batch));
    root.appendChild(buildBody(batch));
    root.appendChild(buildFoot(batch));
  }

  return { el: root, render };
}
