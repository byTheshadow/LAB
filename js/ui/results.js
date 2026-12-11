/**
 * 中栏：查看器 + 工具条 + 结果胶片。
 *
 * 优先级：正在生成的这一张（实时中间帧）→ 选中的结果 → 空态。
 * 真实图片是主角；生成中的是真实中间帧，不用装饰插画冒充。
 */

import { h, clear, icon, ICONS, formatDate, formatBytes } from './dom.js';
import { brandEmptyArt, openModal, toast } from './shell.js';
import { cleanPngBlob, cleanFileName, countPngChunks } from '../image/png-clean.js';
import { deepCleanFileName, deepCleanPngBlob } from '../image/png-deep-clean.js';
import { STEALTH_MARKER, detectStealthPngComp } from '../image/png-alpha.js';
import { openBatchDownload } from './batch-download.js';
import { openPngViewer } from './png-viewer.js';

const urlCache = new Map();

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
 * 清洁导出：生成一个去掉 PNG 文本块的新 Blob 再下载，原图 / 记录都不变。
 * 默认关闭 = 只有点这个按钮才会清理，普通「下载原图」永远保留元数据。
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

/**
 * 深度清洁导出（§3.4 第 7 项）：去文本块 + 清 alpha LSB。
 * 和「清洁副本」分开：这一步**有损**（alpha 最多差 1/255），所以是独立按钮、独立文件名。
 */
async function downloadDeepCleanCopy(result) {
  try {
    const clean = await deepCleanPngBlob(result?.blob);
    const name = deepCleanFileName(result);
    const before = countPngChunks(new Uint8Array(await result.blob.arrayBuffer()));
    const after = countPngChunks(new Uint8Array(await clean.arrayBuffer()));
    const url = URL.createObjectURL(clean);
    const link = h('a', { href: url, download: name });
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast(
      after > 0
        ? `${name} 里还剩 ${after} 个元数据块，请把这张图发我排查`
        : `已导出 ${name}：去掉 ${before} 个元数据块、alpha 最低位已清，剩余 0；原图与记录未改动`,
    );
  } catch (error) {
    toast(error?.message ?? '深度清洁失败');
  }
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

export function createResultsView(app) {  const root = h('div', { class: 'stage-view' });
  const viewer = h('div', { class: 'viewer' });
  const tools = h('div', { class: 'tools' });
  const meta = h('div', { class: 'meta' });
  const film = h('div', { class: 'filmstrip' });
  root.append(viewer, tools, meta, film);

  let lastFrameKey = '';

  function results() {
    return app.state.results ?? [];
  }

  function selected() {
    return results().find((item) => item.id === app.state.selectedResultId) ?? null;
  }

  function sendingTask() {
    return (app.state.engineState?.tasks ?? []).find((task) => task.status === 'sending') ?? null;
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
    ];
    const kv = h('dl', { class: 'kv' });
    for (const [key, value] of rows) {
      kv.appendChild(h('dt', {}, key));
      kv.appendChild(h('dd', { class: 'break' }, value));
    }

    const download = h(
      'a',
      { class: 'btn ghost small', href: urlFor(result), download: `nai-${result.seed ?? 'image'}.png` },
      '下载原图',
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
            title: '在「去文本块」之外再清掉 alpha 最低位里的 stealth 水印；有损（alpha 最多差 1/255），原图与记录不变',
            onclick: () => {
              void downloadDeepCleanCopy(result);
            },
          },
          '深度清洁',
        ),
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
        h(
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
        h(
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
        '导出的是新文件 nai-<seed>_clean.png（深度清洁是 _deepclean.png）。要核对元数据，请把下载下来的文件拖进「查 PNG」或第三方工具——页面上这张大图仍然是原图，本来就带元数据。',
      ),
      stealthNote,
    );
    overlay.appendChild(panel);
    document.body.appendChild(overlay);
    document.addEventListener('keydown', onKey);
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
          app.state.viewerFollow === 'pinned'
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
      return frame;
    }

    return h(
      'div',
      { class: 'frame' },
      h(
        'div',
        { class: 'viewer-empty' },
        brandEmptyArt(),
        h('strong', {}, '还没有画面'),
        h('p', {}, '左边选一组，右栏写 prompt；点「开始」后第一张会在这里亮起来。'),
      ),
    );
  }

  function buildTools() {
    const result = selected();
    const list = results();
    const index = result ? list.findIndex((item) => item.id === result.id) : -1;
    const auto = app.state.viewerFollow !== 'pinned';

    const prev = h(
      'button',
      {
        class: 'btn ghost small',
        type: 'button',
        disabled: list.length < 2,
        onclick: () => {
          const next = list[(index + 1 + list.length) % list.length];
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
          const target = list[(index - 1 + list.length) % list.length];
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
          onclick: () => app.actions.toggleViewerFollow(),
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
          'a',
          { class: 'btn ghost small', href: urlFor(result), download: `nai-${result.seed ?? 'image'}.png` },
          icon(ICONS.download, { size: 13 }),
          '下载',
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

    // 批量下载 / PNG 查看器：与当前选中项无关，任何时候都能用。
    row.appendChild(
      h(
        'button',
        {
          class: 'btn ghost small',
          type: 'button',
          disabled: list.length === 0,
          title: '把结果打包成 ZIP 下载（可选原图 / 清洁副本）',
          onclick: () =>
            openBatchDownload({
              results: list,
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
          onclick: () => openPngViewer(),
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
        ' · ',
        `${result.width ?? '?'}×${result.height ?? '?'}`,
        ' · ',
        `seed ${result.seed ?? '—'}`,
        ' · ',
        formatDate(result.createdAt),
        result.promptRaw ? ` · ${result.promptRaw}` : '',
      );
    }
    const live = sendingTask();
    if (live) {
      return h('span', {}, h('b', {}, '正在生成'), ` · ${live.artistText || '无画师串'} · seed ${live.seed ?? '—'}`);
    }
    return h('span', {}, '选择一张结果，或开始一批新的生成。');
  }

  function buildFilm() {
    clear(film);
    const list = results();
    if (list.length === 0) {
      film.appendChild(h('span', { class: 'film-empty' }, '结果会按完成顺序排在这里。'));
      return;
    }
    for (const result of list) {
      const active = result.id === app.state.selectedResultId;
      film.appendChild(
        h(
          'button',
          {
            class: `film ${active ? 'is-on' : ''}`.trim(),
            type: 'button',
            title: `seed ${result.seed} · ${formatDate(result.createdAt)}`,
            'aria-label': `查看结果 seed ${result.seed}`,
            'aria-pressed': active ? 'true' : 'false',
            onclick: () => app.actions.selectResult(result.id),
          },
          h('img', { src: urlFor(result), alt: '', loading: 'lazy' }),
        ),
      );
    }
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
    renderViewer();
    buildFilm();
  }

  return { el: root, render, renderViewer };
}
