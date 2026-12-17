/**
 * 启动与编排。
 *
 * 这里只做「接线」：把 engine、nai、IndexedDB、四个 UI 视图接起来；
 * 协议在 api/，状态机在 queue/，存储细节在 data/。
 */

import {
  getModel,
  defaultSharedFor,
  DEFAULT_MODEL_ID,
  LIMITS,
  withEffort,
  modelIdFromSource,
} from './config/models.js';
import { buildRequest, PayloadError, validateShared } from './api/payload.js';
import { normalizeBaseUrl, normalizeProxyUrl } from './api/endpoints.js';
import { UPSCALE } from './config/upscale.js';
import { preciseReferenceSupport } from './config/precise-reference.js';
import { clampVibeValue, vibeTransferSupport } from './config/vibe.js';
import { createNaiClient } from './api/nai.js';
import { QueueEngine, BatchStatus, TaskStatus, recoverInterrupted } from './queue/engine.js';
import { expandTasks, artistPool, wardrobePool, cloneBatchDraft, countImages, samplesPerRequest } from './queue/plan.js';
import { reduceViewer } from './queue/results-index.js';
import { cloneGroupDraft, groupClipboardText } from './queue/group-copy.js';
import { batchFromResult, resultFromPngMetadata } from './queue/clone.js';
import { stripTagsFromPrompt } from './artists/parse.js';
import {
  openDb,
  newId,
  saveBatch,
  listBatches,
  getBatch,
  listTasks,
  saveTasks,
  saveResult,
  listResults,
  deleteResult as dbDeleteResult,
  deleteBatch as dbDeleteBatch,
  remove as dbRemove,
} from './data/db.js';
import { getVibeEncoding, saveVibeEncoding } from './data/vibe-cache.js';
import {
  loadSettings,
  saveSettings as persistSettings,
  loadSharedDefaults,
  saveSharedDefaults as persistSharedDefaults,
  getToken,
  setToken,
  isAutoQueueConfirmed,
  setAutoQueueConfirmed,
} from './data/settings.js';
import {
  listArtists,
  saveArtist,
  deleteArtist,
  touchArtists,
} from './data/artists.js';
import {
  listCharacters,
  saveCharacter,
  deleteCharacter,
  listWardrobes,
  saveWardrobe,
  deleteWardrobe,
  listFragments,
  saveFragment,
  deleteFragment,
} from './data/characters.js';
import { importLibraryData } from './data/library-transfer.js';
import { h, copyText } from './ui/dom.js';
import { createShell, toast, openModal, confirmAutoQueue } from './ui/shell.js';
import { createBatchView } from './ui/batch.js';
import { createQueueView } from './ui/queue.js';
import { createResultsView, releaseResultUrls } from './ui/results.js';
import { createSettingsView } from './ui/settings.js';
import { createLibraryView } from './ui/library.js';
import { createParamsView } from './ui/params.js';

const state = {
  view: 'workbench',
  settings: loadSettings(),
  token: '',
  autoConfirmed: false,
  connection: null,
  batch: null,
  batches: [],
  tasks: [],
  engineState: null,
  engineRunning: false,
  results: [],
  library: { artists: [], characters: [], wardrobes: [], fragments: [] },
  selectedResultId: null,
  selectedGroupId: null,
  // 查看器跟随 / 钉住（见 js/queue/results-index.js）：auto = 跟着最新一张走。
  viewerFollow: 'auto',
  rightTab: 'group',
  preview: null,
  notice: null,
  busy: false,
  // 同一时间只允许 1 个请求在途：放大进行中时禁止开始/继续生成队列，反之亦然。
  upscaling: false,
  modelLabel: (id) => {
    try {
      return getModel(id).label;
    } catch {
      return id;
    }
  },
};

const app = { state, actions: {} };

let shell = null;
let batchView = null;
let queueView = null;
let resultsView = null;
let paramsView = null;
let settingsView = null;
let libraryView = null;
let engine = null;
let nai = null;
let persistTimer = null;
let savedRunning = false;
let previewObjectUrl = null;
let lastPreviewAt = 0;
let lastSendingId = null;

/* ---------------- 批次构造 ---------------- */

function createGroup() {
  return {
    id: newId('grp'),
    prompt: '',
    negative: '',
    count: 1,
    // 默认不单独加画师串：很多用户直接把画师标签写进正向提示词。
    artistMode: 'none',
    artistText: '',
    artistIds: [],
    characterSlots: [],
  };
}

function createDraft() {
  const shared = {
    ...defaultSharedFor(DEFAULT_MODEL_ID),
    ...loadSharedDefaults('__newBatch__'),
  };
  return {
    id: newId('batch'),
    name: '未命名批次',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    status: BatchStatus.draft,
    pauseReason: null,
    shared: { ...shared, auto: true, seed: null },
    groups: [createGroup()],
  };
}

/**
 * 旧数据迁移：空的「手动输入」画师串等价于「不加」，
 * 读批次时收成 none，避免右栏一直撑着一块没内容的输入框。
 */
function normalizeEmptyArtistModes(batch) {
  let changed = false;
  for (const group of batch?.groups ?? []) {
    if (group.artistMode === 'manual' && !String(group.artistText ?? '').trim()) {
      group.artistMode = 'none';
      changed = true;
    }
  }
  return changed;
}

function totalTasks(batch) {
  return batch.groups.reduce((sum, group) => sum + (Number(group.count) || 0), 0);
}

/**
 * 随机抽签组在开始前做一次兜底：抽签池为空（没勾选 / 条目已被删）就回退成手动，
 * 并明确提示，避免「看起来在抽签、实际什么也没加」。
 * @returns {string[]} 被回退的组字母
 */
function fallbackEmptyDrawPools(batch) {
  const fallbacks = [];
  batch.groups.forEach((group, index) => {
    if (group.artistMode !== 'random') return;
    if (artistPool(group, state.library.artists).length > 0) return;
    group.artistMode = 'manual';
    group.artistIds = [];
    fallbacks.push(String.fromCharCode(65 + index));
  });
  return fallbacks;
}

function fallbackEmptyWardrobePools(batch) {
  const fallbacks = [];
  batch.groups.forEach((group, groupIndex) => {
    (group.characterSlots ?? []).forEach((slot, slotIndex) => {
      if (slot.wardrobeMode !== 'random') return;
      if (wardrobePool(slot, state.library.wardrobes).length > 0) return;
      slot.wardrobeMode = 'manual';
      slot.wardrobeIds = [];
      fallbacks.push(`${String.fromCharCode(65 + groupIndex)}-${slotIndex + 1}`);
    });
  });
  return fallbacks;
}


/* ---------------- 持久化 ---------------- */

function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    void persistNow();
  }, 300);
}

async function persistNow() {
  if (!state.batch) return;
  try {
    state.batch.updatedAt = Date.now();
    await saveBatch(state.batch);
    if (state.tasks.length > 0) await saveTasks(state.tasks);
  } catch (error) {
    console.warn('本地保存失败', error);
  }
}

async function refreshBatchList() {
  try {
    state.batches = await listBatches();
  } catch {
    state.batches = state.batch ? [state.batch] : [];
  }
}

