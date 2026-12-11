/**
 * 组的复制（2026-12-11）：把一组的提示词取成可粘贴文本，或整组复制成新组。
 *
 * 纯函数：不碰 DOM / 剪贴板 / IndexedDB，复制动作与落库由 `js/main.js` 负责。
 *
 * 文本口径与真正提交的请求保持一致：
 * - 正向 = 画师串 + 组 prompt（画师串在前，与 `payload.js` 的拼装顺序一致；空的那段不占位）；
 * - 负向 = 用户自己写的负向，**不含** UC 前缀（UC 是发送时才拼的，复制出来不该带）；
 * - `both` 时正向一行、负向一行；负向为空就只有一行，不补空行。
 */

import { newId } from '../data/db.js';

export const COPY_MODES = ['positive', 'negative', 'both'];

function clean(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** 一组的正向文本（画师串 + prompt，用 `, ` 连接）。 */
export function groupPositiveText(group) {
  const artist = clean(group?.artistText);
  const prompt = clean(group?.prompt);
  return [artist, prompt].filter(Boolean).join(', ');
}

/** 一组的负向文本（只含用户自己写的部分）。 */
export function groupNegativeText(group) {
  return clean(group?.negative);
}

/**
 * 复制到剪贴板的文本。
 * @param {object} group
 * @param {'positive'|'negative'|'both'} [mode]
 */
export function groupClipboardText(group, mode = 'both') {
  const kind = COPY_MODES.includes(mode) ? mode : 'both';
  const positive = groupPositiveText(group);
  const negative = groupNegativeText(group);
  if (kind === 'positive') return positive;
  if (kind === 'negative') return negative;
  return [positive, negative].filter(Boolean).join('\n');
}

/**
 * 整组复制成新组的草稿：prompt / 负向 / 张数 / 画师串 / 角色槽都继承，**id 换新**。
 * 只读传入的组：数组一律深拷贝一层，改新组不会牵动原组。
 */
export function cloneGroupDraft(group, { id = newId } = {}) {
  if (!group || typeof group !== 'object') return null;
  return {
    ...group,
    id: id('grp'),
    artistIds: Array.isArray(group.artistIds) ? [...group.artistIds] : [],
    characterSlots: Array.isArray(group.characterSlots)
      ? group.characterSlots.map((slot) => ({
          ...slot,
          wardrobeIds: Array.isArray(slot?.wardrobeIds) ? [...slot.wardrobeIds] : [],
          fragmentIds: Array.isArray(slot?.fragmentIds) ? [...slot.fragmentIds] : [],
        }))
      : [],
  };
}
