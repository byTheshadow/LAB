/**
 * NovelAI HTTP 客户端：multipart 请求、三个请求头、错误映射、超时、取消。
 *
 * 刻意不碰 DOM，Node 里也能跑（集成测试会直接用它打本地 mock）。
 * 设置通过 getSettings() 每次取，用户在设置页改基地址/代理后立即生效。
 */

import { PATHS } from '../config/models.js';
import { resolveEndpoint, isOfficialBaseUrl, normalizeBaseUrl } from './endpoints.js';
import { consumeImageStream, StreamError, sniffImageMime } from './stream.js';
import { UPSCALE } from '../config/upscale.js';
import { readZipEntries } from '../image/zip-read.js';
import { sha256Hex } from '../data/vibe-cache.js';

const TIER_LABELS = { 0: 'Free', 1: 'Tablet', 2: 'Scroll', 3: 'Opus' };

export class NaiError extends Error {
  /**
   * @param {string} message 给用户看的中文
   * @param {{ kind: string, status?: number, code?: string|number|null, correlationId?: string|null, detail?: string, cause?: unknown }} info
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'NaiError';
    this.kind = info.kind;
    this.status = info.status ?? null;
    this.code = info.code ?? null;
    this.correlationId = info.correlationId ?? null;
    this.detail = info.detail ?? '';
    if (info.cause) this.cause = info.cause;
  }
}

export function createCorrelationId(random = Math.random) {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let id = '';
  for (let i = 0; i < 6; i += 1) id += alphabet[Math.floor(random() * alphabet.length)];
  return id;
}

/** 从 PNG 的 IHDR 读真实尺寸；不是 PNG 返回 null。 */
export function readPngSize(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 24) return null;
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < 8; i += 1) {
    if (bytes[i] !== signature[i]) return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** 防御式解析 /user/subscription。 */
export function normalizeSubscription(json) {
  const tier = Number(json?.tier ?? 0) || 0;
  const active = Boolean(json?.active);
  const expiresAt = Number(json?.expiresAt ?? 0) || null;

  let anlas = null;
  const steps = json?.trainingStepsLeft;
  if (typeof steps === 'number' && Number.isFinite(steps)) {
    anlas = steps;
  } else if (steps && typeof steps === 'object') {
    const fixed = Number(steps.fixedTrainingStepsLeft);
    const purchased = Number(steps.purchasedTrainingSteps);
    if (Number.isFinite(fixed) || Number.isFinite(purchased)) {
      anlas = (Number.isFinite(fixed) ? fixed : 0) + (Number.isFinite(purchased) ? purchased : 0);
    }
  }

  const rawUsage = json?.usage;
  const percent = Number(
    typeof rawUsage === 'number' ? rawUsage : rawUsage?.percent,
  );
  const usagePercent = Number.isFinite(percent) ? percent : null;

  return {
    tier,
    tierLabel: TIER_LABELS[tier] ?? `Tier ${tier}`,
    active,
    expiresAt,
    anlas,
    usagePercent,
    raw: json,
  };
}

function textOfErrorBody(text) {
  if (!text) return '';
  const trimmed = text.trim();
  if (trimmed.length > 2000) return trimmed.slice(0, 2000);
  return trimmed;
}

function looksLikeHtml(text) {
  return /^\s*<!doctype html|^\s*<html/i.test(text ?? '');
}

function httpErrorMessage(status, bodyMessage) {
  const suffix = bodyMessage ? `：${bodyMessage}` : '';
  switch (status) {
    case 400:
      return `参数错误（400）${suffix}`;
    case 401:
      return 'Token 无效或已过期（401），请重新粘贴 Key';
    case 402:
      return '订阅或 Anlas 不足（402）';
    case 403:
      return '没有权限（403）';
    case 404:
      return '端点不存在（404），检查 API 基地址 / 代理路径';
    case 409:
      return '请求冲突（409），稍后重试';
    case 429:
      return '并发或频率限制（429），已暂停，等待后手动继续';
    default:
      return status >= 500 ? `上游错误（${status}）${suffix}` : `请求失败（${status}）${suffix}`;
  }
}

function kindForStatus(status) {
  if (status === 400) return 'bad_request';
  if (status === 401) return 'auth';
  if (status === 402) return 'payment';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'server';
  return 'http';
}

async function parseErrorResponse(response) {
  const contentType = response.headers.get('content-type') ?? '';
  let text = '';
  try {
    text = await response.text();
  } catch {
    text = '';
  }

  if (looksLikeHtml(text)) {
    return {
      kind: 'proxy',
      bodyMessage: '',
      html: true,
      contentType,
      text: textOfErrorBody(text),
    };
  }

  try {
    const json = JSON.parse(text);
    return {
      kind: null,
      bodyMessage: typeof json?.message === 'string' ? json.message : '',
      json,
      contentType,
      text: textOfErrorBody(text),
    };
  } catch {
    return { kind: null, bodyMessage: '', contentType, text: textOfErrorBody(text) };
  }
}

/**
 * 图像生成请求的 multipart 形状与官方 bundle 一致：
 * - JSON 仍放在 `request` 分片；
 * - parameters.image 只保留字段名引用；
 * - 底图作为单独的 `image` Blob 分片发送。
 */
export async function buildGenerationForm(payload) {
  const request = {
    ...payload,
    parameters: payload?.parameters ? { ...payload.parameters } : payload?.parameters,
  };
  const form = new FormData();
  for (const field of ['image', 'mask']) {
    const blob = request.parameters?.[field];
    if (blob && typeof blob.arrayBuffer === 'function') {
      const bytes = await blob.arrayBuffer();
      form.append(field, new Blob([bytes], { type: blob.type || 'image/png' }));
      request.parameters[field] = field;
    }
  }
  const referenceImages = request.parameters?.director_reference_images;
  if (Array.isArray(referenceImages) && referenceImages.length > 0) {
    const cached = [];
    for (const [index, blob] of referenceImages.entries()) {
      if (!blob || typeof blob.arrayBuffer !== 'function') {
        throw new Error('参考图必须是可读取的 Blob');
      }
      const field = `director_ref_${index}`;
      const bytes = await blob.arrayBuffer();
      form.append(field, new Blob([bytes], { type: blob.type || 'image/png' }));
      cached.push({ data: field });
    }
    request.parameters.director_reference_images_cached = cached;
    delete request.parameters.director_reference_images;
  }
  const vibeEncodings = request.parameters?.reference_image_multiple;
  if (Array.isArray(vibeEncodings) && vibeEncodings.length > 0) {
    const cached = [];
    for (const [index, encoding] of vibeEncodings.entries()) {
      if (typeof encoding !== 'string' || !encoding) {
        throw new Error('Vibe Transfer 编码必须是非空字符串');
      }
      const field = `ref_multiple_${index}`;
      const raw = encoding.replace(/^data:[^;]+;base64,/, '');
      let bytes;
      try {
        const binary = typeof atob === 'function'
          ? atob(raw)
          : Buffer.from(raw, 'base64').toString('binary');
        bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      } catch (error) {
        throw new Error(`Vibe Transfer 编码不是有效的 base64：${error?.message ?? error}`);
      }
      form.append(field, new Blob([bytes], { type: 'application/octet-stream' }));
      cached.push({ cache_secret_key: await sha256Hex(encoding), data: field });
    }
    request.parameters.reference_image_multiple_cached = cached;
    delete request.parameters.reference_image_multiple;
  }
  form.append('request', new Blob([JSON.stringify(request)], { type: 'application/json' }));
  return form;
}

/**
 * 建一个客户端。
 * @param {{
 *   getSettings: () => { apiBaseUrl?: string, proxyUrl?: string, token?: string },
 *   fetchImpl?: typeof fetch,
 *   timeoutMs?: number,
 *   now?: () => Date,
 *   random?: () => number,
 * }} options
 */
export function createNaiClient(options) {
  const {
    getSettings,
    fetchImpl = globalThis.fetch,
    timeoutMs = 120000,
    now = () => new Date(),
    random = Math.random,
  } = options;

  function readSettings() {
    const settings = getSettings() ?? {};
    return {
      apiBaseUrl: normalizeBaseUrl(settings.apiBaseUrl),
      proxyUrl: settings.proxyUrl ?? '',
      token: (settings.token ?? '').trim(),
    };
  }

  function assertToken(token) {
    // 不校验前缀：官方 Key 是 pst-，但第三方 / 自建端点可能用完全不同的格式。
    if (!token) {
      throw new NaiError('还没有填写 Key：设置 → 粘贴 API Key', { kind: 'auth' });
    }
  }

  function authHeaders(token, correlationId) {
    return {
      Authorization: `Bearer ${token}`,
      'x-correlation-id': correlationId,
      'x-initiated-at': now().toISOString(),
    };
  }

  async function request(url, init, signal) {
    const controller = new AbortController();
    let timedOut = false;
    let timer = null;

    const forwardAbort = () => controller.abort(signal?.reason);
    if (signal) {
      if (signal.aborted) controller.abort(signal.reason);
      else signal.addEventListener('abort', forwardAbort, { once: true });
    }
    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    }

    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      return response;
    } catch (error) {
      if (error instanceof NaiError) throw error;
      if (error?.name === 'AbortError') {
        if (timedOut) {
          throw new NaiError(`请求超时（${Math.round(timeoutMs / 1000)} 秒）`, {
            kind: 'timeout',
            cause: error,
          });
        }
        throw new NaiError('请求已取消', { kind: 'aborted', cause: error });
      }
      throw new NaiError(
        '网络不可达，或端点/代理没有返回 CORS 头。检查设置里的 API 基地址与跨域代理。',
        { kind: 'network', detail: String(error?.message ?? error), cause: error },
      );
    } finally {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', forwardAbort);
    }
  }

  async function testConnection({ signal } = {}) {
    const { apiBaseUrl, proxyUrl, token } = readSettings();
    assertToken(token);
    const correlationId = createCorrelationId(random);
    const url = resolveEndpoint({
      baseUrl: apiBaseUrl,
      proxyUrl,
      path: PATHS.subscription,
    });

    const response = await request(
      url,
      {
        method: 'GET',
        headers: authHeaders(token, correlationId),
        cache: 'no-store',
        mode: 'cors',
      },
      signal,
    );

    if (!response.ok) {
      const parsed = await parseErrorResponse(response);
      const kind = parsed.kind ?? kindForStatus(response.status);
      const message =
        response.status === 404 && !parsed.html
          ? '该端点没有 /user/subscription（第三方端点常见），可以继续出图，但无法确认账号信息'
          : httpErrorMessage(response.status, parsed.bodyMessage);
      throw new NaiError(message, {
        kind,
        status: response.status,
        correlationId,
        detail: parsed.text,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';
    const text = await response.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new NaiError(
        looksLikeHtml(text)
          ? '端点返回了网页而不是 JSON：代理地址或路径可能不对'
          : '该端点没有返回订阅 JSON（可能不是 NAI 兼容端点）',
        { kind: 'endpoint', status: response.status, correlationId, detail: textOfErrorBody(text) },
      );
    }
    if (contentType.includes('text/html')) {
      throw new NaiError('端点返回了 HTML：检查代理地址与路径', {
        kind: 'endpoint',
        status: response.status,
        correlationId,
      });
    }

    return { ...normalizeSubscription(json), correlationId, viaProxy: Boolean(proxyUrl), url };
  }

  /**
   * 独立放大（POST /ai/upscale，固定 4×）。
   *
   * 请求形状严格按官方 bundle：image（PNG Blob）作为 multipart 分片，另外附带
   * request JSON（image: "image" / model / declared_blur_sigma）；不发送 width / height / scale。
   * 响应是 ZIP，里面是 image*.png；这里只取 PNG，不引第三方解压库。
   * @param {Blob} imageBlob
   * @param {{ signal?: AbortSignal }} [options]
   */
  async function upscale(imageBlob, { signal } = {}) {
    const { apiBaseUrl, proxyUrl, token } = readSettings();
    assertToken(token);
    if (!imageBlob || typeof imageBlob.arrayBuffer !== 'function' || !imageBlob.size) {
      throw new NaiError('没有可放大的图片数据', { kind: 'input' });
    }
    const sourceBytes = new Uint8Array(await imageBlob.arrayBuffer());
    if (!readPngSize(sourceBytes)) {
      throw new NaiError('放大只支持 PNG 图片', { kind: 'input' });
    }

    const correlationId = createCorrelationId(random);
    const url = resolveEndpoint({
      baseUrl: apiBaseUrl,
      proxyUrl,
      path: PATHS.upscale,
    });

    const form = new FormData();
    form.append('image', new Blob([sourceBytes], { type: 'image/png' }));
    form.append(
      'request',
      new Blob(
        [
          JSON.stringify({
            image: 'image',
            model: UPSCALE.model,
            declared_blur_sigma: UPSCALE.declaredBlurSigma,
          }),
        ],
        { type: 'application/json' },
      ),
    );

    const response = await request(
      url,
      {
        method: 'POST',
        headers: authHeaders(token, correlationId),
        body: form,
        cache: 'no-store',
        mode: 'cors',
      },
      signal,
    );

    if (!response.ok) {
      const parsed = await parseErrorResponse(response);
      const kind = parsed.kind ?? kindForStatus(response.status);
      throw new NaiError(httpErrorMessage(response.status, parsed.bodyMessage), {
        kind,
        status: response.status,
        correlationId,
        detail: parsed.text,
      });
    }

    let entries;
    try {
      entries = await readZipEntries(new Uint8Array(await response.arrayBuffer()));
    } catch (error) {
      throw new NaiError(`放大响应不是可读的 ZIP：${error?.message ?? error}`, {
        kind: 'format',
        status: response.status,
        correlationId,
        detail: String(error?.message ?? error),
      });
    }

    const pngEntries = entries.filter((entry) => entry.name.startsWith('image') && entry.name.endsWith('.png'));
    if (pngEntries.length === 0) {
      throw new NaiError('放大响应的 ZIP 里没有 image*.png', {
        kind: 'format',
        status: response.status,
        correlationId,
      });
    }

    const images = pngEntries.map((entry) => {
      const mime = sniffImageMime(entry.data) || 'image/png';
      return {
        blob: new Blob([entry.data], { type: mime }),
        bytes: entry.data,
        mime,
        name: entry.name,
        imageSize: readPngSize(entry.data),
      };
    });

    return {
      images,
      blob: images[0].blob,
      bytes: images[0].bytes,
      mime: images[0].mime,
      imageSize: images[0].imageSize,
      correlationId,
      viaProxy: Boolean(proxyUrl),
      official: isOfficialBaseUrl(apiBaseUrl),
      url,
    };
  }

  /**
   * V4 / V4.5 Vibe Transfer 编码。返回官方编码 Blob 的 base64 表示，
   * 供本地缓存和后续 multipart 的 ref_multiple_N 分片复用。
   */
  async function encodeVibe({ imageBlob, informationExtracted, maskBlob = null, model, signal } = {}) {
    const { apiBaseUrl, proxyUrl, token } = readSettings();
    assertToken(token);
    if (!imageBlob || typeof imageBlob.arrayBuffer !== 'function' || !imageBlob.size) {
      throw new NaiError('没有可编码的 Vibe 源图', { kind: 'input' });
    }
    if (!model) throw new NaiError('Vibe Transfer 缺少模型', { kind: 'input' });
    const info = Number(informationExtracted);
    if (!Number.isFinite(info) || info < 0 || info > 1) {
      throw new NaiError('Information Extracted 必须在 0–1', { kind: 'input' });
    }
    const sourceBytes = await imageBlob.arrayBuffer();
    const form = new FormData();
    form.append('image', new Blob([sourceBytes], { type: imageBlob.type || 'image/png' }));
    if (maskBlob && typeof maskBlob.arrayBuffer === 'function' && maskBlob.size > 0) {
      form.append('mask', new Blob([await maskBlob.arrayBuffer()], { type: maskBlob.type || 'image/png' }));
    }
    form.append('information_extracted', String(info));
    form.append('model', String(model));

    const correlationId = createCorrelationId(random);
    const url = resolveEndpoint({ baseUrl: apiBaseUrl, proxyUrl, path: PATHS.encodeVibe });
    const response = await request(
      url,
      {
        method: 'POST',
        headers: authHeaders(token, correlationId),
        body: form,
        cache: 'no-store',
        mode: 'cors',
      },
      signal,
    );
    if (!response.ok) {
      const parsed = await parseErrorResponse(response);
      const kind = parsed.kind ?? kindForStatus(response.status);
      throw new NaiError(httpErrorMessage(response.status, parsed.bodyMessage), {
        kind,
        status: response.status,
        correlationId,
        detail: parsed.text,
      });
    }

    const contentType = response.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const json = await response.json();
      if (typeof json?.encoding !== 'string' || !json.encoding) {
        throw new NaiError('Vibe 编码响应缺少 encoding', { kind: 'format', correlationId });
      }
      return { encoding: json.encoding, correlationId, viaProxy: Boolean(proxyUrl), official: isOfficialBaseUrl(apiBaseUrl), url };
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length === 0) throw new NaiError('Vibe 编码响应为空', { kind: 'format', correlationId });
    let binary = '';
    const chunkSize = 0x8000;
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
    }
    const encoding = typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
    return { encoding, correlationId, viaProxy: Boolean(proxyUrl), official: isOfficialBaseUrl(apiBaseUrl), url };
  }

  /**
   * 发一次生成请求，读到 final 为止。
   * @param {object} payload buildRequest() 的结果
   * @param {{ signal?: AbortSignal, onEvent?: (event: object) => void }} [opts]
   */
  async function generate(payload, { signal, onEvent } = {}) {
    const { apiBaseUrl, proxyUrl, token } = readSettings();
    assertToken(token);
    const correlationId = createCorrelationId(random);
    const url = resolveEndpoint({
      baseUrl: apiBaseUrl,
      proxyUrl,
      path: PATHS.generateStream,
    });

    const form = await buildGenerationForm(payload);

    const response = await request(
      url,
      {
        method: 'POST',
        headers: authHeaders(token, correlationId),
        body: form,
        cache: 'no-store',
        mode: 'cors',
      },
      signal,
    );

    if (!response.ok) {
      const parsed = await parseErrorResponse(response);
      const kind = parsed.kind ?? kindForStatus(response.status);
      throw new NaiError(httpErrorMessage(response.status, parsed.bodyMessage), {
        kind,
        status: response.status,
        correlationId,
        detail: parsed.text,
      });
    }

    if (!response.body) {
      throw new NaiError('响应没有可读的流（可能被代理缓冲或改写）', {
        kind: 'stream',
        status: response.status,
        correlationId,
        detail: 'response.body is null',
      });
    }

    let result;
    try {
      result = await consumeImageStream(response.body, {
        signal,
        onEvent,
        expectedSamples: Number(payload?.parameters?.n_samples) || 1,
      });
    } catch (error) {
      if (error instanceof StreamError) {
        throw new NaiError(
          error.kind === 'upstream' ? `上游错误事件：${error.message}` : error.message,
          {
            kind: error.kind === 'upstream' ? 'server' : 'stream',
            code: error.code,
            correlationId,
            detail: error.message,
          },
        );
      }
      if (error?.name === 'AbortError') {
        throw new NaiError('请求已取消', { kind: 'aborted', correlationId, cause: error });
      }
      throw error;
    }

    const images = result.images.map((item) => ({
      blob: new Blob([item.bytes], {
        type: item.mime === 'application/octet-stream' ? sniffImageMime(item.bytes) : item.mime,
      }),
      bytes: item.bytes,
      mime: item.mime === 'application/octet-stream' ? sniffImageMime(item.bytes) : item.mime,
      sampIx: item.sampIx,
      imageSize: readPngSize(item.bytes),
    }));
    const first = images[0];
    return {
      // 单张兼容字段（旧调用点仍在用）
      blob: first.blob,
      bytes: first.bytes,
      mime: first.mime,
      imageSize: first.imageSize,
      // 一次请求多张时的完整列表（按 samp_ix 排序）
      images,
      genId: result.final.genId,
      correlationId,
      events: result.events,
      viaProxy: Boolean(proxyUrl),
      official: isOfficialBaseUrl(apiBaseUrl),
      url,
    };
  }

  return { testConnection, generate, encodeVibe, upscale, readSettings };
}
