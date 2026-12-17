/**
 * 中栏：查看器 + 工具条 + 结果胶片。
 *
 * 优先级：正在生成的这一张（实时中间帧）→ 选中的结果 → 空态。
 * 真实图片是主角；生成中的是真实中间帧，不用装饰插画冒充。
 */

import { h, clear, icon, ICONS, formatDate, formatBytes } from './dom.js';
import { brandEmptyArt, openModal, openDialog, toast } from './shell.js';
import { cleanPngBlob, cleanFileName, countPngChunks } from '../image/png-clean.js';
import { STEALTH_MARKER, detectStealthPngComp } from '../image/png-alpha.js';
import { openBatchDownload } from './batch-download.js';
import { openPngViewer } from './png-viewer.js';
import {
  RESULT_DATE_RANGES,
  emptyResultFilter,
  filterResults,
  isFilterActive,
  resultGroupOptions,
  resultModelOptions,
} from '../queue/results-filter.js';
import { compareResults } from '../queue/results-compare.js';
import { UPSCALE } from '../config/upscale.js';
import { IMG2IMG, clampImg2ImgValue } from '../config/img2img.js';
import { INPAINT, clampInpaintStrength } from '../config/inpaint.js';
import {
  PRECISE_REFERENCE_TYPES,
  clampPreciseReferenceValue,
  preciseReferenceSupport,
  preciseReferenceTypeFor,
} from '../config/precise-reference.js';
import { VIBE_TRANSFER, clampVibeValue, vibeTransferSupport } from '../config/vibe.js';
import { createInpaintMaskEditor } from '../image/inpaint-mask.js';

const urlCache = new Map();

