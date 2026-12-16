/**
 * NovelAI Vibe Transfer 的首阶段配置。
 *
 * 当前只允许从已有结果发起单个 Vibe。官方 bundle 的编码 Vibe 能力位
 * 出现在 V4 / V4.5，V5 当前不带 encodedVibes，因此不在这里猜测支持范围。
 */

export const VIBE_TRANSFER = {
  informationExtracted: { min: 0, max: 1, step: 0.05, default: 1 },
  strength: { min: 0, max: 1, step: 0.05, default: 0.6 },
};

function familyOf(modelId) {
  const id = String(modelId ?? '');
  if (id.startsWith('nai-diffusion-4-5-')) return 'v45';
  if (id.startsWith('nai-diffusion-4-')) return 'v4';
  return null;
}

export function vibeTransferSupport(modelId) {
  const family = familyOf(modelId);
  return family ? { family, ...VIBE_TRANSFER } : null;
}

export function clampVibeValue(value, field) {
  const spec = VIBE_TRANSFER[field];
  if (!spec) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return spec.default;
  const steps = Math.round((number - spec.min) / spec.step);
  const stepped = spec.min + steps * spec.step;
  return Number(Math.min(spec.max, Math.max(spec.min, stepped)).toFixed(4));
}

export function vibeCacheKey({ sourceHash, modelId, informationExtracted, maskHash = '' }) {
  return [
    String(sourceHash ?? ''),
    String(modelId ?? ''),
    String(clampVibeValue(informationExtracted, 'informationExtracted')),
    String(maskHash ?? ''),
  ].join('|');
}
