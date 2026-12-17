/**
 * 工作台左栏：批次 + 组列表。
 *
 * 组是“选择 + 摘要”，编辑在右栏（params.js）。这样中栏的画面永远是主角，
 * 左栏只回答“这一批有哪几组、多少张”。
 */

import { h, clear, icon, ICONS, statusLabel } from './dom.js';
import { openContextMenu } from './context-menu.js';
import { LIMITS } from '../config/models.js';
import { countImages, samplesPerRequest } from '../queue/plan.js';

export function createBatchView(app) {
  const root = h('div', { class: 'panel batch-panel' });
  let batchDeleteMode = false;
  const selectedBatchIds = new Set();

  /**
   * 组行的操作菜单（2026-12-11）：右键组行、或点行上的复制按钮都走这里。
   * 三个复制口径 + 一个「复制为新组」，复制结果由 `app.actions.copyGroup()` 落到剪贴板。
   */
  function openGroupMenu(group, trigger, point) {
    const groups = app.state.batch?.groups ?? [];
    const index = groups.findIndex((item) => item.id === group.id);
    const letter = String.fromCharCode(65 + Math.max(0, index));
    const locked = Boolean(app.state.engineRunning);
    openContextMenu({
      x: point?.x ?? 0,
      y: point?.y ?? 0,
      title: `${letter} 组`,
      trigger,
      items: [
        {
          label: '复制正向提示词',
          hint: '含画师串',
          onSelect: () => app.actions.copyGroup(group.id, 'positive'),
        },
        {
          label: '复制负向提示词',
          hint: '不含 UC 前缀',
          onSelect: () => app.actions.copyGroup(group.id, 'negative'),
        },
        {
          label: '复制整组提示词',
          hint: '正向 + 负向',
          onSelect: () => app.actions.copyGroup(group.id, 'both'),
        },
        { divider: true },
        {
          label: '复制为新组',
          hint: locked ? '运行中不能改组' : `排在 ${letter} 组后面`,
          disabled: locked,
          onSelect: () => app.actions.duplicateGroup(group.id),
        },
      ],
    });
  }

  /** 按钮弹出的菜单，锚在按钮左下角；别让菜单盖住按钮本身。 */
  function pointFromElement(el) {
    const rect = el?.getBoundingClientRect?.();
    if (!rect) return { x: 0, y: 0 };
    return { x: rect.left, y: rect.bottom + 6 };
  }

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
          class: 'btn ghost small',
          type: 'button',
          title: locked ? '运行中不能删除批次，先停止' : '选择多个批次删除',
          disabled: locked,
          onclick: () => {
            batchDeleteMode = !batchDeleteMode;
            selectedBatchIds.clear();
            render();
          },
        },
        batchDeleteMode ? '取消批量删除' : '批量删除',
      ),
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
    const picker = h(
      'button',
      {
        class: 'batch-picker',
        type: 'button',
        title: locked ? '运行中不能切换批次，先停止' : '切换历史批次',
        'aria-label': '切换历史批次',
        disabled: locked,
        'aria-haspopup': 'menu',
        onclick: (event) => {
          const target = event.currentTarget;
          openContextMenu({
            x: target.getBoundingClientRect().left,
            y: target.getBoundingClientRect().bottom + 6,
            title: '切换批次',
            trigger: target,
            items: batches.map((item) => ({
              label: item.name || '未命名批次',
              hint: `${statusLabel(item.id === batch.id ? batch.status : item.status)}${item.id === batch.id ? ' · 当前' : ''}`,
              onSelect: () => app.actions.switchBatch(item.id),
            })),
          });
        },
      },
      h('span', {}, `${batch.name || '未命名批次'} · ${statusLabel(batch.status)}`),
      icon(ICONS.chevronDown, { size: 14 }),
    );
    body.appendChild(h('div', { class: 'batch-switch' }, picker));

    if (batchDeleteMode) {
      const picker = h('div', { class: 'stack batch-delete-picker' });
      for (const item of batches) {
        const checkbox = h('input', {
          type: 'checkbox',
          checked: selectedBatchIds.has(item.id),
          'aria-label': `选择批次 ${item.name || '未命名'}`,
          onchange: (event) => {
            if (event.target.checked) selectedBatchIds.add(item.id);
            else selectedBatchIds.delete(item.id);
            render();
          },
        });
        picker.appendChild(
          h('label', { class: 'check-row' }, checkbox, h('span', {}, `${item.name || '未命名'} · ${statusLabel(item.id === batch.id ? batch.status : item.status)}`)),
        );
      }
      picker.appendChild(
        h(
          'button',
          {
            class: 'btn danger small',
            type: 'button',
            disabled: selectedBatchIds.size === 0,
            onclick: async () => {
              const ids = [...selectedBatchIds];
              batchDeleteMode = false;
              selectedBatchIds.clear();
              await app.actions.deleteBatches(ids);
            },
          },
          `删除所选（${selectedBatchIds.size}）`,
        ),
      );
      body.appendChild(picker);
    }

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
            // 键盘等价于右键：菜单键 / Shift+F10 打开操作菜单。
            if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
              event.preventDefault();
              openGroupMenu(group, event.currentTarget, pointFromElement(event.currentTarget));
            }
          },
          oncontextmenu: (event) => {
            event.preventDefault();
            openGroupMenu(group, event.currentTarget, { x: event.clientX, y: event.clientY });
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
            class: 'icon-btn group-copy',
            type: 'button',
            'aria-label': `复制 ${letter} 组`,
            title: '复制提示词 / 复制为新组（也可以右键这一行）',
            onclick: (event) => {
              event.stopPropagation();
              openGroupMenu(group, event.currentTarget, pointFromElement(event.currentTarget));
            },
          },
          icon(ICONS.copy, { size: 14 }),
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
