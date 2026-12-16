/**
 * 请求体构造：把「批次 + 组 + 任务 + 库」变成官方同款的 payload。
 *
 * 这里是最容易做错的地方（PRODUCT/调研报告都强调过）：
 * 1. 质量词必须**拼进正向文本**，不能只发 qualityPresetId；
 * 2. UC 前缀必须**拼进负向文本**，Full 系再加 `nsfw, `；
 * 3. 正负两份文本要同时写进 `input` / `v4_prompt.caption.base_caption` 与
 *    `negative_prompt` / `v4_negative_prompt.caption.base_caption`；
 * 4. 各代模型字段不同：V5 不发 noise_schedule、发 straight_alpha；
 *    V4 的 legacy_uc 为 true；V4/V4.5 发 noise_schedule: karras。
 */

import {
  getModel,
  QUALITY_SUFFIX,
  UC_PREFIX,
  samplersFor,
  qualityPresetsFor,
  ucPresetsFor,
  LIMITS,
  OFFICIAL_RANGE,
  FURRY_DATASET_TAG,
} from '../config/models.js';
import { IMG2IMG, clampImg2ImgValue } from '../config/img2img.js';
import { clampInpaintStrength, inpaintModelId } from '../config/inpaint.js';
import {
  PRECISE_REFERENCE,
  clampPreciseReferenceValue,
  directorReferenceDescription,
  preciseReferenceSupport,
  preciseReferenceTypeFor,
} from '../config/precise-reference.js';
import { clampVibeValue, vibeTransferSupport } from '../config/vibe.js';

/** 质量后缀插入点：官方把 `teXt:` / `Text:` 块放在最后，质量词插在它前面。 */
const TEXT_BLOCK_RE = /\bte?xt\s*:/i;

/** 官方 Furry 数据集标签的「已声明」前缀（不改大小写，只判断）。 */
const DATASET_TAG_RE = /^(fur dataset|background dataset)/i;

export class PayloadError extends Error {
  constructor(message, details = []) {
    super(message);
    this.name = 'PayloadError';
    this.details = details;
  }
}

function joinNonEmpty(parts) {
  return parts.map((p) => (typeof p === 'string' ? p.trim() : '')).filter(Boolean).join(', ');
}

/**
 * 全局正向词归一化：去掉首尾空白与**首尾逗号**。
 * 用户在 textarea 里按逗号结尾很常见，不去掉就会拼出 `全局词,, 画师串` 这种双逗号。
 * 只动首尾，不动中间（中间是用户自己的写法）。
 */
export function normalizePromptPrefix(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text.replace(/^,+\s*/, '').replace(/[\s,]+$/, '');
}

/**
 * 把质量后缀追加到正向文本。
 * - 没有 `Text:` 块：`prompt, suffix`
 * - 有 `Text:` 块：`head, suffix, Text: ...`（suffix 在块前）
 */
export function appendQualitySuffix(prompt, suffix) {
  const text = typeof prompt === 'string' ? prompt.trim() : '';
  const tailText = typeof suffix === 'string' ? suffix.trim() : '';
  if (!tailText) return text;
  const match = text.match(TEXT_BLOCK_RE);
  if (!match || match.index === undefined) {
    const head = text.replace(/[\s,]+$/, '');
    return head ? `${head}, ${tailText}` : tailText;
  }
  const head = text.slice(0, match.index).replace(/[\s,]+$/, '');
  const tail = text.slice(match.index).trim();
  return head ? `${head}, ${tailText}, ${tail}` : `${tailText}, ${tail}`;
}

/**
 * 正向：全局正向词 → 画师串 → 正文，再拼质量后缀（与透明背景）。
 *
 * 拼装顺序（2026-12-11 用户拍板：全局词放**最前面**）：
 *   `[fur dataset, ][全局正向词, ][画师串, ]组 prompt[, transparent background], 质量后缀`
 * 理由：全局词是「所有组共用的内容」，比单组画师串更先；Furry 的 dataset 标签由官方
 * 规定必须最前，所以仍在全局词之前。
 *
 * 空全局词 = 没有这个字段：`joinNonEmpty()` 会把它滤掉，请求体与加这个功能之前逐字节相同。
 */