/** 切换历史批次（会先停掉正在跑的队列，但不删任务）。 */
async function switchBatch(id) {
  if (!id || id === state.batch?.id) return;
  if (engine.running) {
    engine.stop();
    await engine.waitForIdle();
  }
  const batch = await getBatch(id);
  if (!batch) {
    setNotice({ type: 'error', text: '这个批次已经不在本地了。' });
    return;
  }
  let tasks = [];
  try {
    tasks = await listTasks(id);
  } catch {
    tasks = [];
  }
  if (recoverInterrupted(batch, tasks) || normalizeEmptyArtistModes(batch)) {
    await saveBatch(batch).catch(() => {});
    await saveTasks(tasks).catch(() => {});
  }
  state.batch = batch;
  state.tasks = tasks;
  // 换批次 = 换上下文：不沿用上一批的钉住状态；查看器落回 auto 与该批第一组的最新一张。
  state.selectedGroupId = batch.groups[0]?.id ?? null;
  applyViewer({ type: 'select-group', results: state.results, groupId: state.selectedGroupId });
  clearPreview();
  engine.load(batch, tasks);
  state.engineState = engine.getState();
  state.engineRunning = false;
  batchView.render();
  paramsView.render();
  queueView.render();
  resultsView.render();
  shell.render();
}

/* ---------------- 实时预览 ---------------- */

function clearPreview() {
  if (previewObjectUrl) {
    URL.revokeObjectURL(previewObjectUrl);
    previewObjectUrl = null;
  }
  lastSendingId = null;
  if (state.preview) {
    state.preview = null;
    resultsView?.renderViewer();
  }
}

function handleProgress(task, event) {
  if (!event || event.event_type !== 'intermediate' || !event.image) return;
  const now = performance.now();
  if (now - lastPreviewAt < 180) return;
  lastPreviewAt = now;

  const blob = new Blob([event.image], { type: 'image/jpeg' });
  const url = URL.createObjectURL(blob);
  if (previewObjectUrl) URL.revokeObjectURL(previewObjectUrl);
  previewObjectUrl = url;
  state.preview = {
    url,
    step: Number.isFinite(event.step_ix) ? event.step_ix : null,
    total: state.batch?.shared?.steps ?? null,
    seed: task?.seed ?? null,
    taskId: task?.id ?? null,
    // 一次请求多张时：这是第几张（0 起）与这一请求共几张
    sampIx: Number.isFinite(event.samp_ix) ? event.samp_ix : null,
    samples: Number(task?.samples) || 1,
  };
  resultsView?.renderViewer();
}

/* ---------------- 查看器选中（跟随 / 钉住） ---------------- */

/**
 * 把「查看器显示哪条结果」的决策交给 `js/queue/results-index.js` 的状态机，
 * 这里只负责把结果写回 state。所有改 `selectedResultId` 的地方都走它，
 * 避免再出现「某处直接赋值、忘了同步 follow」的第二种真相。
 */
function applyViewer(action) {
  const next = reduceViewer(
    { follow: state.viewerFollow, selectedResultId: state.selectedResultId },
    action,
  );
  state.viewerFollow = next.follow;
  state.selectedResultId = next.selectedResultId;
  return next;
}

/* ---------------- 引擎回调 ---------------- */

function handleEngineUpdate(snapshot) {
  const runningChanged = savedRunning !== snapshot.running;
  savedRunning = snapshot.running;

  state.engineState = snapshot;
  state.tasks = snapshot.tasks;
  state.batch = snapshot.batch;
  state.engineRunning = snapshot.running;

  const sending = snapshot.tasks.find((task) => task.status === 'sending') ?? null;
  if (!sending) {
    if (state.preview) clearPreview();
    lastSendingId = null;
  } else if (sending.id !== lastSendingId) {
    clearPreview();
    lastSendingId = sending.id;
  }

  if (queueView) queueView.render();
  if (shell) shell.render();
  if (resultsView) resultsView.renderViewer();
  if (runningChanged) {
    paramsView?.render();
    void refreshBatchList().then(() => batchView?.render());
  }
  schedulePersist();
}

async function persistResult(task, response, batch) {
  const group = batch.groups.find((item) => item.id === task.groupId) ?? null;
  // 一次请求可能回来 1–4 张：每张单独一条记录（回查 / 清洁导出 / 删除都按图走）。
  const images =
    Array.isArray(response.images) && response.images.length > 0
      ? response.images
      : [{ blob: response.blob, mime: response.mime, sampIx: 0, imageSize: response.imageSize }];

  const ids = [];
  for (const [offset, image] of images.entries()) {
    const actualSize = image.imageSize ?? null;
    const result = {
      id: newId('res'),
      batchId: batch.id,
      groupId: task.groupId,
      taskId: task.id,
      blob: image.blob,
      mime: image.mime,
      width: actualSize?.width ?? Number(batch.shared.width),
      height: actualSize?.height ?? Number(batch.shared.height),
      seed: task.seed,
      // 同一请求内第几张（0 起）。服务端如何派生子 seed 未知，只如实记 samp_ix。
      sampIx: Number.isInteger(image.sampIx) ? image.sampIx : offset,
      sampleCount: images.length,
      model: batch.shared.model,
      artistText: task.artistText ?? '',
      artistSource: task.artistSource ?? 'none',
      promptRaw: task.promptRaw ?? group?.prompt ?? '',
      // 全局正向词单独落库：复跑时不能从 promptSubmitted 反推（全局词与组 prompt 之间没有分隔符）。
      promptPrefix: typeof batch.shared.promptPrefix === 'string' ? batch.shared.promptPrefix : '',
      promptSubmitted: task.promptSubmitted ?? '',
      negative: task.negative ?? '',
      params: task.paramsSnapshot ?? null,
      action: batch.shared.vibeEncoding
        ? 'vibe-transfer'
        : batch.shared.maskBlob
          ? 'infill'
          : batch.shared.imageBlob
            ? 'img2img'
            : 'generate',
      variation: Boolean(batch.shared.variation),
      sourceResultId: batch.shared.imageSourceResultId ?? null,
      referenceSourceResultId: batch.shared.referenceSourceResultId ?? null,
      preciseReferenceType: batch.shared.referenceImageBlob ? batch.shared.preciseReferenceType ?? null : null,
      preciseReferenceStrength: batch.shared.referenceImageBlob ? Number(batch.shared.preciseReferenceStrength) : null,
      preciseReferenceFidelity:
        batch.shared.referenceImageBlob && batch.shared.preciseReferenceFidelity != null
          ? Number(batch.shared.preciseReferenceFidelity)
          : null,
      preciseReferencePreferSameOutfit:
        batch.shared.referenceImageBlob ? Boolean(batch.shared.preciseReferencePreferSameOutfit) : null,
      vibeSourceResultId: batch.shared.vibeSourceResultId ?? null,
      vibeInformationExtracted: batch.shared.vibeEncoding
        ? Number(batch.shared.vibeInformationExtracted)
        : null,
      vibeStrength: batch.shared.vibeEncoding ? Number(batch.shared.vibeStrength) : null,
      img2imgStrength: batch.shared.imageBlob && !batch.shared.maskBlob ? Number(batch.shared.img2imgStrength) : null,
      img2imgNoise: batch.shared.imageBlob && !batch.shared.maskBlob ? Number(batch.shared.img2imgNoise) : null,
      inpaintStrength: batch.shared.maskBlob ? Number(batch.shared.inpaintStrength) : null,
      qualityPresetId: batch.shared.qualityPresetId,
      ucPresetId: batch.shared.ucPresetId,
      modelMode: batch.shared.modelMode === 'furry' ? 'furry' : 'anime',
      correlationId: response.correlationId ?? null,
      createdAt: Date.now(),
      size: image.blob?.size ?? 0,
    };

    ids.push(result.id);
    const { removed } = await saveResult(result);

    const removedSet = new Set(removed);
    const selectedEvicted = Boolean(state.selectedResultId) && removedSet.has(state.selectedResultId);
    state.results = [result, ...state.results.filter((item) => item.id !== result.id && !removedSet.has(item.id))];
    // 容量淘汰把「当前显示的那张」删掉了：钉住的图已经不存在，先退回自动跟随。
    if (selectedEvicted) applyViewer({ type: 'selection-lost', results: state.results });
    // 新结果落库：auto 跟着走（多张时循环里每张都会进来，最后一张即最新）；pinned 不抢。
    applyViewer({ type: 'result-added', result });
  }

  task.resultIds = ids;
  task.resultId = ids[0] ?? null;
  task.sampleCount = images.length;

  await saveTasks([task]);
  if (Array.isArray(task.artistIds) && task.artistIds.length > 0) {
    await touchArtists(task.artistIds).catch(() => {});
    state.library.artists = await listArtists().catch(() => state.library.artists);
  }

  if (resultsView) resultsView.render();
  if (shell) shell.render();
  return ids;
}

