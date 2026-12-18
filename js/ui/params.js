/**
 * 工作台右栏：本组编辑 + 共用参数。
 *
 * 视觉上是参考稿的“提示词与参数”栏，产品上保留我们的真实模型：
 * 组（prompt / 负向 / 画师 / 角色槽）与整批共用参数（模型 / 尺寸 / 步数 / 质量 / UC / seed / 间隔）。
 */

import { h, clear, icon, ICONS, selectEl, helpTip } from './dom.js';
import {
  getModel,
  listModels,
  samplersFor,
  qualityPresetsFor,
  ucPresetsFor,
  SIZE_PRESETS,
  LIMITS,
  hasEffort,
  effortLevelOf,
  MODEL_MODES,
  MODEL_MODE_LABELS,
  CFG_RESCALE,
  effortModelFor,
  EFFORT_LEVELS,
  EFFORT_LABELS,
  EFFORT_TOOLTIP,
} from '../config/models.js';
import { validateShared, sharedWarnings, composePositiveText } from '../api/payload.js';
import { billingHint } from '../config/billing.js';
import { artistPool, samplesPerRequest, countImages } from '../queue/plan.js';
import { createArtistAnalysis } from './artist-analysis.js';
import { createPromptHighlight } from './prompt-highlight.js';
import { createPromptHistory } from './prompt-history.js';
import { promptLibraryFor, insertPromptSnippet } from '../config/prompt-library.js';
import { openContextMenu, isContextMenuOpen } from './context-menu.js';
import { toast } from './shell.js';
import { HELP, ucHelpFor, qualityHelpFor } from '../config/help.js';
import { WARDROBE_FILTER_LABELS } from '../config/wardrobes.js';
import { IMG2IMG, clampImg2ImgValue } from '../config/img2img.js';
import { INPAINT, clampInpaintStrength } from '../config/inpaint.js';
import {
  PRECISE_REFERENCE_TYPES,
  clampPreciseReferenceValue,
  preciseReferenceSupport,
  preciseReferenceTypeFor,
} from '../config/precise-reference.js';
import { clampVibeValue, vibeTransferSupport } from '../config/vibe.js';

const QUALITY_LABELS = { standard: 'Standard', light: 'Light', none: 'None' };
const UC_LABELS = { heavy: 'Heavy', light: 'Light', furryFocus: 'Furry Focus', humanFocus: 'Human Focus', none: 'None' };
const ARTIST_MODE_LABELS = {
  none: '不加（直接写正向）',
  manual: '手动输入',
  library: '从库选择',
  random: '随机抽签',
};
const GRID = [0.1, 0.3, 0.5, 0.7, 0.9];
const GRID_LETTERS = ['A', 'B', 'C', 'D', 'E'];

/** 字段标题 + ⓘ：鼠标悬停、键盘 focus、触摸点按都能看解释。 */
function fieldLabel(name, helpText) {
  return h('div', { class: 'field-label' }, name, helpTip(helpText, { label: name }));
}

function gridOptions() {
  const options = [{ value: '', label: '自动位置' }];
  for (let row = 0; row < GRID.length; row += 1) {
    for (let col = 0; col < GRID.length; col += 1) {
      options.push({ value: `${GRID[col]},${GRID[row]}`, label: `${GRID_LETTERS[col]}${row + 1}` });
    }
  }
  return options;
}

