/**
 * 库页：画师串 / 角色 / 衣柜 / 固定标签。
 *
 * 参考稿的“新增面板 + 搜索 + 卡片网格”；封面是名称首字的渐变牌，不冒充作品图。
 */

import { h, clear, field, icon, ICONS, formatDate } from './dom.js';
import { openModal, toast } from './shell.js';
import { createArtistAnalysis } from './artist-analysis.js';
import { WARDROBE_GENDER_LABELS } from '../config/wardrobes.js';
import {
  LIBRARY_TYPES,
  LIBRARY_TYPE_LABELS,
  libraryExportFileName,
  parseLibraryPayload,
  serializeLibraryExport,
} from '../data/library-transfer.js';

const TABS = [
  { id: 'artists', label: '画师串', store: 'artists' },
  { id: 'characters', label: '角色', store: 'characters' },
  { id: 'wardrobes', label: '衣柜', store: 'wardrobes' },
  { id: 'fragments', label: '固定标签', store: 'fragments' },
];

function hashHue(value) {
  let hash = 0;
  const text = String(value ?? '');
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(hash) % 360;
}

function tagList(item) {
  return [
    ...(Array.isArray(item.tags) ? item.tags : []),
    ...(Array.isArray(item.bodyTags) ? item.bodyTags : []),
  ];
}

function summaryOf(item) {
  if (typeof item.text === 'string' && item.text.trim()) return item.text;
  if (Array.isArray(item.bodyTags) && item.bodyTags.length > 0) {
    return item.bodyTags.join(', ') + (item.defaultNegative ? ` ｜ 负向 ${item.defaultNegative}` : '');
  }
  if (Array.isArray(item.tags) && item.tags.length > 0) return item.tags.join(', ');
  return '（空）';
}

function noteOf(item) {
  if (typeof item.notes === 'string' && item.notes.trim()) return item.notes;
  if (typeof item.defaultNegative === 'string' && item.defaultNegative.trim()) return `默认负向：${item.defaultNegative}`;
  if (Array.isArray(item.tags) && item.tags.length > 0) return `${item.tags.length} 个标签`;
  return '';
}