/**
 * 放大结果落库：每张返回的图存一条新 Result（不覆盖源图、不改源记录）。
 * 与 persistResult 一样走容量淘汰，并把新结果交给查看器（auto 跟随 / pinned 不抢）。
 */
async function persistUpscaleResults(source, response) {
  const images = Array.isArray(response?.images) ? response.images : [];
  const ids = [];
  for (const [offset, image] of images.entries()) {
    const result = {
      id: newId('res'),
      batchId: source.batchId ?? null,
      groupId: source.groupId ?? null,
      taskId: source.taskId ?? null,
      blob: image.blob,
      mime: image.mime || 'image/png',
      width: image.imageSize?.width ?? (Number(source.width) ? Number(source.width) * UPSCALE.factor : null),
      height: image.imageSize?.height ?? (Number(source.height) ? Number(source.height) * UPSCALE.factor : null),
      seed: source.seed ?? null,
      sampIx: images.length > 1 ? offset : 0,
      sampleCount: images.length,
      model: source.model ?? null,
      artistText: source.artistText ?? '',
      artistSource: source.artistSource ?? 'none',
      promptRaw: source.promptRaw ?? '',
      promptPrefix: source.promptPrefix ?? '',
      promptSubmitted: source.promptSubmitted ?? '',
      negative: source.negative ?? '',
      params: source.params ?? null,
      qualityPresetId: source.qualityPresetId ?? null,
      ucPresetId: source.ucPresetId ?? null,
      modelMode: source.modelMode === 'furry' ? 'furry' : 'anime',
      correlationId: response?.correlationId ?? null,
      createdAt: Date.now(),
      size: image.blob?.size ?? 0,
      upscaledFrom: source.id,
      upscale: {
        model: UPSCALE.model,
        factor: UPSCALE.factor,
        declaredBlurSigma: UPSCALE.declaredBlurSigma,
      },
    };

    ids.push(result.id);
    const { removed } = await saveResult(result);
    const removedSet = new Set(removed);
    const selectedEvicted = Boolean(state.selectedResultId) && removedSet.has(state.selectedResultId);
    state.results = [
      result,
      ...state.results.filter((item) => item.id !== result.id && !removedSet.has(item.id)),
    ];
    if (selectedEvicted) applyViewer({ type: 'selection-lost', results: state.results });
    applyViewer({ type: 'result-added', result });
  }

  if (resultsView) resultsView.render();
  if (shell) shell.render();
  return ids;
}

/** 对一条已有结果做官方 4× 放大（POST /ai/upscale）；返回新结果 id 列表。 */
async function upscaleResult(id) {
  if (state.upscaling) throw new Error('已有一次放大正在进行，请稍候');
  if (state.engineRunning) throw new Error('队列正在运行：等生成队列停下后再放大，避免同时发两个请求');
  const source = state.results.find((item) => item.id === id) ?? null;
  if (source?.upscaledFrom) throw new Error('这已经是一条放大结果，不再重复放大');
  if (!source?.blob) throw new Error('这条结果没有本地图片数据，无法放大');

  state.upscaling = true;
  resultsView?.render();
  try {
    const response = await nai.upscale(source.blob);
    const ids = await persistUpscaleResults(source, response);
    if (ids.length === 0) throw new Error('放大没有返回图片');
    toast(`已放大 ${ids.length} 张：原图保留，新结果已保存到历史`);
    return { ids, count: ids.length };
  } finally {
    state.upscaling = false;
    resultsView?.render();
  }
}

/* ---------------- 初始化 ---------------- */

async function reloadLibraryData() {
  const [artists, characters, wardrobes, fragments] = await Promise.all([
    listArtists(),
    listCharacters(),
    listWardrobes(),
    listFragments(),
  ]);
  state.library = { artists, characters, wardrobes, fragments };
}

async function loadOrCreateBatch() {
  let batch = null;
  let tasks = [];
  try {
    const batches = await listBatches();
    batch = batches.length > 0 ? batches[batches.length - 1] : null;
  } catch (error) {
    console.warn('读取批次失败', error);
  }

  if (batch) {
    try {
      tasks = await listTasks(batch.id);
    } catch {
      tasks = [];
    }
    if (recoverInterrupted(batch, tasks) || normalizeEmptyArtistModes(batch)) {
      await saveBatch(batch).catch(() => {});
      await saveTasks(tasks).catch(() => {});
    }
  } else {
    batch = createDraft();
    await saveBatch(batch).catch(() => {});
  }

  state.batch = batch;
  state.tasks = tasks;
  state.selectedGroupId = batch.groups[0]?.id ?? null;
  engine.load(batch, tasks);
  state.engineState = engine.getState();
}

function buildDom() {
  const mount = document.getElementById('app');
  shell = createShell(app);
  mount.replaceChildren(shell.el);

  batchView = createBatchView(app);
  queueView = createQueueView(app);
  resultsView = createResultsView(app);
  paramsView = createParamsView(app);
  settingsView = createSettingsView(app);
  libraryView = createLibraryView(app);

  const center = h(
    'section',
    { class: 'panel center-panel' },
    queueView.el,
    resultsView.el,
  );
  const workbench = h('div', { class: 'stage' }, batchView.el, center, paramsView.el);

  shell.viewRoot.replaceChildren(workbench, libraryView.el, settingsView.el);
  app.views = { workbench, library: libraryView.el, settings: settingsView.el };
}

function renderAll() {
  shell.render();
  batchView.render();
  paramsView.render();
  queueView.render();
  resultsView.render();
  settingsView.render();
  libraryView.render();
}

/* ---------------- actions ---------------- */

function setView(view) {
  state.view = view;
  for (const [id, el] of Object.entries(app.views ?? {})) {
    el.hidden = id !== view;
  }
  if (view === 'settings') settingsView.render();
  if (view === 'library') libraryView.render();
  if (view === 'workbench') {
    batchView.render();
    paramsView.render();
    queueView.render();
    resultsView.render();
  }
  shell.render();
}

