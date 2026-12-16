// 生图实验室 · 开发静态服务器 + 假 NovelAI API
// 零依赖，仅用 Node 内置模块。可直接 `node tools/serve.mjs`，也可 import 后进程内 listen(0)。
//   createServer({ root })      -> http.Server（不 listen）
//   startServer({ port, root }) -> Promise<{ server, port, url, close }>

import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createZip } from '../js/image/zip.js';

// 本文件位于 <项目根>/tools/，静态根目录默认取上一级。
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOST = '127.0.0.1';
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};
const FAIL_STATUSES = [400, 401, 402, 403, 429, 500];

// ---------- 响应工具 ----------

// 所有响应（含 OPTIONS / 静态 / 错误）统一带 CORS 与 no-store。
function setBaseHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, X-Correlation-Id, X-Initiated-At');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Max-Age', '300');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, payload, extra = {}) {
  if (res.writableEnded || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  for (const [key, value] of Object.entries(extra)) res.setHeader(key, value);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.writeHead(status);
  res.end(body);
}

function sendError(res, status, message) {
  sendJson(res, status, { statusCode: status, message, details: {} });
}

function sendFailure(req, res, status) {
  req.resume(); // 提前响应时读掉请求体，避免 keep-alive 残留
  const message = status === 429 ? 'mock rate limited' : `mock error ${status}`;
  sendJson(res, status, { statusCode: status, message, details: {} }, status === 429 ? { 'Retry-After': '15' } : {});
}

// ---------- 静态文件 ----------

async function serveStatic(req, res, url, root) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return sendError(res, 405, 'method not allowed');
  let decoded;
  try { decoded = decodeURIComponent(url.pathname); } catch { return sendError(res, 400, 'bad path encoding'); }
  if (decoded.includes('\0')) return sendError(res, 400, 'bad path');
  // `/` -> index.html；其余按 pathname 取文件；resolve 后必须仍在 root 内。
  const target = path.resolve(root, decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, ''));
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return sendError(res, 403, 'forbidden');
  let data;
  try {
    data = await fs.readFile(target);
  } catch (err) {
    if (err.code === 'EACCES' || err.code === 'EPERM') return sendError(res, 403, 'forbidden');
    if (['ENOENT', 'EISDIR', 'ENOTDIR'].includes(err.code)) return sendError(res, 404, 'not found');
    throw err;
  }
  res.setHeader('Content-Type', MIME[path.extname(target).toLowerCase()] || 'application/octet-stream');
  res.setHeader('Content-Length', data.length);
  res.writeHead(200);
  res.end(req.method === 'HEAD' ? undefined : data);
}

// ---------- PNG：真实的 384x576 RGB（filter 0 + zlib IDAT） ----------

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([length, typeBuf, data, crc]);
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** NAI 风格的文本块：`tEXt` keyword \0 text（NAI 实际就是把 UTF-8 JSON 塞进 tEXt）。 */
function pngTextChunk(keyword, text) {
  return pngChunk(
    'tEXt',
    Buffer.concat([Buffer.from(`${keyword}\0`, 'latin1'), Buffer.from(String(text ?? ''), 'utf8')]),
  );
}

/**
 * 画一张 384×576 的测试图。
 *
 * `comment` 非空时会照 NAI 的样子写上 `Software` / `Source` / `Comment` 三个 tEXt 块
 * —— 这样「导出清洁副本」「查 PNG」在 mock 下也能被真实验证（以前 mock 图没有元数据，
 * 清洁出来当然是「干净」的，等于没测到）。
 */
