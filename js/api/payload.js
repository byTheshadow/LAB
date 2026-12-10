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

/** 质量后缀插入点：官方把 `teXt:` / `Text:` 块放在最后，质量词插在它前面。 */
const TEXT_BLOCK_RE = /\bte?xt\s*:/i;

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

/** 正向：画师串前缀 + 正文，再拼质量后缀（与透明背景）。 */
export function composePositiveText({ model, artistText, prompt, qualityPresetId, transparent, modelMode }) {
  const artist = typeof artistText === 'string' ? artistText.trim() : '';
  const body = typeof prompt === 'string' ? prompt.trim() : '';
  // Furry 模式的数据集标签在最前面（画师串之前），质量词仍在最后。
  const base = applyModelModeTag(joinNonEmpty([artist, body]), model, modelMode);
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
  if (/^(fur dataset|background dataset)/i.test(raw)) return raw;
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
    artistText,
    prompt: group?.prompt ?? '',
    qualityPresetId,
    transparent: Boolean(shared.transparent) && model.transparency,
    modelMode: shared.modelMode ?? 'anime',
  });
  if (positive.length > LIMITS.maxInputChars) {
    throw new PayloadError(`正向 prompt 超过 ${LIMITS.maxInputChars} 字符`);
  }

  const negative = composeNegativeText({
    model,
    ucPresetId,
    negative: group?.negative ?? '',
    positiveText: positive,
  });

  const characters = composeCharacters(group?.characterSlots, lib);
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
    model: model.id,
    action: 'generate',
    parameters,
    use_new_shared_trial: true,
  };
}