function setNotice(notice) {
  state.notice = notice;
  shell.renderNotice();
}

function saveSettings(patch) {
  const next = { ...state.settings, ...(patch ?? {}) };
  next.apiBaseUrl = normalizeBaseUrl(next.apiBaseUrl);
  next.proxyUrl = normalizeProxyUrl(next.proxyUrl);
  state.settings = persistSettings(next);
  settingsView.render();
  shell.render();
  return state.settings;
}

function saveToken(token, options = {}) {
  state.token = setToken(token, options);
  state.settings = loadSettings();
  settingsView.render();
  shell.render();
}

async function testConnection() {
  if (state.busy) return;
  state.busy = true;
  state.connection = null;
  shell.render();
  settingsView.render();
  try {
    const account = await nai.testConnection();
    state.connection = account;
    toast(`连接成功：${account.tierLabel}${account.active ? '' : '（未激活）'}`);
  } catch (error) {
    state.connection = {
      error: {
        message: error?.message ?? String(error),
        correlationId: error?.correlationId ?? null,
        kind: error?.kind ?? 'unknown',
      },
    };
    setNotice({ type: 'error', text: error?.message ?? String(error) });
  } finally {
    state.busy = false;
    shell.render();
    settingsView.render();
    // 费用资格提示依赖账号档位/额度，连接结果变了要重画工作台底栏
    paramsView?.render();
  }
}

function setAutoConfirmed(confirmed) {
  setAutoQueueConfirmed(Boolean(confirmed));
  state.autoConfirmed = Boolean(confirmed);
  settingsView.render();
  toast(confirmed ? '已记住：不再弹自动队列确认' : '已重置：下次自动队列会再确认');
}

async function newBatch() {
  if (engine.running) {
    engine.stop();
    await engine.waitForIdle();
  }
  const draft = createDraft();
  state.batch = draft;
  state.tasks = [];
  state.selectedGroupId = draft.groups[0]?.id ?? null;
  state.rightTab = 'group';
  // 新草稿组还没有任何结果：查看器回到空态，并保持 auto 等待新图。
  applyViewer({ type: 'select-group', results: state.results, groupId: state.selectedGroupId });
  clearPreview();
  engine.load(draft, []);
  state.engineState = engine.getState();
  await saveBatch(draft).catch(() => {});
  await refreshBatchList();
  batchView.render();
  paramsView.render();
  queueView.render();
  resultsView.render();
  shell.render();
  toast('已新建草稿批次');
}

/**
 * 删除当前批次：只删批次与任务记录，已生成的结果图留在结果历史里。
 * 删完自动切到最近一个批次；一个都不剩就新建草稿。
 */
async function deleteBatch() {
  const batch = state.batch;
  if (!batch) return;
  await deleteBatches([batch.id]);
}

/** 批量删除批次：只删批次与任务记录，已生成的结果图继续保留在历史里。 */
async function deleteBatches(ids) {
  const wanted = [...new Set(Array.isArray(ids) ? ids.filter(Boolean) : [])];
  if (wanted.length === 0) return;
  if (engine.running) {
    toast('运行中不能删除批次，先停止');
    return;
  }

  const batches = await listBatches().catch(() => state.batches ?? []);
  const targets = batches.filter((item) => wanted.includes(item.id));
  if (targets.length === 0) return;
  const taskCounts = [];
  for (const target of targets) {
    const tasks = await listTasks(target.id).catch(() => target.id === state.batch?.id ? state.tasks ?? [] : []);
    taskCounts.push(tasks.length);
  }

  const ok = await openModal({
    title: `删除选中的 ${targets.length} 个批次？`,
    body: `会删除批次与 ${taskCounts.reduce((sum, count) => sum + count, 0)} 条任务记录；已经生成的结果图会留在结果历史里，不会删图。`,
    confirmLabel: '删除批次',
    danger: true,
  });
  if (!ok) return;

  for (const target of targets) {
    const tasks = await listTasks(target.id).catch(() => target.id === state.batch?.id ? state.tasks ?? [] : []);
    for (const task of tasks) await dbRemove('tasks', task.id).catch(() => {});
    await dbDeleteBatch(target.id).catch(() => {});
  }

  const remaining = await listBatches().catch(() => []);
  state.batches = remaining;

  if (wanted.includes(state.batch?.id)) {
    state.tasks = [];
    if (remaining.length > 0) {
      await switchBatch(remaining[remaining.length - 1].id);
    } else {
      await newBatch();
    }
  } else {
    await refreshBatchList();
    batchView.render();
    shell.render();
  }
  await refreshBatchList();
  batchView.render();
  toast(`已删除 ${targets.length} 个批次；结果图仍保留在历史里`);
}

function saveSharedDefaults() {
  const shared = state.batch?.shared;
  if (!shared) return;
  persistSharedDefaults('__newBatch__', shared);
  toast('已保存为新批次默认共用参数');
}

/**
 * 结果回查的两个动作（启动包 §3.1 B）：
 * - `copy`   ：复制为新任务，seed 用新的随机值；
 * - `replay` ：按快照复跑，seed 锁定为结果里的 seed。
 * 两者都新建批次、不自动开始，原批次 / 原结果 / 原图不动。
 */
async function cloneResult(resultId, mode = 'replay') {
  const kind = mode === 'copy' ? 'copy' : 'replay';
  const result = state.results.find((item) => item.id === resultId) ?? null;
  if (!result) {
    setNotice({ type: 'error', text: '这条结果已经不在本地了，无法复制。' });
    return;
  }

  let draft;
  try {
    draft = batchFromResult(result, { mode: kind });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }

  await activateDraft(draft, {
    selectedResultId: result.id,
    message:
      kind === 'copy'
        ? '已复制为新批次：开始后会用新的随机 seed'
        : '已按快照新建批次：seed 与参数已锁定',
  });
}

/** 从已有结果发起图生图 / 增强：底图作为新批次 Blob 保存，原图与原批次不动。 */
async function img2imgResult(resultId, { strength, noise, variation = false } = {}) {
  const result = state.results.find((item) => item.id === resultId) ?? null;
  if (!result?.blob) {
    setNotice({ type: 'error', text: '这条结果没有可读取的图片，无法发起图生图。' });
    return;
  }
  if (!String(result.mime ?? 'image/png').startsWith('image/')) {
    setNotice({ type: 'error', text: '这条结果不是可用的图像文件，无法发起图生图。' });
    return;
  }

  let draft;
  try {
    draft = batchFromResult(result, {
      mode: 'copy',
      imageBlob: result.blob,
      img2img: { strength, noise },
      variation,
    });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }

  await activateDraft(draft, {
    selectedResultId: result.id,
    autoStart: variation,
    message: variation
      ? '正在生成 3 张变体：加上原图共 4 张候选'
      : '已新建图生图批次：可调整 Strength / Noise，点「开始」发送',
  });
}

/** 从已有结果创建官方语义的 Generate Variations：沿用原提示词，以结果图作为图生图底图。 */
async function variationsResult(resultId) {
  return img2imgResult(resultId, { strength: 0.8, noise: 0.1, variation: true });
}