function renderPng(seed, { width = 384, height = 576, comment = null } = {}) {
  const rand = mulberry32(seed);
  const a = [24 + rand() * 170, 24 + rand() * 170, 24 + rand() * 170];
  const b = [24 + rand() * 180, 24 + rand() * 180, 24 + rand() * 180];
  const blocks = Array.from({ length: 3 }, () => {
    const w = 40 + rand() * 130;
    const h = 40 + rand() * 130;
    return { x: rand() * (width - w), y: rand() * (height - h), w, h, color: [rand() * 256, rand() * 256, rand() * 256] };
  });
  const stride = 1 + width * 3; // 每行 1 字节 filter + RGB
  const raw = Buffer.alloc(stride * height); // filter 字节默认 0
  for (let y = 0; y < height; y += 1) {
    const shade = 1 - (y / (height - 1)) * 0.35;
    for (let x = 0; x < width; x += 1) {
      const fx = x / (width - 1);
      let r = (a[0] * (1 - fx) + b[0] * fx) * shade;
      let g = (a[1] * (1 - fx) + b[1] * fx) * shade;
      let bl = (a[2] * (1 - fx) + b[2] * fx) * shade;
      for (const block of blocks) {
        if (x >= block.x && x < block.x + block.w && y >= block.y && y < block.y + block.h) [r, g, bl] = block.color;
      }
      const o = y * stride + 1 + x * 3;
      raw[o] = Math.max(0, Math.min(255, Math.round(r)));
      raw[o + 1] = Math.max(0, Math.min(255, Math.round(g)));
      raw[o + 2] = Math.max(0, Math.min(255, Math.round(bl)));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor RGB
  const chunks = [PNG_SIGNATURE, pngChunk('IHDR', ihdr)];
  if (comment) {
    chunks.push(pngTextChunk('Software', 'NovelAI'));
    chunks.push(pngTextChunk('Source', 'NovelAI Diffusion V5 (mock)'));
    chunks.push(pngTextChunk('Comment', JSON.stringify(comment)));
  }
  chunks.push(pngChunk('IDAT', zlib.deflateSync(raw)));
  chunks.push(pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}

// ---------- 最小 MessagePack 编码（map/str/bin/int/float64/bool/nil） ----------

function be(code, n) {
  const buf = Buffer.alloc(n <= 0xffff ? 3 : 5);
  buf[0] = code;
  if (buf.length === 3) buf.writeUInt16BE(n, 1);
  else buf.writeUInt32BE(n, 1);
  return buf;
}

function encodeNumber(n) {
  if (!Number.isSafeInteger(n)) {
    const b = Buffer.alloc(9);
    b[0] = 0xcb;
    b.writeDoubleBE(n, 1);
    return b;
  }
  if (n >= 0) {
    if (n <= 0x7f) return Buffer.from([n]);
    if (n <= 0xff) return Buffer.from([0xcc, n]);
    if (n <= 0xffff) return be(0xcd, n);
    if (n <= 0xffffffff) return be(0xce, n);
  } else {
    if (n >= -32) return Buffer.from([0xe0 | (n + 32)]);
    if (n >= -128) { const b = Buffer.alloc(2); b[0] = 0xd0; b.writeInt8(n, 1); return b; }
    if (n >= -32768) { const b = Buffer.alloc(3); b[0] = 0xd1; b.writeInt16BE(n, 1); return b; }
    if (n >= -2147483648) { const b = Buffer.alloc(5); b[0] = 0xd2; b.writeInt32BE(n, 1); return b; }
  }
  const b = Buffer.alloc(9);
  b[0] = 0xcb;
  b.writeDoubleBE(n, 1);
  return b;
}

function encodeString(str) {
  const bytes = Buffer.from(str, 'utf8');
  if (bytes.length < 32) return Buffer.concat([Buffer.from([0xa0 | bytes.length]), bytes]);
  if (bytes.length <= 0xff) return Buffer.concat([Buffer.from([0xd9, bytes.length]), bytes]);
  return Buffer.concat([be(bytes.length <= 0xffff ? 0xda : 0xdb, bytes.length), bytes]);
}

function encodeBin(bytes) {
  const code = bytes.length <= 0xff ? 0xc4 : bytes.length <= 0xffff ? 0xc5 : 0xc6;
  return Buffer.concat([be(code, bytes.length), bytes]);
}

function encodeMsgpack(value) {
  if (value === null || value === undefined) return Buffer.from([0xc0]);
  if (typeof value === 'boolean') return Buffer.from([value ? 0xc3 : 0xc2]);
  if (typeof value === 'number') return encodeNumber(value);
  if (typeof value === 'string') return encodeString(value);
  if (Buffer.isBuffer(value)) return encodeBin(value);
  if (typeof value === 'object') {
    const entries = Object.entries(value);
    const out = [entries.length < 16 ? Buffer.from([0x80 | entries.length]) : be(0xde, entries.length)];
    for (const [key, val] of entries) out.push(encodeString(key), encodeMsgpack(val));
    return Buffer.concat(out);
  }
  throw new TypeError(`cannot msgpack-encode ${typeof value}`);
}

// 帧 = 4 字节大端长度 + MessagePack 对象。
function frame(obj) {
  const payload = encodeMsgpack(obj);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length, 0);
  return Buffer.concat([length, payload]);
}

// ---------- multipart/form-data：只取 name="request" 的 JSON 分片 ----------

function readBody(req, limit = 32 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
      } else chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('request aborted')));
  });
}

