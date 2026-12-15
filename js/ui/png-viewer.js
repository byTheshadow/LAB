/**
 * 站内 NovelAI PNG 查看器（§3.4 第 16 项）+ 导入中心（§3.4 第 13 项，2026-12-15）。
 *
 * 拖进来 / 选一张 PNG，本地只读解析文本块与 Comment JSON，展示 prompt、负向、
 * seed、模型来源、尺寸、steps、scale、sampler、cfg_rescale、n_samples 等。
 * **不上传**：整个流程只用 FileReader + 纯函数。解析失败的块不会让整张图失败。
 *
 * 解析成功后，底部「导入中心」给两个动作：
 * - 画师串入库：识别 prompt 开头的画师 tag，勾选存成一条画师串；
 * - 导入到跑图区：正向拆成 tag 清单，勾选要挖掉的外貌 tag（换成占位符），
 *   或原样整串导入成一个新批次（seed 锁定、不自动开始）。
 */

import { h, clear } from './dom.js';
import { openDialog } from './shell.js';
import { readPngMetadata } from '../image/png-meta.js';
import { STEALTH_MARKER, detectStealthPngComp } from '../image/png-alpha.js';
import {
  APPEARANCE_PLACEHOLDER,
  leadingArtistTags,
  splitTopLevel,
  stripTagsFromPrompt,
} from '../artists/parse.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function row(label, value, { mono = false } = {}) {
  if (value === null || value === undefined || value === '') return null;
  return h(
    'div',
    { class: 'png-row' },
    h('span', { class: 'png-key' }, label),
    h('span', { class: `png-val${mono ? ' mono' : ''}` }, String(value)),
  );
}

function fieldRows(fields) {
  if (!fields) return [];
  const rows = [
    row('seed', fields.seed, { mono: true }),
    row('尺寸', fields.width && fields.height ? `${fields.width} × ${fields.height}` : null, { mono: true }),
    row('steps', fields.steps, { mono: true }),
    row('引导 / scale', fields.scale, { mono: true }),
    row('cfg_rescale', fields.cfgRescale, { mono: true }),
    row('采样器', fields.sampler, { mono: true }),
    row('noise schedule', fields.noiseSchedule, { mono: true }),
    row('一次请求张数', fields.nSamples, { mono: true }),
    row('img2img strength', fields.strength, { mono: true }),
    row('角色 prompt', fields.characterCaptions.length > 0 ? `${fields.characterCaptions.length} 个` : null),
  ].filter(Boolean);
  return rows;
}

function textBlock(label, text) {
  if (!text) return null;
  return h(
    'div',
    { class: 'png-text' },
    h('div', { class: 'png-key' }, label),
    h('pre', { class: 'text-block png-pre' }, text),
  );
}

function stealthBlock(stealth) {
  if (!stealth) return null;
  if (stealth.error) {
    return h('div', { class: 'hint' }, `alpha LSB 未检查：${stealth.error}`);
  }
  if (stealth.present) {
    return h(
      'div',
      { class: 'warn-text' },
      `⚠ 像素里带 ${STEALTH_MARKER}：文本块删掉也不够，参数仍藏在 alpha 最低位。`,
    );
  }
  return h(
    'div',
    { class: 'ok-text' },
    stealth.hasAlpha
      ? '✓ 前 128 个 alpha LSB 不是 stealth_pngcomp。'
      : '✓ 这张图没有 alpha 通道，带不了 alpha LSB 水印。',
  );
}

/** 一行勾选项。 */
function checkRow({ checked, label, hint, onchange }) {
  return h(
    'label',
    { class: 'check', style: { alignItems: 'baseline' } },
    h('input', {
      type: 'checkbox',
      checked: Boolean(checked),
      onchange: (event) => onchange?.(event.target.checked),
    }),
    h('span', { class: 'mono', style: { whiteSpace: 'normal' } }, label),
    hint ? h('span', { class: 'hint' }, hint) : null,
  );
}

/**
 * 画师串入库：列出识别到的画师 tag（默认全选），确认后存成一条画师串。
 */