function setRangeFill(input) {
  const min = Number(input.min);
  const max = Number(input.max);
  const value = Number(input.value);
  const percent = max > min ? ((value - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--v', `${percent}%`);
}

function urlFor(result) {
  if (!result?.blob) return '';
  if (!urlCache.has(result.id)) urlCache.set(result.id, URL.createObjectURL(result.blob));
  return urlCache.get(result.id);
}

function pruneUrls(results) {
  const alive = new Set(results.map((item) => item.id));
  for (const [id, url] of urlCache) {
    if (!alive.has(id)) {
      URL.revokeObjectURL(url);
      urlCache.delete(id);
    }
  }
}

export function releaseResultUrls() {
  for (const url of urlCache.values()) URL.revokeObjectURL(url);
  urlCache.clear();
}

function showLightbox(url) {
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  const close = () => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
  };
  const overlay = h(
    'div',
    { class: 'lightbox', role: 'dialog', 'aria-label': '查看大图', onclick: close },
    h('img', { src: url, alt: '' }),
  );
  document.body.appendChild(overlay);
  document.addEventListener('keydown', onKey);
}

/** 生成中角标：多张时先写「第 k/N 张」，再写步数。 */
function liveBadgeText(preview, step, total, hasFrame) {
  const progress = hasFrame && step ? `${step} / ${total}` : '请求中';
  const samples = Number(preview?.samples) || 1;
  const sampIx = Number(preview?.sampIx);
  if (samples <= 1 || !Number.isInteger(sampIx)) return progress;
  return `第 ${sampIx + 1}/${samples} 张 · ${progress}`;
}

function artistSourceLabel(source) {
  const value = String(source ?? '');
  if (!value) return '—';
  if (value === 'manual') return '手动输入';
  if (value === 'none') return '无';
  if (value.startsWith('library:')) return '从库轮换';
  if (value.startsWith('random:')) return '随机抽签';
  return value;
}

/**
 * 清洁导出：生成一个去掉 PNG 文本块和 alpha LSB 隐式参数的新 Blob 再下载，原图 / 记录都不变。
 * 普通「下载原图」仍然保留元数据；所有「清洁副本」入口都走深度清洁。
 */
async function downloadCleanCopy(result) {
  try {
    const clean = await cleanPngBlob(result?.blob);
    // 把「到底去掉了几个块、还剩几个」直接告诉用户：这张图本来就没元数据、或者清理没生效，
    // 一眼就能看出来，不用再拿别的工具去猜。
    const before = countPngChunks(new Uint8Array(await result.blob.arrayBuffer()));
    const after = countPngChunks(new Uint8Array(await clean.arrayBuffer()));
    const name = cleanFileName(result);
    const url = URL.createObjectURL(clean);
    const link = h('a', { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (after > 0) {
      toast(`${name} 里还剩 ${after} 个元数据块（原图有 ${before} 个），请把这张图发我排查`);
      return;
    }
    toast(
      before > 0
        ? `已导出 ${name}：去掉 ${before} 个元数据块，剩余 0；原图与记录未改动`
        : `已导出 ${name}：这张图本来就没有元数据块；原图与记录未改动`,
    );
  } catch (error) {
    toast(error?.message ?? '导出清洁副本失败');
  }
}

function downloadOriginal(result) {
  if (!result?.blob) {
    toast('这条结果没有可下载的图片数据。');
    return;
  }
  const name = `nai-${result.seed ?? 'image'}.png`;
  const link = h('a', { href: urlFor(result), download: name });
  document.body.appendChild(link);
  link.click();
  link.remove();
  toast(`已下载 ${name}：保留原图元数据`);
}

/** 单张下载统一入口：让用户在原图与清洁副本之间做一次明确选择。 */
function openDownloadOptions(result) {
  const body = h(
    'div',
    { class: 'stack download-choice' },
    h('p', { class: 'break' }, '选择下载版本。原图会保留 PNG 元数据；清洁副本会移除提示词等附加数据。'),
    h(
      'div',
      { class: 'download-choice-note' },
      h('strong', {}, '清洁副本会保留什么？'),
      h('span', {}, '保留图片像素、尺寸与透明度；移除 PNG 文本元数据和 NovelAI alpha LSB 隐式参数。'),
    ),
  );
  openDialog({
    title: '下载图片',
    body,
    width: 'min(520px, 96vw)',
    actions: [
      {
        label: '下载原图',
        className: 'ghost',
        onClick: (close) => {
          close();
          downloadOriginal(result);
        },
      },
      {
        label: '下载清洁副本',
        className: 'pri',
        onClick: (close) => {
          close();
          void downloadCleanCopy(result);
        },
      },
    ],
  });
}

function openImg2ImgDialog(result, app) {
  const strengthOutput = h('output', {}, String(IMG2IMG.strength.default));
  const noiseOutput = h('output', {}, String(IMG2IMG.noise.default));
  const makeRange = (field, label, description, output) => {
    const spec = IMG2IMG[field];
    const input = h('input', {
      type: 'range',
      min: spec.min,
      max: spec.max,
      step: spec.step,
      value: spec.default,
      'aria-label': label,
      oninput: (event) => {
        const value = clampImg2ImgValue(event.target.value, field);
        output.textContent = String(value);
      },
    });
    return h(
      'div',
      { class: 'field' },
      h('div', { class: 'field-label' }, label, output),
      h('div', { class: 'range-row' }, input),
      h('div', { class: 'hint' }, description),
    );
  };
  const body = h(
    'div',
    { class: 'stack img2img-dialog' },
    h('p', { class: 'break' }, '用这张结果作为底图，新建一个图生图批次。原图与历史记录不会被覆盖。'),
    makeRange('strength', 'Strength', '越低越接近底图；越高越允许提示词改变构图。', strengthOutput),
    makeRange('noise', 'Noise', '可增加新细节；过高可能产生伪影。', noiseOutput),
    h('div', { class: 'hint warn-text' }, '可能消耗 Anlas；是否免费以官方扣费为准，这里不显示金额。'),
  );
  openDialog({
    title: '图生图 / 增强',
    body,
    width: 'min(560px, 96vw)',
    actions: [
      {
        label: '新建图生图任务',
        className: 'pri',
        onClick: (close) => {
          close();
          void app.actions.img2imgResult(result.id, {
            strength: Number(strengthOutput.textContent),
            noise: Number(noiseOutput.textContent),
          });
        },
      },
    ],
  });
}

function openInpaintDialog(result, app) {
  const editor = createInpaintMaskEditor(result.blob);
  const strengthOutput = h('output', {}, String(INPAINT.strength.default));
  const errorNote = h('div', { class: 'error-text', hidden: true });
  const strength = h('input', {
    type: 'range',
    min: INPAINT.strength.min,
    max: INPAINT.strength.max,
    step: INPAINT.strength.step,
    value: INPAINT.strength.default,
    'aria-label': '局部重绘 Strength',
    oninput: (event) => {
      const value = clampInpaintStrength(event.target.value);
      strengthOutput.textContent = String(value);
      setRangeFill(event.target);
    },
  });
  setRangeFill(strength);
  const body = h(
    'div',
    { class: 'stack inpaint-dialog' },
    h('p', { class: 'break' }, '在图上画出要重绘的区域。未被蓝色遮罩覆盖的部分会尽量保留。'),
    editor.body,
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field-label' }, 'Inpainting Strength', strengthOutput),
      h('div', { class: 'range-row' }, strength),
      h('div', { class: 'hint' }, '越低越接近遮罩下的原图；设为 1 时完全按提示词重绘遮罩区域。'),
    ),
    errorNote,
  );
  openDialog({
    title: '局部重绘',
    body,
    width: 'min(760px, 96vw)',
    actions: [
      {
        label: '新建局部重绘任务',
        className: 'pri',
        onClick: async (close) => {
          if (!editor.hasMask()) {
            errorNote.hidden = false;
            errorNote.textContent = '请先在底图上画出至少一块遮罩区域。';
            return;
          }
          const maskBlob = await editor.toBlob();
          if (!maskBlob) {
            errorNote.hidden = false;
            errorNote.textContent = '遮罩导出失败，请重新画一次。';
            return;
          }
          close();
          editor.destroy();
          void app.actions.inpaintResult(result.id, {
            maskBlob,
            strength: Number(strengthOutput.textContent),
          });
        },
      },
    ],
  });
}

function openPreciseReferenceDialog(result, app) {
  const support = preciseReferenceSupport(result?.model);
  if (!support) {
    toast('Precise Reference 仅支持 V4.5 / V5。');
    return;
  }
  const type = h('select', { 'aria-label': '参考图类型' });
  for (const value of support.types) {
    const option = h(
      'option',
      { value },
      PRECISE_REFERENCE_TYPES.find((item) => item.id === value)?.label ?? value,
    );
    type.appendChild(option);
  }
  type.value = preciseReferenceTypeFor(result.model, 'character');
  const strengthOutput = h('output', {}, String(support.strength.default));
  const strength = h('input', {
    type: 'range',
    min: support.strength.min,
    max: support.strength.max,
    step: support.strength.step,
    value: support.strength.default,
    'aria-label': '参考图 Strength',
    oninput: (event) => {
      const value = clampPreciseReferenceValue(event.target.value, 'strength', result.model);
      strengthOutput.textContent = String(value);
      setRangeFill(event.target);
    },
  });
  setRangeFill(strength);
  const fields = [
    h('div', { class: 'field' }, h('div', { class: 'field-label' }, '参考图类型'), type),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field-label' }, 'Strength', strengthOutput),
      h('div', { class: 'range-row' }, strength),
      h('div', { class: 'hint' }, support.family === 'v5' ? 'V5 范围 0–5。' : 'V4.5 范围 0–1。'),
    ),
  ];
  let fidelity;
  if (support.fidelity) {
    const fidelityOutput = h('output', {}, String(support.fidelity.default));
    fidelity = h('input', {
      type: 'range',
      min: support.fidelity.min,
      max: support.fidelity.max,
      step: support.fidelity.step,
      value: support.fidelity.default,
      'aria-label': '参考图 Fidelity',
      oninput: (event) => {
        const value = clampPreciseReferenceValue(event.target.value, 'fidelity', result.model);
        fidelityOutput.textContent = String(value);
        setRangeFill(event.target);
      },
    });
    setRangeFill(fidelity);
    fields.push(
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-label' }, 'Fidelity', fidelityOutput),
        h('div', { class: 'range-row' }, fidelity),
        h('div', { class: 'hint' }, 'V4.5 专属；越高越贴近参考图细节。'),
      ),
    );
  }
  let preferSameOutfit = false;
  if (support.preferSameOutfit) {
    const outfit = h('input', {
      type: 'checkbox',
      checked: true,
      onchange: (event) => {
        preferSameOutfit = event.target.checked;
      },
    });
    preferSameOutfit = true;
    fields.push(
      h('label', { class: 'check-row' }, outfit, h('span', {}, 'Prefer same outfit · 尽量保持参考图服装')),
    );
  }
  const body = h(
    'div',
    { class: 'stack reference-dialog' },
    h('p', { class: 'break' }, '从这张已有结果创建单张 Precise Reference 任务。原图、原批次与历史记录不会被覆盖。'),
    h('div', { class: 'reference-preview-row' }, h('img', { class: 'reference-source-preview', src: urlFor(result), alt: '参考图来源预览' })),
    ...fields,
    h('div', { class: 'hint' }, '第一阶段只支持已有结果作为来源；不支持本地任意上传、多参考图或 Vibe Transfer。'),
    h('div', { class: 'hint warn-text' }, '参考图可能消耗 Anlas；实际扣费以官方返回为准，本项目不估算金额。'),
  );
  openDialog({
    title: '参考图 / Precise Reference',
    body,
    width: 'min(620px, 96vw)',
    actions: [
      {
        label: '新建参考图任务',
        className: 'pri',
        onClick: (close) => {
          close();
          void app.actions.preciseReferenceResult(result.id, {
            type: type.value,
            strength: Number(strengthOutput.textContent),
            fidelity: fidelity ? Number(fidelity.parentElement?.querySelector('output')?.textContent) : undefined,
            preferSameOutfit,
          });
        },
      },
    ],
  });
}