/** 从已有结果发起局部重绘：遮罩作为新批次 Blob 保存，原图与原记录不动。 */
async function inpaintResult(resultId, { maskBlob, strength } = {}) {
  const result = state.results.find((item) => item.id === resultId) ?? null;
  if (!result?.blob) {
    setNotice({ type: 'error', text: '这条结果没有可读取的图片，无法发起局部重绘。' });
    return;
  }
  if (!maskBlob || typeof maskBlob.arrayBuffer !== 'function' || maskBlob.size <= 0) {
    setNotice({ type: 'error', text: '没有生成有效遮罩，无法发起局部重绘。' });
    return;
  }
  if (!String(result.mime ?? 'image/png').startsWith('image/')) {
    setNotice({ type: 'error', text: '这条结果不是可用的图像文件，无法发起局部重绘。' });
    return;
  }

  let draft;
  try {
    draft = batchFromResult(result, {
      mode: 'copy',
      imageBlob: result.blob,
      maskBlob,
      imageMode: 'infill',
      inpaintStrength: strength,
    });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }

  await activateDraft(draft, {
    selectedResultId: result.id,
    message: '已新建局部重绘批次：可调整 Strength，点「开始」发送',
  });
}

/** 从已有结果发起单张 Precise Reference：参考图作为独立 multipart 分片发送。 */
async function preciseReferenceResult(
  resultId,
  { type, strength, fidelity, preferSameOutfit } = {},
) {
  const result = state.results.find((item) => item.id === resultId) ?? null;
  if (!result?.blob) {
    setNotice({ type: 'error', text: '这条结果没有可读取的图片，无法发起参考图任务。' });
    return;
  }
  if (!String(result.mime ?? 'image/png').startsWith('image/')) {
    setNotice({ type: 'error', text: '这条结果不是可用的图像文件，无法发起参考图任务。' });
    return;
  }
  if (!preciseReferenceSupport(result.model)) {
    setNotice({ type: 'error', text: 'Precise Reference 仅支持 V4.5 / V5，请先使用对应模型的结果。' });
    return;
  }

  let draft;
  try {
    draft = batchFromResult(result, {
      mode: 'copy',
      referenceImageBlob: result.blob,
      preciseReference: { type, strength, fidelity, preferSameOutfit },
    });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }

  await activateDraft(draft, {
    selectedResultId: result.id,
    message: '已新建 Precise Reference 批次：可调整类型与强度，点「开始」发送',
  });
}

/** 从已有结果编码一个 Vibe；同一源图 / 模型 / 参数命中本地 IndexedDB 时不再编码。 */
async function vibeTransferResult(resultId, { informationExtracted, strength } = {}) {
  const result = state.results.find((item) => item.id === resultId) ?? null;
  if (!result?.blob) {
    setNotice({ type: 'error', text: '这条结果没有可读取的图片，无法发起 Vibe Transfer。' });
    return;
  }
  if (!String(result.mime ?? 'image/png').startsWith('image/')) {
    setNotice({ type: 'error', text: '这条结果不是可用的图像文件，无法发起 Vibe Transfer。' });
    return;
  }
  const support = vibeTransferSupport(result.model);
  if (!support) {
    setNotice({ type: 'error', text: 'Vibe Transfer 当前只支持 V4 / V4.5 结果。' });
    return;
  }
  const info = clampVibeValue(informationExtracted, 'informationExtracted') ?? support.informationExtracted.default;
  const vibeStrength = clampVibeValue(strength, 'strength') ?? support.strength.default;

  try {
    let cached = await getVibeEncoding({
      sourceBlob: result.blob,
      modelId: result.model,
      informationExtracted: info,
    });
    let encoding = cached?.encoding;
    if (!encoding) {
      toast('正在首次编码 Vibe Transfer…');
      const encoded = await nai.encodeVibe({
        imageBlob: result.blob,
        informationExtracted: info,
        model: result.model,
      });
      encoding = encoded.encoding;
      try {
        cached = await saveVibeEncoding({
          sourceBlob: result.blob,
          modelId: result.model,
          informationExtracted: info,
          encoding,
        });
      } catch (error) {
        console.warn('Vibe 编码已取得，但本地缓存写入失败', error);
      }
    }

    const draft = batchFromResult(result, {
      mode: 'copy',
      vibeEncoding: encoding,
      vibeTransfer: { informationExtracted: info, strength: vibeStrength },
    });
    await activateDraft(draft, {
      selectedResultId: result.id,
      message: cached?.cacheHit
        ? '已复用本地 Vibe 编码：可调整 Strength，点「开始」发送'
        : 'Vibe 已编码并写入本地缓存：可调整 Strength，点「开始」发送',
    });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
  }
}

/**
 * 停掉在跑的队列 → 落盘当前批次 → 切到新草稿批次并渲染。
 * `cloneResult` / `importFromPng` 共用这一段「切批次」收尾，避免各写一份漂移。
 * @param {object} draft 新批次草稿
 * @param {{ message?: string|null, selectedResultId?: string|null }} [options]
 *   `selectedResultId`：切过去后查看器显示哪条结果（cloneResult 显示来源图；importFromPng 传 null 显示空态）。
 */
async function activateDraft(draft, { message = null, selectedResultId = null, autoStart = false } = {}) {
  if (engine.running) {
    engine.stop();
    await engine.waitForIdle();
  }
  // 先把当前批次的停止状态落盘，再切到新批次；原批次不会被覆盖。
  if (state.batch) await persistNow();

  state.batch = draft;
  state.tasks = [];
  state.selectedResultId = selectedResultId;
  state.viewerFollow = 'auto';
  state.selectedGroupId = draft.groups[0]?.id ?? null;
  state.rightTab = 'group';
  clearPreview();
  engine.load(draft, []);
  state.engineState = engine.getState();
  state.engineRunning = false;

  await saveBatch(draft).catch(() => {});
  await refreshBatchList();
  setView('workbench');
  batchView.render();
  paramsView.render();
  queueView.render();
  resultsView.render();
  shell.render();

  if (message) toast(message);
  if (autoStart) await startFresh();
}

/**
 * 「查 PNG → 导入到跑图区」（2026-12-15）。
 * 把一张 PNG 的元数据合成快照 → `batchFromResult` 建成新批次（1 组 1 张，不自动开始）。
 * `strip` = 用户勾选要挖掉的外貌 tag（换成 `【外貌】` 占位符）。
 */
async function importFromPng(meta, { strip = [] } = {}) {
  const fields = meta?.fields ?? {};
  const seedOk = Number.isInteger(fields.seed) && fields.seed >= 0 && fields.seed <= LIMITS.maxSeed;
  const sourceModelId = modelIdFromSource(meta?.source);
  const fallback = state.batch?.shared?.model ?? DEFAULT_MODEL_ID;

  let snapshot;
  try {
    snapshot = resultFromPngMetadata(meta, { fallbackModelId: fallback });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }

  const stripped = (Array.isArray(strip) ? strip : []).map((s) => String(s ?? '').trim()).filter(Boolean);
  if (stripped.length > 0) {
    snapshot.promptRaw = stripTagsFromPrompt(snapshot.promptRaw, { remove: stripped });
    snapshot.promptSubmitted = snapshot.promptRaw;
  }

  let draft;
  try {
    draft = batchFromResult(snapshot, { mode: seedOk ? 'replay' : 'copy' });
  } catch (error) {
    setNotice({ type: 'error', text: error?.message ?? String(error) });
    return;
  }
  draft.name = `导入 · seed ${seedOk ? fields.seed : '随机'}`;

  const notes = [];
  if (!sourceModelId) {
    let label = fallback;
    try {
      label = getModel(fallback).label;
    } catch {
      /* 保底用 id */
    }
    notes.push(`模型没从图里读到，用了当前 ${label}`);
  }
  if (!seedOk) notes.push('seed 没读到，已设随机');

  await activateDraft(draft, {
    selectedResultId: null,
    message: notes.length
      ? `已从 PNG 导入为新批次（${notes.join('；')}）`
      : '已从 PNG 导入为新批次（seed 与参数已锁定）',
  });
}

