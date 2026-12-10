/**
 * 批量下载（§3.4 第 15 项）。
 *
 * 范围：当前批次 / 全部历史；形式：ZIP（store-only，不引第三方库）；
 * 内容可切「原图 / 清洁副本」。单张命名沿用 `nai-<seed>.png` / `nai-<seed>_clean.png`。
 * 上限沿用现有纪律：100 张 / 250 MB。
 *
 * 不覆盖原图：清洁副本只在内存里生成新字节，原记录与 IndexedDB 不动。
 */

import { h, clear } from './dom.js';
import { openDialog } from './shell.js';
import { createZip, zipFileName } from '../image/zip.js';
import { stripPngMetadata } from '../image/png-clean.js';
import { LIMITS } from '../config/models.js';

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

function uniqueName(base, used) {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  let index = 2;
  while (used.has(`${stem}-${index}${ext}`)) index += 1;
  const name = `${stem}-${index}${ext}`;
  used.add(name);
  return name;
}

function seg(options, current, onPick) {
  return h(
    'div',
    { class: 'seg' },
    ...options.map(([value, label]) =>
      h(
        'button',
        {
          type: 'button',
          class: current === value ? 'is-on' : '',
          'aria-pressed': current === value ? 'true' : 'false',
          onclick: () => onPick(value),
        },
        label,
      ),
    ),
  );
}

/**
 * 逐张下载的清单（纯函数，可测）：范围过滤 + 命名去重。
 * @param {object[]} results
 * @param {{ scope?: 'batch'|'all', currentBatchId?: string|null, copy?: 'original'|'clean' }} options
 */
export function planDownloads(results, { scope = 'all', currentBatchId = null, copy = 'original' } = {}) {
  const list = (Array.isArray(results) ? results : []).filter(
    (item) => (scope === 'batch' ? item.batchId === currentBatchId : true),
  );
  const used = new Set();
  return list.map((item) => {
    const base =
      copy === 'clean'
        ? `nai-${item?.seed ?? 'image'}_clean.png`
        : `nai-${item?.seed ?? 'image'}.png`;
    return { item, name: uniqueName(base, used) };
  });
}

/**
 * @param {{ results: object[], currentBatchId?: string|null, onDone?: (info: object) => void }} options
 */