export function composePositiveText({
  model,
  promptPrefix,
  artistText,
  prompt,
  qualityPresetId,
  transparent,
  modelMode,
}) {
  const prefix = normalizePromptPrefix(promptPrefix);
  const artist = typeof artistText === 'string' ? artistText.trim() : '';
  const body = typeof prompt === 'string' ? prompt.trim() : '';
  const parts = [prefix, artist, body];
  // Furry 模式的数据集标签在最前面（全局词与画师串之前），质量词仍在最后。
  //
  // 不重复加的判断：官方是「整条正向以 dataset 标签开头就不加」。我们多了全局词这一段，
  // 如果只看拼好的整条，用户把 `fur dataset` 写在**本组 prompt** 开头（他自己声明过了）
  // 也会被前置一个重复标签。所以任一段开头写了 dataset 标签就视为已声明。
  // 全局词为空时行为与加这个功能之前一致（那一段是空串，判断落在原来的位置）。
  const declaredDataset = parts.some((part) => DATASET_TAG_RE.test(part));
  const joined = joinNonEmpty(parts);
  const base = declaredDataset ? joined : applyModelModeTag(joined, model, modelMode);
  let suffix = qualityPresetId === 'none' ? '' : QUALITY_SUFFIX[model.family]?.[qualityPresetId] ?? '';
  if (transparent && model.transparency) {
    suffix = suffix ? `transparent background, ${suffix}` : 'transparent background';
  }
  return appendQualitySuffix(base, suffix);
}

/**
 * Furry 模式的数据集标签。
 *
 * 官方原文（`2b1m1w-t-c6uo.js` @1859）：
 *   `hasFurryMode && mode===furry && !startsWith("fur dataset") && !startsWith("background dataset")
 *    ? "fur dataset, " + prompt : prompt`
 * 位置是**整条正向最前面**（包括画师串之前），不碰负向、不碰质量词。
 * Anime 模式不加任何标签。
 */
export function applyModelModeTag(text, model, modelMode) {
  const mode = modelMode === 'furry' ? 'furry' : 'anime';
  if (mode !== 'furry' || !model?.hasFurryMode) return text;
  const raw = typeof text === 'string' ? text : '';
  if (DATASET_TAG_RE.test(raw)) return raw;
  return raw ? `${FURRY_DATASET_TAG}, ${raw}` : FURRY_DATASET_TAG;
}

/** 负向：UC 前缀 + 用户负向；Full 系且正向不含 nsfw 时前置 `nsfw, `。 */
export function composeNegativeText({ model, ucPresetId, negative, positiveText }) {
  const prefix = ucPresetId === 'none' ? '' : UC_PREFIX[model.family]?.[ucPresetId] ?? '';
  const user = typeof negative === 'string' ? negative.trim() : '';
  let uc = '';
  if (prefix && user) uc = `${prefix}, ${user}`;
  else uc = prefix || user;

  const addNsfw =
    model.addNsfwPrefix &&
    ucPresetId !== 'none' &&
    prefix !== '' &&
    !String(positiveText ?? '').toLowerCase().includes('nsfw');

  if (addNsfw) uc = uc ? `nsfw, ${uc}` : 'nsfw';
  return uc;
}

function toList(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') return value.split(',');
  return [];
}

function byId(list) {
  return new Map((Array.isArray(list) ? list : []).map((item) => [item.id, item]));
}

/**
 * 角色槽 → 角色 prompt。
 * 顺序固定：本体 → 衣柜 → 固定标签。
 * 位置：槽位有显式 x/y 时算自定义（use_coords = true），否则回退 0.5 / 0.5。
 */
export function composeCharacters(slots = [], lib = {}) {
  const characters = byId(lib.characters);
  const wardrobes = byId(lib.wardrobes);
  const fragments = byId(lib.fragments);

  const result = [];
  for (const slot of Array.isArray(slots) ? slots : []) {
    if (!slot || slot.enabled === false) continue;
    const character = characters.get(slot.characterId);
    if (!character) continue;

    const bodyTags = toList(character.bodyTags);
    const wardrobeTags = toList(slot.wardrobeIds).flatMap((id) => toList(wardrobes.get(id)?.tags));
    const fragmentTags = toList(slot.fragmentIds).flatMap((id) => toList(fragments.get(id)?.tags));
    const promptText = joinNonEmpty([...bodyTags, ...wardrobeTags, ...fragmentTags]);
    if (!promptText) continue;

    const custom = Number.isFinite(slot.x) && Number.isFinite(slot.y);
    result.push({
      prompt: promptText,
      uc: typeof character.defaultNegative === 'string' ? character.defaultNegative.trim() : '',
      x: custom ? slot.x : 0.5,
      y: custom ? slot.y : 0.5,
      custom,
    });
  }
  return result;
}

