/**
 * 模型表与协议常量。
 *
 * 证据来源（2026-12-09 抓取的官方生产 bundle，`_research/chunks/2jsebfb8x0c0y.js`）：
 * - 质量后缀：`qualityTags` 表的 `suffix` 字段
 * - UC 前缀：`ucPresets` 表的 `prefix` 字段
 * - 能力位：`eK(model)` 返回的 `v4_0legacyUC / noiseSchedule / characterPrompts /
 *   maxCharacters / transparency / text` 等
 * - 默认参数：`defaultParameters(model)` 的返回对象
 *
 * 这些字符串属于“随官方更新会变”的数据，集中在这里，不散落到调用方。
 */

/** 官方图像 API 基地址。设置页可以改成第三方 / 自建 / 本地 mock。 */
export const OFFICIAL_BASE_URL = 'https://image.novelai.net';

/** 端点路径（第三方反向代理通常保持同样的路径）。 */
export const PATHS = {
  generateStream: '/ai/generate-image-stream',
  encodeVibe: '/ai/encode-vibe',
  upscale: '/ai/upscale',
  subscription: '/user/subscription',
};

/** 批次硬上限（PRODUCT.md §4.1）。 */
export const LIMITS = {
  maxGroups: 10,
  maxPerGroup: 10,
  /** 请求数上限（一次请求可以出多张，见 maxSamplesPerRequest）。 */
  maxTasks: 30,
  /** 一次请求最多要几张（官方 UI 是 1–4）。 */
  maxSamplesPerRequest: 4,
  /** 整批**结果图**硬上限：`Σ 组张数 × 每次张数 ≤ 30`（用户 2026-12-10 确认按结果图算）。 */
  maxImages: 30,
  maxInputChars: 40000,
  maxSeed: 4294967295,
  maxResults: 100,
  maxResultBytes: 250 * 1024 * 1024,
};

/** 画师串在组里的出现方式。 */
export const ARTIST_MODES = ['none', 'manual', 'library', 'random'];

/**
 * Anime / Furry 模式（官方 `modelMode`）。
 *
 * 核对（`验收/Anime-Furry-核对.md`）：模式**不是请求字段**，只影响正向文本：
 *   furry → 正向最前面加 `fur dataset, `（已以 `fur dataset` / `background dataset`
 *           开头时不重复加）；anime → 不加任何标签。
 * 只有带 `hasFurryMode` 能力位的模型（V5 / V4.5 / V4）有这个开关。
 */
export const MODEL_MODES = ['anime', 'furry'];

export const MODEL_MODE_LABELS = { anime: 'Anime', furry: 'Furry' };

export const FURRY_DATASET_TAG = 'fur dataset';

/**
 * Prompt Guidance Rescale（`cfg_rescale`）。
 * 官方 UI：`min:0, max:1, step:.02`，默认 0；不支持该能力的模型（如 V5 Medium）
 * 官方会**删除这个字段**而不是发 0（`0bd-9gxz_7p0p.js` @92502）。
 */
export const CFG_RESCALE = { min: 0, max: 1, step: 0.02 };

/**
 * 官方 UI 的可见范围。**只用于提醒，不做硬限制**：
 * 参数由用户自己填，超出范围时给提示、由服务端决定收不收。
 * 证据：官方 steps 滑杆 `min:1,max:50`；V5/V4.5 `scaleMax:10`；尺寸桶单边最长 2944。
 */
export const OFFICIAL_RANGE = {
  maxSteps: 50,
  maxScale: 10,
  maxSide: 2944,
};

/** 间隔模式。 */
export const INTERVAL_MODES = ['fixed', 'random'];