function openVibeTransferDialog(result, app) {
  const support = vibeTransferSupport(result?.model);
  if (!support) {
    toast('Vibe Transfer 当前只支持 V4 / V4.5 结果。');
    return;
  }
  const infoOutput = h('output', {}, String(support.informationExtracted.default));
  const info = h('input', {
    type: 'range',
    min: VIBE_TRANSFER.informationExtracted.min,
    max: VIBE_TRANSFER.informationExtracted.max,
    step: VIBE_TRANSFER.informationExtracted.step,
    value: VIBE_TRANSFER.informationExtracted.default,
    'aria-label': 'Information Extracted',
    oninput: (event) => {
      const value = clampVibeValue(event.target.value, 'informationExtracted');
      infoOutput.textContent = String(value);
      setRangeFill(event.target);
    },
  });
  setRangeFill(info);

  const strengthOutput = h('output', {}, String(support.strength.default));
  const strength = h('input', {
    type: 'range',
    min: VIBE_TRANSFER.strength.min,
    max: VIBE_TRANSFER.strength.max,
    step: VIBE_TRANSFER.strength.step,
    value: support.strength.default,
    'aria-label': 'Vibe Transfer Strength',
    oninput: (event) => {
      const value = clampVibeValue(event.target.value, 'strength');
      strengthOutput.textContent = String(value);
      setRangeFill(event.target);
    },
  });
  setRangeFill(strength);

  const body = h(
    'div',
    { class: 'stack vibe-dialog' },
    h('p', { class: 'break' }, '把这张已有结果编码成 Vibe Transfer 参考，创建一个新的生成批次。原图与历史记录不会被覆盖。'),
    h('div', { class: 'reference-preview-row' }, h('img', { class: 'reference-source-preview', src: urlFor(result), alt: 'Vibe Transfer 来源预览' })),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field-label' }, 'Information Extracted', infoOutput),
      h('div', { class: 'range-row' }, info),
      h('div', { class: 'hint' }, '决定从源图提取多少信息；同一源图、模型与此值会复用本地编码缓存。'),
    ),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field-label' }, 'Strength', strengthOutput),
      h('div', { class: 'range-row' }, strength),
      h('div', { class: 'hint' }, '控制生成结果受 Vibe 影响的程度，之后仍可在批次参数中调整。'),
    ),
    h('div', { class: 'hint' }, '首阶段支持已有结果、单个 Vibe、V4 / V4.5；首次编码可能产生官方编码费用，命中本地缓存则跳过编码。'),
  );
  openDialog({
    title: 'Vibe Transfer',
    body,
    width: 'min(620px, 96vw)',
    actions: [
      {
        label: '编码并新建任务',
        className: 'pri',
        onClick: (close) => {
          close();
          void app.actions.vibeTransferResult(result.id, {
            informationExtracted: Number(infoOutput.textContent),
            strength: Number(strengthOutput.textContent),
          });
        },
      },
    ],
  });
}

/**
 * 查 alpha LSB（§3.4 第 7 项）：回答「这张图到底带不带 stealth_pngcomp」。
 * 只读，不改图、不下载、不动记录。
 */
async function checkAlphaLsb(result, note) {
  note.hidden = false;
  note.className = 'hint';
  if (!result?.blob || typeof result.blob.arrayBuffer !== 'function') {
    note.textContent = '这条结果没有本地图片数据，查不了 alpha LSB。';
    return;
  }
  note.textContent = '正在读像素…';
  try {
    const bytes = new Uint8Array(await result.blob.arrayBuffer());
    const stealth = await detectStealthPngComp(bytes);
    if (stealth.present) {
      note.className = 'warn-text';
      note.textContent = `⚠ 带 ${STEALTH_MARKER}：参数藏在 alpha 最低位，只去文本块不够。`;
    } else if (!stealth.hasAlpha) {
      note.className = 'ok-text';
      note.textContent = '✓ 这张图没有 alpha 通道，带不了 alpha LSB 水印。';
    } else {
      note.className = 'ok-text';
      note.textContent = '✓ 前 128 个 alpha LSB 不是 stealth_pngcomp。';
    }
  } catch (error) {
    note.className = 'warn-text';
    note.textContent = `alpha LSB 未检查：${error?.message ?? error}`;
  }
}