function openArtistImport(app, meta, closeViewer) {
  const tags = leadingArtistTags(meta.fields?.prompt);
  const checks = tags.map(() => true);

  const body = h(
    'div',
    { class: 'stack', style: { gap: '8px' } },
    h('div', { class: 'hint' }, `识别到 ${tags.length} 个画师 tag（默认全选，取消勾选即不导入）：`),
    ...tags.map((tag, i) => checkRow({ checked: true, label: tag.original, hint: tag.label, onchange: (value) => { checks[i] = value; } })),
  );

  openDialog({
    title: '画师串入库',
    body,
    width: '720px',
    actions: [
      {
        label: '导入到画师串库',
        className: 'pri',
        onClick: async (close) => {
          const picked = tags.filter((_, i) => checks[i]).map((tag) => tag.original);
          await app.actions.importArtistsFromPng(picked, meta.fields?.seed);
          close();
          closeViewer?.();
        },
      },
    ],
  });
}

/**
 * 导入到跑图区：正向拆成 tag 清单（默认全不勾），勾选 = 挖掉并换占位符；
 * 支持「原样整串导入」与「挖掉勾选」两个动作。
 */
function openImportPreview(app, meta, closeViewer) {
  const prompt = typeof meta.fields?.prompt === 'string' ? meta.fields.prompt : '';
  const segments = splitTopLevel(prompt)
    .map(([start, end]) => prompt.slice(start, end).trim())
    .filter(Boolean);
  const checks = segments.map(() => false);

  const preview = h('pre', { class: 'text-block png-pre' }, prompt || '（正向为空）');
  function refreshPreview() {
    const remove = segments.filter((_, i) => checks[i]);
    const stripped = stripTagsFromPrompt(prompt, { remove });
    preview.textContent = stripped || '（全部挖空）';
  }

  const body = h(
    'div',
    { class: 'stack', style: { gap: '10px' } },
    h(
      'div',
      { class: 'hint' },
      `勾选要挖掉的「别人外貌」tag，它们会被换成一个占位符 ${APPEARANCE_PLACEHOLDER}（之后你在跑图区把它改成自己的描述）。`,
    ),
    h(
      'div',
      { class: 'stack', style: { gap: '6px', maxHeight: '260px', overflow: 'auto' } },
      ...segments.map((seg, i) =>
        checkRow({
          checked: false,
          label: seg,
          onchange: (value) => {
            checks[i] = value;
            refreshPreview();
          },
        }),
      ),
    ),
    h('div', { class: 'field-label' }, '导入后的正向预览'),
    preview,
  );

  openDialog({
    title: '导入到跑图区（可挖空外貌）',
    body,
    width: '720px',
    actions: [
      {
        label: '原样整串导入',
        onClick: async (close) => {
          await app.actions.importFromPng(meta, { strip: [] });
          close();
          closeViewer?.();
        },
      },
      {
        label: '导入（挖掉勾选）',
        className: 'pri',
        onClick: async (close) => {
          const strip = segments.filter((_, i) => checks[i]);
          await app.actions.importFromPng(meta, { strip });
          close();
          closeViewer?.();
        },
      },
    ],
  });
}

async function renderFile(app, container, actionsBox, closeViewer, file) {
  clear(container);
  clear(actionsBox);
  container.appendChild(h('div', { class: 'hint' }, `正在读取 ${file.name}…`));

  let meta;
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
    meta = await readPngMetadata(bytes);
  } catch (error) {
    clear(container);
    container.appendChild(
      h('div', { class: 'error-text' }, `读不出来：${error?.message ?? error}`),
    );
    return;
  }

  // alpha LSB 是另一条独立的泄漏通道（§3.4 第 7 项）：文本块干净不代表像素干净。
  let stealth = null;
  try {
    stealth = await detectStealthPngComp(bytes);
  } catch (error) {
    stealth = { error: error?.message ?? String(error) };
  }

  clear(container);
  // 注意：这里是原生 Element.append；它会把 null 转成文本节点「null」。
  // 自定义 h() 会忽略 null/false，所以这里先用数组 + filter(Boolean) 兜住可选块。
  const blocks = [
    h(
      'div',
      { class: 'png-head' },
      h('strong', {}, file.name),
      h('span', { class: 'hint' }, `${formatBytes(file.size)} · 本地解析，未上传`),
    ),
    h(
      'div',
      { class: 'png-rows' },
      row('Software', meta.software),
      row('Source', meta.source),
      row('Description', meta.description),
      ...fieldRows(meta.fields),
    ),
    stealthBlock(stealth),
    meta.fields?.prompt ? textBlock('正向 prompt', meta.fields.prompt) : null,
    meta.fields?.negative ? textBlock('负向 prompt（已含 UC）', meta.fields.negative) : null,
    meta.commentError ? h('div', { class: 'warn-text' }, meta.commentError) : null,
    meta.comment
      ? h(
          'details',
          { class: 'png-raw' },
          h('summary', {}, '原始 Comment JSON'),
          h('pre', { class: 'text-block png-pre' }, JSON.stringify(meta.comment, null, 2)),
        )
      : h('div', { class: 'hint' }, '这个文件没有 Comment 文本块（可能已被清理过，或不是 NovelAI 出的图）。'),
    meta.chunks.length === 0
      ? null
      : h(
          'details',
          { class: 'png-raw' },
          h('summary', {}, `全部文本块（${meta.chunks.length}）`),
          h(
            'div',
            { class: 'png-rows' },
            ...meta.chunks.map((chunk) =>
              h('div', { class: 'png-row' }, h('span', { class: 'png-key' }, `${chunk.type} · ${chunk.keyword}`)),
            ),
          ),
        ),
  ].filter(Boolean);
  container.append(...blocks);

  renderImportCenter(app, actionsBox, meta, closeViewer);
}

