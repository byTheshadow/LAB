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

import { getModel, UC_PREFIX, modelIdFromSource } from '../config/models.js';
import { IMG2IMG, clampImg2ImgValue } from '../config/img2img.js';
import { INPAINT, clampInpaintStrength } from '../config/inpaint.js';
import {
  clampPreciseReferenceValue,
  preciseReferenceSupport,
  preciseReferenceTypeFor,
} from '../config/precise-reference.js';
import { clampVibeValue, vibeTransferSupport } from '../config/vibe.js';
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
export function batchFromResult(
  result,
  {
    mode = 'replay',
    id = newId,
    now = () => Date.now(),
    imageBlob = null,
    maskBlob = null,
    imageMode = null,
    img2img = null,
    inpaintStrength = null,
    referenceImageBlob = null,
    preciseReference = null,
    vibeEncoding = null,
    vibeTransfer = null,
    variation = false,
  } = {},
) {
  if (!result || typeof result !== 'object') {
    throw new CloneResultError('没有可复制的结果快照。');
  }
  const kind = normalizeMode(mode);
  const shared = sharedFromResult(result, { mode: kind });
  const hasImage = Boolean(imageBlob && typeof imageBlob.arrayBuffer === 'function' && imageBlob.size > 0);
  const hasMask = Boolean(maskBlob && typeof maskBlob.arrayBuffer === 'function' && maskBlob.size > 0);
  const hasReference = Boolean(
    referenceImageBlob && typeof referenceImageBlob.arrayBuffer === 'function' && referenceImageBlob.size > 0,
  );
  const hasVibe = typeof vibeEncoding === 'string' && Boolean(vibeEncoding);
  if (hasReference && (hasImage || hasMask)) {
    throw new CloneResultError('参考图不能和底图或遮罩同时复制。');
  }
  const vibeSupport = vibeTransferSupport(shared.model);
  if (hasVibe && !vibeSupport) {
    throw new CloneResultError('当前模型不支持 Vibe Transfer，请切换到 V4 或 V4.5。');
  }
  if (hasVibe && (hasImage || hasMask || hasReference)) {
    throw new CloneResultError('Vibe Transfer 不能和底图、遮罩或 Precise Reference 同时复制。');
  }
  if (hasImage) {
    shared.imageBlob = imageBlob;
    shared.imageSourceResultId = result.id ?? null;
    shared.variation = Boolean(variation);
    shared.img2imgStrength = clampImg2ImgValue(img2img?.strength, 'strength') ?? IMG2IMG.strength.default;
    shared.img2imgNoise = clampImg2ImgValue(img2img?.noise, 'noise') ?? IMG2IMG.noise.default;
    // 官方 Generate Variations 一次请求 3 张；加上当前保留的原图，界面上就是 4 张候选。
    shared.samplesPerRequest = variation ? 3 : 1;
  }
  if (hasMask) {
    shared.maskBlob = maskBlob;
    shared.imageMode = imageMode === 'infill' ? 'infill' : 'infill';
    shared.inpaintStrength = clampInpaintStrength(inpaintStrength) ?? INPAINT.strength.default;
    shared.samplesPerRequest = 1;
  }
  const model = getModel(shared.model);
  const referenceSupport = preciseReferenceSupport(model.id);
  if (hasReference && !referenceSupport) {
    throw new CloneResultError('当前模型不支持 Precise Reference，请切换到 V4.5 或 V5。');
  }
  if (hasReference) {
    shared.referenceImageBlob = referenceImageBlob;
    shared.referenceSourceResultId = result.id ?? null;
    shared.preciseReferenceType = preciseReferenceTypeFor(model.id, preciseReference?.type);
    shared.preciseReferenceStrength =
      clampPreciseReferenceValue(preciseReference?.strength, 'strength', model.id) ??
      referenceSupport.strength.default;
    if (referenceSupport.fidelity) {
      shared.preciseReferenceFidelity =
        clampPreciseReferenceValue(preciseReference?.fidelity, 'fidelity', model.id) ??
        referenceSupport.fidelity.default;
    }
    shared.preciseReferencePreferSameOutfit =
      referenceSupport.preferSameOutfit && Boolean(preciseReference?.preferSameOutfit);
    shared.samplesPerRequest = 1;
  }
  if (hasVibe) {
    shared.vibeEncoding = vibeEncoding;
    shared.vibeSourceResultId = result.id ?? null;
    shared.vibeInformationExtracted =
      clampVibeValue(vibeTransfer?.informationExtracted, 'informationExtracted') ??
      vibeSupport.informationExtracted.default;
    shared.vibeStrength =
      clampVibeValue(vibeTransfer?.strength, 'strength') ?? vibeSupport.strength.default;
    shared.samplesPerRequest = 1;
  }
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
    name: `${hasVibe ? 'Vibe Transfer' : hasReference ? '参考图' : hasMask ? '局部重绘' : hasImage ? variation ? '生成变体' : '图生图' : kind === 'replay' ? '复跑' : '复制'} · seed ${result.seed ?? '—'}`,
    createdAt: stamp,
    updatedAt: stamp,
    status: BatchStatus.draft,
    pauseReason: null,
    shared,
    groups: [group],
    origin: {
      kind: hasVibe ? 'vibe-transfer' : hasReference ? 'precise-reference' : hasMask ? 'infill' : hasImage ? variation ? 'variation' : 'img2img' : kind,
      resultId: result.id ?? null,
      batchId: result.batchId ?? null,
      taskId: result.taskId ?? null,
      seed: result.seed ?? null,
      action: hasVibe || hasReference ? 'generate' : hasMask ? 'infill' : hasImage ? 'img2img' : null,
      variation: hasImage ? Boolean(variation) : false,
      strength: hasVibe
        ? shared.vibeStrength
        : hasReference
          ? shared.preciseReferenceStrength
        : hasMask
          ? shared.inpaintStrength
          : hasImage
            ? shared.img2imgStrength
            : null,
      noise: hasImage && !hasMask ? shared.img2imgNoise : null,
      referenceType: hasReference ? shared.preciseReferenceType : null,
      referenceFidelity: hasReference ? shared.preciseReferenceFidelity ?? null : null,
      preferSameOutfit: hasReference ? shared.preciseReferencePreferSameOutfit : null,
      vibeInformationExtracted: hasVibe ? shared.vibeInformationExtracted : null,
    },
  };
}

