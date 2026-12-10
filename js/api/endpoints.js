/**
 * 端点解析：基地址 + 可选的跨域代理。
 *
 * 设计（2026-12-09 用户确认）：
 * - `apiBaseUrl`：普通地址。默认官方；可以填第三方 NAI 兼容服务、自建反代、本地 mock。
 * - `proxyUrl`：可选。空 = 直连；非空 = 所有 NAI 请求先经过它。
 *   两种写法都支持：
 *     模板：https://proxy.example/?url={url}   → {url} 换成 encodeURIComponent(目标地址)
 *     前缀：https://proxy.example/nai         → 前缀 + 原路径
 *
 * 这里全部是纯函数，浏览器和 Node 都能跑，方便单测。
 */

import { OFFICIAL_BASE_URL } from '../config/models.js';

export const DEFAULT_BASE_URL = OFFICIAL_BASE_URL;

function trimSlashes(value) {
  return value.replace(/\/+$/, '');
}

function assertHttpUrl(value, label) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(`${label}不是合法 URL：${value}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}只支持 http / https：${value}`);
  }
  return parsed;
}

/** 规范化基地址：空值回退官方地址，去掉尾部斜杠。 */
export function normalizeBaseUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return DEFAULT_BASE_URL;
  const normalized = trimSlashes(raw);
  assertHttpUrl(normalized, 'API 基地址');
  return normalized;
}

/** 规范化代理地址：空字符串表示直连。 */
export function normalizeProxyUrl(value) {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) return '';
  // 模板里的 {url} 不是合法 URL 片段，先拿一个占位目标校验外壳。
  const probe = raw.split('{url}').join('https://example.com');
  assertHttpUrl(probe, '跨域代理地址');
  if (raw.includes('{url}')) return raw;
  return trimSlashes(raw);
}

/** 该基地址是不是官方端点。 */
export function isOfficialBaseUrl(baseUrl) {
  try {
    return new URL(normalizeBaseUrl(baseUrl)).origin === new URL(OFFICIAL_BASE_URL).origin;
  } catch {
    return false;
  }
}

/** 该基地址是不是本机地址（常被用来指向 tools/serve.mjs 的 mock）。 */
export function isLocalBaseUrl(baseUrl) {
  try {
    const host = new URL(normalizeBaseUrl(baseUrl)).hostname.toLowerCase();
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * 把目标地址套进代理。
 * - 含 {url}：模板替换（编码一次）
 * - 不含：前缀拼接
 */
export function wrapWithProxy(proxyUrl, targetUrl) {
  const proxy = normalizeProxyUrl(proxyUrl);
  if (!proxy) return targetUrl;
  if (proxy.includes('{url}')) {
    return proxy.split('{url}').join(encodeURIComponent(targetUrl));
  }
  const pathAndQuery = targetUrl.replace(/^https?:\/\/[^/]+/i, '');
  return `${proxy}${pathAndQuery.startsWith('/') ? '' : '/'}${pathAndQuery}`;
}

/** 基地址 + 路径（+ 查询参数）。 */
export function joinEndpoint(baseUrl, path, query) {
  const base = normalizeBaseUrl(baseUrl);
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  let url = `${base}${cleanPath}`;
  if (query && Object.keys(query).length > 0) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined && value !== null) search.set(key, String(value));
    }
    const qs = search.toString();
    if (qs) url += (url.includes('?') ? '&' : '?') + qs;
  }
  return url;
}

/**
 * 解析一次请求最终要 fetch 的地址。
 * @param {{ baseUrl?: string, proxyUrl?: string, path: string, query?: Record<string, string|number> }} input
 */
export function resolveEndpoint({ baseUrl, proxyUrl, path, query }) {
  const target = joinEndpoint(baseUrl, path, query);
  return wrapWithProxy(proxyUrl, target);
}

/** 说明当前生效的路径类型，给设置页做提示用。 */
export function describeEndpoint({ baseUrl, proxyUrl }) {
  const base = normalizeBaseUrl(baseUrl);
  const proxy = normalizeProxyUrl(proxyUrl);
  return {
    base,
    proxy,
    official: isOfficialBaseUrl(base),
    viaProxy: proxy !== '',
    mode: proxy === '' ? 'direct' : proxy.includes('{url}') ? 'template' : 'prefix',
  };
}
