/**
 * 深度清洁：去元数据文本块 **并且** 清掉 alpha 通道最低位里的 stealth 水印
 * （§3.4 第 7 项 · `stealth_pngcomp`）。
 *
 * 它和 `png-clean.js` 的分工：
 * - `png-clean.js`：只删 `tEXt / zTXt / iTXt / eXIf`，**像素一个字节都不动**，无损；
 * - 本文件：在它的基础上再动 alpha 的最低位，**有损**（每个 alpha 最多差 1/255），
 *   所以单独一个按钮、单独的文件名、默认不做。
 *
 * ## 为什么不照抄官方的「整图重编码」
 *
 * 官方在浏览器里走 canvas 往返（`drawImage` + `toBlob`），再修两个哨兵值
 * （alpha 254 → 255、1 → 0）。那需要 canvas，且颜色管理有可能改像素，无法在 Node 里单测。
 * 这里走**纯字节**：反 filter → 改 alpha → 重新 filter → deflate → 重算 CRC，
 * 结果确定、可逐字节断言，RGB 一个字节都不动。
 *
 * ## 清 LSB 的策略（重要）
 *
 * 直接把所有 alpha 的 LSB 清零（`& 0xFE`）对半透明图没问题，但对**完全不透明**的图会
 * 把 255 变成 254 —— 整张图会变成 99.6% 不透明，叠在别的底上会透出来。
 * 反过来「保持 255 不动」也不行：水印写 1 的位正好是 255，保留就等于原样保留水印。
 *
 * 所以按「值本身想表达什么」归一化：
 * - alpha ≥ 254（本来就想表达不透明）→ 一律 255（LSB=1，全 1 串不是水印）
 * - 其余 → `& 0xFE`（LSB=0，全 0 串也不是水印）
 *
 * 两种走向都把 128 bit 变成「全 0」或「全 1」，水印必然失效；不透明度最多差 1/255。
 */

import { PNG_METADATA_CHUNKS, readPngChunks, stripPngMetadata, PngCleanError } from './png-clean.js';
import { PngAlphaError, decodePngPixels } from './png-alpha.js';
import { crc32 } from './crc32.js';

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export class PngDeepCleanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PngDeepCleanError';
  }
}

/** alpha ≥ 这个值就当作「本来想不透明」，归一化成 255。 */
const OPAQUE_CUTOFF = 254;

/**
 * 归一化 alpha 的最低位。原地改传入的像素数组（调用方拿的是解码后的副本）。
 * @returns {{ changed: number, maxDelta: number }}
 */