/** 通用 multipart 表单解析（只在 mock 里用：取 image 字节与几个文本字段）。 */
function parseMultipartFields(contentType, body) {
  if (!/^multipart\/form-data/i.test(contentType || '')) return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = match ? (match[1] || match[2]).trim() : '';
  if (!boundary) return null;
  const delimiter = Buffer.from(`--${boundary}`);
  const fields = new Map();
  let pos = body.indexOf(delimiter);
  while (pos >= 0) {
    const start = pos + delimiter.length;
    if (body.subarray(start, start + 2).toString('latin1') === '--') break;
    let headStart = start;
    if (body[headStart] === 0x0d && body[headStart + 1] === 0x0a) headStart += 2;
    else if (body[headStart] === 0x0a) headStart += 1;
    const headEnd = body.indexOf('\r\n\r\n', headStart);
    if (headEnd < 0) break;
    const headersText = body.subarray(headStart, headEnd).toString('latin1');
    const nameMatch = /(?:^|;)\s*name="([^"]*)"/i.exec(headersText);
    const next = body.indexOf(delimiter, headEnd + 4);
    if (next < 0) break;
    let contentEnd = next;
    if (body[contentEnd - 2] === 0x0d && body[contentEnd - 1] === 0x0a) contentEnd -= 2;
    else if (body[contentEnd - 1] === 0x0a) contentEnd -= 1;
    if (nameMatch) fields.set(nameMatch[1], body.subarray(headEnd + 4, contentEnd));
    pos = next;
  }
  return fields;
}

