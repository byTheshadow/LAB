/**
 * 结果历史筛选 / 搜索（§3.7 第 3 项）。
 *
 * 纯逻辑，不碰 DOM：
 * - 查询词：多个词之间是 AND，匹配 seed / 正向 / 负向 / 画师串 / 全局词 / 模型（忽略大小写）；
 * - 组：按 `batchId + groupId` 精确过滤（同名组在不同批次里不会串）；
 * - 模型：精确过滤；
 * - 日期：今天 / 最近 7 天 / 最近 30 天（自然日，含今天；按本地时区切日）。
 *
 * 结果顺序保持传入顺序（`state.results` 是最新在前）。
 */

export const RESULT_MODEL_UNKNOWN = '__none__';

export const RESULT_DATE_RANGES = [
  { value: 'all', label: '全部时间' },
  { value: 'today', label: '今天' },
  { value: '7d', label: '最近 7 天' },
  { value: '30d', label: '最近 30 天' },
];

export function emptyResultFilter() {
  return { query: '', group: 'all', model: 'all', date: 'all' };
}

export function isFilterActive(filter) {
  const f = filter ?? {};
  return Boolean(
    String(f.query ?? '').trim() ||
      (f.group && f.group !== 'all') ||
      (f.model && f.model !== 'all') ||
      (f.date && f.date !== 'all'),
  );
}

export function resultGroupKey(result) {
  const batch = result?.batchId ?? '';
  const group = result?.groupId ?? '';
  if (!batch && !group) return '';
  return `${batch}::${group}`;
}

function shortId(value) {
  const text = String(value ?? '');
  return text.length > 8 ? `…${text.slice(-6)}` : text || '未知';
}

/** 组筛选的下拉标签：能找到批次就写「批次名 · A 组」，找不到则写已删除。 */
export function resultGroupLabel(result, batches = []) {
  const batch = (Array.isArray(batches) ? batches : []).find((item) => item?.id === result?.batchId) ?? null;
  if (batch) {
    const index = (batch.groups ?? []).findIndex((group) => group?.id === result?.groupId);
    const name = String(batch.name ?? '').trim() || '未命名批次';
    if (index >= 0) return `${name} · ${String.fromCharCode(65 + index)} 组`;
    return `${name} · 组 ${shortId(result?.groupId)}`;
  }
  return `已删除批次 · 组 ${shortId(result?.groupId)}`;
}

/** 从结果里汇总可选的组（去重，保持结果里的出现顺序）。 */
export function resultGroupOptions(results = [], batches = []) {
  const seen = new Map();
  for (const result of Array.isArray(results) ? results : []) {
    const key = resultGroupKey(result);
    if (!key || seen.has(key)) continue;
    seen.set(key, resultGroupLabel(result, batches));
  }
  return [...seen.entries()].map(([value, label]) => ({ value, label }));
}

/** 从结果里汇总可选的模型（去重，保持结果里的出现顺序）。 */
export function resultModelOptions(results = [], labelFor = (model) => model || '未知模型') {
  const seen = new Set();
  const options = [];
  for (const result of Array.isArray(results) ? results : []) {
    const model = String(result?.model ?? '');
    const value = model || RESULT_MODEL_UNKNOWN;
    if (seen.has(value)) continue;
    seen.add(value);
    options.push({ value, label: String(labelFor(model) ?? model ?? '未知模型') });
  }
  return options;
}

function searchText(result) {
  return [
    result?.seed,
    result?.promptRaw,
    result?.promptSubmitted,
    result?.negative,
    result?.artistText,
    result?.promptPrefix,
    result?.model,
  ]
    .map((value) => String(value ?? '').toLowerCase())
    .join('\n');
}

/** 日期筛选的本地自然日区间：`{ start, end }`（含 start，不含 end 的下一天零点）。 */
export function dateRangeBounds(range, now = Date.now()) {
  if (range !== 'today' && range !== '7d' && range !== '30d') return null;
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  const back = range === '7d' ? 6 : range === '30d' ? 29 : 0;
  start.setDate(start.getDate() - back);
  const end = new Date(now);
  end.setHours(0, 0, 0, 0);
  end.setDate(end.getDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}

export function resultMatchesFilter(result, filter, { now = Date.now() } = {}) {
  if (!result) return false;
  const f = filter ?? {};

  const query = String(f.query ?? '').trim().toLowerCase();
  if (query) {
    const text = searchText(result);
    for (const term of query.split(/\s+/).filter(Boolean)) {
      if (!text.includes(term)) return false;
    }
  }

  if (f.group && f.group !== 'all' && resultGroupKey(result) !== f.group) return false;
  if (f.model && f.model !== 'all') {
    const actual = String(result.model ?? '');
    const expected = f.model === RESULT_MODEL_UNKNOWN ? '' : String(f.model);
    if (actual !== expected) return false;
  }

  if (f.date && f.date !== 'all') {
    const bounds = dateRangeBounds(f.date, now);
    const createdAt = Number(result.createdAt);
    if (!bounds || !Number.isFinite(createdAt)) return false;
    if (createdAt < bounds.start || createdAt >= bounds.end) return false;
  }

  return true;
}

export function filterResults(results, filter, options = {}) {
  return (Array.isArray(results) ? results : []).filter((result) =>
    resultMatchesFilter(result, filter, options),
  );
}