/** 尺寸预设（宽 × 高都是 64 的倍数）。 */
export const SIZE_PRESETS = [
  { id: '832x1216', width: 832, height: 1216, label: '832 × 1216 · 竖' },
  { id: '1216x832', width: 1216, height: 832, label: '1216 × 832 · 横' },
  { id: '1024x1024', width: 1024, height: 1024, label: '1024 × 1024 · 方' },
  { id: '512x768', width: 512, height: 768, label: '512 × 768' },
  { id: '768x512', width: 768, height: 512, label: '768 × 512' },
  { id: '640x640', width: 640, height: 640, label: '640 × 640' },
  { id: '1024x1536', width: 1024, height: 1536, label: '1024 × 1536' },
  { id: '1536x1024', width: 1536, height: 1024, label: '1536 × 1024' },
  { id: '1472x1472', width: 1472, height: 1472, label: '1472 × 1472' },
  { id: '1088x1920', width: 1088, height: 1920, label: '1088 × 1920' },
  { id: '1920x1088', width: 1920, height: 1088, label: '1920 × 1088' },
];

/** 采样器白名单。V5 只暴露官方页面列的 7 个；V4/V4.5 多一个 3m_sde。 */
export const SAMPLERS = {
  v5: [
    'k_euler',
    'k_euler_ancestral',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_2m',
    'k_dpmpp_sde',
    'k_dpmpp_2m_sde',
    'ddim_v3',
  ],
  v4: [
    'k_euler',
    'k_euler_ancestral',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_2m',
    'k_dpmpp_sde',
    'k_dpmpp_2m_sde',
    'k_dpmpp_3m_sde',
    'ddim_v3',
  ],
  v3: [
    'k_euler',
    'k_euler_ancestral',
    'k_dpmpp_2s_ancestral',
    'k_dpmpp_2m',
    'k_dpmpp_sde',
    'k_dpmpp_2m_sde',
    'k_dpmpp_3m_sde',
    'ddim_v3',
  ],
};

export const SAMPLER_LABELS = {
  k_euler: 'Euler',
  k_euler_ancestral: 'Euler Ancestral',
  k_dpmpp_2s_ancestral: 'DPM++ 2S Ancestral',
  k_dpmpp_2m: 'DPM++ 2M',
  k_dpmpp_sde: 'DPM++ SDE',
  k_dpmpp_2m_sde: 'DPM++ 2M SDE',
  k_dpmpp_3m_sde: 'DPM++ 3M SDE',
  ddim_v3: 'DDIM v3',
};

/**
 * 质量后缀。追加到正向 prompt 末尾；有 `teXt:` / `Text:` 块时插在它前面。
 * 下标是 family，不是 model id。
 */
export const QUALITY_SUFFIX = {
  v5: {
    standard: 'very aesthetic, masterpiece, no text',
    light: 'very aesthetic, amazing quality, no text',
  },
  v45f: {
    standard: 'very aesthetic, masterpiece, no text',
  },
  v45c: {
    standard: 'very aesthetic, masterpiece, no text, -0.8::feet::, rating:general',
  },
  v4f: {
    standard: 'no text, best quality, very aesthetic, absurdres',
  },
  v4c: {
    standard: 'rating:general, best quality, very aesthetic, absurdres',
  },
  v3: {
    standard: 'best quality, amazing quality, very aesthetic, absurdres',
  },
  furry3: {
    standard: '{best quality}, {amazing quality}',
  },
};

/** 各 family 可用的质量档（`none` 永远可用，不入表）。 */
export const QUALITY_PRESETS = {
  v5: ['standard', 'light', 'none'],
  v45f: ['standard', 'none'],
  v45c: ['standard', 'none'],
  v4f: ['standard', 'none'],
  v4c: ['standard', 'none'],
  v3: ['standard', 'none'],
  furry3: ['standard', 'none'],
};

/**
 * UC 前缀（官方 Undesired Content 原文，逐字来自 bundle）。
 * 拼法见 `payload.js`：prefix + ", " + 用户负向；Full 系再加 "nsfw, "。
 */
