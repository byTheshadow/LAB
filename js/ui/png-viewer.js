/**
 * 站内 NovelAI PNG 查看器（§3.4 第 16 项）。
 *
 * 拖进来 / 选一张 PNG，本地只读解析文本块与 Comment JSON，展示 prompt、负向、
 * seed、模型来源、尺寸、steps、scale、sampler、cfg_rescale、n_samples 等。
 * **不上传**：整个流程只用 FileReader + 纯函数。解析失败的块不会让整张图失败。
 */

import { h, clear } from './dom.js';
import { openDialog } from './shell.js';
import { readPngMetadata } from '../image/png-meta.js';
import { STEALTH_MARKER, detectStealthPngComp } from '../image/png-alpha.js';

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

async function renderFile(container, file) {
  clear(container);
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
  container.append(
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
  );
}

/** 打开查看器。 */
export function openPngViewer() {
  const container = h('div', { class: 'stack', style: { gap: '10px' } });
  const input = h('input', {
    type: 'file',
    accept: 'image/png,.png',
    style: { display: 'none' },
    onchange: (event) => {
      const file = event.target.files?.[0];
      if (file) void renderFile(container, file);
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
        if (file) void renderFile(container, file);
      },
    },
    h('strong', {}, '把 NovelAI 的 PNG 拖进来'),
    h('span', { class: 'hint' }, '或点这里选文件；只在本机解析，不上传服务器'),
  );

  const body = h('div', { class: 'stack', style: { gap: '12px' } }, drop, input, container);
  openDialog({ title: 'PNG 查看器', body, width: '720px' });
}
