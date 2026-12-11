/**
 * 从结果快照派生新批次（启动包 §3.1 B）。
 *
 * 两种动作共用同一份快照，只是 seed 策略不同：
 * - `copy`   ：复制为新任务，seed 用新的随机值（shared.seedMode = 'random'）；
 * - `replay` ：按快照复跑，seed 锁定为结果里的 seed（shared.seedMode = 'fixed'）。
 *
 * 只读传入的 result / batch：不修改原图、原结果、原批次；调用方负责落库与切换。
 *
 * 快照里没有单独的「用户负向」字段：`result.negative` / `params.negative_prompt`
 * 已经拼过 UC 前缀（Full 系还可能前置 `nsfw, `）。复跑要还原成用户负向，
 * 否则会重复拼前缀；还原失败时退回 `ucPresetId: 'none'` + 完整负向文本，
 * 保证最终 `negative_prompt` 与快照一致。
 */

import { getModel, UC_PREFIX } from '../config/models.js';
import { newId } from '../data/db.js';
import { BatchStatus } from './engine.js';

export class CloneResultError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CloneResultError';
  }
}

function normalizeMode(mode) {
  return mode === 'copy' ? 'copy' : 'replay';
}

function paramsOf(result) {
  return result?.params && typeof result.params === 'object' ? result.params : {};
}

/**
 * 从「已拼好的负向」里剥掉 UC 前缀与 nsfw 前缀。
 * @returns {{ negative: string, ucPresetId: string }}
 */
export function extractNegative(result, model) {
  const params = paramsOf(result);
  const full = typeof params.negative_prompt === 'string'
    ? params.negative_prompt
    : typeof result?.negative === 'string'
      ? result.negative
      : '';
  const ucPresetId = params.ucPresetId ?? result?.ucPresetId ?? 'none';
  const prefix = ucPresetId === 'none' ? '' : UC_PREFIX[model.family]?.[ucPresetId] ?? '';

  if (!prefix) return { negative: full, ucPresetId };

  const heads = [];
  if (model.addNsfwPrefix) {
    heads.push(`nsfw, ${prefix}, `, `nsfw, ${prefix}`);
  }
  heads.push(`${prefix}, `, prefix);

  for (const head of heads) {
    if (!full.startsWith(head)) continue;
    return { negative: full.slice(head.length), ucPresetId };
  }

  // 前缀对不上（例如旧记录改过文本）：保留完整负向，关掉 UC 前缀，避免叠加。
  return { negative: full, ucPresetId: 'none' };
}

function numberOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 结果快照 → 新批次的 shared。
 * 缺字段时按顺序回退：params → result → 模型默认值。
 */
export function sharedFromResult(result, { mode = 'replay' } = {}) {
  const kind = normalizeMode(mode);
  let model;
  try {
    model = getModel(result?.model);
  } catch {
    throw new CloneResultError('这条结果没有可用的模型快照，无法复制。');
  }

  const params = paramsOf(result);
  const defaults = model.defaults;
  const { ucPresetId } = extractNegative(result, model);

  return {
    model: model.id,
    width: numberOr(params.width ?? result?.width, defaults.width),
    height: numberOr(params.height ?? result?.height, defaults.height),
    steps: numberOr(params.steps, defaults.steps),
    scale: numberOr(params.scale, defaults.scale),
    sampler: params.sampler ?? defaults.sampler,
    qualityPresetId: params.qualityPresetId ?? result?.qualityPresetId ?? 'none',
    ucPresetId,
    seedMode: kind === 'replay' ? 'fixed' : 'random',
    seed: kind === 'replay' ? numberOr(result?.seed ?? params.seed, 0) : null,
    intervalMode: 'fixed',
    intervalSec: 2,
    transparent: params.tag_hint_transparent_background === true && model.transparency === true,
    // 快照里的 n_samples 就是当时的「每次请求张数」，复跑保持同形状。
    samplesPerRequest: Math.max(1, Math.min(4, Number(params.n_samples) || 1)),
    // Prompt Guidance Rescale：不支持该能力的模型恒 0
    cfgRescale: model.cfgRescale ? numberOr(params.cfg_rescale, 0) : 0,
    // Furry 模式的标签会被拼进提交文本，所以从 promptSubmitted 反推当时是不是 furry。
    modelMode:
      model.hasFurryMode && /^fur dataset, /i.test(String(result?.promptSubmitted ?? ''))
        ? 'furry'
        : 'anime',
    // 全局正向词从快照读回；旧结果没有这个字段就是空串（旧行为不变）。
    // **不要**从 promptSubmitted 反推：全局词和组 prompt 之间没有可靠分隔符。
    promptPrefix: typeof result?.promptPrefix === 'string' ? result.promptPrefix : '',
    auto: true,
  };
}

/**
 * 结果快照 → 新批次（1 组 / 1 张；不自动开始，任务在点开始时才展开）。
 * @param {object} result
 * @param {{ mode?: 'copy'|'replay', id?: Function, now?: () => number }} [options]
 */
export function batchFromResult(result, { mode = 'replay', id = newId, now = () => Date.now() } = {}) {
  if (!result || typeof result !== 'object') {
    throw new CloneResultError('没有可复制的结果快照。');
  }
  const kind = normalizeMode(mode);
  const shared = sharedFromResult(result, { mode: kind });
  const model = getModel(shared.model);
  const { negative } = extractNegative(result, model);

  const artistText = typeof result.artistText === 'string' ? result.artistText : '';
  const stamp = now();
  const group = {
    id: id('grp'),
    prompt: typeof result.promptRaw === 'string' ? result.promptRaw : '',
    negative,
    count: 1,
    artistMode: artistText ? 'manual' : 'none',
    artistText,
    artistIds: [],
    characterSlots: [],
  };

  return {
    id: id('batch'),
    name: `${kind === 'replay' ? '复跑' : '复制'} · seed ${result.seed ?? '—'}`,
    createdAt: stamp,
    updatedAt: stamp,
    status: BatchStatus.draft,
    pauseReason: null,
    shared,
    groups: [group],
    origin: {
      kind,
      resultId: result.id ?? null,
      batchId: result.batchId ?? null,
      taskId: result.taskId ?? null,
      seed: result.seed ?? null,
    },
  };
}