function parseRequestPart(contentType, body) {
  if (!/^multipart\/form-data/i.test(contentType || '')) return null;
  const match = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType);
  const boundary = match ? (match[1] || match[2]).trim() : '';
  if (!boundary) return null;
  for (const chunk of body.toString('utf8').split(`--${boundary}`)) {
    const part = chunk.replace(/^\r\n/, '');
    if (!/^Content-Disposition:/i.test(part)) continue;
    const split = part.indexOf('\r\n\r\n');
    if (split < 0 || !/(?:^|;)\s*name="request"\s*(?:;|$)/i.test(part.slice(0, split))) continue;
    let content = part.slice(split + 4);
    if (content.endsWith('\r\n')) content = content.slice(0, -2);
    try {
      const parsed = JSON.parse(content);
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

// ---------- 假 API ----------

function getFailStatus(req, searchParams) {
  const raw = searchParams.get('x-mock-fail') ?? searchParams.get('fail') ?? req.headers['x-mock-fail'];
  if (raw === null || raw === undefined) return null;
  const code = Number(raw);
  return FAIL_STATUSES.includes(code) ? code : 500;
}

function flag(searchParams, name) {
  const value = searchParams.get(name);
  return value === '1' || value === 'true' || value === '';
}

async function handleSubscription(req, res, url) {
  if (req.method !== 'GET') return sendError(res, 405, 'method not allowed');
  const fail = getFailStatus(req, url.searchParams);
  if (fail) return sendFailure(req, res, fail);
  const now = Math.floor(Date.now() / 1000);
  sendJson(res, 200, {
    tier: 3, active: true, expiresAt: now + 30 * 24 * 60 * 60, accountType: 0,
    perks: { maxPriorityActions: 10000, startPriority: 10, contextTokens: 28672, unlimitedMaxPriority: true },
    trainingStepsLeft: { fixedTrainingStepsLeft: 9500, purchasedTrainingSteps: 0 },
    usage: { percent: 82, isNegative: false },
  });
}

async function handleGenerate(req, res, url) {
  if (req.method !== 'POST') return sendError(res, 405, 'method not allowed');
  const fail = getFailStatus(req, url.searchParams);
  if (fail) return sendFailure(req, res, fail);
  // hang：不写响应，等待客户端断开或 close() 清理。
  if (flag(url.searchParams, 'hang')) {
    console.log('[api] hang requested, waiting for client disconnect');
    res.on('close', () => console.log('[api] hang connection closed'));
    return;
  }
  let body;
  try {
    body = await readBody(req);
  } catch (err) {
    if (!res.headersSent) sendError(res, err.statusCode || 400, 'bad request body');
    return;
  }
  const fields = parseMultipartFields(req.headers['content-type'], body);
  const part = parseRequestPart(req.headers['content-type'], body);
  if (!part) {
    sendJson(res, 400, { message: 'expected multipart request part' });
    return;
  }
  if (part.action === 'img2img' && part.parameters?.image === 'image' && !fields?.has('image')) {
    sendJson(res, 400, { message: 'img2img request is missing image part' });
    return;
  }
  if (
    part.action === 'infill' &&
    (part.parameters?.image !== 'image' || part.parameters?.mask !== 'mask' || !fields?.has('image') || !fields?.has('mask'))
  ) {
    sendJson(res, 400, { message: 'infill request requires image and mask parts' });
    return;
  }
  const referenceParts = part.parameters?.director_reference_images_cached;
  if (Array.isArray(referenceParts) && referenceParts.length > 0) {
    if (referenceParts.length !== 1 || !fields?.has('director_ref_0')) {
      sendJson(res, 400, { message: 'precise reference request requires one director_ref_0 part' });
      return;
    }
  }
  const vibeParts = part.parameters?.reference_image_multiple_cached;
  if (Array.isArray(vibeParts) && vibeParts.length > 0) {
    if (vibeParts.length !== 1 || !fields?.has('ref_multiple_0')) {
      sendJson(res, 400, { message: 'Vibe Transfer request requires one ref_multiple_0 part' });
      return;
    }
  }
  // 只打印非敏感参数；绝不打印 token / prompt。
  const params = part.parameters && typeof part.parameters === 'object' ? part.parameters : {};
  const keys = ['model', 'steps', 'width', 'height', 'seed', 'sampler'];
  const shown = { model: part.model };
  for (const key of keys) {
    if (params[key] !== undefined) shown[key] = params[key];
    else if (part[key] !== undefined) shown[key] = part[key];
  }
  console.log('[api] request params', JSON.stringify(shown));

  let seed = Number(part.seed);
  if (!Number.isFinite(seed)) seed = crypto.randomInt(0, 0x100000000);
  // 一次请求要几张：照 params.n_samples 回，samp_ix 从 0 递增（与官方一致）。
  const samples = Math.max(1, Math.min(4, Number(params.n_samples) || 1));
  // NAI 会把 prompt / uc / 参数写进 PNG 的 Comment，mock 也照做：
  // 不然「导出清洁副本」在 mock 下永远测不到东西。
  const png = renderPng(seed >>> 0, {
    comment: {
      prompt: typeof part.input === 'string' ? part.input : '',
      uc: typeof params.negative_prompt === 'string' ? params.negative_prompt : '',
      steps: params.steps ?? null,
      scale: params.scale ?? null,
      sampler: params.sampler ?? null,
      seed: seed >>> 0,
      width: params.width ?? null,
      height: params.height ?? null,
      n_samples: samples,
      mock: true,
    },
  });
  const genId = `mock-${crypto.randomBytes(4).toString('hex')}`; // 8 位十六进制

  res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
  res.flushHeaders();
  // 客户端断开时置位，并唤醒正在等待的 sleep。
  let aborted = false;
  let wake = null;
  res.on('close', () => {
    if (!res.writableEnded) aborted = true;
    if (wake) wake();
  });
  const sleep = (ms) => new Promise((resolve) => {
    if (aborted) return resolve();
    const timer = setTimeout(() => { wake = null; resolve(); }, ms);
    wake = () => { clearTimeout(timer); wake = null; resolve(); };
  });
  const writeFrame = (obj) => {
    if (!aborted && !res.destroyed && !res.writableEnded) res.write(frame(obj));
  };
  // 4 帧：3 intermediate + 1 final；?delay=<ms> 表示总延迟。
  const delayRaw = url.searchParams.get('delay');
  const totalDelay = delayRaw === null ? 90 : Math.max(0, Math.min(60000, Number(delayRaw) || 0));
  const gap = Math.ceil(totalDelay / 3);
  if (flag(url.searchParams, 'error_event')) {
    writeFrame({ event_type: 'error', code: 500, message: 'mock upstream error' });
    res.end();
    return;
  }
  try {
    for (let sample = 0; sample < samples; sample += 1) {
      for (let i = 0; i < 3; i += 1) {
        if (i > 0 || sample > 0) {
          await sleep(gap);
          if (aborted) return;
        }
        writeFrame({ event_type: 'intermediate', image: png, samp_ix: sample, step_ix: [6, 12, 18][i], gen_id: genId, sigma: [0.9, 0.6, 0.3][i] });
      }
      if (flag(url.searchParams, 'no_final')) {
        res.end();
        return;
      }
      await sleep(gap);
      if (aborted) return;
      writeFrame({ event_type: 'final', image: png, samp_ix: sample, step_ix: 23, gen_id: genId, sigma: 0 });
    }
    res.end();
  } catch (err) {
    if (!res.headersSent) throw err;
    res.destroy();
  }
}

async function handleEncodeVibe(req, res, url) {
  if (req.method !== 'POST') return sendError(res, 405, 'method not allowed');
  const fail = getFailStatus(req, url.searchParams);
  if (fail) return sendFailure(req, res, fail);
  let body;
  try {
    body = await readBody(req, 64 * 1024 * 1024);
  } catch (err) {
    if (!res.headersSent) sendError(res, err.statusCode || 400, 'bad request body');
    return;
  }
  const fields = parseMultipartFields(req.headers['content-type'], body);
  if (!fields) return sendJson(res, 400, { message: 'expected multipart/form-data' });
  const image = fields.get('image');
  const model = (fields.get('model') ?? Buffer.alloc(0)).toString('utf8');
  const info = (fields.get('information_extracted') ?? Buffer.alloc(0)).toString('utf8');
  if (!image || image.length === 0) return sendJson(res, 400, { message: 'Vibe image is required' });
  if (!model || !info) return sendJson(res, 400, { message: 'Vibe model and information_extracted are required' });
  // Mock 只返回稳定的二进制编码；真实端点返回的也是编码 Blob，客户端会转成 base64。
  const encoding = Buffer.from(`mock-vibe:${model}:${info}:${image.length}`, 'utf8');
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', encoding.length);
  res.writeHead(200);
  res.end(encoding);
}

async function handleUpscale(req, res, url) {
  if (req.method !== 'POST') return sendError(res, 405, 'method not allowed');
  const fail = getFailStatus(req, url.searchParams);
  if (fail) return sendFailure(req, res, fail);
  let body;
  try {
    body = await readBody(req, 64 * 1024 * 1024);
  } catch (err) {
    if (!res.headersSent) sendError(res, err.statusCode || 400, 'bad request body');
    return;
  }
  const fields = parseMultipartFields(req.headers['content-type'], body);
  if (!fields) return sendJson(res, 400, { statusCode: 400, message: 'expected multipart/form-data' });
  const part = parseRequestPart(req.headers['content-type'], body);
  if (!part) return sendJson(res, 400, { statusCode: 400, message: 'multipart request must contain a request JSON field' });
  const image = fields.get('image');
  if (part.image !== 'image') return sendError(res, 400, `unexpected request image reference: ${part.image}`);
  if (part.model !== 'nai-diffusion-5-curated') return sendError(res, 400, `unexpected model: ${part.model}`);
  if (part.declared_blur_sigma !== 0) return sendError(res, 400, `unexpected declared_blur_sigma: ${part.declared_blur_sigma}`);
  if (!image || image.length < 24 || image.readUInt32BE(0) !== 0x89504e47) {
    return sendError(res, 400, 'expected PNG image');
  }
  const srcWidth = image.readUInt32BE(16);
  const srcHeight = image.readUInt32BE(20);
  const width = srcWidth * 4;
  const height = srcHeight * 4;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width * height > 40_000_000) {
    return sendError(res, 400, 'mock upscale target too large');
  }
  // 回一张真正 4× 的测试 PNG，包在 store ZIP（image.png）里，照官方响应形状来。
  const png = renderPng(20261215, { width, height });
  const zip = createZip([{ name: 'image.png', data: new Uint8Array(png) }]);
  console.log(`[api] upscale ${srcWidth}x${srcHeight} -> ${width}x${height}`);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Length', zip.length);
  res.writeHead(200);
  res.end(Buffer.from(zip));
}

async function handleProxy(req, res, url, root) {
  const rawUrl = url.searchParams.get('url');
  if (!rawUrl) return sendError(res, 400, 'missing proxy url parameter');
  let target;
  try {
    target = new URL(rawUrl);
  } catch {
    return sendError(res, 400, 'invalid proxy url');
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') return sendError(res, 400, 'proxy url must be http(s)');
  if (target.pathname === '/proxy') return sendError(res, 400, 'nested proxy is not allowed');
  // 代理层自己的查询参数（url 以外）透传给目标，方便测试失败注入 / 延迟。
  for (const [key, value] of url.searchParams) {
    if (key !== 'url') target.searchParams.set(key, value);
  }
  // 不真正外发：把目标 pathname + query 交回本地同一套路由。
  await route(req, res, new URL(target.pathname + target.search, 'http://127.0.0.1'), root);
}

// ---------- 路由与服务器 ----------

function logApiRequest(req, url) {
  if (/^\/(user|ai|proxy)(\/|$)/.test(url.pathname)) console.log(`[api] ${req.method} ${url.pathname}${url.search}`);
}

/**
 * 仅开发用的「慢脚本」端点：`/__hold?ms=3000` 睡一会儿再回一段空 JS。
 *
 * 为什么需要它：Chrome 的 `--screenshot` 在 load 事件之后才截图，而本应用 boot()
 * 要等 IndexedDB（虚拟时间下永不返回）。用一个慢脚本把 load 拖住，就能截到
 * 真正渲染完的页面。`tools/mobile-harness.html` 靠它工作；正式页面不会引用。
 */
async function handleHold(req, res, url) {
  const ms = Math.min(Math.max(Number(url.searchParams.get('ms')) || 2000, 0), 20000);
  await new Promise((resolve) => setTimeout(resolve, ms));
  const body = Buffer.from('/* held */', 'utf8');
  res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
  res.setHeader('Content-Length', body.length);
  res.writeHead(200);
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function route(req, res, url, root) {
  if (url.pathname === '/__hold') return handleHold(req, res, url);
  if (url.pathname === '/user/subscription') return handleSubscription(req, res, url);
  if (url.pathname === '/ai/generate-image-stream') return handleGenerate(req, res, url);
  if (url.pathname === '/ai/encode-vibe') return handleEncodeVibe(req, res, url);
  if (url.pathname === '/ai/upscale') return handleUpscale(req, res, url);
  if (url.pathname === '/proxy') return handleProxy(req, res, url, root);
  return serveStatic(req, res, url, root);
}

export function createServer({ root } = {}) {
  const staticRoot = path.resolve(root || DEFAULT_ROOT);
  const server = http.createServer((req, res) => {
    setBaseHeaders(res);
    res.on('error', () => {});
    req.on('error', () => {});
    let url;
    try { url = new URL(req.url || '/', 'http://127.0.0.1'); } catch { return sendError(res, 400, 'bad request url'); }
    logApiRequest(req, url);
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }
    route(req, res, url, staticRoot).catch((err) => {
      console.error('[mock] request failed:', err && err.stack ? err.stack : err);
      if (res.headersSent) res.destroy();
      else sendError(res, 500, 'mock internal error');
    });
  });
  // 畸形 HTTP 请求不拖垮进程。
  server.on('clientError', (err, socket) => {
    if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n');
    else socket.destroy();
  });
  return server;
}

export function startServer({ port = 8787, root } = {}) {
  const server = createServer({ root });
  const listenPort = Number(port);
  const safePort = Number.isInteger(listenPort) && listenPort >= 0 ? listenPort : 8787;
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      const actualPort = address && typeof address === 'object' ? address.port : safePort;
      let closePromise = null;
      const close = () => {
        if (closePromise) return closePromise;
        closePromise = new Promise((closeResolve, closeReject) => {
          if (!server.listening) return closeResolve();
          server.close((err) => (err ? closeReject(err) : closeResolve()));
          if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
        });
        return closePromise;
      };
      resolve({ server, port: actualPort, url: `http://${HOST}:${actualPort}/`, close });
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(safePort, HOST);
  });
}

// ---------- 直接运行入口（import 时不自动启动） ----------

const isMain = Boolean(process.argv[1]) && (() => {
  try {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch {
    return false;
  }
})();

if (isMain) {
  // 直接运行时兜底：异常只记录，不让 mock 进程退出。
  process.on('uncaughtException', (err) => console.error('[mock] uncaughtException:', err));
  process.on('unhandledRejection', (err) => console.error('[mock] unhandledRejection:', err));
  startServer({ port: Number(process.env.PORT || 8787) }).then(({ url }) => {
    console.log(`mock API + static on ${url}`);
  }).catch((err) => {
    console.error('[mock] failed to start:', err);
    process.exitCode = 1;
  });
}
