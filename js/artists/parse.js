/**
 * 画师串只读解析（PRODUCT.md §5.3 / 启动包 §3.1 A）。
 *
 * 约束：
 * - **只读**：只返回结构，不回写、不规范化、不改变提交文本。
 * - 只按顶层逗号切分；`{}` / `[]` 内部与 `1.5::...::` 内部的逗号不切。
 * - 权重方向以官方生产 bundle 的标签解析器为准
 *   （`_research/chunks/1ijy4lfs3m211.js`，tag 建议用的解析器）：
 *   它把 `{` 记为 +1、`[` 记为 -1，因此 `{tag}` 是 ×1.05，`[tag]` 是 ×1.05^-1。
 *   数值权重 `1.5::tag::` 与括号权重**相乘**；负数权重原样保留。
 * - 官方对数值权重的容差：|w - 1| < 0.01 视为没有数值权重（同 bundle）。
 *
 * 输出：
 *   tokens:     [{ index, text, weight, depth, start, end }]
 *   duplicates: [{ normalized, indices, texts }]   // 小写 + 去首尾空格后比较
 *   warnings:   [{ code, message, index, start, end }]
 *
 * `start` / `end` 是 token 在原文中的区间（含包裹括号/数值权重，end 不含），
 * 供将来的只读高亮使用。
 */

export const WEIGHT_FACTOR = 1.05;
export const NUMERIC_TOLERANCE = 0.01;
export const EXTREME_WEIGHT = 5;

const BRACKET_SIGN = { '{': 1, '[': -1, '}': -1, ']': 1 };
const BRACKET_CHARS = new Set(Object.keys(BRACKET_SIGN));

const WARNING_TEXT = {
  'unclosed-emphasis': '`::` 没有闭合：这段会被当成一整条标签，请补上结尾的 `::`。',
  'weight-not-tight': '权重数字没有紧贴 `::`（如 `1.5 ::tag::`），建议写成 `1.5::tag::`。',
  'extreme-weight': '权重过于极端（|w| > 5）：通常会让画面崩坏。',
  'empty-tag': '空的标签：多余的逗号或空的 `{}` / `::`。',
};

function warning(code, { index = -1, start = 0, end = 0 } = {}) {
  return { code, message: WARNING_TEXT[code], index, start, end };
}

/**
 * 按顶层逗号切分。括号用加成计数（与官方解析一致），`::` 区间内的逗号不切。
 * 未闭合的 `::` 会让后面的逗号也不切，由警告提示。
 */
export function splitTopLevel(text) {
  const source = typeof text === 'string' ? text : '';
  const segments = [];
  let start = 0;
  let bracket = 0;
  let inEmphasis = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === ':' && source[i + 1] === ':') {
      inEmphasis = !inEmphasis;
      i += 1;
      continue;
    }
    if (inEmphasis) continue;

    const sign = BRACKET_SIGN[ch];
    if (sign !== undefined) {
      bracket += sign;
      continue;
    }
    if (ch === ',' && bracket === 0) {
      segments.push([start, i]);
      start = i + 1;
    }
  }
  segments.push([start, source.length]);
  return segments;
}

/** 去掉 token 外层成对的括号包裹，返回括号权重方向（净层数）与内文。 */
function unwrapBrackets(content) {
  let head = 0;
  let depth = 0;
  while (head < content.length && BRACKET_CHARS.has(content[head])) {
    depth += BRACKET_SIGN[content[head]];
    head += 1;
  }

  let tail = content.length;
  while (tail > head && BRACKET_CHARS.has(content[tail - 1])) {
    tail -= 1;
  }

  return { depth, inner: content.slice(head, tail).trim() };
}

/**
 * 解析一条标签的内文：可选 `w::` 数值权重 + 标签文本。
 * 权重只取**开头**那一个；同一逗号段里多个数值权重不是官方鼓励的写法。
 */
function parseTokenContent(content) {
  const { depth, inner } = unwrapBrackets(content);
  const match = inner.match(/^(-?\d+(?:\.\d+)?)(\s*)::([\s\S]*)$/);
  if (!match) {
    return { depth, numeric: 1, text: inner, notTight: false, unclosed: false };
  }

  const raw = Number(match[1]);
  const numeric = Math.abs(raw - 1) < NUMERIC_TOLERANCE ? 1 : raw;
  const rest = match[3];
  if (rest.length === 0) {
    return { depth, numeric, text: '', notTight: match[2].length > 0, unclosed: true };
  }

  // 结尾的 `::` 才是闭合；内文里的 `::` 原样保留。
  if (rest.length >= 2 && rest.slice(-2) === '::') {
    return {
      depth,
      numeric,
      text: rest.slice(0, -2).trim(),
      notTight: match[2].length > 0,
      unclosed: false,
    };
  }

  return {
    depth,
    numeric,
    text: rest.trim(),
    notTight: match[2].length > 0,
    unclosed: true,
  };
}

function normalizeTag(text) {
  return String(text ?? '')
    .trim()
    .toLowerCase();
}

/**
 * @param {string} text 画师串正文（只读，不会被修改）
 */
export function parseArtistString(text) {
  const source = typeof text === 'string' ? text : '';
  const tokens = [];
  const warnings = [];
  let unclosedReported = false;

  if (!source.trim()) return { tokens, duplicates: [], warnings };

  for (const [rawStart, rawEnd] of splitTopLevel(source)) {
    let start = rawStart;
    let end = rawEnd;
    while (start < end && /\s/.test(source[start])) start += 1;
    while (end > start && /\s/.test(source[end - 1])) end -= 1;

    if (start === end) {
      warnings.push(warning('empty-tag', { start, end }));
      continue;
    }

    const content = source.slice(start, end);
    const parsed = parseTokenContent(content);
    const index = tokens.length;

    if (parsed.unclosed && !unclosedReported) {
      warnings.push(warning('unclosed-emphasis', { index, start, end }));
      unclosedReported = true;
    }
    if (parsed.notTight) {
      warnings.push(warning('weight-not-tight', { index, start, end }));
    }
    if (!parsed.text) {
      warnings.push(warning('empty-tag', { index, start, end }));
      continue;
    }

    const weight = WEIGHT_FACTOR ** parsed.depth * parsed.numeric;
    tokens.push({
      index,
      text: parsed.text,
      weight,
      depth: parsed.depth,
      start,
      end,
    });

    if (Math.abs(weight) > EXTREME_WEIGHT) {
      warnings.push(warning('extreme-weight', { index, start, end }));
    }
  }

  // 全局兜底：`::` 成对计数为奇数时也要提示（例如标签中间夹了一个 `::`）。
  if (!unclosedReported) {
    const total = source.split('::').length - 1;
    if (total % 2 === 1) warnings.push(warning('unclosed-emphasis'));
  }

  const groups = new Map();
  for (const token of tokens) {
    const key = normalizeTag(token.text);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(token);
  }

  const duplicates = [];
  for (const [normalized, items] of groups) {
    if (items.length < 2) continue;
    duplicates.push({
      normalized,
      indices: items.map((item) => item.index),
      texts: items.map((item) => item.text),
    });
  }

  return { tokens, duplicates, warnings };
}

/** 权重展示：1 不显示，其余保留 4 位有效小数（去掉尾随 0）。 */
export function formatWeight(weight) {
  if (!Number.isFinite(weight) || Math.abs(weight - 1) < 1e-9) return '';
  return `×${Number(weight.toFixed(4))}`;
}