export function createResultsView(app) {
  const root = h('div', { class: 'stage-view' });
  const viewer = h('div', { class: 'viewer' });
  const tools = h('div', { class: 'tools' });
  const meta = h('div', { class: 'meta' });
  const film = h('div', { class: 'filmstrip' });
  const selectedResultIds = new Set();
  let selectionMode = false;

  /* ---- 结果筛选 / 搜索（§3.7 第 3 项） ---- */
  const filter = emptyResultFilter();
  const filterBar = h('div', { class: 'result-filters' });
  const searchInput = h('input', {
    type: 'search',
    class: 'result-search',
    placeholder: '搜索 seed / 提示词…',
    'aria-label': '搜索结果（seed / 提示词）',
    oninput: (event) => {
      filter.query = event.target.value;
      applyFilterChange();
    },
  });
  const groupSelect = h('select', {
    'aria-label': '按组筛选',
    onchange: (event) => {
      filter.group = event.target.value;
      applyFilterChange();
    },
  });
  const modelSelect = h('select', {
    'aria-label': '按模型筛选',
    onchange: (event) => {
      filter.model = event.target.value;
      applyFilterChange();
    },
  });
  const dateSelect = h('select', {
    'aria-label': '按日期筛选',
    onchange: (event) => {
      filter.date = event.target.value;
      applyFilterChange();
    },
  });
  for (const item of RESULT_DATE_RANGES) {
    dateSelect.appendChild(h('option', { value: item.value }, item.label));
  }
  const clearFilterButton = h(
    'button',
    {
      class: 'btn ghost small',
      type: 'button',
      onclick: () => {
        Object.assign(filter, emptyResultFilter());
        applyFilterChange();
      },
    },
    '清除筛选',
  );
  const filterCount = h('span', { class: 'hint result-filter-count' });
  filterBar.append(searchInput, groupSelect, modelSelect, dateSelect, clearFilterButton, filterCount);
  root.append(viewer, tools, meta, filterBar, film);

  let lastFrameKey = '';

  /** 预览状态下按左右键切图；输入框、弹窗和生成中不抢键盘。 */
  function navigateResult(direction) {
    if (frameMode() !== 'result' || document.querySelector('.modal-backdrop, .lightbox')) return;
    const list = filtered();
    if (list.length < 2) return;
    const currentId = app.state.selectedResultId;
    const currentIndex = list.findIndex((item) => item.id === currentId);
    const start = currentIndex >= 0 ? currentIndex : 0;
    const nextIndex = (start + direction + list.length) % list.length;
    const next = list[nextIndex];
    if (next && next.id !== currentId) app.actions.selectResult(next.id);
  }

  document.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const target = event.target;
    if (target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(target.tagName))) {
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      navigateResult(-1);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      navigateResult(1);
    }
  });

  function results() {
    return app.state.results ?? [];
  }

  function filtered() {
    return filterResults(results(), filter, { now: Date.now() });
  }

  function syncSelect(select, options, value) {
    const signature = options.map((item) => `${item.value}\u0000${item.label}`).join('\u0001');
    if (select.dataset.optionsSig !== signature) {
      select.replaceChildren(...options.map((item) => h('option', { value: item.value }, item.label)));
      select.dataset.optionsSig = signature;
    }
    if (select.value !== value) select.value = value;
  }

  /** 刷新下拉可选项；已经不存在的结果（例如那条图被删了）对应的筛选值退回「全部」。 */
  function refreshFilters() {
    const all = results();
    const groupOptions = [
      { value: 'all', label: '全部组' },
      ...resultGroupOptions(all, app.state.batches ?? []),
    ];
    const modelOptions = [
      { value: 'all', label: '全部模型' },
      ...resultModelOptions(all, (model) => app.state.modelLabel?.(model) || model || '未知模型'),
    ];
    if (filter.group !== 'all' && !groupOptions.some((item) => item.value === filter.group)) filter.group = 'all';
    if (filter.model !== 'all' && !modelOptions.some((item) => item.value === filter.model)) filter.model = 'all';
    if (filter.date !== 'all' && !RESULT_DATE_RANGES.some((item) => item.value === filter.date)) filter.date = 'all';

    syncSelect(groupSelect, groupOptions, filter.group);
    syncSelect(modelSelect, modelOptions, filter.model);
    if (dateSelect.value !== filter.date) dateSelect.value = filter.date;
    if (searchInput.value !== filter.query) searchInput.value = filter.query;
  }

  function syncFilterChrome() {
    const all = results();
    const matched = filtered();
    filterBar.hidden = all.length === 0;
    filterCount.textContent = isFilterActive(filter)
      ? `筛选中 · ${matched.length} / ${all.length} 张`
      : `共 ${all.length} 张`;
    clearFilterButton.disabled = !isFilterActive(filter);
  }

  function syncSelectedIds() {
    const existing = new Set(results().map((item) => item.id));
    for (const id of selectedResultIds) {
      if (!existing.has(id)) selectedResultIds.delete(id);
    }
  }

  function filmButton(id) {
    return film.querySelector(`.film[data-result-id="${CSS.escape(id)}"]`);
  }

  function pulseFilm(id, className, delay = '0ms') {
    const btn = filmButton(id);
    if (!btn) return;
    btn.style.setProperty('--film-pick-delay', delay);
    btn.classList.remove('is-picking', 'is-unpicking');
    void btn.offsetWidth;
    btn.classList.add(className);
  }

  function enterSelectionMode() {
    selectionMode = true;
    selectedResultIds.clear();
    render();
  }

  function leaveSelectionMode() {
    selectionMode = false;
    selectedResultIds.clear();
    render();
  }

  function toggleResultSelection(id) {
    if (selectedResultIds.has(id)) {
      selectedResultIds.delete(id);
      pulseFilm(id, 'is-unpicking');
    } else {
      selectedResultIds.add(id);
      pulseFilm(id, 'is-picking');
    }
    render();
  }

  function selectVisibleResults() {
    let delay = 0;
    for (const result of filtered()) {
      if (!selectedResultIds.has(result.id)) {
        pulseFilm(result.id, 'is-picking', `${delay}ms`);
        delay += 45;
      }
      selectedResultIds.add(result.id);
    }
    render();
  }

  function waitFilmDiscard(buttons) {
    if (buttons.length === 0) return Promise.resolve();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return Promise.resolve();
    return new Promise((resolve) => {
      let left = buttons.length;
      const done = () => {
        left -= 1;
        if (left <= 0) resolve();
      };
      for (const btn of buttons) {
        btn.addEventListener('animationend', done, { once: true });
      }
      setTimeout(resolve, 520 + buttons.length * 28);
    });
  }

  async function deleteSelectedResults() {
    const ids = [...selectedResultIds].filter((id) => results().some((item) => item.id === id));
    if (ids.length === 0) return;
    const ok = await openModal({
      title: `删除选中的 ${ids.length} 张结果？`,
      body: '只删本地保存的图片与快照，不影响 NovelAI 侧记录。',
      confirmLabel: '删除所选',
      danger: true,
    });
    if (!ok) return;
    const discarding = ids.map((id) => filmButton(id)).filter(Boolean);
    discarding.forEach((btn, index) => {
      btn.style.setProperty('--film-discard-delay', `${index * 28}ms`);
      btn.classList.add('is-discarding');
    });
    await waitFilmDiscard(discarding);
    selectionMode = false;
    selectedResultIds.clear();
    await app.actions.deleteResults(ids);
  }

  function applyFilterChange() {
    // 钉住的图被筛掉了：改钉到当前筛选里最新的那张，避免「显示的是回退项、状态却还是钉住」。
    if (app.state.viewerFollow === 'pinned' && isFilterActive(filter)) {
      const matched = filtered();
      if (matched.length > 0 && !matched.some((item) => item.id === app.state.selectedResultId)) {
        app.actions.selectResult(matched[0].id);
        return;
      }
    }
    render();
  }

  function selected() {
    const id = app.state.selectedResultId;
    const direct = id ? results().find((item) => item.id === id) ?? null : null;
    if (!isFilterActive(filter)) return direct;
    const matched = filtered();
    if (matched.length === 0) return null;
    const byId = id ? matched.find((item) => item.id === id) ?? null : null;
    if (byId) return byId;
    if (!direct) return null; // 选中的组本来就没跑过：保持空态，不拿别组的图顶上
    return matched[0]; // 当前选中的图被筛掉了：显示筛选里最新的一张
  }

  function sendingTask() {
    return (app.state.engineState?.tasks ?? []).find((task) => task.status === 'sending') ?? null;
  }

  function resultSideButton(label, title, path, onclick, { disabled = false, danger = false } = {}) {
    return h(
      'button',
      {
        class: `btn ghost small viewer-side-action ${danger ? 'is-danger' : ''}`.trim(),
        type: 'button',
        title,
        'aria-label': label,
        disabled,
        onclick: () => void onclick(),
      },
      icon(path, { size: 15 }),
      h('span', {}, label),
    );
  }

  /** 结果图专属操作轨道：只有 result 帧会创建，空态和生成中不会占位。 */
  function buildResultSideActions(result, side) {
    const left = side === 'left';
    const items = left
      ? [
          resultSideButton(
            '下载图片',
            '选择下载原图，或下载移除 PNG 附加数据的清洁副本',
            ICONS.download,
            () => openDownloadOptions(result),
          ),
          resultSideButton(
            '导出清洁副本',
            '生成移除 PNG 文本块与 alpha LSB 参数的新副本；原图不变',
            ICONS.sparkle,
            () => downloadCleanCopy(result),
          ),
        ]
      : [
          resultSideButton(
            '生成变体',
            '点击后直接生成 3 张变体；加上当前原图共 4 张候选，默认 Strength 0.8 / Noise 0.1',
            ICONS.plus,
            () => app.actions.variationsResult(result.id),
          ),
          resultSideButton(
            '图生图 / 增强',
            '用这张结果作为底图，新建图生图 / 增强批次',
            ICONS.copy,
            () => openImg2ImgDialog(result, app),
          ),
          resultSideButton(
            '局部重绘',
            '在这张结果上画遮罩，创建局部重绘批次',
            ICONS.sparkle,
            () => openInpaintDialog(result, app),
          ),
          resultSideButton(
            '参考图',
            '用这张结果创建 Precise Reference 参考图批次',
            ICONS.zoom,
            () => openPreciseReferenceDialog(result, app),
          ),
          vibeTransferSupport(result.model)
            ? resultSideButton(
                'Vibe Transfer',
                '用这张 V4 / V4.5 结果创建 Vibe Transfer 批次；编码按源图与参数缓存',
                ICONS.sparkle,
                () => openVibeTransferDialog(result, app),
              )
            : null,
        ];

    return h(
      'div',
      { class: `viewer-side-actions viewer-side-actions-${side}`, 'aria-label': left ? '结果导出操作' : '结果再生成操作' },
      items,
    );
  }

  function frameMode() {
    if (app.state.preview?.url || sendingTask()) return 'live';
    if (selected()) return 'result';
    return 'empty';
  }

  function openDetail(result) {
    const rows = [
      ['模型', result.model ?? '—'],
      ['seed', String(result.seed ?? '—')],
      ['尺寸', `${result.width ?? '?'} × ${result.height ?? '?'}`],
      ['质量 / UC', `${result.qualityPresetId ?? '—'} / ${result.ucPresetId ?? '—'}`],
      ['画师串', result.artistText || '（无）'],
      ['全局正向词', result.promptPrefix || '（无）'],
      ['来源', artistSourceLabel(result.artistSource)],
      ['生成时间', formatDate(result.createdAt)],
      ['文件', `${result.mime ?? '—'} · ${formatBytes(result.size ?? result.blob?.size ?? 0)}`],
      ['批次 / 组 / 任务', `${result.batchId ?? '—'} / ${result.groupId ?? '—'} / ${result.taskId ?? '—'}`],
      ['correlation id', result.correlationId ?? '—'],
      ...(result.variation ? [['动作', 'Generate Variations · 图生图']] : []),
      ...(result.upscaledFrom
        ? [
            [
              '放大来源',
              `结果 ${result.upscaledFrom} · ${result.upscale?.model ?? '—'} · ${result.upscale?.factor ?? 4}× · declared_blur_sigma ${result.upscale?.declaredBlurSigma ?? '—'}`,
            ],
          ]
        : []),
      ...(result.upscaledFrom ? [['说明', '这是放大后的派生图；原图与源记录仍在历史里。']] : []),
    ];
    const kv = h('dl', { class: 'kv' });
    for (const [key, value] of rows) {
      kv.appendChild(h('dt', {}, key));
      kv.appendChild(h('dd', { class: 'break' }, value));
    }

    const download = h(
      'button',
      {
        class: 'btn ghost small',
        type: 'button',
        title: '选择下载原图，或下载移除 PNG 附加数据的清洁副本',
        onclick: () => openDownloadOptions(result),
      },
      '下载图片',
    );

    const body = h(
      'div',
      { class: 'stack', style: { gap: '10px' } },
      kv,
      h('div', { class: 'field-label' }, '原始输入（promptRaw）'),
      h('pre', { class: 'text-block' }, result.promptRaw || '（空）'),
      h('div', { class: 'field-label' }, '实际提交（promptSubmitted，含质量词）'),
      h('pre', { class: 'text-block' }, result.promptSubmitted || '（空）'),
      h('div', { class: 'field-label' }, '负向（含 UC 前缀）'),
      h('pre', { class: 'text-block' }, result.negative || '（空）'),
      h(
        'details',
        {},
        h('summary', { class: 'hint' }, '完整参数快照（parameters）'),
        h('pre', { class: 'text-block' }, JSON.stringify(result.params ?? {}, null, 2)),
      ),
    );

    const overlay = h('div', { class: 'modal-backdrop' });
    const close = () => {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay) close();
    });

    const stealthNote = h('div', { class: 'hint', hidden: true });
    const upscaleNote = h('div', { class: 'hint', hidden: true });

    const panel = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': '结果回查' },
      h('h2', {}, '结果回查'),
      body,
      h(
        'div',
        { class: 'actions' },
        download,
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '生成去掉 PNG 文本块（tEXt / zTXt / iTXt / eXIf）的新副本；原图与历史记录不变',
            onclick: () => {
              void downloadCleanCopy(result);
            },
          },
          '导出清洁副本',
        ),
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '用这张结果作为底图，新建图生图 / 增强批次',
            onclick: () => {
              close();
              openImg2ImgDialog(result, app);
            },
          },
          '图生图 / 增强',
        ),
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '在这张结果上画遮罩，创建局部重绘批次',
            onclick: () => {
              close();
              openInpaintDialog(result, app);
            },
          },
          '局部重绘',
        ),
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '用这张结果创建单张 Precise Reference 参考图批次（仅 V4.5 / V5）',
            onclick: () => {
              close();
              openPreciseReferenceDialog(result, app);
            },
          },
          '参考图',
        ),
        vibeTransferSupport(result.model)
          ? h(
              'button',
              {
                class: 'btn ghost small',
                type: 'button',
                title: '用这张 V4 / V4.5 结果创建单个 Vibe Transfer 批次；编码会按源图与参数缓存',
                onclick: () => {
                  close();
                  openVibeTransferDialog(result, app);
                },
              },
              'Vibe Transfer',
            )
          : null,
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            title: '只读检查：这张 PNG 的 alpha 最低位里有没有藏 stealth_pngcomp（去文本块清不掉的那一类）',
            onclick: () => {
              void checkAlphaLsb(result, stealthNote);
            },
          },
          '查 alpha LSB',
        ),
        result.upscaledFrom
          ? null
          : h(
              'button',
              {
                class: 'btn ghost small',
                type: 'button',
                disabled:
                  Boolean(app.state.engineRunning || app.state.upscaling) ||
                  !String(result.mime ?? 'image/png').startsWith('image/png'),
                title: app.state.engineRunning
                  ? '队列运行中：等生成队列停下后再放大，避免同时发两个请求'
                  : app.state.upscaling
                    ? '已有一次放大正在进行，请稍候'
                    : !String(result.mime ?? 'image/png').startsWith('image/png')
                      ? '放大只支持 PNG 结果'
                      : '调用官方 /ai/upscale（V5 Curated，固定 4×）；可能消耗 Anlas，不显示金额',
                onclick: async (event) => {
                  const button = event.currentTarget;
                  const ok = await openModal({
                    title: 'AI 放大 4×？',
                    body: h(
                      'div',
                      { class: 'stack', style: { gap: '6px' } },
                      h(
                        'div',
                        { class: 'break' },
                        '会调用官方 /ai/upscale（V5 Curated，固定 4×，不发送 scale 与尺寸参数），把这张图上传到当前 API 端点。',
                      ),
                      h(
                        'div',
                        { class: 'break' },
                        '这可能消耗 Anlas；Opus 的免费额度是否覆盖以官方扣费为准，这里不显示金额；额度不足会返回 402。',
                      ),
                      h(
                        'div',
                        { class: 'break' },
                        '原图与记录不会被覆盖，放大结果会作为新的一条保存在历史里。',
                      ),
                    ),
                    confirmLabel: '开始放大',
                  });
                  if (!ok) return;
                  if (button) {
                    button.disabled = true;
                    button.textContent = '放大中…';
                  }
                  upscaleNote.hidden = false;
                  upscaleNote.className = 'hint';
                  upscaleNote.textContent = '正在请求官方放大（V5 Curated 4×），可能要等几十秒…';
                  try {
                    const info = await app.actions.upscaleResult(result.id);
                    close();
                    if (info?.ids?.[0]) app.actions.selectResult(info.ids[0]);
                  } catch (error) {
                    if (button) {
                      button.disabled = false;
                      button.textContent = 'AI 放大 4×';
                    }
                    upscaleNote.className = 'error-text';
                    const corr = error?.correlationId ? ` · correlation id ${error.correlationId}` : '';
                    upscaleNote.textContent = `放大失败：${error?.message ?? error}${corr}`;
                  }
                },
              },
              'AI 放大 4×',
            ),
        result.upscaledFrom
          ? null
          : h(
              'button',
              {
                class: 'btn ghost small',
                type: 'button',
                title: '新建 1 组 1 张的批次：继承 prompt / 负向 / 画师串 / 模型与参数，seed 用新的随机值',
                onclick: async () => {
                  close();
                  await app.actions.cloneResult(result.id, 'copy');
                },
              },
              '复制为新任务',
            ),
        result.upscaledFrom
          ? null
          : h(
              'button',
              {
                class: 'btn ghost small',
                type: 'button',
                title: '新建 1 组 1 张的批次：seed 与参数完全用这条结果的快照',
                onclick: async () => {
                  close();
                  await app.actions.cloneResult(result.id, 'replay');
                },
              },
              '按快照复跑',
            ),
        h(
          'button',
          {
            class: 'btn danger small',
            type: 'button',
            onclick: async () => {
              const ok = await openModal({
                title: '删除这条结果？',
                body: '只删本地保存的图片，不影响 NovelAI 侧的任何东西。',
                confirmLabel: '删除',
                danger: true,
              });
              if (!ok) return;
              close();
              await app.actions.deleteResult(result.id);
            },
          },
          '删除',
        ),
        h('button', { class: 'btn', type: 'button', onclick: close }, '关闭'),
      ),
      // 这一行是给「查元数据」用的：页面上的图永远是原图，导出的才是清洁副本。
      h(
        'div',
        { class: 'hint' },
        '导出的是新文件 nai-<seed>_clean.png：同时清除 PNG 文本元数据和 NovelAI alpha LSB 隐式参数。可把下载文件拖进「查 PNG」或官方解析工具核对；页面上这张大图仍然是原图。',
      ),
      upscaleNote,
      stealthNote,
    );
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
  }

  function compareOptionLabel(result) {
    const parts = [`seed ${result.seed ?? '—'}`];
    if ((Number(result.sampleCount) || 1) > 1) parts.push(`#${(Number(result.sampIx) || 0) + 1}`);
    parts.push(app.state.modelLabel(result.model ?? '') || result.model || '未知模型');
    parts.push(formatDate(result.createdAt));
    return parts.join(' · ');
  }

  function openCompareDialog() {
    const all = results();
    if (all.length < 2) return;

    const current = selected() ?? all[0];
    const pool = filtered();
    const poolIndex = current ? pool.findIndex((item) => item.id === current.id) : -1;
    let other = null;
    if (poolIndex >= 0) other = pool[poolIndex + 1] ?? pool[poolIndex - 1] ?? null;
    if (!other) other = all.find((item) => item.id !== current?.id) ?? null;
    if (!current || !other) return;

    let idA = current.id;
    let idB = other.id;

    const pickA = h('select', { 'aria-label': '对比 A 结果' });
    const pickB = h('select', { 'aria-label': '对比 B 结果' });
    for (const result of all) {
      const label = compareOptionLabel(result);
      pickA.appendChild(h('option', { value: result.id }, label));
      pickB.appendChild(h('option', { value: result.id }, label));
    }
    pickA.value = idA;
    pickB.value = idB;

    const grid = h('div', { class: 'ab-grid' });
    const summary = h('div', { class: 'ab-summary' });
    const table = h('div', { class: 'ab-rows' });

    function panel(letter, result) {
      if (!result) {
        return h(
          'figure',
          { class: 'ab-panel' },
          h('div', { class: 'ab-shot' }, '结果已不在本地'),
        );
      }
      return h(
        'figure',
        { class: 'ab-panel' },
        h(
          'div',
          { class: 'ab-shot' },
          h('img', { src: urlFor(result), alt: `${letter} 结果 seed ${result.seed ?? '—'}` }),
        ),
        h(
          'figcaption',
          { class: 'ab-cap' },
          h('b', {}, letter),
          ` · ${app.state.modelLabel(result.model ?? '')} · seed ${result.seed ?? '—'} · ${result.width ?? '?'}×${result.height ?? '?'}`,
          h('div', { class: 'hint' }, formatDate(result.createdAt)),
        ),
      );
    }

    function syncCompare() {
      const a = all.find((item) => item.id === idA) ?? null;
      const b = all.find((item) => item.id === idB) ?? null;
      clear(grid);
      grid.append(panel('A', a), panel('B', b));
      const cmp = compareResults(a, b, {
        modelLabel: (model) => app.state.modelLabel?.(model) || model || '未知模型',
      });
      clear(table);
      for (const row of cmp.rows) {
        table.appendChild(
          h(
            'div',
            { class: `ab-row ${row.same ? '' : 'is-diff'}`.trim() },
            h('div', { class: 'ab-key' }, row.label),
            h('div', { class: 'ab-val' }, h('span', { class: 'ab-tag' }, 'A'), row.a || '（空）'),
            h('div', { class: 'ab-val' }, h('span', { class: 'ab-tag' }, 'B'), row.b || '（空）'),
          ),
        );
      }
      summary.textContent = !cmp.ready
        ? '请选择两张结果。'
        : cmp.same
          ? '这些参数完全一致（可能来自同一请求的不同张）。'
          : `有 ${cmp.differing.length} 项不同：${cmp.differing.join('、')}`;
    }

    const swapBtn = h(
      'button',
      {
        class: 'btn ghost small',
        type: 'button',
        title: '交换 A / B',
        onclick: () => {
          [idA, idB] = [idB, idA];
          pickA.value = idA;
          pickB.value = idB;
          syncCompare();
        },
      },
      '交换 A / B',
    );

    pickA.addEventListener('change', () => {
      idA = pickA.value;
      syncCompare();
    });
    pickB.addEventListener('change', () => {
      idB = pickB.value;
      syncCompare();
    });

    const body = h(
      'div',
      { class: 'ab-compare' },
      h(
        'div',
        { class: 'ab-pickers' },
        h('div', { class: 'field' }, h('label', {}, '对比 A'), pickA),
        swapBtn,
        h('div', { class: 'field' }, h('label', {}, '对比 B'), pickB),
      ),
      grid,
      summary,
      table,
      h(
        'div',
        { class: 'hint' },
        '单张结果的差异不能当成风格定论：seed、采样器等也会影响画面；建议多跑几张再看趋势。',
      ),
    );

    openDialog({ title: 'A/B 对比', body, width: 'min(980px, 96vw)' });
    syncCompare();
  }

  function buildFrame() {
    const mode = frameMode();
    const result = selected();
    const live = sendingTask();

    if (mode === 'live') {
      const preview = app.state.preview ?? {};
      const total = preview.total ?? app.state.batch?.shared?.steps ?? 0;
      const step = Number.isFinite(preview.step) ? preview.step : null;
      const hasFrame = Boolean(preview.url);
      const shared = app.state.batch?.shared ?? {};
      const ratio = `${shared.width || 832} / ${shared.height || 1216}`;
      const frame = h(
        'div',
        {
          class: `frame is-live ${hasFrame ? 'has-frame' : 'is-waiting'}`.trim(),
          'aria-label': '正在生成',
          style: { aspectRatio: ratio },
        },
        hasFrame ? h('img', { src: preview.url, alt: '生成中的中间帧' }) : null,
        h('div', { class: 'scan' }),
        hasFrame
          ? null
          : h(
              'div',
              { class: 'live-waiting' },
              h('span', { class: 'live-waiting-dot' }),
              h('span', {}, '等待第一帧'),
            ),
        h(
          'div',
          { class: 'frame-chips' },
          h('span', { class: 'chip-float' }, app.state.modelLabel(app.state.batch?.shared?.model ?? '') || '生成中'),
          h('span', { class: 'chip-float mono' }, `seed ${live?.seed ?? preview.seed ?? '—'}`),
        ),
        h(
          'div',
          { class: 'live-badge' },
          h('span', { class: 'live-spinner' }),
          h('span', {}, '生成中'),
          h('b', {}, liveBadgeText(preview, step, total, hasFrame)),
        ),
      );
      return frame;
    }

    if (mode === 'result' && result) {
      const frame = h(
        'div',
        {
          class: 'frame',
          role: 'button',
          tabindex: '0',
          'aria-label': '放大查看',
          style: { aspectRatio: `${result.width || 832} / ${result.height || 1216}` },
          onclick: () => showLightbox(urlFor(result)),
        },
        h('img', { src: urlFor(result), alt: `seed ${result.seed}` }),
        h(
          'div',
          { class: 'frame-chips' },
          h('span', { class: 'chip-float' }, app.state.modelLabel(result.model ?? '')),
          h('span', { class: 'chip-float mono' }, `seed ${result.seed ?? '—'}`),
          result.upscale
            ? h('span', { class: 'chip-float' }, `放大 ${result.upscale.factor ?? UPSCALE.factor}×`)
            : null,
          app.state.viewerFollow === 'pinned' && result.id === app.state.selectedResultId
            ? h('span', { class: 'chip-float is-pinned', title: '已钉住：新结果不会抢画面' }, '已钉住')
            : null,
        ),
      );
      if (lastFrameKey !== `r:${result.id}`) {
        lastFrameKey = `r:${result.id}`;
        frame.classList.add('pop');
      }
      frame.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          showLightbox(urlFor(result));
        }
      });
      return h(
        'div',
        { class: 'viewer-result-layout' },
        buildResultSideActions(result, 'left'),
        frame,
        buildResultSideActions(result, 'right'),
      );
    }

    const noMatch = results().length > 0 && isFilterActive(filter) && filtered().length === 0;
    return h(
      'div',
      { class: 'frame' },
      h(
        'div',
        { class: 'viewer-empty' },
        brandEmptyArt(),
        h('strong', {}, noMatch ? '没有符合筛选的结果' : '还没有画面'),
        h(
          'p',
          {},
          noMatch
            ? '试试放宽或清除筛选，或换一个搜索词。'
            : '左边选一组，右栏写 prompt；点「开始」后第一张会在这里亮起来。',
        ),
      ),
    );
  }

  function buildTools() {
    const result = selected();
    const list = filtered();
    const all = results();
    const index = result ? list.findIndex((item) => item.id === result.id) : -1;
    const auto = app.state.viewerFollow !== 'pinned';

    const prev = h(
      'button',
      {
        class: 'btn ghost small',
        type: 'button',
        disabled: list.length < 2,
        onclick: () => {
          const next = list[(index - 1 + list.length) % list.length];
          if (next) app.actions.selectResult(next.id);
        },
      },
      icon(ICONS.left, { size: 13 }),
      '上一张',
    );
    const next = h(
      'button',
      {
        class: 'btn ghost small',
        type: 'button',
        disabled: list.length < 2,
        onclick: () => {
          const target = list[(index + 1 + list.length) % list.length];
          if (target) app.actions.selectResult(target.id);
        },
      },
      '下一张',
      icon(ICONS.right, { size: 13 }),
    );

    const row = h('div', { class: 'btn-row', style: { display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' } });

    // 跟随 / 钉住（问题 3）：默认跟随最新，主动挑图后钉住。显式开关比隐式恢复好理解，
    // 钉住时查看器角标也会写「已钉住」，避免用户以为画面卡了。
    row.appendChild(
      h(
        'button',
        {
          class: `btn ghost small ${auto ? 'is-on' : ''}`.trim(),
          type: 'button',
          'aria-pressed': auto ? 'true' : 'false',
          title: auto
            ? '跟随最新：新完成的图会自动显示。点一下钉住当前这张。'
            : '已钉住当前这张，新结果不再抢画面。点一下恢复跟随最新。',
          onclick: () => {
            if (!auto) {
              app.actions.toggleViewerFollow();
              return;
            }
            // 筛选生效时 state 里选中的可能是一张被筛掉的图；钉住「实际显示的那张」才对。
            const shown = selected();
            if (shown) app.actions.selectResult(shown.id);
            else app.actions.toggleViewerFollow();
          },
        },
        auto ? '跟随最新' : '已钉住',
      ),
    );

    row.append(prev, next);

    if (result) {
      row.appendChild(
        h(
          'button',
          { class: 'btn ghost small', type: 'button', onclick: () => showLightbox(urlFor(result)) },
          icon(ICONS.zoom, { size: 13 }),
          '放大',
        ),
      );
      row.appendChild(
        h(
          'button',
          { class: 'btn ghost small', type: 'button', onclick: () => openDetail(result) },
          '回查',
        ),
      );
      row.appendChild(
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            onclick: async () => {
              const ok = await openModal({
                title: '删除这条结果？',
                body: '只删本地保存的图片，不影响 NovelAI 侧的任何东西。',
                confirmLabel: '删除',
                danger: true,
              });
              if (ok) await app.actions.deleteResult(result.id);
            },
          },
          '删除',
        ),
      );
    }

    // A/B 对比：把当前显示的那张当 A，再挑一张当 B；弹窗里可换任意两条。
    row.appendChild(
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          disabled: all.length < 2,
          title: '并排对比两条结果（提示词 / seed / 模型 / 采样器 / 步数 / 引导等）',
          onclick: () => openCompareDialog(),
        },
        'A/B 对比',
      ),
    );

    // 批量下载 / PNG 查看器：与当前选中项无关，任何时候都能用。
    row.appendChild(
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          disabled: all.length === 0,
          title: '把结果打包成 ZIP 下载（可选原图 / 清洁副本）',
          onclick: () =>
            openBatchDownload({
              results: all,
              currentBatchId: app.state.batch?.id ?? null,
            }),
        },
        '批量下载',
      ),
    );
    row.appendChild(
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          title: '解析任意 NovelAI PNG 的参数（本地读取，不上传）',
          onclick: () => openPngViewer(app),
        },
        '查 PNG',
      ),
    );

    return row;
  }

  function buildMeta() {
    const result = selected();
    if (result) {
      return h(
        'span',
        {},
        h('b', {}, app.state.modelLabel(result.model ?? '')),
        result.variation ? ' · 生成变体' : '',
        result.upscale ? ` · 放大 ${result.upscale.factor ?? UPSCALE.factor}×` : '',
        ' · ',
        `${result.width ?? '?'}×${result.height ?? '?'}`,
        ' · ',
        `seed ${result.seed ?? '—'}`,
        ' · ',
        formatDate(result.createdAt),
        result.promptRaw ? ` · ${result.promptRaw}` : '',
        h('span', { class: 'hint viewer-keyboard-hint' }, ' · ← / → 切图'),
      );
    }
    const live = sendingTask();
    if (live) {
      return h('span', {}, h('b', {}, '正在生成'), ` · ${live.artistText || '无画师串'} · seed ${live.seed ?? '—'}`);
    }
    if (isFilterActive(filter) && results().length > 0 && filtered().length === 0) {
      return h('span', {}, '没有符合当前筛选的结果。');
    }
    return h('span', {}, '选择一张结果，或开始一批新的生成。');
  }

  function onFilmClick(event) {
    const btn = event.currentTarget;
    const id = btn.dataset.resultId;
    if (!id) return;
    if (selectionMode) toggleResultSelection(id);
    else app.actions.selectResult(id);
  }

  function onFilmAnimEnd(event) {
    if (event.target !== event.currentTarget) return;
    const name = event.animationName;
    if (name === 'film-pick' || name === 'film-unpick') {
      event.currentTarget.classList.remove('is-picking', 'is-unpicking');
    }
  }

  function createFilmButton(result) {
    const img = h('img', { alt: '', loading: 'lazy' });
    const mark = h('span', { class: 'film-select-mark', 'aria-hidden': 'true' });
    const btn = h(
      'button',
      {
        class: 'film',
        type: 'button',
        dataset: { resultId: result.id },
        onclick: onFilmClick,
        onanimationend: onFilmAnimEnd,
      },
      img,
      mark,
    );
    return btn;
  }

  function updateFilmButton(btn, result, index, current) {
    const active = result.id === current?.id;
    const picked = selectedResultIds.has(result.id);
    btn.classList.add('film');
    btn.classList.toggle('is-on', active);
    btn.classList.toggle('is-picked', picked);
    btn.dataset.resultId = result.id;
    btn.style.setProperty('--film-i', String(index));
    btn.title = `seed ${result.seed} · ${app.state.modelLabel(result.model ?? '')}${
      result.upscale ? ` · 放大 ${result.upscale.factor ?? UPSCALE.factor}×` : ''
    } · ${formatDate(result.createdAt)}`;
    btn.setAttribute(
      'aria-label',
      `${selectionMode ? (picked ? '取消选择' : '选择') : '查看'}结果 seed ${result.seed}${result.upscale ? '（放大）' : ''}`,
    );
    btn.setAttribute('aria-pressed', selectionMode ? (picked ? 'true' : 'false') : active ? 'true' : 'false');
    const img = btn.querySelector('img');
    const src = urlFor(result);
    if (img && img.getAttribute('src') !== src) img.setAttribute('src', src);
    const mark = btn.querySelector('.film-select-mark');
    if (mark) mark.textContent = picked ? '✓' : '';
  }

  function buildFilmBar() {
    const selectedCount = selectedResultIds.size;
    return h(
      'div',
      { class: 'film-selection-bar' },
      selectionMode ? h('span', { class: 'film-selection-count' }, `已选 ${selectedCount} 张`) : null,
      selectionMode
        ? h('button', { class: 'btn ghost small', type: 'button', onclick: selectVisibleResults }, '全选当前筛选')
        : null,
      selectionMode
        ? h('button', { class: 'btn ghost small', type: 'button', onclick: leaveSelectionMode }, '取消选择')
        : h(
            'button',
            {
              class: 'btn ghost small',
              type: 'button',
              title: '选择多张结果后一次删除',
              onclick: enterSelectionMode,
            },
            '多选删除',
          ),
      selectionMode
        ? h(
            'button',
            {
              class: 'btn danger small',
              type: 'button',
              disabled: selectedCount === 0,
              onclick: () => void deleteSelectedResults(),
            },
            '删除所选',
          )
        : null,
    );
  }

  function buildFilm() {
    const all = results();
    const list = filtered();
    syncSelectedIds();
    film.classList.toggle('is-selecting', selectionMode);

    if (all.length === 0 || list.length === 0) {
      clear(film);
      film.appendChild(
        h('span', { class: 'film-empty' }, all.length === 0 ? '结果会按完成顺序排在这里。' : '没有符合筛选的结果。'),
      );
      return;
    }

    const current = selected();
    let thumbs = film.querySelector('.film-thumbs');
    const filmScrollLeft = film.scrollLeft;
    const thumbsScrollLeft = thumbs?.scrollLeft ?? 0;
    if (!thumbs) {
      clear(film);
      thumbs = h('div', { class: 'film-thumbs' });
      film.append(thumbs, buildFilmBar());
    } else {
      const bar = film.querySelector('.film-selection-bar');
      if (bar) bar.replaceWith(buildFilmBar());
      else film.appendChild(buildFilmBar());
    }

    const kept = new Map();
    for (const node of thumbs.querySelectorAll('.film')) {
      kept.set(node.dataset.resultId, node);
    }
    const next = [];
    for (const [index, result] of list.entries()) {
      const btn = kept.get(result.id) ?? createFilmButton(result);
      updateFilmButton(btn, result, index, current);
      next.push(btn);
    }
    thumbs.replaceChildren(...next);
    // 选图会触发一次结果查看器重绘，但不能把用户已经滑到 B / 中间位置的胶片条
    // 重置到开头；响应式布局下外层和内层都可能是滚动容器。
    film.scrollLeft = filmScrollLeft;
    thumbs.scrollLeft = thumbsScrollLeft;
  }

  function renderViewer() {
    clear(viewer);
    viewer.appendChild(buildFrame());
    clear(tools);
    tools.appendChild(buildTools());
    clear(meta);
    meta.appendChild(buildMeta());
  }

  function render() {
    pruneUrls(results());
    refreshFilters();
    renderViewer();
    buildFilm();
    syncFilterChrome();
  }

  return { el: root, render, renderViewer };
}