/**
 * 共享参数校验。返回中文错误列表，空数组表示通过。
 *
 * 这里**只拦结构性问题**（整数、64 的倍数、枚举值、≥1）——那些是接口硬约束。
 * 官方 UI 的滑杆范围（步数 1–50、引导 1–10、单边 2944）只作为提醒，
 * 见 `sharedWarnings()`：用户要自己填多少是他的自由，超了就由服务端说话。
 */
export function validateShared(shared, model) {
  const errors = [];
  const width = Number(shared?.width);
  const height = Number(shared?.height);

  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 64 || height < 64) {
    errors.push('尺寸必须是 ≥64 的整数');
  } else {
    if (width % 64 !== 0) errors.push('宽度必须是 64 的倍数');
    if (height % 64 !== 0) errors.push('高度必须是 64 的倍数');
  }

  const steps = Number(shared?.steps);
  if (!Number.isInteger(steps) || steps < 1) errors.push('步数必须是 ≥1 的整数');

  const scale = Number(shared?.scale);
  if (!Number.isFinite(scale) || scale < 1) errors.push('引导系数必须 ≥1');

  if (!samplersFor(model.id).includes(shared?.sampler)) errors.push(`采样器不可用：${shared?.sampler}`);
  if (!qualityPresetsFor(model.id).includes(shared?.qualityPresetId)) {
    errors.push(`质量档不可用：${shared?.qualityPresetId}`);
  }
  if (!ucPresetsFor(model.id).includes(shared?.ucPresetId)) {
    errors.push(`UC 档不可用：${shared?.ucPresetId}`);
  }

  return errors;
}

/**
 * 超出官方滑杆/尺寸桶范围时的提醒（**不阻止发送**）。
 * 依据见 `验收/参数自由度核对.md`：官方 steps 滑杆 max 50、V5/V4.5 scaleMax 10、
 * 尺寸桶单边最长 2944。
 */
export function sharedWarnings(shared) {
  const warnings = [];
  const steps = Number(shared?.steps);
  const scale = Number(shared?.scale);
  const width = Number(shared?.width);
  const height = Number(shared?.height);

  if (Number.isFinite(steps) && steps > OFFICIAL_RANGE.maxSteps) {
    warnings.push(`步数 ${steps} 超过官方滑杆上限 ${OFFICIAL_RANGE.maxSteps}，可能被服务端拒绝或非常慢`);
  }
  if (Number.isFinite(scale) && scale > OFFICIAL_RANGE.maxScale) {
    warnings.push(`引导 ${scale} 超过官方上限 ${OFFICIAL_RANGE.maxScale}，服务端可能拒绝`);
  }
  const longest = Math.max(width, height);
  if (Number.isFinite(longest) && longest > OFFICIAL_RANGE.maxSide) {
    warnings.push(`长边 ${longest} 超过官方尺寸桶上限 ${OFFICIAL_RANGE.maxSide}，服务端可能拒绝`);
  }
  return warnings;
}

/**
 * 构造一次生成的请求体。
 * @param {{ batch: object, group: object, task: object, lib?: object }} input
 */
