/**
 * 提示词语法高亮（只读，§3.4 第 5 项）。
 *
 * 复用 `js/artists/parse.js` 的 token 区间，**只读**：不改文本、不回写 textarea。
 * 输出是「分段 + 类型」，DOM 渲染一律用 textContent 拼 span，不用 innerHTML。
 *
 * 片段类型：
 *   plain  普通文字（含逗号、空格）
 *   syntax 权重与括号（`1.1::`、`::`、`{}`、`[]`）
 *   tag    标签主体
 *   dup    与其他标签重复（归一化后比较）
 *   warn   权重极端（|w| > 5）
 */

import { h } from './dom.js';
import { parseArtistString, formatWeight, EXTREME_WEIGHT } from '../artists/parse.js';

const LEADING = /^([{[]*)(-?\d+(?:\.\d+)?)?(\s*)(::)?/;
const TRAILING = /(::)?([}\]]*)$/;

/**
 * 把一段 token 切成「括号 / 数值权重 / 标签 / 括号」。
 * 只用于上色，不改变原文顺序。
 */
function segmentToken(content, token, kindForTag) {
  const segments = [];
  const lead = LEADING.exec(content) ?? null;
  let consumed = 0;

  if (lead) {
    const [whole, brackets, number, space, colons] = lead;
    // 没有数值权重也没有 `::` 时，开头的括号仍然算语法
    if (brackets) segments.push({ text: brackets, kind: 'syntax' });
    if (number) segments.push({ text: number, kind: 'syntax' });
    if (space) segments.push({ text: space, kind: 'plain' });
    if (colons) segments.push({ text: colons, kind: 'syntax' });
    consumed = whole.length;
  }

  const rest = content.slice(consumed);
  const tail = TRAILING.exec(rest);
  const tailLength = tail ? tail[0].length : 0;
  const inner = rest.slice(0, rest.length - tailLength);
  if (inner) segments.push({ text: inner, kind: kindForTag(token) });
  if (tailLength > 0) segments.push({ text: rest.slice(rest.length - tailLength), kind: 'syntax' });

  // 兜底：切分若因意外没覆盖全部内容，剩余照原样当普通文本
  const used = segments.reduce((sum, item) => sum + item.text.length, 0);
  if (used < content.length) {
    segments.push({ text: content.slice(used), kind: 'plain' });
  }
  return segments;
}

/**
 * 纯函数：文本 → 片段数组。保证 `segments.map(s => s.text).join('') === text`。
 * @param {string} text
 */
export function segmentPrompt(text) {
  const source = typeof text === 'string' ? text : '';
  const parsed = parseArtistString(source);
  const duplicateTexts = new Set(
    parsed.duplicates.flatMap((group) => group.texts.map((item) => item.trim().toLowerCase())),
  );
  const extremeIndices = new Set(
    parsed.warnings.filter((item) => item.code === 'extreme-weight').map((item) => item.index),
  );

  const segments = [];
  let cursor = 0;
  for (const token of parsed.tokens) {
    if (token.start > cursor) {
      segments.push({ text: source.slice(cursor, token.start), kind: 'plain' });
    }
    const kindForTag = (item) => {
      if (extremeIndices.has(item.index)) return 'warn';
      const key = item.text.trim().toLowerCase();
      return duplicateTexts.has(key) ? 'dup' : 'tag';
    };
    segments.push(...segmentToken(source.slice(token.start, token.end), token, kindForTag));
    cursor = token.end;
  }
  if (cursor < source.length) segments.push({ text: source.slice(cursor), kind: 'plain' });

  return { segments, tokens: parsed.tokens, warnings: parsed.warnings, duplicates: parsed.duplicates };
}

function segmentClass(kind) {
  switch (kind) {
    case 'syntax':
      return 'hl-syntax';
    case 'tag':
      return 'hl-tag';
    case 'dup':
      return 'hl-dup';
    case 'warn':
      return 'hl-warn';
    default:
      return '';
  }
}

/**
 * 渲染只读高亮块。返回 { el, render }，render(text) 重画。
 * @param {() => string} getText
 */
export function createPromptHighlight(getText) {
  const pre = h('pre', { class: 'prompt-hl', 'aria-label': '提示词语法高亮（只读）' });
  const notes = h('div', { class: 'stack', style: { gap: '4px' } });
  const el = h('div', { class: 'prompt-hl-box' }, pre, notes);

  function render() {
    const result = segmentPrompt(typeof getText === 'function' ? getText() : '');
    pre.replaceChildren(
      ...result.segments.map((segment) => {
        const cls = segmentClass(segment.kind);
        return cls ? h('span', { class: cls }, segment.text) : h('span', {}, segment.text);
      }),
    );

    const lines = [];
    for (const warning of result.warnings) {
      lines.push(h('div', { class: 'hl-note hl-note-warn' }, warning.message));
    }
    for (const group of result.duplicates) {
      const weights = group.texts
        .map((text, index) => {
          const token = result.tokens.find((item) => item.text === text) ?? null;
          return token ? formatWeight(token.weight) : '';
        })
        .filter(Boolean);
      lines.push(
        h(
          'div',
          { class: 'hl-note' },
          `重复标签「${group.normalized}」×${group.texts.length}${
            weights.length > 0 ? `（${weights.join(' / ')}）` : ''
          }`,
        ),
      );
    }
    notes.replaceChildren(...lines);
    el.classList.toggle('has-notes', lines.length > 0);
  }

  render();
  return { el, render };
}

/** 原始权重缓存里用到的常量，导出给测试对账。 */
export const HIGHLIGHT_EXTREME_WEIGHT = EXTREME_WEIGHT;
