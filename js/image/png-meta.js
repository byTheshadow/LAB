/**
 * 读取 PNG 里的元数据（§3.4 第 16 项：站内查看 NovelAI PNG）。
 *
 * 只读、纯函数：字节进，对象出。不碰 DOM、不上传、不改原文件。
 * - `tEXt`：keyword \0 text（Latin-1）
 * - `zTXt`：keyword \0 method(0) \0 zlib(text)
 * - `iTXt`：keyword \0 flag \0 method \0 lang \0 translated \0 utf8Text（flag=1 时是 zlib）
 * - `eXIf`：只标记存在，不解析 TIFF
 *
 * 解压用平台自带的 `DecompressionStream('deflate')`（zlib 包装），不引第三方库。
 */

import { readPngChunks, isPng, PngCleanError } from './png-clean.js';

export class PngMetaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PngMetaError';
  }
}

const LATIN1 = new TextDecoder('latin1');
const UTF8 = new TextDecoder('utf-8', { fatal: false });

function latin1At(bytes, start, end) {
  return LATIN1.decode(bytes.subarray(start, end));
}

function utf8At(bytes, start, end) {
  return UTF8.decode(bytes.subarray(start, end));
}

/** 在 data 里找第一个 0x00，返回相对下标；找不到返回 -1。 */
function indexOfZero(bytes, start, end) {
  for (let i = start; i < end; i += 1) {
    if (bytes[i] === 0) return i;
  }
  return -1;
}

async function inflateZlib(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new PngMetaError('这个浏览器不支持 DecompressionStream，无法解压 zTXt / 压缩的 iTXt。');
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    const buffer = await new Response(stream).arrayBuffer();
    return new Uint8Array(buffer);
  } catch (error) {
    throw new PngMetaError(`文本块解压失败：${error?.message ?? error}`);
  }
}

/**
 * 取出一条文本块。返回 null 表示这不像一条合法文本块（跳过而不是整张图失败）。
 * @returns {Promise<{ type: string, keyword: string, text: string }|null>}
 */
async function readTextChunk(bytes, chunk) {
  const { dataStart, dataEnd, type } = chunk;

  if (type === 'tEXt') {
    const zero = indexOfZero(bytes, dataStart, dataEnd);
    if (zero < 0) return null;
    return {
      type,
      keyword: latin1At(bytes, dataStart, zero),
      text: latin1At(bytes, zero + 1, dataEnd),
    };
  }

  if (type === 'zTXt') {
    const zero = indexOfZero(bytes, dataStart, dataEnd);
    if (zero < 0) return null;
    const compressed = bytes.subarray(zero + 2, dataEnd); // zero+1 是 compression method(0)
    const inflated = await inflateZlib(compressed);
    return {
      type,
      keyword: latin1At(bytes, dataStart, zero),
      text: utf8At(inflated, 0, inflated.length),
    };
  }

  if (type === 'iTXt') {
    const zero = indexOfZero(bytes, dataStart, dataEnd);
    if (zero < 0) return null;
    const keyword = latin1At(bytes, dataStart, zero);
    const flag = bytes[zero + 1];
    // zero+2 是 compression method
    let offset = zero + 3;
    const langEnd = indexOfZero(bytes, offset, dataEnd);
    if (langEnd < 0) return null;
    offset = langEnd + 1;
    const translatedEnd = indexOfZero(bytes, offset, dataEnd);
    if (translatedEnd < 0) return null;
    offset = translatedEnd + 1;
    const payload = bytes.subarray(offset, dataEnd);
    if (flag === 1) {
      const inflated = await inflateZlib(payload);
      return { type, keyword, text: utf8At(inflated, 0, inflated.length) };
    }
    return { type, keyword, text: utf8At(payload, 0, payload.length) };
  }

  return null;
}

/**
 * 读出所有文本块。顺序按文件里的先后；`eXIf` 只给个占位。
 * @returns {Promise<Array<{type: string, keyword: string, text: string}>>}
 */
export async function readPngTextChunks(input) {
  if (!isPng(input)) throw new PngMetaError('这不是 PNG 文件。');
  let chunks;
  try {
    chunks = readPngChunks(input);
  } catch (error) {
    if (error instanceof PngCleanError) throw new PngMetaError(error.message);
    throw error;
  }

  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const out = [];
  for (const chunk of chunks) {
    if (chunk.type === 'eXIf') {
      out.push({ type: 'eXIf', keyword: 'eXIf', text: '（EXIF 数据，未解析）' });
      continue;
    }
    if (chunk.type === 'tEXt' || chunk.type === 'zTXt' || chunk.type === 'iTXt') {
      const item = await readTextChunk(bytes, chunk);
      if (item) out.push(item);
    }
  }
  return out;
}

/** 常见键：Software / Source / Description / Comment / Title / Author。 */
export function textChunkMap(chunks) {
  const map = new Map();
  for (const chunk of chunks) {
    if (!map.has(chunk.keyword)) map.set(chunk.keyword, chunk.text);
  }
  return map;
}

function numberOrNull(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * 官方 Comment 里的字段（不同代模型字段略有差异，全部防御式读取）。
 * 不解压、不猜：缺的就是 null。
 */
export function normalizeComment(comment) {
  if (!comment || typeof comment !== 'object') return null;
  const positive =
    (typeof comment.prompt === 'string' && comment.prompt) ||
    comment.v4_prompt?.caption?.base_caption ||
    '';
  const negative =
    (typeof comment.uc === 'string' && comment.uc) ||
    comment.v4_negative_prompt?.caption?.base_caption ||
    '';

  const characters = Array.isArray(comment.v4_prompt?.caption?.char_captions)
    ? comment.v4_prompt.caption.char_captions
    : [];

  return {
    prompt: positive,
    negative,
    seed: numberOrNull(comment.seed),
    steps: numberOrNull(comment.steps),
    scale: numberOrNull(comment.scale),
    cfgRescale: numberOrNull(comment.cfg_rescale),
    sampler: typeof comment.sampler === 'string' ? comment.sampler : null,
    noiseSchedule: typeof comment.noise_schedule === 'string' ? comment.noise_schedule : null,
    width: numberOrNull(comment.width),
    height: numberOrNull(comment.height),
    nSamples: numberOrNull(comment.n_samples),
    strength: numberOrNull(comment.strength),
    characterCaptions: characters
      .map((item) => item?.char_caption)
      .filter((text) => typeof text === 'string' && text.trim()),
    raw: comment,
  };
}

/**
 * 一次读完：文本块 + Comment JSON + 归一化字段。
 * @param {Uint8Array|ArrayBuffer} input
 */
export async function readPngMetadata(input) {
  const chunks = await readPngTextChunks(input);
  const map = textChunkMap(chunks);
  const commentText = map.get('Comment') ?? map.get('comment') ?? '';
  let comment = null;
  let commentError = null;
  if (commentText.trim()) {
    try {
      comment = JSON.parse(commentText);
    } catch (error) {
      commentError = `Comment 不是合法 JSON：${error.message}`;
    }
  }

  return {
    chunks,
    map,
    software: map.get('Software') ?? null,
    source: map.get('Source') ?? null,
    description: map.get('Description') ?? null,
    commentText,
    comment,
    commentError,
    fields: normalizeComment(comment),
  };
}