/** 「查 PNG → 画师串入库」：把勾选的画师 tag 存成一条画师串。 */
async function importArtistsFromPng(originals = [], seed = null) {
  const text = (Array.isArray(originals) ? originals : [])
    .map((s) => String(s ?? '').trim())
    .filter(Boolean)
    .join(', ');
  if (!text) {
    toast('没有选中的画师 tag');
    return;
  }
  await saveLibraryItem('artists', { name: `从 PNG 导入 · seed ${seed ?? '—'}`, text });
  toast(`已把画师串入库：${text.slice(0, 36)}${text.length > 36 ? '…' : ''}`);
}

/**
 * 选中一组：右栏切到「本组」，查看器跟着显示**这一组最新的一张**（问题 1）。
 *
 * 之前 `selectGroup()` 只改 `selectedGroupId`，从不碰 `selectedResultId`，
 * 所以点 A / B / C 查看器都不动。现在「哪组被选中」与「查看器显示哪张」由
 * `applyViewer({ type: 'select-group' })` 一处决定；组里还没跑过就是 null
 * （查看器落回空态或实时预览，见 results.js 的 frameMode 优先级）。
 * 注意必须补 `resultsView.render()`：只改 state 不重画，画面照样不动。
 */
function focusGroup(id) {
  state.selectedGroupId = id;
  state.rightTab = 'group';
  applyViewer({ type: 'select-group', results: state.results, groupId: id });
}

function selectGroup(id) {
  if (!state.batch) return;
  focusGroup(id);
  if (state.view !== 'workbench') setView('workbench');
  batchView.render();
  paramsView.render();
  resultsView.render();
}

function setRightTab(tab) {
  state.rightTab = tab === 'shared' ? 'shared' : 'group';
  paramsView.render();
}

function addGroup() {
  if (!state.batch) return;
  if (state.engineRunning) {
    toast('运行中不能改组，先暂停/停止');
    return;
  }
  if (state.batch.groups.length >= LIMITS.maxGroups) return;
  const group = createGroup();
  state.batch.groups.push(group);
  focusGroup(group.id);
  schedulePersist();
  batchView.render();
  paramsView.render();
  resultsView.render();
}

const COPY_GROUP_LABELS = {
  positive: '正向提示词',
  negative: '负向提示词',
  both: '整组提示词',
};

/**
 * 复制一组的提示词（2026-12-11）：
 * - `positive`：画师串 + 组 prompt；
 * - `negative` ：只复制用户自己写的负向（不含 UC 前缀）；
 * - `both`     ：正向一行、负向一行。
 * 只读：不改进批次、不落库。
 */
async function copyGroup(id, mode = 'both') {
  const group = state.batch?.groups.find((item) => item.id === id);
  if (!group) return;
  const index = state.batch.groups.indexOf(group);
  const letter = String.fromCharCode(65 + Math.max(0, index));
  const label = COPY_GROUP_LABELS[mode] ?? COPY_GROUP_LABELS.both;
  const text = groupClipboardText(group, mode);
  if (!text) {
    toast(`${letter} 组没有可复制的${label}`);
    return;
  }
  const ok = await copyText(text);
  toast(
    ok
      ? `已复制 ${letter} 组的${label}`
      : '复制失败：浏览器不允许访问剪贴板，可以手动选中右栏文本复制',
  );
}

/** 把一组整个复制成新组，插在原组后面；不复制结果图（结果仍属于原组）。 */
function duplicateGroup(id) {
  if (!state.batch) return;
  if (state.engineRunning) {
    toast('运行中不能改组，先暂停/停止');
    return;
  }
  if (state.batch.groups.length >= LIMITS.maxGroups) {
    toast(`最多 ${LIMITS.maxGroups} 组，先删一组再复制`);
    return;
  }
  const index = state.batch.groups.findIndex((item) => item.id === id);
  if (index < 0) return;
  const letter = String.fromCharCode(65 + index);
  const draft = cloneGroupDraft(state.batch.groups[index]);
  if (!draft) return;
  state.batch.groups.splice(index + 1, 0, draft);
  focusGroup(draft.id);
  schedulePersist();
  batchView.render();
  paramsView.render();
  resultsView.render();
  toast(`已把 ${letter} 组复制为新组，排在它后面（结果图不跟着复制）`);
}

function removeGroup(id) {  if (!state.batch) return;
  if (state.engineRunning) {
    toast('运行中不能删组，先暂停/停止');
    return;
  }
  const index = state.batch.groups.findIndex((group) => group.id === id);
  if (index < 0) return;
  const group = state.batch.groups[index];
  const letter = String.fromCharCode(65 + index);
  void openModal({
    title: `删除 ${letter} 组？`,
    body: `「${(group.prompt || '未填写 prompt').slice(0, 40)}」这一组及其 ${group.count ?? 1} 张会从批次里移除；已经生成的结果不受影响。`,
    confirmLabel: '删除',
    danger: true,
  }).then((ok) => {
    if (!ok) return;
    state.batch.groups = state.batch.groups.filter((item) => item.id !== id);
    if (state.selectedGroupId === id) {
      focusGroup(state.batch.groups[0]?.id ?? null);
      resultsView.render();
    }
    schedulePersist();
    batchView.render();
    paramsView.render();
  });
}

function changeModel(modelId) {
  const model = getModel(modelId);
  if (!model.available) {
    toast(`${model.label} 还没接入（V3 后置到 v1）`);
    batchView.render();
    paramsView.render();
    return;
  }
  const prev = state.batch.shared;
  const defaults = defaultSharedFor(modelId);
  state.batch.shared = {
    ...defaults,
    seedMode: prev.seedMode,
    seed: prev.seed,
    intervalMode: prev.intervalMode,
    intervalSec: prev.intervalSec,
    samplesPerRequest: prev.samplesPerRequest ?? defaults.samplesPerRequest,
    // 模式是提示词层面的，不该因为换模型被悄悄重置；新模型不支持 Furry 时收回 anime。
    modelMode: model.hasFurryMode ? prev.modelMode ?? defaults.modelMode : 'anime',
    // 全局正向词同样是提示词层面的：换模型不能把它吃掉。
    promptPrefix: typeof prev.promptPrefix === 'string' ? prev.promptPrefix : '',
    auto: prev.auto,
    transparent: false,
  };
  const maxCharacters = Math.min(4, model.maxCharacters || 0);
  for (const group of state.batch.groups) {
    if (group.characterSlots.length > maxCharacters) {
      group.characterSlots.length = maxCharacters;
    }
  }
  schedulePersist();
  batchView.render();
  paramsView.render();
}

/** V5 Effort：只换模型 ID 与锁死项，其余共用参数保留（见 验收/V5-Effort-核对.md）。 */
function changeEffort(level) {
  if (!state.batch) return;
  if (state.engineRunning) {
    toast('运行中不能换 Effort，先暂停/停止');
    return;
  }
  const next = withEffort(state.batch.shared, level);
  if (next === state.batch.shared) return;
  state.batch.shared = next;
  schedulePersist();
  batchView.render();
  paramsView.render();
}

