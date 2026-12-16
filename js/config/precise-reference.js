/**
 * NovelAI Precise Reference（bundle 内部称 characterReferences）。
 * 官方 / bundle 核对见 验收/参考图-核对.md。
 * 第一阶段只允许一张从已有结果来的参考图，不处理本地上传和多图。
 */

export const PRECISE_REFERENCE_TYPES = [
  { id: 'character', label: 'Character · 角色' },
  { id: 'style', label: 'Style · 画风' },
  { id: 'characterAndStyle', label: 'Character & Style · 角色与画风' },
  { id: 'outfit', label: 'Outfit · 服装' },
];

export const PRECISE_REFERENCE = {
  informationExtracted: 1,
  v45: {
    types: ['character', 'style', 'characterAndStyle'],
    strength: { min: 0, max: 1, step: 0.05, default: 0.6 },
    fidelity: { min: 0, max: 1, step: 0.05, default: 1 },
    preferSameOutfit: false,
    inpaint: true,
  },
  v5: {
    types: ['character', 'style', 'characterAndStyle', 'outfit'],
    strength: { min: 0, max: 5, step: 0.05, default: 1 },
    fidelity: null,
    preferSameOutfit: true,
    inpaint: false,
  },
};

function familyOf(modelId) {
  if (String(modelId ?? '').startsWith('nai-diffusion-4-5-')) return 'v45';
  if (String(modelId ?? '').startsWith('nai-diffusion-5-')) return 'v5';
  return null;
}

export function preciseReferenceSupport(modelId) {
  const family = familyOf(modelId);
  const config = family ? PRECISE_REFERENCE[family] : null;
  return config ? { family, ...config } : null;
}

export function clampPreciseReferenceValue(value, field, modelId) {
  const support = preciseReferenceSupport(modelId);
  const spec = support?.[field];
  if (!spec) return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return spec.default;
  const steps = Math.round((number - spec.min) / spec.step);
  const stepped = spec.min + steps * spec.step;
  return Number(Math.min(spec.max, Math.max(spec.min, stepped)).toFixed(4));
}

export function preciseReferenceTypeFor(modelId, value) {
  const support = preciseReferenceSupport(modelId);
  if (!support) return null;
  return support.types.includes(value) ? value : support.types[0];
}

/**
 * Bundle 用 description 的两个特殊值表达 V5 的 Prefer same outfit：
 * - characterMainOutfit = 开启，character = 关闭
 * - characterAndStyle = 开启，characterAndStyleAnyOutfit = 关闭
 */
export function directorReferenceDescription({ modelId, type, preferSameOutfit = true }) {
  const support = preciseReferenceSupport(modelId);
  const selected = preciseReferenceTypeFor(modelId, type);
  if (!support || !selected) return null;
  if (support.family === 'v5' && support.preferSameOutfit) {
    if (selected === 'character') return preferSameOutfit ? 'characterMainOutfit' : 'character';
    if (selected === 'characterAndStyle') {
      return preferSameOutfit ? 'characterAndStyle' : 'characterAndStyleAnyOutfit';
    }
  }
  return selected === 'outfit' ? 'costume' : selected;
}

export function preciseReferenceLabel(type) {
  return PRECISE_REFERENCE_TYPES.find((item) => item.id === type)?.label ?? '参考图';
}