export function normalizeAlphaLsb(pixels, channels, alphaOffset) {
  if (alphaOffset < 0) return { changed: 0, maxDelta: 0 };
  let changed = 0;
  let maxDelta = 0;
  for (let i = alphaOffset; i < pixels.length; i += channels) {
    const before = pixels[i];
    const after = before >= OPAQUE_CUTOFF ? 255 : before & 0xfe;
    if (after !== before) {
      changed += 1;
      const delta = Math.abs(after - before);
      if (delta > maxDelta) maxDelta = delta;
    }
    pixels[i] = after;
  }
  return { changed, maxDelta };
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function filteredRow(pixels, y, stride, channels, filter) {
  const row = new Uint8Array(stride);
  const base = y * stride;
  const up = base - stride;
  for (let x = 0; x < stride; x += 1) {
    const value = pixels[base + x];
    const left = x >= channels ? pixels[base + x - channels] : 0;
    const above = y > 0 ? pixels[up + x] : 0;
    const upperLeft = y > 0 && x >= channels ? pixels[up + x - channels] : 0;
    let predicted = 0;
    if (filter === 1) predicted = left;
    else if (filter === 2) predicted = above;
    else if (filter === 3) predicted = (left + above) >> 1;
    else if (filter === 4) predicted = paeth(left, above, upperLeft);
    row[x] = (value - predicted) & 0xff;
  }
  return row;
}

/** 经典启发式：把字节当有符号数，取绝对值之和最小的 filter。 */
function sumAbs(row) {
  let sum = 0;
  for (let i = 0; i < row.length; i += 1) {
    const value = row[i];
    sum += value < 128 ? value : 256 - value;
  }
  return sum;
}

/** 逐行选最优 filter，输出带 filter 字节的扫描线。 */
export function filterScanlines(pixels, width, height, channels) {
  const stride = width * channels;
  const out = new Uint8Array((stride + 1) * height);
  for (let y = 0; y < height; y += 1) {
    let bestFilter = 0;
    let best = filteredRow(pixels, y, stride, channels, 0);
    let bestScore = sumAbs(best);
    for (let filter = 1; filter <= 4; filter += 1) {
      const candidate = filteredRow(pixels, y, stride, channels, filter);
      const score = sumAbs(candidate);
      if (score < bestScore) {
        best = candidate;
        bestScore = score;
        bestFilter = filter;
      }
    }
    const at = y * (stride + 1);
    out[at] = bestFilter;
    out.set(best, at + 1);
  }
  return out;
}

async function deflateZlib(bytes) {
  if (typeof CompressionStream !== 'function') {
    throw new PngDeepCleanError('这个环境不支持 CompressionStream，无法重新压缩 PNG。');
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function buildChunk(type, data) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
  return out;
}

/**
 * 只清 alpha LSB（不动元数据）。返回新字节 + 统计。
 */
export async function stripAlphaLsb(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const decoded = await decodePngPixels(bytes); // 顺带做「8 bit / 非隔行 / 已知 colorType」的校验

  if (!decoded.hasAlpha) {
    return { bytes, stats: { changed: 0, maxDelta: 0, skipped: 'no-alpha' } };
  }

  const pixels = decoded.data.slice();
  const { changed, maxDelta } = normalizeAlphaLsb(pixels, decoded.channels, decoded.alphaOffset);
  const raw = filterScanlines(pixels, decoded.width, decoded.height, decoded.channels);
  const idat = await deflateZlib(raw);
  return {
    bytes: rebuildPng(bytes, idat),
    stats: { changed, maxDelta, skipped: null },
  };
}

/**
 * 用新的 IDAT 重排整张 PNG：IHDR 用原字节，其余非 IDAT / 非元数据块保持原顺序，
 * 新 IDAT 放在 IEND 之前（PLTE / tRNS 之类本来就在 IDAT 前面的块顺序不变）。
 */
function rebuildPng(bytes, idat) {
  const chunks = readPngChunks(bytes);
  const parts = [PNG_SIGNATURE];
  for (const chunk of chunks) {
    if (chunk.type === 'IDAT' || chunk.type === 'IEND') continue;
    if (PNG_METADATA_CHUNKS.has(chunk.type)) continue;
    parts.push(bytes.subarray(chunk.start, chunk.end));
  }
  parts.push(buildChunk('IDAT', idat));
  parts.push(buildChunk('IEND', new Uint8Array()));

  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * 深度清洁：去文本块 + 清 alpha LSB。没有 alpha 时退化成「只去文本块」。
 * 输入不被修改；返回新字节。
 */
export async function deepCleanPng(input) {
  const { bytes } = await deepCleanPngWithStats(input);
  return bytes;
}

/** 带统计的版本：`changed` 是这次实际被改写的 alpha 字节数。 */
export async function deepCleanPngWithStats(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let decoded;
  try {
    decoded = await decodePngPixels(bytes);
  } catch (error) {
    if (error instanceof PngAlphaError) throw new PngDeepCleanError(error.message);
    throw error;
  }

  if (!decoded.hasAlpha) {
    try {
      return { bytes: stripPngMetadata(bytes), stats: { changed: 0, maxDelta: 0, skipped: 'no-alpha' } };
    } catch (error) {
      if (error instanceof PngCleanError) throw new PngDeepCleanError(error.message);
      throw error;
    }
  }
  return stripAlphaLsb(bytes);
}

/** 浏览器侧：Blob → 深度清洁后的新 Blob（原 Blob 不动）。 */
export async function deepCleanPngBlob(blob) {
  if (!blob || typeof blob.arrayBuffer !== 'function') {
    throw new PngDeepCleanError('这条结果没有可读取的图片数据。');
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  try {
    return new Blob([await deepCleanPng(bytes)], { type: 'image/png' });
  } catch (error) {
    if (error instanceof PngDeepCleanError) throw error;
    throw new PngDeepCleanError(error?.message ?? String(error));
  }
}

/** 下载文件名：`<原名>_deepclean.png`，与「清洁副本」区分开。 */
export function deepCleanFileName(result) {
  return `nai-${result?.seed ?? 'image'}_deepclean.png`;
}