export function openBatchDownload({ results = [], currentBatchId = null, onDone } = {}) {
  let scope = 'batch';
  let copy = 'original';
  /** 'zip' = 打成一个包；'files' = 一张一张下 */
  let form = 'zip';

  const summary = h('div', { class: 'hint' });
  const notice = h('div', { class: 'hint' });
  const body = h('div', { class: 'stack', style: { gap: '12px' } });
  const downloadButton = h(
    'button',
    { class: 'btn pri', type: 'button', disabled: true },
    '下载 ZIP',
  );

  function scoped() {
    return results.filter((item) => (scope === 'batch' ? item.batchId === currentBatchId : true));
  }

  function buttonLabel() {
    const what = copy === 'clean' ? '清洁副本' : '原图';
    return form === 'zip' ? `下载 ZIP（${what}）` : `逐张下载（${what}）`;
  }

  function update() {
    const list = scoped();
    const bytes = list.reduce((sum, item) => sum + (item.size || 0), 0);
    const overCount = list.length > LIMITS.maxResults;
    const overBytes = bytes > LIMITS.maxResultBytes;
    summary.textContent = `${list.length} 张 · 约 ${formatBytes(bytes)}（上限 ${LIMITS.maxResults} 张 / ${formatBytes(
      LIMITS.maxResultBytes,
    )}）`;
    notice.textContent = overCount
      ? `超过 ${LIMITS.maxResults} 张，先缩小范围（选「当前批次」或清理历史）`
      : overBytes
        ? '超过 250 MB，先清理一部分历史结果'
        : '';
    notice.className = `hint ${notice.textContent ? 'warn-text' : ''}`.trim();
    downloadButton.disabled = list.length === 0 || overCount || overBytes;
    downloadButton.textContent = buttonLabel();
  }

  function render() {
    clear(body);
    body.append(
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-label' }, '形式'),
        seg(
          [
            ['zip', 'ZIP 打包（一个文件）'],
            ['files', '逐张下载（不打包）'],
          ],
          form,
          (value) => {
            form = value;
            render();
          },
        ),
      ),
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-label' }, '范围'),
        seg(
          [
            ['batch', '当前批次'],
            ['all', '全部历史'],
          ],
          scope,
          (value) => {
            scope = value;
            render();
          },
        ),
      ),
      h(
        'div',
        { class: 'field' },
        h('div', { class: 'field-label' }, '内容'),
        seg(
          [
            ['original', '原图（带元数据）'],
            ['clean', '清洁副本（去文本块）'],
          ],
          copy,
          (value) => {
            copy = value;
            render();
          },
        ),
      ),
      summary,
      notice,
      h(
        'div',
        { class: 'hint' },
        form === 'zip'
          ? '文件名沿用 nai-<seed>.png / nai-<seed>_clean.png；重名自动加 -2、-3。不压缩（PNG 已压缩），原图与记录都不变。'
          : '每张单独保存成图片文件（不打 ZIP）。浏览器第一次可能会问「是否允许下载多个文件」，选允许即可；文件名同样沿用 nai-<seed>.png。',
      ),
    );
    update();
  }

  function resetButton(text) {
    downloadButton.textContent = text;
    setTimeout(() => {
      downloadButton.disabled = false;
      downloadButton.textContent = buttonLabel();
    }, 1400);
  }

  async function bytesOf(item) {
    const original = new Uint8Array(await item.blob.arrayBuffer());
    return copy === 'clean' ? stripPngMetadata(original) : original;
  }

  async function downloadZip(list) {
    const used = new Set();
    const entries = [];
    for (const item of list) {
      if (!item?.blob) continue;
      const base =
        copy === 'clean'
          ? `nai-${item.seed ?? 'image'}_clean.png`
          : `nai-${item.seed ?? 'image'}.png`;
      entries.push({ name: uniqueName(base, used), data: await bytesOf(item) });
    }
    if (entries.length === 0) throw new Error('这批结果没有可读取的图片数据');
    const zip = createZip(entries, { date: new Date() });
    const blob = new Blob([zip], { type: 'application/zip' });
    const url = URL.createObjectURL(blob);
    const link = h('a', { href: url, download: zipFileName() });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    onDone?.({ count: entries.length, bytes: zip.length, copy, scope, form });
    return entries.length;
  }

  /** 一张一张存成图片，不打 ZIP。 */
  async function downloadEach(list) {
    const plan = planDownloads(list, { scope: 'all', copy });
    let done = 0;
    for (const { item, name } of plan) {
      if (!item?.blob) continue;
      const data = await bytesOf(item);
      const blob = new Blob([data], { type: item.mime || 'image/png' });
      const url = URL.createObjectURL(blob);
      const link = h('a', { href: url, download: name });
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      done += 1;
      downloadButton.textContent = `下载中… ${done}/${plan.length}`;
      // 给浏览器一点间隔：连续触发多个下载时，太快会被当成弹窗拦截
      await new Promise((resolve) => setTimeout(resolve, 260));
    }
    if (done === 0) throw new Error('这批结果没有可读取的图片数据');
    onDone?.({ count: done, bytes: 0, copy, scope, form });
    return done;
  }

  downloadButton.addEventListener('click', async () => {
    const list = scoped();
    if (list.length === 0) return;
    downloadButton.disabled = true;
    downloadButton.textContent = form === 'zip' ? '打包中…' : '准备下载…';
    try {
      const count = form === 'zip' ? await downloadZip(list) : await downloadEach(list);
      resetButton(form === 'zip' ? `已打包 ${count} 张` : `已下载 ${count} 张`);
    } catch (error) {
      notice.className = 'hint error-text';
      notice.textContent = `下载失败：${error?.message ?? error}`;
      downloadButton.disabled = false;
      update();
    }
  });

  const closeable = openDialog({
    title: '批量下载',
    body: h('div', { class: 'stack', style: { gap: '10px' } }, body),
    width: '560px',
  });
  // 把真正的下载按钮放进弹窗底部（状态由 update() 控制）
  const actions = closeable.el.querySelector('.actions');
  if (actions) actions.prepend(downloadButton);
  render();
  return closeable;
}

/** 供外部算一遍：当前范围、当前副本类型下会打进去几张。 */
export function countDownloadable(results, { scope = 'all', currentBatchId = null } = {}) {
  return results.filter((item) => (scope === 'batch' ? item.batchId === currentBatchId : true)).length;
}