export function createLibraryView(app) {
  const root = h('div', { class: 'library-page' });
  let tab = 'artists';
  let editingId = null;
  let search = '';
  let filter = 'all';

  function listFor(type = tab) {
    return app.state.library[type] ?? [];
  }

  function editingItem() {
    return editingId ? listFor().find((item) => item.id === editingId) ?? null : null;
  }

  function visibleItems() {
    const needle = search.trim().toLowerCase();
    return listFor().filter((item) => {
      if (filter === 'recent') {
        const stamp = item.createdAt ?? item.updatedAt ?? 0;
        if (Date.now() - stamp > 7 * 24 * 3600 * 1000) return false;
      }
      if (!needle) return true;
      const hay = `${item.name ?? ''} ${summaryOf(item)} ${noteOf(item)} ${tagList(item).join(' ')}`.toLowerCase();
      return hay.includes(needle);
    });
  }

  function buildTabs() {
    const bar = h('div', { class: 'lib-tabs', role: 'tablist' });
    for (const item of TABS) {
      bar.appendChild(
        h(
          'button',
          {
            type: 'button',
            role: 'tab',
            class: tab === item.id ? 'is-on' : '',
            'aria-selected': tab === item.id ? 'true' : 'false',
            onclick: () => {
              tab = item.id;
              editingId = null;
              search = '';
              filter = 'all';
              render();
            },
          },
          `${item.label}（${listFor(item.id).length}）`,
        ),
      );
    }
    return bar;
  }

  function parseList(value) {
    return String(value ?? '')
      .split(/[,\n]/)
      .map((part) => part.trim())
      .filter(Boolean);
  }

  function buildForm() {
    const item = editingItem();
    const isEdit = Boolean(item);
    const label = TABS.find((entry) => entry.id === tab)?.label ?? '';
    const name = h('input', { type: 'text', value: item?.name ?? '', placeholder: '名称' });
    const notes = h('textarea', { rows: 2, placeholder: '备注（可选）' }, item?.notes ?? '');

    const parts = [];
    let collect;

    if (tab === 'artists') {
      const text = h('textarea', { rows: 4, placeholder: 'artist:xxx, style:yyy' }, item?.text ?? '');
      const tags = h('input', { type: 'text', value: (item?.tags ?? []).join(', '), placeholder: '标签，逗号分隔' });
      const analysis = createArtistAnalysis(() => text.value);
      text.addEventListener('input', () => analysis.render());
      parts.push(
        field('名称', name, '留空会取正文前 24 字'),
        field('正文', text, '只作为正向 prompt 前缀插入，不改正文与负向。'),
        field('只读解析', analysis.el, '顺序 / 权重 / 重复 / 警告；不会回写正文。'),
        field('标签', tags),
        field('备注', notes),
      );
      collect = () => ({ id: item?.id, name: name.value, text: text.value, tags: parseList(tags.value), notes: notes.value });
    } else if (tab === 'characters') {
      const bodyTags = h('textarea', { rows: 3, placeholder: '1girl, short hair, red eyes' }, (item?.bodyTags ?? []).join(', '));
      const negative = h('input', { type: 'text', value: item?.defaultNegative ?? '', placeholder: '角色默认负向（可选）' });
      parts.push(
        field('名称', name, '例如：凛'),
        field('本体标签', bodyTags, '组合顺序：本体 → 衣柜 → 固定标签。'),
        field('默认负向', negative, '只进这个角色的 char_caption，不参与整图 UC。'),
        field('备注', notes),
      );
      collect = () => ({
        id: item?.id,
        name: name.value,
        bodyTags: parseList(bodyTags.value),
        defaultNegative: negative.value,
        notes: notes.value,
      });
    } else {
      const tags = h('textarea', { rows: 3, placeholder: '标签，逗号或换行分隔' }, (item?.tags ?? []).join(', '));
      const gender = tab === 'wardrobes'
        ? h('select', {}, ...Object.entries(WARDROBE_GENDER_LABELS).map(([value, label]) =>
            h('option', { value, selected: (item?.gender ?? 'unisex') === value }, label),
          ))
        : null;
      parts.push(
        field('名称', name),
        ...(gender ? [field('分类', gender, '只用于衣柜分类与随机筛选，不代表角色性别。')] : []),
        field('标签', tags),
        field('备注', notes),
      );
      collect = () => ({
        id: item?.id,
        name: name.value,
        ...(gender ? { gender: gender.value } : {}),
        tags: parseList(tags.value),
        notes: notes.value,
      });
    }

    return h(
      'section',
      { class: 'panel lib-form' },
      h(
        'div',
        { class: 'panel-head' },
        h('h2', { class: 'panel-title' }, isEdit ? `编辑${label}` : `新增${label}`),
        h('div', { class: 'spacer' }),
        isEdit
          ? h(
              'button',
              { class: 'btn ghost small', type: 'button', onclick: () => { editingId = null; render(); } },
              '取消',
            )
          : null,
      ),
      h(
        'div',
        { class: 'panel-body' },
        ...parts,
        h(
          'div',
          { class: 'btn-row', style: { display: 'flex', gap: '8px' } },
          h(
            'button',
            {
              class: 'btn pri',
              type: 'button',
              onclick: async () => {
                const payload = collect();
                if (!payload.name.trim() && !summaryOf(payload).replace('（空）', '').trim()) {
                  toast('名称和内容至少填一项');
                  return;
                }
                await app.actions.saveLibraryItem(tab, payload);
                editingId = null;
                toast(isEdit ? '已保存' : '已新增');
                render();
              },
            },
            isEdit ? '保存' : '保存到库',
          ),
        ),
      ),
    );
  }

  function buildCard(item) {
    const hue = hashHue(item.name || item.id);
    const genderNote = tab === 'wardrobes' ? ` · ${WARDROBE_GENDER_LABELS[item.gender ?? 'unisex'] ?? '中性'}` : '';
    const cover = h(
      'div',
      {
        class: 'lib-cover',
        style: {
          background: `linear-gradient(135deg, hsl(${hue} 82% 78%), hsl(${(hue + 42) % 360} 68% 58%))`,
        },
        'aria-hidden': 'true',
      },
      (item.name ?? '?').slice(0, 1).toUpperCase(),
    );

    const actions = h('div', { class: 'lib-actions' });
    if (tab === 'artists') {
      actions.appendChild(
        h(
          'button',
          {
            class: 'btn pri small',
            type: 'button',
            onclick: () => app.actions.insertArtist(item),
          },
          '用于本组',
        ),
      );
    }
    actions.appendChild(
      h(
        'button',
        { class: 'btn ghost small', type: 'button', onclick: () => { editingId = item.id; render(); } },
        '编辑',
      ),
    );
    actions.appendChild(
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          onclick: async () => {
            const ok = await openModal({
              title: `删除「${item.name}」？`,
              body: '只删本地库条目；已经生成的结果保存的是当时的快照文本，不会变。',
              confirmLabel: '删除',
              danger: true,
            });
            if (!ok) return;
            await app.actions.deleteLibraryItem(tab, item.id);
            if (editingId === item.id) editingId = null;
            toast('已删除');
            render();
          },
        },
        '删除',
      ),
    );

    return h(
      'article',
      { class: 'lib-card' },
      h(
        'div',
        { class: 'lib-card-top' },
        cover,
        h('div', { class: 'lib-name' }, h('h3', {}, item.name || '未命名'), h('p', {}, `${noteOf(item) || '—'}${genderNote}`)),
      ),
      h('p', { class: 'lib-sum' }, summaryOf(item)),
      h('div', { class: 'lib-actions', style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } }, actions),
      h('div', { class: 'hint' }, formatDate(item.updatedAt ?? item.createdAt)),
    );
  }

  function buildResults() {
    const items = visibleItems();
    const slot = h('div', { class: 'lib-results' });

    const searchInput = h('input', {
      class: 'lib-search',
      type: 'search',
      value: search,
      placeholder: '搜索名称 / 正文 / 标签',
      'aria-label': '搜索库',
      oninput: (event) => {
        search = event.target.value;
        grid.replaceChildren();
        const next = visibleItems();
        if (next.length === 0) grid.appendChild(h('div', { class: 'lib-empty' }, '没有匹配的条目'));
        else for (const item of next) grid.appendChild(buildCard(item));
      },
    });

    const filterSelect = h(
      'select',
      {
        class: 'lib-filter',
        'aria-label': '筛选',
        onchange: (event) => {
          filter = event.target.value;
          render();
        },
      },
      h('option', { value: 'all', selected: filter === 'all' }, '全部'),
      h('option', { value: 'recent', selected: filter === 'recent' }, '最近 7 天'),
    );

    slot.appendChild(
      h(
        'div',
        { class: 'lib-toolbar' },
        searchInput,
        filterSelect,
        h('div', { class: 'spacer' }),
        h('span', { class: 'hint' }, `共 ${items.length} 条`),
      ),
    );

    const grid = h('div', { class: 'lib-grid' });
    if (items.length === 0) {
      grid.appendChild(h('div', { class: 'lib-empty' }, '这个库还是空的。用左边表单加一条。'));
    } else {
      for (const item of items) grid.appendChild(buildCard(item));
    }
    slot.appendChild(grid);
    return slot;
  }

  function downloadJson(text, name) {
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function exportLibrary() {
    const library = app.state.library ?? {};
    const total = LIBRARY_TYPES.reduce((n, type) => n + (Array.isArray(library[type]) ? library[type].length : 0), 0);
    if (total === 0) {
      toast('库里还没有可导出的条目');
      return;
    }
    const name = libraryExportFileName();
    downloadJson(serializeLibraryExport(library), name);
    toast(`已导出 ${name}：共 ${total} 条（四类库全部）；导入时按 id / 内容去重`);
  }

  function summarizeImport(result) {
    const addedDetail = LIBRARY_TYPES.filter((type) => result[type]?.added > 0)
      .map((type) => `${LIBRARY_TYPE_LABELS[type]} ${result[type].added}`)
      .join('、');
    const parts = [];
    if (result.added > 0) parts.push(`已导入 ${result.added} 条${addedDetail ? `（${addedDetail}）` : ''}`);
    else parts.push('没有新增条目');
    if (result.skipped > 0) parts.push(`跳过重复 ${result.skipped} 条`);
    if (result.invalid > 0) parts.push(`跳过无法识别 ${result.invalid} 条`);
    return parts.join('，');
  }

  function buildTransferControls() {
    const input = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      input.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        const payload = parseLibraryPayload(parsed, { fallbackType: tab });
        const total = LIBRARY_TYPES.reduce((n, type) => n + payload[type].length, 0);
        if (total === 0) {
          toast('没有找到可导入的库数组（artists / characters / wardrobes / fragments）');
          return;
        }
        const result = await app.actions.importLibrary(payload);
        toast(summarizeImport(result));
      } catch (error) {
        toast(`导入失败：${error?.message ?? error}`);
      }
    });
    return h(
      'div',
      { class: 'lib-import' },
      input,
      h('button', { class: 'btn ghost small', type: 'button', onclick: exportLibrary }, '导出 JSON'),
      h('button', { class: 'btn ghost small', type: 'button', onclick: () => input.click() }, '导入 JSON'),
      h('span', { class: 'hint' }, '导出四类库；导入按 id / 内容去重，不覆盖已有条目。'),
    );
  }

  function render() {
    clear(root);
    const inner = h('div', { class: 'library-inner' });

    inner.appendChild(
      h(
        'div',
        { class: 'lib-head' },
        h('h1', { class: 'lib-title' }, '库'),
        buildTabs(),
        h('div', { class: 'spacer' }),
        buildTransferControls(),
        h('span', { class: 'hint' }, '画师串、角色、衣柜与固定标签都只存在本地。'),
      ),
    );

    inner.appendChild(
      h(
        'div',
        { class: 'lib-layout' },
        buildForm(),
        buildResults(),
      ),
    );

    inner.appendChild(
      h(
        'p',
        { class: 'hint', style: { padding: '0 4px' } },
        tab === 'artists'
          ? '画师串只作为正向 prompt 前缀；多条从库选择时按张轮换，每张结果记录实际用的那条。'
          : tab === 'characters'
            ? '角色 = 本体标签 + 默认负向；组里的槽位再叠加衣柜与固定标签。'
            : '衣柜与固定标签是可复用的标签集合，只在角色槽位里组合。',
      ),
    );

    root.appendChild(inner);
  }

  return { el: root, render };
}