/**
 * 把「查 PNG」读出的元数据合成一条 `result` 快照（供 `batchFromResult` 复用）。
 *
 * 图里存的是「已经拼好」的文本（质量词、UC 前缀都烤进去了），所以：
 * - 质量档 / UC 档都设 `none`，prompt / 负向原样带入，重放时才不会二次拼词；
 * - `seed` 取图里的值（缺失为 null，由调用方决定走 fixed 还是 random）；
 * - 模型从 `Source` 文案反推（`modelIdFromSource`），反推不到用 `fallbackModelId`；
 * - 不还原 n_samples / 透明 / 角色：导入的是「这一张」。
 *
 * 纯函数：不碰 DOM / IndexedDB。真正建批次是 `batchFromResult()` + 调用方切换。
 */
export function resultFromPngMetadata(meta, { fallbackModelId } = {}) {
  const fields = meta?.fields ?? {};
  const seed = Number.isInteger(fields.seed) && fields.seed >= 0 ? fields.seed : null;
  const prompt = typeof fields.prompt === 'string' ? fields.prompt : '';
  const negative = typeof fields.negative === 'string' ? fields.negative : '';

  const params = {};
  if (Number.isInteger(fields.width)) params.width = fields.width;
  if (Number.isInteger(fields.height)) params.height = fields.height;
  if (Number.isInteger(fields.steps)) params.steps = fields.steps;
  if (Number.isFinite(fields.scale)) params.scale = fields.scale;
  if (typeof fields.sampler === 'string' && fields.sampler) params.sampler = fields.sampler;
  params.cfg_rescale = Number.isFinite(fields.cfgRescale) ? fields.cfgRescale : 0;
  params.n_samples = 1;
  params.qualityPresetId = 'none';
  params.ucPresetId = 'none';
  params.negative_prompt = negative;

  const model = modelIdFromSource(meta?.source) ?? fallbackModelId ?? null;

  return {
    id: null,
    batchId: null,
    taskId: null,
    model,
    seed,
    width: params.width ?? null,
    height: params.height ?? null,
    promptRaw: prompt,
    promptSubmitted: prompt, // 仅用于 Furry 模式反推（是否以 `fur dataset, ` 开头）
    promptPrefix: '',
    negative,
    artistText: '',
    artistSource: 'none',
    params,
  };
}
