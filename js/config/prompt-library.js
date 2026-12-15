/**
 * 提示词库：常用正向 / 负向词条（§3.7 第 2 项）。
 *
 * 只是「常用补充词条」：自动质量后缀与 UC 档仍然会照常拼接，
 * 这里不重复它们（例如低质量 / 最差质量 / 水印这些已由 Heavy UC 覆盖）。
 * 用户自己的「固定标签」库也会出现在同一个菜单里。
 */

export const PROMPT_LIBRARY = {
  positive: [
    { id: 'pos-scene', name: '场景背景', text: 'detailed background, scenery' },
    { id: 'pos-light', name: '氛围光线', text: 'soft lighting, cinematic lighting' },
    { id: 'pos-depth', name: '景深虚化', text: 'depth of field, bokeh' },
    { id: 'pos-pose', name: '动态姿势', text: 'dynamic pose, dynamic angle' },
    { id: 'pos-detail', name: '精细细节', text: 'intricate details, sharp focus' },
    { id: 'pos-color', name: '鲜明上色', text: 'vibrant colors, clean lineart' },
    { id: 'pos-cinema', name: '电影感', text: 'cinematic composition, film still' },
    { id: 'pos-full', name: '全身构图', text: 'full body, standing' },
  ],
  negative: [
    { id: 'neg-hands', name: '手部问题', text: 'extra fingers, missing fingers, fused fingers' },
    { id: 'neg-anatomy', name: '肢体问题', text: 'bad proportions, extra limbs, deformed' },
    { id: 'neg-text', name: '文字水印', text: 'text, signature, username' },
    { id: 'neg-crop', name: '构图切边', text: 'cropped, out of frame' },
    { id: 'neg-blur', name: '模糊失焦', text: 'blurry, out of focus' },
    { id: 'neg-face', name: '面部问题', text: 'distorted face, asymmetrical eyes' },
    { id: 'neg-color', name: '色彩异常', text: 'oversaturated, washed out colors' },
  ],
};

export function promptLibraryFor(polarity) {
  return PROMPT_LIBRARY[polarity === 'negative' ? 'negative' : 'positive'];
}

/**
 * 把词条追加到提示词末尾（纯函数，不改入参）：
 * - 空串 → 直接返回词条；
 * - 已有内容 → 末尾已有逗号就补空格，否则补 `, `；
 * - 空词条 → 原文不动。
 */
export function insertPromptSnippet(current, snippet) {
  const original = typeof current === 'string' ? current : '';
  const add = String(snippet ?? '').trim();
  if (!add) return original;
  const base = original.replace(/\s+$/, '');
  if (!base) return add;
  if (/[,，]\s*$/.test(original)) return `${base} ${add}`;
  return `${base}, ${add}`;
}