export const UC_PREFIX = {
  v5: {
    heavy:
      'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
    light:
      'lowres, bad hands, bad anatomy, artistic error, sepia, white haze, worst quality, very displeasing, jpeg artifacts, 0::ai-generated::',
    furryFocus:
      '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic',
    humanFocus:
      'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
  },
  v45f: {
    heavy:
      'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page',
    light:
      'lowres, artistic error, scan artifacts, worst quality, bad quality, jpeg artifacts, multiple views, very displeasing, too many watermarks, negative space, blank page',
    furryFocus:
      '{worst quality}, distracting watermark, unfinished, bad quality, {widescreen}, upscale, {sequence}, {{grandfathered content}}, blurred foreground, chromatic aberration, sketch, everyone, [sketch background], simple, [flat colors], ych (character), outline, multiple scenes, [[horror (theme)]], comic',
    humanFocus:
      'lowres, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, dithering, halftone, screentone, multiple views, logo, too many watermarks, negative space, blank page, @_@, mismatched pupils, glowing eyes, bad anatomy',
  },
  v45c: {
    heavy:
      'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, negative space, blank page',
    light:
      'blurry, lowres, upscaled, artistic error, scan artifacts, jpeg artifacts, logo, too many watermarks, negative space, blank page',
    humanFocus:
      'blurry, lowres, upscaled, artistic error, film grain, scan artifacts, bad anatomy, bad hands, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, halftone, multiple views, logo, too many watermarks, @_@, mismatched pupils, glowing eyes, negative space, blank page',
  },
  v4f: {
    heavy:
      'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, multiple views, logo, too many watermarks, white blank page, blank page',
    light:
      'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, white blank page, blank page',
  },
  v4c: {
    heavy:
      'blurry, lowres, error, film grain, scan artifacts, worst quality, bad quality, jpeg artifacts, very displeasing, chromatic aberration, logo, dated, signature, multiple views, gigantic breasts, white blank page, blank page',
    light:
      'blurry, lowres, error, worst quality, bad quality, jpeg artifacts, very displeasing, logo, dated, signature, white blank page, blank page',
  },
  v3: {
    heavy:
      'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]',
    light: 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing',
    humanFocus:
      'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract], bad anatomy, bad hands, @_@, mismatched pupils, heart-shaped pupils, glowing eyes',
  },
  furry3: {
    heavy: 'lowres, {bad}, error, fewer, extra, missing, worst quality, jpeg artifacts, bad quality, watermark, unfinished, displeasing, chromatic aberration, signature, extra digits, artistic error, username, scan, [abstract]',
    light: 'lowres, jpeg artifacts, worst quality, watermark, blurry, very displeasing',
  },
};

/** 各 family 可用的 UC 档（`none` 永远可用）。 */
export const UC_PRESETS = {
  v5: ['heavy', 'light', 'furryFocus', 'humanFocus', 'none'],
  v45f: ['heavy', 'light', 'furryFocus', 'humanFocus', 'none'],
  v45c: ['heavy', 'light', 'humanFocus', 'none'],
  v4f: ['heavy', 'light', 'none'],
  v4c: ['heavy', 'light', 'none'],
  v3: ['heavy', 'light', 'humanFocus', 'none'],
  furry3: ['heavy', 'light', 'none'],
};

/**
 * 模型能力表。
 *
 * `noiseSchedule: null` 表示请求里**不发送** `noise_schedule`（V5 固定 karras）；
 * 其它模型发送 `karras`。
 * `legacyUc` 来自能力位 `v4_0legacyUC`：V4 为 true，V4.5/V5 为 false。
 * `addNsfwPrefix` 对应官方 `tu` 集合：Curated / custom 不加 `nsfw`。
 * `maxCharacters`：V5 官方页面 22；bundle 为 32，UI 先用 22。
 */