/** 把画师串插进当前选中的组（库页「用于本组」）。 */
function insertArtist(artist) {
  const batch = state.batch;
  if (!batch) return;
  if (state.engineRunning) {
    toast('运行中不能改组，先暂停/停止');
    return;
  }
  const group =
    batch.groups.find((item) => item.id === state.selectedGroupId) ?? batch.groups[0] ?? null;
  if (!group) {
    toast('先建一个组');
    return;
  }
  const index = batch.groups.indexOf(group);
  group.artistMode = 'manual';
  group.artistText = artist.text ?? artist.name ?? '';
  focusGroup(group.id);
  resultsView.render();
  schedulePersist();
  setView('workbench');
  batchView.render();
  paramsView.render();
  toast(`已设为 ${String.fromCharCode(65 + index)} 组的画师串`);
}

async function startFresh() {
  if (state.upscaling) {
    setNotice({ type: 'error', text: '放大进行中：等它结束再开始队列（同一时间只发一个请求）。' });
    return;
  }
  const batch = state.batch;
  const total = totalTasks(batch);
  const images = countImages(batch);
  if (total === 0) {
    setNotice({ type: 'error', text: '至少要有 1 张才能开始。' });
    return;
  }
  if (images > LIMITS.maxImages) {
    setNotice({
      type: 'error',
      text: `整批会出 ${images} 张，超过上限 ${LIMITS.maxImages}（含「每次请求张数」），请减少组、每组次数或每次张数。`,
    });
    return;
  }

  let model;
  try {
    model = getModel(batch.shared.model);
  } catch (error) {
    setNotice({ type: 'error', text: error.message });
    return;
  }
  if (!model.available) {
    setNotice({ type: 'error', text: `${model.label} 还没接入。` });
    return;
  }
  const errors = validateShared(batch.shared, model);
  if (errors.length > 0) {
    setNotice({ type: 'error', text: `参数有问题：${errors.join('；')}` });
    return;
  }

  if (batch.shared.auto !== false && !state.autoConfirmed) {
    const result = await confirmAutoQueue();
    if (!result.ok) {
      batch.shared.auto = false;
      schedulePersist();
      batchView.render();
      toast('已改用手动推进模式');
      return;
    }
    if (result.remember) {
      setAutoQueueConfirmed(true);
      state.autoConfirmed = true;
    }
  }

  const fallbacks = fallbackEmptyDrawPools(batch);
  if (fallbacks.length > 0) {
    schedulePersist();
    const letters = fallbacks.join('、');
    setNotice({
      type: 'warn',
      text: `${letters} 组是随机抽签但没勾选任何库条目，已回退为手动输入；请选好抽签池再开始。`,
    });
    toast(`${letters} 组抽签池为空，已回退为手动`);
    batchView.render();
    paramsView.render();
  }

  const emptyWardrobePools = fallbackEmptyWardrobePools(batch);
  if (emptyWardrobePools.length > 0) {
    schedulePersist();
    setNotice({
      type: 'warn',
      text: `${emptyWardrobePools.join('、')} 角色槽的随机衣柜池为空，已回退为手动模式。`,
    });
    toast('有角色槽的随机衣柜池为空，已回退为手动');
    batchView.render();
    paramsView.render();
  }

  const tasks = expandTasks(batch, { artists: state.library.artists, wardrobes: state.library.wardrobes });
  batch.status = BatchStatus.running;
  batch.pauseReason = null;
  batch.startedAt = Date.now();

  await saveBatch(batch).catch(() => {});
  await saveTasks(tasks).catch(() => {});
  await refreshBatchList();

  state.tasks = tasks;
  engine.load(batch, tasks);
  engine.start();
  state.engineState = engine.getState();
  shell.render();
}

/**
 * 「再跑一批」：把当前批次复制成新批次并立即开始。
 * 旧批次、旧任务、旧结果都留在历史里；新批次用新的 batchId。
 */
async function rerunBatch() {
  if (!state.batch || engine.running) return false;
  const source = state.batch;
  const draft = cloneBatchDraft(source);

  state.batch = draft;
  state.tasks = [];
  state.selectedGroupId = draft.groups[0]?.id ?? null;
  state.rightTab = 'group';
  clearPreview();
  engine.load(draft, []);
  state.engineState = engine.getState();
  state.engineRunning = false;

  await saveBatch(draft).catch(() => {});
  await refreshBatchList();
  batchView.render();
  paramsView.render();
  queueView.render();
  resultsView.render();
  shell.render();

  toast(`已新建「${draft.name}」`);
  await startFresh();
  return true;
}

async function startOrResume() {
  if (state.upscaling) {
    toast('放大进行中：等它结束再开始队列（同一时间只发一个请求）');
    return;
  }
  if (!state.batch) return;
  const tasks = state.engineState?.tasks ?? state.tasks;
  const queued = tasks.some((task) => task.status === TaskStatus.queued);
  const running = Boolean(state.engineState?.running);
  if (running) return;

  if (tasks.length > 0) {
    if (!queued) {
      // 旧版本这里是一个死胡同（按钮永远禁用）。现在直接复制成新批次再跑，
      // 既保留旧结果，也避免用户被迫手动「新建」再重填 prompt。
      await rerunBatch();
      return;
    }

    if (state.batch.shared.auto !== false && !state.autoConfirmed) {
      const result = await confirmAutoQueue();
      if (!result.ok) {
        state.batch.shared.auto = false;
        schedulePersist();
        batchView.render();
        return;
      }
      if (result.remember) {
        setAutoQueueConfirmed(true);
        state.autoConfirmed = true;
      }
    }
    engine.resume();
    return;
  }

  await startFresh();
}

function pauseQueue() {
  engine.pause('user');
  schedulePersist();
}

function stopQueue() {
  engine.stop();
  schedulePersist();
}

function retryFailed() {
  if (state.upscaling) {
    toast('放大进行中：等它结束再重试失败项');
    return;
  }
  const count = engine.retryFailed();
  if (count > 0) {
    toast(`已重新排队 ${count} 项失败任务`);
    engine.resume();
  }
}

function advanceOne() {
  if (state.upscaling) {
    toast('放大进行中：等它结束再手动推进');
    return;
  }
  void engine.advanceOnce();
}

async function abortBatch() {
  const ok = await openModal({
    title: '清空这一批的任务记录？',
    body: '会停止当前请求、删除本批任务记录并把批次恢复为草稿。已经生成的结果图不会被删除。',
    confirmLabel: '清空任务',
    danger: true,
  });
  if (!ok) return;

  engine.stop();
  await engine.waitForIdle();
  for (const task of state.tasks) {
    await dbRemove('tasks', task.id).catch(() => {});
  }
  state.tasks = [];
  state.batch.status = BatchStatus.draft;
  state.batch.pauseReason = null;
  engine.load(state.batch, []);
  state.engineState = engine.getState();
  await saveBatch(state.batch).catch(() => {});
  batchView.render();
  queueView.render();
  shell.render();
}

/**
 * 用户主动挑图（点胶片 / 上一张 / 下一张 / 回查跳转）→ 钉住，
 * 之后完成的新结果不再抢画面。点左栏组行或「跟随最新」才回到 auto。
 */