export function buildRequest({ batch, group, task, lib = {} }) {
  const model = getModel(batch?.shared?.model);
  if (!model.available) {
    throw new PayloadError(`${model.label} 目前未接入（V3 后置到 v1）`);
  }

  const shared = batch.shared;
  const errors = validateShared(shared, model);
  if (errors.length > 0) throw new PayloadError('共享参数不合法', errors);

  // 第一阶段图生图只接受已落库的 Blob（从已有结果发起）；任意本地文件上传另行接入。
  const image = task?.imageBlob ?? shared.imageBlob ?? null;
  const hasImage = Boolean(image && typeof image.arrayBuffer === 'function' && image.size > 0);
  const mask = task?.maskBlob ?? shared.maskBlob ?? null;
  const hasMask = Boolean(mask && typeof mask.arrayBuffer === 'function' && mask.size > 0);
  const referenceImage = shared.referenceImageBlob ?? null;
  const hasReference = Boolean(
    referenceImage && typeof referenceImage.arrayBuffer === 'function' && referenceImage.size > 0,
  );
  const referenceSupport = preciseReferenceSupport(model.id);
  const vibeEncoding = typeof shared.vibeEncoding === 'string' ? shared.vibeEncoding : '';
  const hasVibe = Boolean(vibeEncoding);
  const vibeSupport = vibeTransferSupport(model.id);
  if (hasReference && (hasImage || hasMask)) {
    throw new PayloadError('参考图不能和图生图或局部重绘底图同时使用');
  }
  if (hasReference && !referenceSupport) {
    throw new PayloadError(`${model.label} 暂不支持 Precise Reference（仅 V4.5 / V5）`);
  }
  if (hasVibe && !vibeSupport) {
    throw new PayloadError(`${model.label} 暂不支持 Vibe Transfer（当前只接入 V4 / V4.5）`);
  }
  if (hasVibe && (hasImage || hasMask || hasReference)) {
    throw new PayloadError('Vibe Transfer 不能和图生图、局部重绘或 Precise Reference 同时使用');
  }
  const isInfill = shared.imageMode === 'infill' || hasMask;
  if (isInfill && (!hasImage || !hasMask)) {
    throw new PayloadError('局部重绘需要同时提供底图和遮罩');
  }
  const requestModelId = isInfill ? inpaintModelId(model.id) : model.id;
  if (isInfill && !requestModelId) {
    throw new PayloadError(`${model.label} 暂不支持局部重绘`);
  }

  const seed = Number(task?.seed);
  if (!Number.isInteger(seed) || seed < 0 || seed > LIMITS.maxSeed) {
    throw new PayloadError(`seed 必须在 0–${LIMITS.maxSeed}`);
  }

  // 一次请求要几张：任务上记着（展开时定下），旧数据退回 shared 或 1。
  const samples = Number(task?.samples ?? shared.samplesPerRequest ?? 1);
  if (!Number.isInteger(samples) || samples < 1 || samples > LIMITS.maxSamplesPerRequest) {
    throw new PayloadError(`每次请求张数必须在 1–${LIMITS.maxSamplesPerRequest}`);
  }

  const artistText =
    (typeof task?.artistText === 'string' && task.artistText.trim()) ||
    (typeof group?.artistText === 'string' && group.artistText.trim()) ||
    '';
  const qualityPresetId = shared.qualityPresetId ?? 'none';
  const ucPresetId = shared.ucPresetId ?? 'none';

  const positive = composePositiveText({
    model,
    promptPrefix: shared.promptPrefix,
    artistText,
    prompt: group?.prompt ?? '',
    qualityPresetId,
    transparent: Boolean(shared.transparent) && model.transparency,
    modelMode: shared.modelMode ?? 'anime',
  });
  if (positive.length > LIMITS.maxInputChars) {
    throw new PayloadError(`正向 prompt 超过 ${LIMITS.maxInputChars} 字符（含全局正向词与质量词）`);
  }

  const negative = composeNegativeText({
    model,
    ucPresetId,
    negative: group?.negative ?? '',
    positiveText: positive,
  });

  // 任务已有衣柜快照时优先使用它，保证暂停 / 重试 / 刷新不会重新抽衣服。
  const characterSlots = Array.isArray(task?.characterSlots) ? task.characterSlots : group?.characterSlots;
  const characters = composeCharacters(characterSlots, lib);
  if (characters.length > model.maxCharacters) {
    throw new PayloadError(`${model.label} 最多 ${model.maxCharacters} 个角色`);
  }

  const useCoords = characters.some((c) => c.custom);

  const parameters = {
    params_version: 4,
    width: Number(shared.width),
    height: Number(shared.height),
    scale: Number(shared.scale),
    sampler: shared.sampler,
    steps: Number(shared.steps),
    seed,
    n_samples: samples,
    ucPresetId,
    qualityPresetId,
    negative_prompt: negative,
    dynamic_thresholding: false,
    controlnet_strength: 1,
    legacy: false,
    add_original_image: true,
    legacy_v3_extend: false,
    skip_cfg_above_sigma: null,
    normalize_reference_strength_multiple: true,
    inpaintImg2ImgStrength: 1,
    use_coords: useCoords,
    legacy_uc: Boolean(model.legacyUc),
    characterPrompts: characters.map((c) => ({
      prompt: c.prompt,
      uc: c.uc,
      center: { x: c.x, y: c.y },
      enabled: true,
    })),
    v4_prompt: {
      caption: {
        base_caption: positive,
        char_captions: characters.map((c) => ({
          char_caption: c.prompt,
          centers: [{ x: c.x, y: c.y }],
        })),
      },
      use_coords: useCoords,
      use_order: true,
    },
    v4_negative_prompt: {
      caption: {
        base_caption: negative,
        char_captions: characters.map((c) => ({
          char_caption: c.uc,
          centers: [{ x: c.x, y: c.y }],
        })),
      },
      legacy_uc: Boolean(model.legacyUc),
    },
    stream: 'msgpack',
    image_format: 'png',
  };

  if (hasImage) {
    parameters.image = image;
    if (isInfill) {
      const strength = clampInpaintStrength(shared.inpaintStrength);
      parameters.mask = mask;
      parameters.inpaintImg2ImgStrength = strength;
      if (strength !== 1) parameters.img2img = { strength, color_correct: true };
    } else {
      parameters.strength = clampImg2ImgValue(shared.img2imgStrength, 'strength') ?? IMG2IMG.strength.default;
      parameters.noise = clampImg2ImgValue(shared.img2imgNoise, 'noise') ?? IMG2IMG.noise.default;
    }
    // 普通图生图保持单张；Generate Variations 按官方语义一次请求 3 张新变体。
    parameters.n_samples = shared.variation ? samples : 1;
  }

  if (hasReference) {
    const type = preciseReferenceTypeFor(model.id, shared.preciseReferenceType);
    const strength =
      clampPreciseReferenceValue(shared.preciseReferenceStrength, 'strength', model.id) ??
      referenceSupport.strength.default;
    const description = directorReferenceDescription({
      modelId: model.id,
      type,
      preferSameOutfit: Boolean(shared.preciseReferencePreferSameOutfit),
    });
    parameters.director_reference_images = [referenceImage];
    parameters.director_reference_descriptions = [
      { caption: { base_caption: description, char_captions: [] }, legacy_uc: false },
    ];
    parameters.director_reference_information_extracted = [PRECISE_REFERENCE.informationExtracted];
    parameters.director_reference_strength_values = [strength];
    if (referenceSupport.fidelity) {
      const fidelity =
        clampPreciseReferenceValue(shared.preciseReferenceFidelity, 'fidelity', model.id) ??
        referenceSupport.fidelity.default;
      parameters.director_reference_secondary_strength_values = [Number((1 - fidelity).toFixed(4))];
    }
    // 第一阶段只发送一张参考图，避免多图语义与成本未确认时产生歧义。
    parameters.n_samples = 1;
  }

  if (hasVibe) {
    parameters.reference_image_multiple = [vibeEncoding];
    parameters.reference_strength_multiple = [
      clampVibeValue(shared.vibeStrength, 'strength') ?? vibeSupport.strength.default,
    ];
    // 编码时的 Information Extracted 由缓存键固定；生成请求只需要编码和强度。
    parameters.n_samples = 1;
  }

  if (model.noiseSchedule) parameters.noise_schedule = model.noiseSchedule;
  // cfg_rescale：只有能力位支持的模型才发；不支持的模型官方是删除字段，不是发 0。
  if (model.cfgRescale) {
    const cfgRescale = Number(shared.cfgRescale ?? 0);
    parameters.cfg_rescale = Number.isFinite(cfgRescale) ? cfgRescale : 0;
  }
  if (model.straightAlpha) parameters.straight_alpha = true;
  if (model.transparency && shared.transparent) parameters.tag_hint_transparent_background = true;

  return {
    input: positive,
    model: requestModelId,
    action: isInfill ? 'infill' : hasImage ? 'img2img' : 'generate',
    parameters,
    use_new_shared_trial: true,
  };
}
