/**
 * NovelAI Image2Image 参数（官方 bundle / 文档核对见 验收/img2img-核对.md）。
 * 这里只放范围与默认值，不做费用估算。
 */

export const IMG2IMG = {
  strength: { min: 0.01, max: 0.99, step: 0.01, default: 0.7 },
  noise: { min: 0, max: 0.99, step: 0.01, default: 0 },
};

export function clampImg2ImgValue(value, field) {
  const spec = IMG2IMG[field];
  if (!spec) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return spec.default;
  return Math.min(spec.max, Math.max(spec.min, number));
}