function selectResult(id) {
  applyViewer({ type: 'pin', resultId: id });
  resultsView.render();
}

/** 显式切换跟随模式；切回 auto 时立刻显示全历史最新的一张。 */
function setViewerFollow(mode) {
  if (mode === 'pinned') applyViewer({ type: 'pin' });
  else applyViewer({ type: 'follow', results: state.results });
  resultsView.render();
}

function toggleViewerFollow() {
  setViewerFollow(state.viewerFollow === 'pinned' ? 'auto' : 'pinned');
}

async function deleteResult(id) {
  await dbDeleteResult(id).catch(() => {});
  state.results = state.results.filter((item) => item.id !== id);
  // 删掉的正是当前显示的那张：钉不住，落到剩下的最新一张（没有就空态）。
  applyViewer({ type: 'selection-lost', results: state.results });
  resultsView.render();
  toast('已删除本地结果');
}

/** 批量删除结果：只删本地图片与快照，查看器选择交给同一套回退状态机。 */
async function deleteResults(ids) {
  const wanted = new Set(Array.isArray(ids) ? ids : []);
  const removed = state.results.filter((item) => wanted.has(item.id));
  if (removed.length === 0) return 0;

  for (const result of removed) {
    await dbDeleteResult(result.id).catch(() => {});
  }
  const removedIds = new Set(removed.map((item) => item.id));
  state.results = state.results.filter((item) => !removedIds.has(item.id));
  if (state.selectedResultId && removedIds.has(state.selectedResultId)) {
    applyViewer({ type: 'selection-lost', results: state.results });
  }
  resultsView.render();
  toast(`已删除 ${removed.length} 张本地结果`);
  return removed.length;
}

async function clearHistory() {
  const ok = await openModal({
    title: '清空全部结果图？',
    body: '只删本地 IndexedDB 里的图片与快照，不影响 NovelAI 侧记录。批次与任务记录保留。',
    confirmLabel: '清空结果',
    danger: true,
  });
  if (!ok) return;
  for (const result of state.results) {
    await dbDeleteResult(result.id).catch(() => {});
  }
  state.results = [];
  state.selectedResultId = null;
  state.viewerFollow = 'auto';
  releaseResultUrls();
  resultsView.render();
  settingsView.render();
  toast('已清空结果图');
}

async function reloadLibrary() {
  await reloadLibraryData();
  batchView.render();
  libraryView.render();
}

async function saveLibraryItem(type, payload) {
  if (type === 'artists') await saveArtist(payload);
  else if (type === 'characters') await saveCharacter(payload);
  else if (type === 'wardrobes') await saveWardrobe(payload);
  else if (type === 'fragments') await saveFragment(payload);
  await reloadLibraryData();
  libraryView.render();
  if (state.view === 'workbench') {
    batchView.render();
    paramsView.render();
  }
}

async function importLibrary(payload, options = {}) {
  const result = await importLibraryData(payload, options);
  await reloadLibraryData();
  libraryView.render();
  if (state.view === 'workbench') {
    batchView.render();
    paramsView.render();
  }
  return result;
}

async function deleteLibraryItem(type, id) {
  if (type === 'artists') await deleteArtist(id);
  else if (type === 'characters') await deleteCharacter(id);
  else if (type === 'wardrobes') await deleteWardrobe(id);
  else if (type === 'fragments') await deleteFragment(id);
  await reloadLibraryData();
  libraryView.render();
  if (state.view === 'workbench') {
    batchView.render();
    paramsView.render();
  }
}

Object.assign(app.actions, {
  setView,
  setNotice,
  importLibrary,
  saveSettings,
  saveToken,
  testConnection,
  setAutoConfirmed,
  newBatch,
  deleteBatch,
  deleteBatches,
  saveSharedDefaults,
  rerunBatch,
  switchBatch,
  selectGroup,
  setRightTab,
  insertArtist,
  renderBatchView: () => batchView?.render(),
  addGroup,
  removeGroup,
  copyGroup,
  duplicateGroup,
  changeModel,
  changeEffort,
  startBatch: startOrResume,
  startOrResume,
  pauseQueue,
  stopQueue,
  retryFailed,
  advanceOne,
  abortBatch,
  selectResult,
  setViewerFollow,
  toggleViewerFollow,
  cloneResult,
  img2imgResult,
  variationsResult,
  inpaintResult,
  preciseReferenceResult,
  vibeTransferResult,
  upscaleResult,
  importFromPng,
  importArtistsFromPng,
  deleteResult,
  deleteResults,
  clearHistory,
  reloadLibrary,
  saveLibraryItem,
  deleteLibraryItem,
  scheduleDraftSave: schedulePersist,
});

// 调试 / 端到端测试用：只读状态 + 显式 actions。不参与渲染逻辑。
if (typeof window !== 'undefined') {
  window.__nai = app;
}

/* ---------------- 启动 ---------------- */

async function boot() {
  state.token = getToken();
  state.autoConfirmed = isAutoQueueConfirmed();

  buildDom();

  nai = createNaiClient({
    getSettings: () => ({
      apiBaseUrl: state.settings.apiBaseUrl,
      proxyUrl: state.settings.proxyUrl,
      token: state.token,
    }),
  });

  engine = new QueueEngine({
    transport: {
      send: (request, options) => nai.generate(request, options),
    },
    buildRequest: (task, batch, group) => {
      try {
        const request = buildRequest({ batch, group, task, lib: state.library });
        task.promptSubmitted = request.input;
        task.negative = request.parameters.negative_prompt;
        task.paramsSnapshot = { ...request.parameters };
        delete task.paramsSnapshot.image;
        delete task.paramsSnapshot.mask;
        delete task.paramsSnapshot.director_reference_images;
        delete task.paramsSnapshot.reference_image_multiple;
        return request;
      } catch (error) {
        if (error instanceof PayloadError) {
          error.kind = 'bad_request';
        }
        throw error;
      }
    },
    persistResult,
    onUpdate: handleEngineUpdate,
  });
  engine.onProgress = handleProgress;

  try {
    await openDb();
  } catch (error) {
    setNotice({ type: 'error', text: `本地数据库不可用：${error.message}。刷新后会丢记录。` });
  }

  try {
    await reloadLibraryData();
  } catch (error) {
    console.warn('读取本地库失败', error);
  }

  try {
    state.results = await listResults();
  } catch (error) {
    state.results = [];
  }

  await loadOrCreateBatch();

  // 刷新后：跟随模式回到 auto，选中项恢复成最近一条结果（不沿用刷新前的旧选中）。
  applyViewer({ type: 'follow', results: state.results });

  await refreshBatchList();

  renderAll();
  setView('workbench');

  if (state.batch?.status === BatchStatus.paused && state.batch.pauseReason === 'interrupted') {
    setNotice({ type: 'info', text: '上次运行被刷新中断：队列已暂停，原来发送中的那张标为「状态不明」，不会自动重发。' });
  }
}

boot().catch((error) => {
  console.error(error);
  const mount = document.getElementById('app');
  if (mount) {
    mount.replaceChildren(
      h(
        'div',
        { class: 'panel', style: { margin: '40px auto', maxWidth: '720px', padding: '16px' } },
        h('h2', {}, '启动失败'),
        h('pre', { class: 'text-block' }, String(error?.stack ?? error)),
      ),
    );
  }
});