const MODELS = [
  {
    id: 'nai-diffusion-5-full',
    label: 'V5 Full',
    short: 'V5F',
    family: 'v5',
    samplerFamily: 'v5',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: null,
    legacyUc: false,
    cfgRescale: true,
    straightAlpha: true,
    transparency: true,
    hasFurryMode: true,
    addNsfwPrefix: true,
    maxCharacters: 22,
    defaults: { width: 832, height: 1216, scale: 7, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-5-curated',
    label: 'V5 Curated',
    short: 'V5C',
    family: 'v5',
    samplerFamily: 'v5',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: null,
    legacyUc: false,
    cfgRescale: true,
    straightAlpha: true,
    transparency: true,
    hasFurryMode: true,
    addNsfwPrefix: false,
    maxCharacters: 22,
    defaults: { width: 832, height: 1216, scale: 7, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-5-full-medium',
    label: 'V5 Full Medium',
    short: 'V5M',
    // V5 Effort 的 Medium 档就是这个模型 ID；下拉里不再重复列，改由 Effort 控件切换。
    effortVariantOf: 'nai-diffusion-5-full',
    family: 'v5',
    samplerFamily: 'v5',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: null,
    legacyUc: false,
    // 官方 Medium 档的 fixedSettings 里 `cfgRescale:!1`：不支持，请求里直接不发这个字段。
    cfgRescale: false,
    straightAlpha: true,
    transparency: true,
    hasFurryMode: true,
    addNsfwPrefix: true,
    maxCharacters: 22,
    defaults: {
      width: 832,
      height: 1216,
      scale: 7,
      steps: 14,
      sampler: 'k_euler_ancestral',
      ucPresetId: 'heavy',
    },
    /** 官方 fixedSettings：步数、采样器、UC 锁死，省额度档。 */
    fixed: { steps: 14, sampler: 'k_euler_ancestral', ucPresetId: 'heavy' },
  },
  {
    id: 'nai-diffusion-4-5-full',
    label: 'V4.5 Full',
    short: 'V45F',
    family: 'v45f',
    samplerFamily: 'v4',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: 'karras',
    legacyUc: false,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    hasFurryMode: true,
    addNsfwPrefix: true,
    maxCharacters: 6,
    defaults: { width: 832, height: 1216, scale: 5, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-4-5-curated',
    label: 'V4.5 Curated',
    short: 'V45C',
    family: 'v45c',
    samplerFamily: 'v4',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: 'karras',
    legacyUc: false,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    hasFurryMode: true,
    addNsfwPrefix: false,
    maxCharacters: 6,
    defaults: { width: 832, height: 1216, scale: 5, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-4-full',
    label: 'V4 Full',
    short: 'V4F',
    family: 'v4f',
    samplerFamily: 'v4',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: 'karras',
    legacyUc: true,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    hasFurryMode: true,
    addNsfwPrefix: true,
    maxCharacters: 6,
    defaults: { width: 832, height: 1216, scale: 5.5, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-4-curated-preview',
    label: 'V4 Curated',
    short: 'V4C',
    family: 'v4c',
    samplerFamily: 'v4',
    available: true,
    stream: true,
    v4Prompts: true,
    noiseSchedule: 'karras',
    legacyUc: true,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    hasFurryMode: true,
    addNsfwPrefix: false,
    maxCharacters: 6,
    defaults: { width: 832, height: 1216, scale: 5.5, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    // 地基不接入：走 /ai/generate-image + ZIP，v1 再做。
    id: 'nai-diffusion-3',
    label: 'V3',
    short: 'V3',
    family: 'v3',
    samplerFamily: 'v3',
    available: false,
    stream: false,
    v4Prompts: false,
    noiseSchedule: 'karras',
    legacyUc: true,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    addNsfwPrefix: true,
    maxCharacters: 0,
    defaults: { width: 832, height: 1216, scale: 5, steps: 23, sampler: 'k_euler_ancestral' },
  },
  {
    id: 'nai-diffusion-furry-3',
    label: 'Furry V3',
    short: 'FV3',
    family: 'furry3',
    samplerFamily: 'v3',
    available: false,
    stream: false,
    v4Prompts: false,
    noiseSchedule: 'karras',
    legacyUc: true,
    cfgRescale: true,
    straightAlpha: false,
    transparency: false,
    addNsfwPrefix: true,
    maxCharacters: 0,
    defaults: { width: 832, height: 1216, scale: 6.2, steps: 23, sampler: 'k_euler_ancestral' },
  },
];

const BY_ID = new Map(MODELS.map((m) => [m.id, m]));

/** 默认模型（V5 Curated 是官方推荐入口）。 */
export const DEFAULT_MODEL_ID = 'nai-diffusion-5-curated';

export function listModels({ availableOnly = false, includeEffortVariants = false } = {}) {
  return MODELS.filter(
    (model) =>
      (!availableOnly || model.available) &&
      (includeEffortVariants || !model.effortVariantOf),
  );
}

export function getModel(modelId) {
  const model = BY_ID.get(modelId);
  if (!model) throw new Error(`未知模型：${modelId}`);
  return model;
}

export function isModelAvailable(modelId) {
  return BY_ID.get(modelId)?.available === true;
}

/**
 * 从 PNG 的 `Source` 文案反推模型 id（「从图片导入参数」用）。
 *
 * PNG 的 Comment JSON 里没有可靠的 model 字段，只有 `Source` 一行文案
 * （如 `NovelAI Diffusion V5 Curated`）。这里做**尽力匹配**：关键词按优先级命中即返回；
 * 命中到 V3 / Furry V3 等「未接入」的模型，或完全没匹配，一律返回 `null`，
 * 由调用方回退到当前模型并提示——**不猜错模型**。
 */
const SOURCE_MODEL_HINTS = [
  ['v4.5 curated', 'nai-diffusion-4-5-curated'],
  ['v4.5', 'nai-diffusion-4-5-full'],
  ['v4 curated', 'nai-diffusion-4-curated-preview'],
  ['v4', 'nai-diffusion-4-full'],
  ['v5 curated', 'nai-diffusion-5-curated'],
  ['medium', 'nai-diffusion-5-full-medium'],
  ['v5', 'nai-diffusion-5-full'],
];

export function modelIdFromSource(source) {
  const text = String(source ?? '').toLowerCase();
  if (!text.trim()) return null;
  for (const [hint, id] of SOURCE_MODEL_HINTS) {
    if (!text.includes(hint)) continue;
    return isModelAvailable(id) ? id : null;
  }
  return null;
}

export function samplersFor(modelId) {
  const model = getModel(modelId);
  return SAMPLERS[model.samplerFamily] ?? [];
}

export function qualityPresetsFor(modelId) {
  return QUALITY_PRESETS[getModel(modelId).family] ?? ['none'];
}

export function ucPresetsFor(modelId) {
  return UC_PRESETS[getModel(modelId).family] ?? ['none'];
}

/** 该模型的一项能力位。 */
export function capability(modelId, feature) {
  const model = getModel(modelId);
  if (feature in model) return model[feature];
  return false;
}

/** 换模型时用来重置共享参数的默认值。 */
export function defaultSharedFor(modelId) {
  const model = getModel(modelId);
  const d = model.defaults;
  return {
    model: model.id,
    width: d.width,
    height: d.height,
    steps: d.steps,
    scale: d.scale,
    sampler: d.sampler,
    qualityPresetId: qualityPresetsFor(model.id).includes('standard') ? 'standard' : 'none',
    ucPresetId: ucPresetsFor(model.id).includes('heavy')
      ? d.ucPresetId ?? 'heavy'
      : d.ucPresetId ?? 'none',
    seedMode: 'random',
    seed: null,
    intervalMode: 'fixed',
    intervalSec: 2,
    transparent: false,
    /** 一次请求要几张（官方 n_samples，1–4）。 */
    samplesPerRequest: 1,
    /** Anime / Furry 模式；只有该模型有 hasFurryMode 时才可能非 anime。 */
    modelMode: 'anime',
    /** Prompt Guidance Rescale，官方范围 0–1，默认 0（关）。 */
    cfgRescale: 0,
    /**
     * 全局正向词：所有组共用，拼在**画师串之前、本组 prompt 之前**
     * （顺序：fur dataset → 全局正向词 → 画师串 → 组 prompt → 透明词 → 质量词）。
     * 空串时请求体与没有这个字段时逐字节相同。
     */
    promptPrefix: '',
  };
}

/* ---------------- V5 Effort ---------------- */

/**
 * V5 Effort 不是请求字段，是「选哪个模型 ID」（核对记录见 `验收/V5-Effort-核对.md`）：
 *   High   → nai-diffusion-5-full（23 步）
 *   Medium → nai-diffusion-5-full-medium（官方 fixedSettings：14 步 / k_euler_ancestral / UC Heavy）
 * 只有 V5 Full 有这两档；Curated / V4.x / V3 不参与。
 */
export const EFFORT_LEVELS = ['medium', 'high'];

export const EFFORT_LABELS = { medium: 'Medium', high: 'High' };

export const EFFORT_TOOLTIP =
  'Medium 更省 Anlas 与 Opus 额度：步数锁 14、采样器 k_euler_ancestral、UC 锁 Heavy，部分设置不可用。';

const EFFORT_MODELS = new Map([
  ['nai-diffusion-5-full', { high: 'nai-diffusion-5-full', medium: 'nai-diffusion-5-full-medium' }],
  ['nai-diffusion-5-full-medium', { high: 'nai-diffusion-5-full', medium: 'nai-diffusion-5-full-medium' }],
]);

/** 这个模型是否有 Effort 两档。 */
export function hasEffort(modelId) {
  return EFFORT_MODELS.has(modelId);
}

/** 当前模型对应哪一档；不是 V5 Full 系返回 null。 */
export function effortLevelOf(modelId) {
  const pair = EFFORT_MODELS.get(modelId);
  if (!pair) return null;
  return modelId === pair.medium ? 'medium' : 'high';
}

/** 取某一档对应的模型 ID；模型没有 Effort 或档位非法返回 null。 */
export function effortModelFor(modelId, level) {
  const pair = EFFORT_MODELS.get(modelId);
  return pair?.[level] ?? null;
}

/**
 * 切 Effort：只换模型 ID 并套上该档锁死的步数 / 采样器 / UC，
 * 尺寸、引导、质量档、seed、间隔、透明都保留（同一 family，不必重置）。
 */
export function withEffort(shared, level) {
  const nextId = effortModelFor(shared?.model, level);
  if (!nextId || nextId === shared.model) return shared;
  const model = getModel(nextId);
  const defaults = defaultSharedFor(nextId);
  const locked = Boolean(model.fixed?.steps);
  const previousSteps = Number(shared.stepsBeforeLock);
  return {
    ...shared,
    model: nextId,
    // 切到锁死档：先把你自己的步数记下来，切回来时还原，不静默丢。
    steps: locked
      ? model.fixed.steps
      : Number.isFinite(previousSteps) && previousSteps >= 1
        ? previousSteps
        : defaults.steps,
    stepsBeforeLock: locked
      ? Number.isFinite(Number(shared.steps)) && Number(shared.steps) >= 1
        ? Number(shared.steps)
        : null
      : shared.stepsBeforeLock ?? null,
    sampler: model.fixed?.sampler ?? defaults.sampler,
    ucPresetId: model.fixed?.ucPresetId ?? shared.ucPresetId,
    // Medium 不支持 cfg_rescale，切过去时归零（回 High 后用户再自己调）
    cfgRescale: model.cfgRescale ? defaults.cfgRescale : 0,
  };
}