function clipText(value, max = 16) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export function createParamsView(app) {
  const root = h('div', { class: 'panel params-panel' });
  let excerptTimer = null;

  function batch() {
    return app.state.batch;
  }

  function selectedGroup() {
    const b = batch();
    if (!b) return null;
    return b.groups.find((group) => group.id === app.state.selectedGroupId) ?? b.groups[0] ?? null;
  }

  function groupIndex(group) {
    return batch()?.groups.findIndex((item) => item.id === group.id) ?? 0;
  }

  function touchBatch() {
    app.actions.scheduleDraftSave();
    clearTimeout(excerptTimer);
    excerptTimer = setTimeout(() => app.actions.renderBatchView?.(), 250);
  }

  function totalTasks() {
    return (batch()?.groups ?? []).reduce((sum, group) => sum + (Number(group.count) || 0), 0);
  }

  /** 整批结果图张数（请求数 × 每次张数）。 */
  function totalImages() {
    return countImages(batch());
  }

  /* ---------------- 提示词编辑器（§3.7 第 2 项） ---------------- */

  const histories = new Map();
  let historyBatchId = null;
  let sharedPromptHistory = null;

  function historyFor(group, field) {
    const currentBatch = batch();
    if (historyBatchId !== (currentBatch?.id ?? null)) {
      histories.clear();
      sharedPromptHistory = null;
      historyBatchId = currentBatch?.id ?? null;
    }
    const read = () => (field === 'prompt' ? group.prompt ?? '' : group.negative ?? '');
    const key = `${group.id}:${field}`;
    let history = histories.get(key);
    if (!history) {
      history = createPromptHistory(read());
      histories.set(key, history);
    } else if (history.value !== read()) {
      // 文本被外部直接改过（导入 / 恢复）：以当前文本为基准，清掉旧栈，避免撤销到不相关的状态。
      history.reset(read());
    }
    return history;
  }

  function sharedPromptHistoryFor(shared) {
    const value = typeof shared?.promptPrefix === 'string' ? shared.promptPrefix : '';
    if (!sharedPromptHistory) sharedPromptHistory = createPromptHistory(value);
    else if (sharedPromptHistory.value !== value) sharedPromptHistory.reset(value);
    return sharedPromptHistory;
  }

  function buildPromptField(group, { field, title, placeholder, rows, afterChange }) {
    const isPrompt = field === 'prompt';
    const readValue = () => (isPrompt ? group.prompt ?? '' : group.negative ?? '');
    const writeValue = (text) => {
      if (isPrompt) group.prompt = text;
      else group.negative = text;
    };
    const history = historyFor(group, field);
    const highlight = createPromptHighlight(readValue);
    let fullSync = null;

    const textarea = h('textarea', { rows, placeholder, 'aria-label': title });
    textarea.value = history.value;

    const count = h('span', { class: 'prompt-count' });
    const undoBtn = h('button', { class: 'btn ghost small', type: 'button', title: '撤销（Ctrl+Z）', onclick: () => applyUndo() }, '撤销');
    const redoBtn = h('button', { class: 'btn ghost small', type: 'button', title: '重做（Ctrl+Shift+Z / Ctrl+Y）', onclick: () => applyRedo() }, '重做');
    const libraryBtn = h('button', { class: 'btn ghost small', type: 'button', title: '从提示词库追加词条', onclick: (event) => openLibraryMenu(event.currentTarget, textarea) }, '提示词库');
    const fullBtn = h('button', { class: 'btn ghost small', type: 'button', title: '全屏编辑', onclick: () => openFullscreen() }, '全屏');
    const resetBtn = h('button', { class: 'btn ghost small', type: 'button', title: '清空当前提示词（可撤销）', onclick: () => resetPrompt() }, '重置');

    function syncMain() {
      if (textarea.value !== history.value) textarea.value = history.value;
      writeValue(history.value);
      highlight.render();
      count.textContent = `${history.value.length} 字`;
      undoBtn.disabled = !history.canUndo();
      redoBtn.disabled = !history.canRedo();
      resetBtn.disabled = history.value.length === 0;
      fullSync?.();
    }

    function commit(next, { coalesce = true } = {}) {
      const before = history.value;
      history.change(next, { coalesce });
      if (history.value === before) return history.value;
      syncMain();
      afterChange?.();
      return history.value;
    }

    function applyUndo() {
      const before = history.value;
      history.undo();
      if (history.value === before) return history.value;
      syncMain();
      afterChange?.();
      return history.value;
    }

    function applyRedo() {
      const before = history.value;
      history.redo();
      if (history.value === before) return history.value;
      syncMain();
      afterChange?.();
      return history.value;
    }

    function resetPrompt() {
      if (history.value.length === 0) return;
      commit('', { coalesce: false });
      toast('已清空提示词，可点「撤销」恢复');
    }

    function handleKeydown(event) {
      if (!(event.ctrlKey || event.metaKey)) return;
      const key = String(event.key ?? '').toLowerCase();
      if (key === 'z') {
        event.preventDefault();
        if (event.shiftKey) applyRedo();
        else applyUndo();
      } else if (key === 'y') {
        event.preventDefault();
        applyRedo();
      }
    }

    function openLibraryMenu(anchor, focusTarget) {
      const polarity = isPrompt ? 'positive' : 'negative';
      const items = promptLibraryFor(polarity).map((snippet) => ({
        label: snippet.name,
        hint: clipText(snippet.text, 16),
        onSelect: () => {
          commit(insertPromptSnippet(history.value, snippet.text), { coalesce: false });
          focusTarget?.focus?.();
        },
      }));

      // 用户自己的固定标签库也出现在同一个菜单里，方便直接追加。
      const fragments = app.state.library?.fragments ?? [];
      items.push({ divider: true });
      let fragmentCount = 0;
      for (const fragment of fragments) {
        const text = (fragment.tags ?? []).join(', ').trim();
        if (!text) continue;
        fragmentCount += 1;
        items.push({
          label: fragment.name || '未命名标签',
          hint: clipText(text, 16),
          onSelect: () => {
            commit(insertPromptSnippet(history.value, text), { coalesce: false });
            focusTarget?.focus?.();
          },
        });
      }
      if (fragmentCount === 0) {
        items.push({ label: '固定标签库为空（去库页添加）', disabled: true, onSelect: () => {} });
      }

      const rect = anchor.getBoundingClientRect();
      openContextMenu({
        x: rect.left,
        y: rect.bottom + 6,
        title: `提示词库 · ${isPrompt ? '正向' : '负向'}（追加到末尾）`,
        items,
        trigger: anchor,
      });
    }

    function openFullscreen() {
      const area = h('textarea', {
        class: 'prompt-full-area',
        rows: 12,
        placeholder,
        'aria-label': `${title}（全屏）`,
      });
      area.value = history.value;
      const fullCount = h('span', { class: 'prompt-count' });
      const fullHighlight = createPromptHighlight(() => history.value);
      const fullUndo = h('button', { class: 'btn ghost small', type: 'button', title: '撤销（Ctrl+Z）', onclick: () => applyUndo() }, '撤销');
      const fullRedo = h('button', { class: 'btn ghost small', type: 'button', title: '重做（Ctrl+Shift+Z / Ctrl+Y）', onclick: () => applyRedo() }, '重做');
      const fullLibrary = h('button', {
        class: 'btn ghost small',
        type: 'button',
        onclick: (event) => openLibraryMenu(event.currentTarget, area),
      }, '提示词库');

      let closed = false;
      let overlay = null;

      function syncFull() {
        if (area.value !== history.value) area.value = history.value;
        fullCount.textContent = `${history.value.length} 字`;
        fullHighlight.render();
        fullUndo.disabled = !history.canUndo();
        fullRedo.disabled = !history.canRedo();
      }
      fullSync = syncFull;

      function close() {
        if (closed) return;
        closed = true;
        document.removeEventListener('keydown', onKey, true);
        overlay.remove();
        fullSync = null;
        textarea.focus?.();
      }

      function onKey(event) {
        // 词条库菜单打开时，Esc / Tab 由菜单自己处理；否则 Esc 会连同全屏一起关掉。
        if (isContextMenuOpen()) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          close();
          return;
        }
        if (event.key !== 'Tab') return;
        const focusable = [...panel.querySelectorAll('button:not([disabled]), textarea, input, select, a[href]')];
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const activeEl = document.activeElement;
        if (event.shiftKey && (activeEl === first || !panel.contains(activeEl))) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (activeEl === last || !panel.contains(activeEl))) {
          event.preventDefault();
          first.focus();
        }
      }

      const panel = h(
        'div',
        { class: 'prompt-full', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${title}（全屏）` },
        h(
          'div',
          { class: 'prompt-full-head' },
          h('h2', {}, title),
          fullCount,
          h('div', { class: 'spacer' }),
          fullUndo,
          fullRedo,
          fullLibrary,
        ),
        area,
        h('div', { class: 'prompt-full-hl' }, fullHighlight.el),
        h(
          'div',
          { class: 'prompt-full-foot' },
          h('span', { class: 'hint' }, '改动即时保存；Esc 关闭；Ctrl+Z / Ctrl+Shift+Z 或 Ctrl+Y 撤销 / 重做'),
          h('div', { class: 'spacer' }),
          h('button', { class: 'btn pri', type: 'button', onclick: () => close() }, '完成'),
        ),
      );
      overlay = h(
        'div',
        {
          class: 'prompt-full-backdrop',
          onclick: (event) => {
            if (event.target === overlay) close();
          },
        },
        panel,
      );

      document.addEventListener('keydown', onKey, true);
      document.body.appendChild(overlay);
      area.addEventListener('input', () => commit(area.value, { coalesce: true }));
      area.addEventListener('keydown', handleKeydown);
      syncFull();
      area.focus();
    }

    textarea.addEventListener('input', (event) => {
      commit(event.target.value, { coalesce: true });
    });
    textarea.addEventListener('keydown', handleKeydown);

    syncMain();

    return h(
      'div',
      { class: 'prompt-editor' },
      h(
        'div',
        { class: 'prompt-editor-head' },
        h('label', { class: 'field-label' }, title),
        h('div', { class: 'spacer' }),
        count,
      ),
      h('div', { class: 'prompt-tools' }, undoBtn, redoBtn, libraryBtn, fullBtn, resetBtn),
      textarea,
      h(
        'details',
        { class: 'hl-details' },
        h('summary', {}, '语法高亮（只读）'),
        highlight.el,
      ),
    );
  }

  /* ---------------- 本组 ---------------- */

  function buildGroupEditor(group) {
    const model = getModel(batch().shared.model);
    const index = groupIndex(group);
    const letter = String.fromCharCode(65 + index);
    const maxSlots = Math.min(4, model.maxCharacters || 0);

    const wrapper = h('div', { class: 'stack', style: { gap: '12px' } });

    wrapper.appendChild(
      h(
        'div',
        { class: 'group-headline' },
        h('span', { class: 'group-letter' }, letter),
        h('b', {}, `${letter} 组`),
        h('span', {}, `第 ${index + 1} / ${batch().groups.length} 组`),
      ),
    );

    wrapper.appendChild(
      buildPromptField(group, {
        field: 'prompt',
        title: '正向提示词',
        placeholder: '正向 prompt。全局词与画师串会作为前缀，质量词自动追加。',
        rows: 5,
        afterChange: touchBatch,
      }),
    );

    wrapper.appendChild(
      h(
        'div',
        { class: 'prompt-group-add' },
        h(
          'button',
          {
            class: 'icon-btn prompt-add-group',
            type: 'button',
            title: '在正向提示词下方新增一组',
            'aria-label': '新增一组提示词',
            onclick: () => app.actions.addGroup(),
          },
          icon(ICONS.plus, { size: 17 }),
        ),
      ),
    );

    wrapper.appendChild(
      buildPromptField(group, {
        field: 'negative',
        title: '负向提示词',
        placeholder: '负向 prompt。UC 前缀会自动拼在前面。',
        rows: 2,
        afterChange: () => app.actions.scheduleDraftSave(),
      }),
    );

    // 张数
    const countValue = h('span', {}, String(group.count ?? 1));
    const stepBy = (delta) => {
      const next = Math.max(1, Math.min(LIMITS.maxPerGroup, (Number(group.count) || 1) + delta));
      group.count = next;
      app.actions.scheduleDraftSave();
      render();
    };
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        h('label', {}, '本组张数'),
        h(
          'div',
          { class: 'range-row' },
          h(
            'div',
            { class: 'stepper' },
            h('button', { type: 'button', 'aria-label': '减少一张', onclick: () => stepBy(-1) }, '−'),
            countValue,
            h('button', { type: 'button', 'aria-label': '增加一张', onclick: () => stepBy(1) }, '+'),
          ),
          h('span', { class: 'hint' }, `1–${LIMITS.maxPerGroup} 张`),
        ),
      ),
    );

    // 画师串
    const libraryArtists = app.state.library.artists ?? [];
    const artistMode = selectEl(
      Object.entries(ARTIST_MODE_LABELS).map(([value, label]) => ({ value, label })),
      group.artistMode ?? 'manual',
      {
        onchange: (event) => {
          group.artistMode = event.target.value;
          if (group.artistMode !== 'library' && group.artistMode !== 'random') {
            group.artistIds = [];
          }
          app.actions.scheduleDraftSave();
          render();
        },
      },
    );
    wrapper.appendChild(
      h('div', { class: 'field' }, fieldLabel('画师串', HELP.artistMode), artistMode),
    );

    if (group.artistMode === 'manual') {
      const artistInput = h('input', {
        type: 'text',
        value: group.artistText ?? '',
        placeholder: 'artist:xxx, style:yyy',
        'aria-label': '画师串正文',
        oninput: (event) => {
          group.artistText = event.target.value;
          analysis.render();
          app.actions.scheduleDraftSave();
        },
      });
      const analysis = createArtistAnalysis(() => group.artistText, { showEmptyHint: false });
      wrapper.appendChild(artistInput);
      wrapper.appendChild(analysis.el);
    } else if (group.artistMode === 'library' || group.artistMode === 'random') {
      const randomMode = group.artistMode === 'random';
      if (libraryArtists.length === 0) {
        wrapper.appendChild(
          h(
            'div',
            { class: 'hint' },
            '画师串库还是空的。',
            h(
              'button',
              { class: 'btn ghost small', type: 'button', style: { marginLeft: '6px' }, onclick: () => app.actions.setView('library') },
              '去添加',
            ),
          ),
        );
      } else {
        const select = h(
          'select',
          {
            multiple: true,
            size: Math.min(3, libraryArtists.length),
            'aria-label': randomMode ? '从库选择抽签池' : '从库选择画师串',
            onchange: (event) => {
              group.artistIds = Array.from(event.target.selectedOptions).map((option) => option.value);
              app.actions.scheduleDraftSave();
              app.actions.renderBatchView?.();
              render();
            },
          },
          libraryArtists.map((artist) =>
            h(
              'option',
              { value: artist.id, selected: (group.artistIds ?? []).includes(artist.id) },
              `${artist.name}${artist.text ? ` · ${artist.text.slice(0, 26)}` : ''}`,
            ),
          ),
        );
        wrapper.appendChild(
          h(
            'div',
            { class: 'field' },
            h('label', {}, randomMode ? '抽签池' : '从库选择'),
            select,
            h(
              'div',
              { class: 'hint' },
              randomMode
                ? '每张独立抽一次；开始前预抽并记录到任务。不勾选会回退为手动并提示。'
                : '选多条时按张轮换。',
            ),
          ),
        );

        const pool = artistPool(group, libraryArtists);
        if (pool.length === 1) {
          wrapper.appendChild(createArtistAnalysis(() => pool[0].text).el);
        } else if (pool.length > 1) {
          const panels = h('div', { class: 'stack', style: { gap: '8px' } });
          for (const artist of pool.slice(0, 3)) {
            panels.appendChild(
              h(
                'div',
                { class: 'stack', style: { gap: '4px' } },
                h('div', { class: 'field-label' }, artist.name || '未命名画师串'),
                createArtistAnalysis(() => artist.text).el,
              ),
            );
          }
          if (pool.length > 3) {
            panels.appendChild(h('div', { class: 'hint' }, `还有 ${pool.length - 3} 条，去库页逐条查看。`));
          }
          wrapper.appendChild(panels);
        }
      }
    }

    // 角色槽
    wrapper.appendChild(h('div', { class: 'field-label', style: { marginTop: '2px' } }, '角色'));

    const { characters, wardrobes, fragments } = app.state.library;
    if (characters.length === 0) {
      wrapper.appendChild(
        h(
          'div',
          { class: 'hint' },
          '角色库为空：角色会以 characterPrompts 发送。',
          h(
            'button',
            { class: 'btn ghost small', type: 'button', style: { marginLeft: '6px' }, onclick: () => app.actions.setView('library') },
            '去添加',
          ),
        ),
      );
    }

    group.characterSlots = group.characterSlots ?? [];
    group.characterSlots.forEach((slot, slotIndex) => {
      const characterSelect = selectEl(
        [{ value: '', label: '— 选择角色 —' }, ...characters.map((item) => ({ value: item.id, label: item.name }))],
        slot.characterId ?? '',
        {
          onchange: (event) => {
            slot.characterId = event.target.value;
            app.actions.scheduleDraftSave();
            app.actions.renderBatchView?.();
          },
        },
      );
      const wardrobeMode = selectEl(
        [
          { value: 'manual', label: '手动衣柜' },
          { value: 'random', label: '每张随机衣柜' },
        ],
        slot.wardrobeMode ?? 'manual',
        {
          onchange: (event) => {
            slot.wardrobeMode = event.target.value;
            app.actions.scheduleDraftSave();
            render();
          },
        },
      );
      const wardrobeGender = selectEl(
        Object.entries(WARDROBE_FILTER_LABELS).map(([value, label]) => ({ value, label })),
        slot.wardrobeGender ?? 'all',
        {
          onchange: (event) => {
            slot.wardrobeGender = event.target.value;
            app.actions.scheduleDraftSave();
            render();
          },
        },
      );
      const wardrobeSelect = slot.wardrobeMode === 'random'
        ? h(
            'select',
            {
              multiple: true,
              size: Math.min(3, Math.max(2, wardrobes.length)),
              'aria-label': '随机衣柜池',
              onchange: (event) => {
                slot.wardrobeIds = Array.from(event.target.selectedOptions).map((option) => option.value);
                app.actions.scheduleDraftSave();
              },
            },
            wardrobes.length === 0
              ? h('option', { value: '', disabled: true }, '（衣柜库为空）')
              : wardrobes.map((item) =>
                  h(
                    'option',
                    { value: item.id, selected: (slot.wardrobeIds ?? []).includes(item.id) },
                    item.name,
                  ),
                ),
          )
        : selectEl(
            [{ value: '', label: '— 不穿 —' }, ...wardrobes.map((item) => ({ value: item.id, label: item.name }))],
            (slot.wardrobeIds ?? [])[0] ?? '',
            {
              onchange: (event) => {
                slot.wardrobeIds = event.target.value ? [event.target.value] : [];
                app.actions.scheduleDraftSave();
              },
            },
          );
      const fragmentSelect = h(
        'select',
        {
          multiple: true,
          size: Math.min(2, Math.max(2, fragments.length)),
          'aria-label': '固定标签',
          onchange: (event) => {
            slot.fragmentIds = Array.from(event.target.selectedOptions).map((option) => option.value);
            app.actions.scheduleDraftSave();
          },
        },
        fragments.length === 0
          ? h('option', { value: '', disabled: true }, '（标签库为空）')
          : fragments.map((fragment) =>
              h(
                'option',
                { value: fragment.id, selected: (slot.fragmentIds ?? []).includes(fragment.id) },
                fragment.name,
              ),
            ),
      );
      const positionSelect = selectEl(
        gridOptions(),
        Number.isFinite(slot.x) && Number.isFinite(slot.y) ? `${slot.x},${slot.y}` : '',
        {
          onchange: (event) => {
            if (!event.target.value) {
              slot.x = null;
              slot.y = null;
            } else {
              const [x, y] = event.target.value.split(',').map(Number);
              slot.x = x;
              slot.y = y;
            }
            app.actions.scheduleDraftSave();
          },
        },
      );

      wrapper.appendChild(
        h(
          'div',
          { class: 'slot-card' },
          h(
            'div',
            { class: 'slot-top' },
            h('span', {}, `槽位 ${slotIndex + 1}`),
            h('div', { class: 'spacer' }),
            h(
              'button',
              {
                class: 'icon-btn',
                type: 'button',
                'aria-label': `移除槽位 ${slotIndex + 1}`,
                onclick: () => {
                  group.characterSlots.splice(slotIndex, 1);
                  app.actions.scheduleDraftSave();
                  render();
                },
              },
              icon(ICONS.close, { size: 13 }),
            ),
          ),
          h(
            'div',
            { class: 'slot-fields' },
            h('div', { class: 'wide field' }, h('label', {}, '角色'), characterSelect),
            h('div', { class: 'field' }, h('label', {}, '衣柜模式'), wardrobeMode),
            slot.wardrobeMode === 'random'
              ? h('div', { class: 'field' }, h('label', {}, '分类筛选'), wardrobeGender)
              : null,
            h('div', { class: 'field' }, h('label', {}, slot.wardrobeMode === 'random' ? '随机衣柜池' : '衣柜'), wardrobeSelect),
            h('div', { class: 'field' }, h('label', {}, '位置'), positionSelect),
            h('div', { class: 'wide field' }, h('label', {}, '固定标签'), fragmentSelect),
          ),
        ),
      );
    });

    wrapper.appendChild(
      h(
        'button',
        {
          class: 'add-group',
          type: 'button',
          disabled: group.characterSlots.length >= maxSlots,
          onclick: () => {
            if (group.characterSlots.length >= maxSlots) return;
            group.characterSlots.push({
              id: `slot_${Date.now()}_${group.characterSlots.length}`,
              characterId: characters[0]?.id ?? '',
              wardrobeMode: 'manual',
              wardrobeGender: 'all',
              wardrobeIds: [],
              fragmentIds: [],
              x: null,
              y: null,
            });
            app.actions.scheduleDraftSave();
            render();
          },
        },
        `+ 角色槽（${group.characterSlots.length}/${maxSlots}）`,
      ),
    );

    return wrapper;
  }

  /* ---------------- 共用 ---------------- */

  function buildSharedEditor() {
    const shared = batch().shared;
    const model = getModel(shared.model);
    const wrapper = h('div', { class: 'stack', style: { gap: '12px' } });

    wrapper.appendChild(
      h(
        'div',
        { class: 'range-row' },
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '把当前共用参数保存为以后新建批次的默认值',
            onclick: () => app.actions.saveSharedDefaults(),
          },
          '保存为新批次默认值',
        ),
        h('span', { class: 'hint' }, '新建批次会自动带入（底图 / 遮罩等一次性来源不会保存）'),
      ),
    );

    /** 一行状态：硬错误（拦发送）优先，其次「超出官方范围」提醒（不拦）。 */
    const statusLine = h('div', { class: 'hint' });
    function syncWarnings() {
      const errors = validateShared(shared, model);
      const warnings = sharedWarnings(shared);
      if (errors.length > 0) {
        statusLine.className = 'error-text';
        statusLine.textContent = errors.join('；');
        return;
      }
      if (warnings.length > 0) {
        statusLine.className = 'hint warn-text';
        statusLine.textContent = `⚠ ${warnings.join('；')}`;
        return;
      }
      statusLine.className = 'hint';
      statusLine.textContent = `参数看起来没问题 · ${model.label}`;
    }

    const modelSelect = selectEl(
      listModels().map((item) => ({
        value: item.id,
        label: item.available ? item.label : `${item.label}（未接入）`,
        disabled: !item.available,
      })),
      // Medium 是 V5 Full 的派生档：下拉只显示基准模型，档位交给下面的 Effort 控件。
      effortModelFor(shared.model, 'high') ?? shared.model,
      { onchange: (event) => app.actions.changeModel(event.target.value) },
    );
    wrapper.appendChild(h('div', { class: 'field' }, fieldLabel('模型', HELP.model), modelSelect));

    if (shared.vibeEncoding) {
      const vibeSupport = vibeTransferSupport(shared.model);
      const strengthOutput = h('output', {}, String(shared.vibeStrength ?? vibeSupport?.strength.default ?? 0.6));
      const strengthInput = h('input', {
        type: 'range',
        min: vibeSupport?.strength.min ?? 0,
        max: vibeSupport?.strength.max ?? 1,
        step: vibeSupport?.strength.step ?? 0.05,
        value: clampVibeValue(shared.vibeStrength, 'strength') ?? vibeSupport?.strength.default ?? 0.6,
        'aria-label': 'Vibe Transfer Strength',
        oninput: (event) => {
          const value = clampVibeValue(event.target.value, 'strength');
          shared.vibeStrength = value;
          strengthOutput.textContent = String(value);
          setRangeFill(event.target);
          app.actions.scheduleDraftSave();
        },
      });
      setRangeFill(strengthInput);
      wrapper.appendChild(
        h(
          'div',
          { class: 'stack', style: { gap: '8px' } },
          h('div', { class: 'field-label' }, 'Vibe Transfer 参考'),
          h('div', { class: 'hint' }, `来源：已有结果 · Information Extracted ${shared.vibeInformationExtracted ?? 1} · 编码已缓存`),
          h(
            'div',
            { class: 'field' },
            fieldLabel('Strength', '控制 Vibe 对生成结果的影响程度；调整它不会重新编码。'),
            h('div', { class: 'range-row' }, strengthInput, strengthOutput),
          ),
          vibeSupport
            ? h('div', { class: 'hint' }, '同一源图、模型与 Information Extracted 会复用本地编码；换模型或提取值会使用另一条缓存。')
            : h('div', { class: 'hint error-text' }, '当前模型不支持 Vibe Transfer，请切换到 V4 或 V4.5。'),
        ),
      );
    } else if (shared.referenceImageBlob) {
      const referenceSupport = preciseReferenceSupport(shared.model);
      const selectedType = preciseReferenceTypeFor(shared.model, shared.preciseReferenceType);
      const typeSelect = selectEl(
        (referenceSupport?.types ?? []).map((value) => ({
          value,
          label: PRECISE_REFERENCE_TYPES.find((item) => item.id === value)?.label ?? value,
        })),
        selectedType,
        {
          onchange: (event) => {
            shared.preciseReferenceType = event.target.value;
            app.actions.scheduleDraftSave();
          },
        },
      );
      const strengthOutput = h('output', {}, String(shared.preciseReferenceStrength ?? referenceSupport?.strength.default ?? 1));
      const strengthInput = h('input', {
        type: 'range',
        min: referenceSupport?.strength.min ?? 0,
        max: referenceSupport?.strength.max ?? 1,
        step: referenceSupport?.strength.step ?? 0.05,
        value: clampPreciseReferenceValue(shared.preciseReferenceStrength, 'strength', shared.model) ?? referenceSupport?.strength.default ?? 1,
        'aria-label': '参考图 Strength',
        oninput: (event) => {
          const value = clampPreciseReferenceValue(event.target.value, 'strength', shared.model);
          shared.preciseReferenceStrength = value;
          strengthOutput.textContent = String(value);
          setRangeFill(event.target);
          app.actions.scheduleDraftSave();
        },
      });
      setRangeFill(strengthInput);
      const referenceFields = [
        h('div', { class: 'field' }, fieldLabel('参考图类型', '第一阶段只从已有结果带入一张参考图。'), typeSelect),
        h(
          'div',
          { class: 'field' },
          fieldLabel('Strength', '参考图影响强度；V4.5 范围 0–1，V5 范围 0–5。'),
          h('div', { class: 'range-row' }, strengthInput, strengthOutput),
        ),
      ];
      if (referenceSupport?.fidelity) {
        const fidelityOutput = h('output', {}, String(shared.preciseReferenceFidelity ?? referenceSupport.fidelity.default));
        const fidelityInput = h('input', {
          type: 'range',
          min: referenceSupport.fidelity.min,
          max: referenceSupport.fidelity.max,
          step: referenceSupport.fidelity.step,
          value: clampPreciseReferenceValue(shared.preciseReferenceFidelity, 'fidelity', shared.model) ?? referenceSupport.fidelity.default,
          'aria-label': '参考图 Fidelity',
          oninput: (event) => {
            const value = clampPreciseReferenceValue(event.target.value, 'fidelity', shared.model);
            shared.preciseReferenceFidelity = value;
            fidelityOutput.textContent = String(value);
            setRangeFill(event.target);
            app.actions.scheduleDraftSave();
          },
        });
        setRangeFill(fidelityInput);
        referenceFields.push(
          h(
            'div',
            { class: 'field' },
            fieldLabel('Fidelity', 'V4.5 专属：越高越贴近参考图的细节与身份。'),
            h('div', { class: 'range-row' }, fidelityInput, fidelityOutput),
          ),
        );
      }
      if (referenceSupport?.preferSameOutfit) {
        referenceFields.push(
          h(
            'label',
            { class: 'check-row' },
            h('input', {
              type: 'checkbox',
              checked: Boolean(shared.preciseReferencePreferSameOutfit),
              onchange: (event) => {
                shared.preciseReferencePreferSameOutfit = event.target.checked;
                app.actions.scheduleDraftSave();
              },
            }),
            h('span', {}, 'Prefer same outfit · 尽量保持参考图服装'),
          ),
        );
      }
      wrapper.appendChild(
        h(
          'div',
          { class: 'stack', style: { gap: '8px' } },
          h('div', { class: 'field-label' }, 'Precise Reference 参考图'),
          h('div', { class: 'hint' }, '来源：已有结果 · 单张 · 不支持本地任意上传或多图。'),
          ...referenceFields,
          referenceSupport
            ? h('div', { class: 'hint warn-text' }, '参考图可能消耗 Anlas；实际扣费以官方返回为准，本项目不估算金额。')
            : h('div', { class: 'hint error-text' }, '当前模型不支持参考图，请切换到 V4.5 或 V5。'),
        ),
      );
    } else if (shared.maskBlob) {
      const strengthOutput = h('output', {}, String(shared.inpaintStrength ?? INPAINT.strength.default));
      const strengthInput = h('input', {
        type: 'range',
        min: INPAINT.strength.min,
        max: INPAINT.strength.max,
        step: INPAINT.strength.step,
        value: clampInpaintStrength(shared.inpaintStrength),
        'aria-label': '局部重绘 Strength',
        oninput: (event) => {
          const value = clampInpaintStrength(event.target.value);
          shared.inpaintStrength = value;
          strengthOutput.textContent = String(value);
          setRangeFill(event.target);
          app.actions.scheduleDraftSave();
        },
      });
      setRangeFill(strengthInput);
      wrapper.appendChild(
        h(
          'div',
          { class: 'stack', style: { gap: '8px' } },
          h('div', { class: 'field-label' }, '局部重绘底图'),
          h('div', { class: 'hint' }, '这批次会把蓝色遮罩区域交给官方 Infill；未遮罩区域尽量保留。'),
          h('div', { class: 'field' }, fieldLabel('Inpainting Strength', '越低越接近原图；1 表示完全按提示词重绘遮罩区域。'), h('div', { class: 'range-row' }, strengthInput, strengthOutput)),
          h('div', { class: 'hint warn-text' }, '局部重绘可能消耗 Anlas；是否免费以官方扣费为准，本项目不估算金额。'),
        ),
      );
    } else if (shared.imageBlob) {
      const sourceStrength = h('output', {}, String(shared.img2imgStrength ?? IMG2IMG.strength.default));
      const sourceNoise = h('output', {}, String(shared.img2imgNoise ?? IMG2IMG.noise.default));
      const makeImageRange = (field, label, helpText, output) => {
        const spec = IMG2IMG[field];
        const key = field === 'strength' ? 'img2imgStrength' : 'img2imgNoise';
        const input = h('input', {
          type: 'range',
          min: spec.min,
          max: spec.max,
          step: spec.step,
          value: clampImg2ImgValue(shared[key], field) ?? spec.default,
          'aria-label': label,
          oninput: (event) => {
            const value = clampImg2ImgValue(event.target.value, field);
            shared[key] = value;
            output.textContent = String(value);
            setRangeFill(event.target);
            app.actions.scheduleDraftSave();
          },
        });
        setRangeFill(input);
        return h(
          'div',
          { class: 'field' },
          fieldLabel(label, helpText),
          h('div', { class: 'range-row' }, input, output),
        );
      };
      wrapper.appendChild(
        h(
          'div',
          { class: 'stack', style: { gap: '8px' } },
          h('div', { class: 'field-label' }, shared.variation ? '生成变体' : '图生图底图'),
          h(
            'div',
            { class: 'hint' },
            shared.variation
              ? '来源：已有结果；一次生成 3 张变体（加上原图共 4 张候选），默认 Strength 0.8 / Noise 0.1。'
              : '这批次会把来源结果作为底图发送；原图与原记录不改。',
          ),
          makeImageRange('strength', 'Strength（改变程度）', '越低越接近底图；越高越允许提示词改动构图。', sourceStrength),
          makeImageRange('noise', 'Noise（细节噪声）', '可增加新细节；过高可能产生伪影。', sourceNoise),
          h('div', { class: 'hint warn-text' }, '图生图可能消耗 Anlas；是否免费以官方扣费为准，本项目不估算金额。'),
        ),
      );
    }

    // V5 Effort：不是请求字段，是换模型 ID（High = 23 步，Medium = 官方锁死 14 步）。
    if (hasEffort(shared.model)) {
      const level = effortLevelOf(shared.model);
      const effortSeg = h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Effort' },
        ...EFFORT_LEVELS.map((value) =>
          h(
            'button',
            {
              type: 'button',
              class: level === value ? 'is-on' : '',
              'aria-pressed': level === value ? 'true' : 'false',
              onclick: () => app.actions.changeEffort(value),
            },
            EFFORT_LABELS[value],
          ),
        ),
      );
      wrapper.appendChild(
        h(
          'div',
          { class: 'field' },
          fieldLabel('Effort', HELP.effort),
          h(
            'div',
            { class: 'range-row' },
            effortSeg,
            h(
              'span',
              { class: 'muted small' },
              level === 'medium' ? '官方固定 14 步' : '步数由下面填（默认 23）',
            ),
          ),
          h(
            'div',
            { class: 'hint' },
            level === 'medium'
              ? 'Medium 是官方的独立模型 ID，步数被官方锁死为 14；想自己调步数就用 High。'
              : 'High 不锁步数：下面「步数」填多少就发多少（默认 23）。',
          ),
        ),
      );
    }

    // Anime / Furry 模式：官方只改正向文本（Furry 加 `fur dataset, `），不是请求字段。
    if (model.hasFurryMode) {
      const mode = shared.modelMode === 'furry' ? 'furry' : 'anime';
      const modeSeg = h(
        'div',
        { class: 'seg', role: 'group', 'aria-label': 'Anime / Furry 模式' },
        ...MODEL_MODES.map((value) =>
          h(
            'button',
            {
              type: 'button',
              class: mode === value ? 'is-on' : '',
              'aria-pressed': mode === value ? 'true' : 'false',
              onclick: () => {
                if (mode === value) return;
                shared.modelMode = value;
                app.actions.scheduleDraftSave();
                render();
              },
            },
            MODEL_MODE_LABELS[value],
          ),
        ),
      );
      wrapper.appendChild(
        h(
          'div',
          { class: 'field' },
          fieldLabel('模式', HELP.modelMode),
          modeSeg,
          h(
            'div',
            { class: 'hint' },
            mode === 'furry'
              ? '正向最前面会加 `fur dataset, `（已有该前缀时不重复）。'
              : '不加数据集标签。',
          ),
        ),
      );
    }

    // 全局正向词（所有组共用）：拼在画师串之前、本组 prompt 之前。
    // 输入时不整块重画（会丢焦点与光标），只同步下面那行「实际拼装顺序」预览；
    // 预览直接复用请求构造里的 composePositiveText，不手抄拼装规则，避免与真实请求漂移。
    const prefixHistory = sharedPromptHistoryFor(shared);
    const prefixPreview = h('div', { class: 'hint' });
    function syncPrefixPreview() {
      const composed = composePositiveText({
        model,
        promptPrefix: shared.promptPrefix,
        artistText: '<画师串>',
        prompt: '<本组 prompt>',
        qualityPresetId: shared.qualityPresetId,
        transparent: Boolean(shared.transparent) && model.transparency,
        modelMode: shared.modelMode ?? 'anime',
      });
      prefixPreview.textContent = `实际拼装顺序：${composed || '（空）'}`;
    }
    const prefixUndo = h('button', {
      class: 'btn ghost small',
      type: 'button',
      title: '撤销（Ctrl+Z）',
      onclick: () => {
        prefixHistory.undo();
        syncPrefix();
      },
    }, '撤销');
    const prefixRedo = h('button', {
      class: 'btn ghost small',
      type: 'button',
      title: '重做（Ctrl+Shift+Z / Ctrl+Y）',
      onclick: () => {
        prefixHistory.redo();
        syncPrefix();
      },
    }, '重做');
    const prefixInput = h(
      'textarea',
      {
        rows: 2,
        placeholder: '所有组共用的正向词（留空 = 不拼）。例如常用画风 / 通用质量描述。',
        'aria-label': '全局正向词（所有组共用）',
        oninput: (event) => {
          prefixHistory.change(event.target.value);
          syncPrefix();
          app.actions.scheduleDraftSave();
        },
        onkeydown: (event) => {
          if (!(event.ctrlKey || event.metaKey)) return;
          const key = String(event.key ?? '').toLowerCase();
          if (key === 'z' || key === 'y') {
            event.preventDefault();
            if (key === 'y' || event.shiftKey) prefixHistory.redo();
            else prefixHistory.undo();
            syncPrefix();
          }
        },
      },
      prefixHistory.value,
    );
    function syncPrefix() {
      shared.promptPrefix = prefixHistory.value;
      prefixInput.value = prefixHistory.value;
      prefixUndo.disabled = !prefixHistory.canUndo();
      prefixRedo.disabled = !prefixHistory.canRedo();
      syncPrefixPreview();
    }
    syncPrefix();
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel('全局正向词（所有组共用）', HELP.promptPrefix),
        prefixInput,
        h('div', { class: 'prompt-tools' }, prefixUndo, prefixRedo),
        prefixPreview,
      ),
    );

    // 一次请求要几张（1–4）：官方 n_samples。费用只给资格提示，不写数字。
    const samples = samplesPerRequest(shared);
    const samplesSeg = h(
      'div',
      { class: 'seg', role: 'group', 'aria-label': '每次请求张数' },
      ...[1, 2, 3, 4].map((value) =>
        h(
          'button',
          {
            type: 'button',
            class: samples === value ? 'is-on' : '',
            'aria-pressed': samples === value ? 'true' : 'false',
            onclick: () => {
              if (samples === value) return;
              shared.samplesPerRequest = value;
              app.actions.scheduleDraftSave();
              render();
            },
          },
          String(value),
        ),
      ),
    );
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel('每次请求张数', HELP.samples),
        samplesSeg,
        h(
          'div',
          { class: 'hint' },
          samples === 1
            ? '一个请求 1 张（最省额度）。'
            : `一个请求 ${samples} 张：同一请求里跑完 ${samples} 张才发下一个；会更占额度，Opus 免费额度用完 / 非 Opus 时消耗 Anlas（不显示金额）。`,
        ),
      ),
    );

    const sizeValue = `${shared.width}x${shared.height}`;
    const sizeOptions = SIZE_PRESETS.map((preset) => ({ value: `${preset.width}x${preset.height}`, label: preset.label }));
    const sizeSelect = selectEl(
      [...sizeOptions, { value: 'custom', label: '自定义（64 的倍数）' }],
      sizeOptions.some((option) => option.value === sizeValue) ? sizeValue : 'custom',
      {
        onchange: (event) => {
          if (event.target.value === 'custom') return;
          const [width, height] = event.target.value.split('x').map(Number);
          Object.assign(shared, { width, height });
          app.actions.scheduleDraftSave();
          render();
        },
      },
    );
    wrapper.appendChild(h('div', { class: 'field' }, fieldLabel('尺寸', HELP.size), sizeSelect));

    const widthInput = h('input', {
      type: 'number',
      min: 64,
      step: 64,
      value: shared.width,
      'aria-label': '宽度',
      oninput: (event) => {
        shared.width = Number(event.target.value);
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    const heightInput = h('input', {
      type: 'number',
      min: 64,
      step: 64,
      value: shared.height,
      'aria-label': '高度',
      oninput: (event) => {
        shared.height = Number(event.target.value);
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    wrapper.appendChild(
      h('div', { class: 'row-2' }, h('div', { class: 'field' }, h('label', {}, '宽'), widthInput), h('div', { class: 'field' }, h('label', {}, '高'), heightInput)),
    );

    // 步数：滑杆给的是官方范围（1–50），但**数字框不设上限**——参数由你填，
    // 超出官方范围时下面只给提醒，不拦。
    const stepsOutput = h('output', {}, String(shared.steps));
    const stepsNumber = h('input', {
      type: 'number',
      min: 1,
      step: 1,
      value: shared.steps,
      disabled: Boolean(model.fixed?.steps),
      'aria-label': '步数（可直接输入）',
      style: { width: '68px' },
      oninput: (event) => {
        const value = Number(event.target.value);
        if (!Number.isFinite(value)) return;
        shared.steps = value;
        stepsOutput.textContent = String(value);
        if (value <= 50) {
          stepsInput.value = String(value);
          setRangeFill(stepsInput);
        }
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    const stepsInput = h('input', {
      type: 'range',
      min: 1,
      max: 50,
      step: 1,
      value: Math.min(50, Math.max(1, Number(shared.steps) || 1)),
      disabled: Boolean(model.fixed?.steps),
      'aria-label': '步数滑杆（官方范围 1–50）',
      oninput: (event) => {
        shared.steps = Number(event.target.value);
        stepsNumber.value = event.target.value;
        stepsOutput.textContent = event.target.value;
        setRangeFill(event.target);
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    setRangeFill(stepsInput);
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel(
          model.fixed?.steps ? `步数（该档固定 ${model.fixed.steps}）` : '步数',
          HELP.steps,
        ),
        h('div', { class: 'range-row' }, stepsInput, stepsNumber, stepsOutput),
        model.fixed?.steps
          ? h(
              'div',
              { class: 'hint' },
              `这一档由官方锁死 ${model.fixed.steps} 步，滑杆不可动；切回 High 会恢复你之前填的步数。`,
            )
          : null,
      ),
    );

    // 引导：同上，数字框不设上限（官方 scaleMax 是 10，只提醒）。
    const scaleOutput = h('output', {}, String(shared.scale));
    const scaleNumber = h('input', {
      type: 'number',
      min: 1,
      step: 0.1,
      value: shared.scale,
      'aria-label': '引导系数（可直接输入）',
      style: { width: '68px' },
      oninput: (event) => {
        const value = Number(event.target.value);
        if (!Number.isFinite(value)) return;
        shared.scale = value;
        scaleOutput.textContent = String(value);
        if (value <= 10 && value >= 1) {
          scaleInput.value = String(value);
          setRangeFill(scaleInput);
        }
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    const scaleInput = h('input', {
      type: 'range',
      min: 1,
      max: 10,
      step: 0.1,
      value: Math.min(10, Math.max(1, Number(shared.scale) || 1)),
      'aria-label': '引导系数滑杆（官方范围 1–10）',
      oninput: (event) => {
        shared.scale = Number(event.target.value);
        scaleNumber.value = event.target.value;
        scaleOutput.textContent = event.target.value;
        setRangeFill(event.target);
        syncWarnings();
        app.actions.scheduleDraftSave();
      },
    });
    setRangeFill(scaleInput);
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel('引导 / scale', HELP.scale),
        h('div', { class: 'range-row' }, scaleInput, scaleNumber, scaleOutput),
      ),
    );

    // Prompt Guidance Rescale（cfg_rescale）：官方 0–1 / step .02 / 默认 0；
    // 不支持的模型（V5 Medium）禁用并在请求里省略该字段。
    const cfgRescale = Number(shared.cfgRescale ?? 0);
    const cfgOutput = h('output', {}, String(cfgRescale));
    const cfgRange = h('input', {
      type: 'range',
      min: CFG_RESCALE.min,
      max: CFG_RESCALE.max,
      step: CFG_RESCALE.step,
      value: cfgRescale,
      disabled: !model.cfgRescale || Boolean(model.fixed?.steps && !model.cfgRescale),
      'aria-label': 'Prompt Guidance Rescale 滑杆',
      oninput: (event) => {
        shared.cfgRescale = Number(event.target.value);
        cfgNumber.value = event.target.value;
        cfgOutput.textContent = event.target.value;
        setRangeFill(event.target);
        app.actions.scheduleDraftSave();
      },
    });
    setRangeFill(cfgRange);
    const cfgNumber = h('input', {
      type: 'number',
      min: CFG_RESCALE.min,
      max: CFG_RESCALE.max,
      step: CFG_RESCALE.step,
      value: cfgRescale,
      disabled: !model.cfgRescale,
      'aria-label': 'Prompt Guidance Rescale（可直接输入）',
      style: { width: '64px' },
      oninput: (event) => {
        const value = Number(event.target.value);
        if (!Number.isFinite(value)) return;
        shared.cfgRescale = value;
        cfgOutput.textContent = String(value);
        if (value >= CFG_RESCALE.min && value <= CFG_RESCALE.max) {
          cfgRange.value = String(value);
          setRangeFill(cfgRange);
        }
        app.actions.scheduleDraftSave();
      },
    });
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel(model.cfgRescale ? 'Prompt Guidance Rescale' : 'Prompt Guidance Rescale（该档不支持）', HELP.cfgRescale),
        h('div', { class: 'range-row' }, cfgRange, cfgNumber, cfgOutput),
        model.cfgRescale
          ? null
          : h('div', { class: 'hint' }, 'V5 Medium 档不支持这项：请求里不会发送 cfg_rescale。'),
      ),
    );

    const sampler = selectEl(
      samplersFor(shared.model).map((id) => ({ value: id, label: id })),
      shared.sampler,
      {
        disabled: Boolean(model.fixed?.sampler),
        onchange: (event) => { shared.sampler = event.target.value; app.actions.scheduleDraftSave(); },
      },
    );
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        model.fixed?.sampler
          ? fieldLabel('采样器（该档锁死）', HELP.sampler)
          : fieldLabel('采样器', HELP.sampler),
        sampler,
      ),
    );

    const quality = selectEl(
      qualityPresetsFor(shared.model).map((id) => ({ value: id, label: QUALITY_LABELS[id] ?? id })),
      shared.qualityPresetId,
      {
        onchange: (event) => {
          shared.qualityPresetId = event.target.value;
          app.actions.scheduleDraftSave();
          render(); // 让下面的「这一档拼了什么」跟着变
        },
      },
    );
    const uc = selectEl(
      ucPresetsFor(shared.model).map((id) => ({ value: id, label: UC_LABELS[id] ?? id })),
      shared.ucPresetId,
      {
        disabled: Boolean(model.fixed?.ucPresetId),
        onchange: (event) => {
          shared.ucPresetId = event.target.value;
          app.actions.scheduleDraftSave();
          render();
        },
      },
    );
    wrapper.appendChild(
      h(
        'div',
        { class: 'row-2' },
        h(
          'div',
          { class: 'field' },
          fieldLabel('质量档', HELP.quality),
          quality,
          h('div', { class: 'hint' }, qualityHelpFor(model.family, shared.qualityPresetId)),
        ),
        h(
          'div',
          { class: 'field' },
          model.fixed?.ucPresetId
            ? fieldLabel('UC 档（该档锁死）', HELP.uc)
            : fieldLabel('UC 档', HELP.uc),
          uc,
          h('div', { class: 'hint' }, ucHelpFor(shared.ucPresetId)),
        ),
      ),
    );

    // seed
    const seedSeg = h(
      'div',
      { class: 'seg' },
      ...[
        ['random', '每张随机'],
        ['fixed', '固定 seed'],
      ].map(([value, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: shared.seedMode === value ? 'is-on' : '',
            onclick: () => {
              shared.seedMode = value;
              app.actions.scheduleDraftSave();
              render();
            },
          },
          label,
        ),
      ),
    );
    wrapper.appendChild(h('div', { class: 'field' }, fieldLabel('Seed', HELP.seed), seedSeg));

    const seedInput = h('input', {
      type: 'number',
      min: 0,
      max: LIMITS.maxSeed,
      value: shared.seed ?? 0,
      disabled: shared.seedMode !== 'fixed',
      'aria-label': 'seed 值',
      oninput: (event) => {
        shared.seed = Number(event.target.value);
        app.actions.scheduleDraftSave();
      },
    });
    wrapper.appendChild(
      h(
        'div',
        { class: 'range-row' },
        seedInput,
        h(
          'button',
          {
            class: 'btn ghost',
            type: 'button',
            'aria-label': '随机一个 seed',
            title: '随机一个 seed',
            disabled: shared.seedMode !== 'fixed',
            onclick: () => {
              shared.seed = Math.floor(Math.random() * 4294967296);
              app.actions.scheduleDraftSave();
              render();
            },
          },
          icon(ICONS.sparkle, { size: 14 }),
        ),
      ),
    );

    // interval
    const intervalSeg = h(
      'div',
      { class: 'seg' },
      ...[
        ['fixed', '固定'],
        ['random', '随机 1–5s'],
      ].map(([value, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: shared.intervalMode === value ? 'is-on' : '',
            onclick: () => {
              shared.intervalMode = value;
              app.actions.scheduleDraftSave();
              render();
            },
          },
          label,
        ),
      ),
    );
    const intervalInput = h('input', {
      type: 'number',
      min: 1,
      max: 5,
      value: shared.intervalSec ?? 2,
      disabled: shared.intervalMode === 'random',
      'aria-label': '间隔秒数',
      oninput: (event) => {
        shared.intervalSec = Number(event.target.value);
        app.actions.scheduleDraftSave();
      },
    });
    wrapper.appendChild(
      h(
        'div',
        { class: 'field' },
        fieldLabel('推进间隔', HELP.interval),
        h('div', { class: 'range-row' }, intervalSeg, h('div', { style: { width: '64px' } }, intervalInput)),
      ),
    );

    const transparent = h(
      'div',
      {
        class: `switch ${shared.transparent && model.transparency ? 'is-on' : ''}`,
        role: 'switch',
        tabindex: model.transparency ? '0' : '-1',
        'aria-checked': shared.transparent && model.transparency ? 'true' : 'false',
        'aria-disabled': model.transparency ? 'false' : 'true',
        onclick: () => {
          if (!model.transparency) return;
          shared.transparent = !shared.transparent;
          app.actions.scheduleDraftSave();
          render();
        },
        onkeydown: (event) => {
          if (!model.transparency) return;
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            shared.transparent = !shared.transparent;
            app.actions.scheduleDraftSave();
            render();
          }
        },
        style: model.transparency ? undefined : { opacity: 0.45, cursor: 'not-allowed' },
      },
      h('i'),
      `透明背景${model.transparency ? '（V5）' : '（该模型不支持）'}`,
    );
    wrapper.appendChild(
      h('div', { class: 'range-row' }, transparent, helpTip(HELP.transparent, { label: '透明背景' })),
    );

    const autoSeg = h(
      'div',
      { class: 'seg' },
      ...[
        ['auto', '自动推进'],
        ['manual', '手动推进'],
      ].map(([value, label]) =>
        h(
          'button',
          {
            type: 'button',
            class: (shared.auto === false ? 'manual' : 'auto') === value ? 'is-on' : '',
            onclick: () => {
              shared.auto = value === 'auto';
              app.actions.scheduleDraftSave();
              render();
            },
          },
          label,
        ),
      ),
    );
    wrapper.appendChild(h('div', { class: 'field' }, h('label', {}, '推进模式'), autoSeg));

    // 硬错误优先；没有硬错误时显示「超出官方范围」的提醒（不拦发送）。
    syncWarnings();
    wrapper.appendChild(statusLine);

    return wrapper;
  }

  function setRangeFill(input) {
    const min = Number(input.min);
    const max = Number(input.max);
    const value = Number(input.value);
    const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--v', `${percent}%`);
  }

  /* ---------------- 外壳 ---------------- */

  function buildFoot() {
    const tasks = app.state.engineState?.tasks ?? app.state.tasks ?? [];
    const queued = tasks.some((task) => task.status === 'queued');
    const running = Boolean(app.state.engineRunning);
    const finished = tasks.length > 0 && !queued && !running;
    const currentBatch = batch();
    const shared = currentBatch?.shared;
    const model = shared ? getModel(shared.model) : null;
    const requests = totalTasks();
    const samples = samplesPerRequest(shared);
    const total = totalImages();
    const errors = shared && model ? validateShared(shared, model) : [];
    const over = total > LIMITS.maxImages;

    let label = '开始';
    if (running) label = '运行中…';
    else if (queued) label = currentBatch?.status === 'draft' ? '开始' : '继续';
    else if (finished) label = '再跑一批';

    const disabled = running || total === 0 || over || errors.length > 0;

    const countText = samples > 1 ? `${requests} 个请求 × ${samples} 张 = ${total} 张` : `${total} 张`;

    const hint = over
      ? `总张数 ${total} 超过上限 ${LIMITS.maxImages}（每次请求 ${samples} 张也计入）`
      : errors.length > 0
        ? errors[0]
        : finished
          ? `${currentBatch?.groups.length ?? 0} 组 · ${countText} · 再跑会新建批次，历史结果保留`
          : `${currentBatch?.groups.length ?? 0} 组 · ${countText} · 同一时间 1 个在途`;

    // 费用资格：只给资格文字，不显示金额、不做 Anlas 估算。
    const billing = billingHint({
      connection: app.state.connection,
      steps: shared?.steps,
      samples,
    });

    return h(
      'div',
      { class: 'params-foot' },
      h(
        'div',
        { class: `billing-hint is-${billing.level}` },
        h('span', {}, billing.text),
        helpTip(HELP.billing, { label: '费用资格' }),
      ),
      h(
        'button',
        {
          class: 'btn pri wide',
          type: 'button',
          disabled,
          onclick: () => app.actions.startOrResume(),
        },
        icon(ICONS.play, { size: 15 }),
        label,
      ),
      h(
        'div',
        { class: `hint ${over || errors.length > 0 ? 'error-text' : ''}`.trim() },
        hint,
      ),
    );
  }

  function render() {
    clear(root);
    const b = batch();
    if (!b) {
      root.appendChild(h('div', { class: 'panel-body' }, h('div', { class: 'empty' }, '正在读取本地批次…')));
      return;
    }

    const tab = app.state.rightTab === 'shared' ? 'shared' : 'group';
    const tabs = h(
      'div',
      { class: 'params-tabs', role: 'tablist' },
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: tab === 'group' ? 'is-on' : '',
          'aria-selected': tab === 'group' ? 'true' : 'false',
          onclick: () => app.actions.setRightTab('group'),
        },
        '本组',
      ),
      h(
        'button',
        {
          type: 'button',
          role: 'tab',
          class: tab === 'shared' ? 'is-on' : '',
          'aria-selected': tab === 'shared' ? 'true' : 'false',
          onclick: () => app.actions.setRightTab('shared'),
        },
        '共用',
      ),
    );

    root.appendChild(h('div', { class: 'panel-head' }, tabs));

    const body = h('div', { class: 'params-body' });
    const fieldset = h('fieldset', { disabled: Boolean(app.state.engineRunning) });

    if (tab === 'shared') {
      fieldset.appendChild(buildSharedEditor());
    } else {
      const group = selectedGroup();
      fieldset.appendChild(group ? buildGroupEditor(group) : h('div', { class: 'empty' }, '还没有组。'));
    }
    body.appendChild(fieldset);
    root.appendChild(body);
    root.appendChild(buildFoot());
  }

  return { el: root, render };
}
