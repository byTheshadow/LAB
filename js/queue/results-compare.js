/**
 * A/B 结果对比（§3.7 第 4 项）。
 *
 * 纯逻辑：把两条结果的提示词 / 画师串 / 模型 / seed / 尺寸 / 采样器 / 步数 / 引导 /
 * 质量·UC 等字段排成对照表，并标出哪些字段不同。不碰 DOM / IndexedDB。
 */

export const COMPARE_ROWS = [
  { key: 'prompt', label: '正向提示词', value: (result) => result?.promptRaw ?? '' },
  { key: 'negative', label: '负向提示词', value: (result) => result?.negative ?? '' },
  { key: 'artist', label: '画师串', value: (result) => result?.artistText ?? '' },
  { key: 'prefix', label: '全局正向词', value: (result) => result?.promptPrefix ?? '' },
  {
    key: 'model',
    label: '模型',
    value: (result, options = {}) => {
      const model = result?.model ?? '';
      return options.modelLabel ? options.modelLabel(model) : model;
    },
  },
  { key: 'seed', label: 'Seed', value: (result) => (result?.seed == null ? '—' : String(result.seed)) },
  {
    key: 'size',
    label: '尺寸',
    value: (result) => `${result?.width ?? '?'} × ${result?.height ?? '?'}`,
  },
  { key: 'sampler', label: '采样器', value: (result) => result?.params?.sampler ?? '—' },
  { key: 'steps', label: '步数', value: (result) => result?.params?.steps ?? '—' },
  { key: 'scale', label: '引导 / scale', value: (result) => result?.params?.scale ?? '—' },
  {
    key: 'quality',
    label: '质量 / UC 档',
    value: (result) => `${result?.qualityPresetId ?? '—'} / ${result?.ucPresetId ?? '—'}`,
  },
];

/**
 * 对比两条结果。
 * @param {object} a
 * @param {object} b
 * @param {{ modelLabel?: (model: string) => string }} [options]
 * @returns {{ ready: boolean, rows: Array<{key:string,label:string,a:string,b:string,same:boolean}>, differing: string[], differingKeys: string[], same: boolean }}
 */
export function compareResults(a, b, options = {}) {
  if (!a || !b) {
    return { ready: false, rows: [], differing: [], differingKeys: [], same: false };
  }
  const rows = COMPARE_ROWS.map(({ key, label, value }) => {
    const left = String(value(a, options) ?? '');
    const right = String(value(b, options) ?? '');
    return { key, label, a: left, b: right, same: left === right };
  });
  const differing = rows.filter((row) => !row.same);
  return {
    ready: true,
    rows,
    differing: differing.map((row) => row.label),
    differingKeys: differing.map((row) => row.key),
    same: differing.length === 0,
  };
}
