/**
 * NovelAI Inpaint / Infill 参数（官方文档 / bundle 核对见 验收/inpaint-核对.md）。
 */

export const INPAINT = {
  strength: { min: 0.01, max: 1, step: 0.01, default: 1 },
};

/**
 * 官方当前普通模型 → Inpainting 模型映射。
 * V5 Curated 的官方页面链路当前回落到 V4.5 Curated Inpainting。
 */
export const INPAINT_MODEL_BY_BASE = {
  'nai-diffusion-5-curated': 'nai-diffusion-4-5-curated-inpainting',
  'nai-diffusion-5-full': 'nai-diffusion-5-full-inpainting',
  'nai-diffusion-5-full-medium': 'nai-diffusion-5-full-medium-inpainting',
  'nai-diffusion-4-5-full': 'nai-diffusion-4-5-full-inpainting',
  'nai-diffusion-4-5-curated': 'nai-diffusion-4-5-curated-inpainting',
  'nai-diffusion-4-full': 'nai-diffusion-4-full-inpainting',
  'nai-diffusion-4-curated-preview': 'nai-diffusion-4-curated-inpainting',
};

export function inpaintModelId(modelId) {
  return INPAINT_MODEL_BY_BASE[modelId] ?? null;
}

export function clampInpaintStrength(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return INPAINT.strength.default;
  return Math.min(INPAINT.strength.max, Math.max(INPAINT.strength.min, number));
}