/** 导入中心：画师串入库 + 导入到跑图区。 */
function renderImportCenter(app, actionsBox, meta, closeViewer) {
  const fields = meta?.fields;
  const hasPrompt = typeof fields?.prompt === 'string' && fields.prompt.trim();
  const hasSeed = Number.isInteger(fields?.seed);
  if (!hasPrompt && !hasSeed) {
    actionsBox.appendChild(h('div', { class: 'hint' }, '这张图没有可导入的 prompt / seed。'));
    return;
  }

  const artistCount = leadingArtistTags(fields?.prompt ?? '').length;

  actionsBox.append(
    h('div', { class: 'field-label' }, '导入中心'),
    h(
      'div',
      { class: 'btn-row', style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
      h(
        'button',
        {
          class: 'btn ghost',
          type: 'button',
          disabled: artistCount === 0,
          title: artistCount === 0 ? '这张图开头没有 `artist:` / `(artist)` 式画师 tag' : '把开头的画师 tag 存进画师串库',
          onclick: () => openArtistImport(app, meta, closeViewer),
        },
        `画师串入库${artistCount > 0 ? `（${artistCount}）` : ''}`,
      ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onclick: () => openImportPreview(app, meta, closeViewer),
        },
        '导入到跑图区',
      ),
    ),
  );
}

/** 打开查看器 + 导入中心。 */
export function openPngViewer(app) {
  const container = h('div', { class: 'stack', style: { gap: '10px' } });
  const actionsBox = h('div', { class: 'stack', style: { gap: '8px', marginTop: '4px' } });
  // 导入完成后要连查看器一起关掉；openDialog 的 close 在下面才拿到，用 thunk 惰性取。
  let closeViewer = null;
  const closeViewerFn = () => closeViewer?.();

  const input = h('input', {
    type: 'file',
    accept: 'image/png,.png',
    style: { display: 'none' },
    onchange: (event) => {
      const file = event.target.files?.[0];
      if (file) void renderFile(app, container, actionsBox, closeViewerFn, file);
    },
  });

  const drop = h(
    'div',
    {
      class: 'png-drop',
      role: 'button',
      tabindex: '0',
      'aria-label': '选择或拖入 PNG 文件',
      onclick: () => input.click(),
      onkeydown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          input.click();
        }
      },
      ondragover: (event) => {
        event.preventDefault();
        drop.classList.add('is-over');
      },
      ondragleave: () => drop.classList.remove('is-over'),
      ondrop: (event) => {
        event.preventDefault();
        drop.classList.remove('is-over');
        const file = event.dataTransfer?.files?.[0];
        if (file) void renderFile(app, container, actionsBox, closeViewerFn, file);
      },
    },
    h('strong', {}, '把 NovelAI 的 PNG 拖进来'),
    h('span', { class: 'hint' }, '或点这里选文件；只在本机解析，不上传服务器'),
  );

  const body = h('div', { class: 'stack', style: { gap: '12px' } }, drop, input, container, actionsBox);
  const viewer = openDialog({ title: 'PNG 查看器', body, width: '720px' });
  closeViewer = viewer.close;
}
