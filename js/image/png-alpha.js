/**
 * PNG alpha LSB 取证（§3.4 第 7 项 · alpha 通道 LSB / stealth_pngcomp）。
 *
 * 这个文件**只做读取**：把 PNG 解回像素，再按官方 bundle 的算法把前 128 个
 * bit 拼回来，看是不是 `stealth_pngcomp`。它不清理、不重编码、不修改任何字节。
 *
 * 官方算法（`_research/chunks/0exk9_z2vks2n.js` 里的 `function w(e)`）：
 *
 *   const marker = 'stealth_pngcomp';            // 16 字符 × 8 bit = 128 bit
 *   for (let i = 0; i < marker.length; i++) {
 *     let code = 0;
 *     for (let n = 0; n < 8; n++) {
 *       const l = 8 * i + n;                     // 第 l 个 bit
 *       code |= (1 & pixels[4 * ((l % H) * W + Math.floor(l / H)) + 3]) << (7 - n);
 *     }
 *     if (code !== marker.codePointAt(i)) return false;
 *   }
 *
 * 注意下标不是「前 128 个像素」而是 `(l % H) * W + Math.floor(l / H)`：对
 * 高 ≥128 的竖图等价于**第 0 列从上往下**的前 128 个像素；W/H 反过来时才是
 * 第一行。这里照抄官方公式（包括 `%` 与 `*` 的同级左结合），否则横图会对不上。
 *
 * 仍然**只支持 8 bit、非隔行**的 PNG：官方出图就是这两种条件，超出直接给可读
 * 错误，不猜。
 */

import { isPng, readPngChunks, PngCleanError } from './png-clean.js';

export const STEALTH_MARKER = 'stealth_pngcomp';
/** 标记占用的 bit 数：16 字符 × 8 bit。 */
export const STEALTH_BITS = STEALTH_MARKER.length * 8;

/** colorType → 每像素通道数。 */
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** 真正把 alpha 写进像素数据的 colorType（3 = 调色板，alpha 在 tRNS 里）。 */
const HAS_ALPHA_IN_PIXELS = new Set([4, 6]);

export class PngAlphaError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PngAlphaError';
  }
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new PngAlphaError('需要 PNG 的字节数据。');
}

async function inflateZlib(bytes) {
  if (typeof DecompressionStream !== 'function') {
    throw new PngAlphaError('这个环境不支持 DecompressionStream，无法解压 PNG 的 IDAT。');
  }
  try {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new PngAlphaError(`IDAT 解压失败：${error?.message ?? error}`);
  }
}

/** 读 IHDR，做能力检查（8 bit / 非隔行 / 已知 colorType）。 */
export function readPngHeader(input) {
  const bytes = toBytes(input);
  if (!isPng(bytes)) throw new PngAlphaError('不是 PNG 文件。');
  let chunks;
  try {
    chunks = readPngChunks(bytes);
  } catch (error) {
    if (error instanceof PngCleanError) throw new PngAlphaError(error.message);
    throw error;
  }
  const ihdr = chunks.find((chunk) => chunk.type === 'IHDR');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const at = ihdr.dataStart;
  const header = {
    width: view.getUint32(at, false),
    height: view.getUint32(at + 4, false),
    bitDepth: bytes[at + 8],
    colorType: bytes[at + 9],
    interlace: bytes[at + 12],
  };
  if (header.width <= 0 || header.height <= 0) throw new PngAlphaError('PNG 尺寸非法。');
  if (header.bitDepth !== 8) {
    throw new PngAlphaError(`暂不支持 ${header.bitDepth} bit 的 PNG（官方出图是 8 bit）。`);
  }
  if (!(header.colorType in CHANNELS)) {
    throw new PngAlphaError(`未知的 PNG 颜色类型：${header.colorType}`);
  }
  if (header.interlace !== 0) {
    throw new PngAlphaError('暂不支持隔行（Adam7）PNG，无法按官方公式定位像素。');
  }
  header.channels = CHANNELS[header.colorType];
  header.hasAlpha = HAS_ALPHA_IN_PIXELS.has(header.colorType);
  /** alpha 字节在像素内的偏移；没有 alpha 时为 -1。 */
  header.alphaOffset = header.colorType === 6 ? 3 : header.colorType === 4 ? 1 : -1;
  return header;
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

/**
 * 反 filter。`raw` 是 IDAT 解压后的扫描线（每行开头 1 字节 filter type）。
 * 返回去掉 filter 字节的连续像素数据。
 */
export function unfilterScanlines(raw, width, height, channels) {
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) {
    throw new PngAlphaError('PNG 像素数据长度不足（可能被截断）。');
  }
  const out = new Uint8Array(stride * height);

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    const up = dst - stride;

    for (let x = 0; x < stride; x += 1) {
      const value = raw[src + x];
      const left = x >= channels ? out[dst + x - channels] : 0;
      const above = y > 0 ? out[up + x] : 0;
      const upperLeft = y > 0 && x >= channels ? out[up + x - channels] : 0;
      let restored;
      switch (filter) {
        case 0:
          restored = value;
          break;
        case 1:
          restored = value + left;
          break;
        case 2:
          restored = value + above;
          break;
        case 3:
          restored = value + ((left + above) >> 1);
          break;
        case 4:
          restored = value + paeth(left, above, upperLeft);
          break;
        default:
          throw new PngAlphaError(`未知的 PNG 行 filter 类型：${filter}`);
      }
      out[dst + x] = restored & 0xff;
    }
  }
  return out;
}

/**
 * 解码成像素。返回 `{ width, height, colorType, channels, alphaOffset, hasAlpha, data }`，
 * `data` 是去掉 filter 的连续像素字节。
 */
export async function decodePngPixels(input) {
  const bytes = toBytes(input);
  const header = readPngHeader(bytes);
  const chunks = readPngChunks(bytes);

  const idatChunks = chunks.filter((chunk) => chunk.type === 'IDAT');
  if (idatChunks.length === 0) throw new PngAlphaError('PNG 没有 IDAT，读不出像素。');
  const total = idatChunks.reduce((sum, chunk) => sum + (chunk.dataEnd - chunk.dataStart), 0);
  const compressed = new Uint8Array(total);
  let offset = 0;
  for (const chunk of idatChunks) {
    compressed.set(bytes.subarray(chunk.dataStart, chunk.dataEnd), offset);
    offset += chunk.dataEnd - chunk.dataStart;
  }

  const raw = await inflateZlib(compressed);
  const data = unfilterScanlines(raw, header.width, header.height, header.channels);
  return { ...header, data };
}

/**
 * 官方用来定位第 l 个 bit 的像素下标。
 * 照抄 `(l % H) * W + floor(l / H)`，不要“优化”成 `l`。
 */
export function stealthPixelIndex(bitIndex, width, height) {
  return (bitIndex % height) * width + Math.floor(bitIndex / height);
}

/**
 * 把前 128 个 alpha LSB 拼回字符串。
 * @returns {{ present: boolean, text: string, bits: number, reason: string|null }}
 */
export function readStealthMarker(decoded) {
  const { width, height, data, channels, alphaOffset, hasAlpha } = decoded;
  if (!hasAlpha) {
    return { present: false, text: '', bits: 0, reason: '这张 PNG 没有 alpha 通道（RGB / 调色板），不可能带 alpha LSB 水印。' };
  }
  if (width * height < STEALTH_BITS) {
    return { present: false, text: '', bits: 0, reason: `像素数 ${width * height} 少于 ${STEALTH_BITS}，装不下标记。` };
  }

  const codes = [];
  for (let i = 0; i < STEALTH_MARKER.length; i += 1) {
    let code = 0;
    for (let n = 0; n < 8; n += 1) {
      const l = 8 * i + n;
      const pixel = stealthPixelIndex(l, width, height);
      const alpha = data[pixel * channels + alphaOffset] ?? 0;
      code |= (alpha & 1) << (7 - n);
    }
    codes.push(code);
  }
  const text = String.fromCharCode(...codes);
  const present = text === STEALTH_MARKER;
  return {
    present,
    text,
    bits: STEALTH_BITS,
    reason: present ? null : `前 ${STEALTH_BITS} 个 alpha LSB 读出来是「${printable(text)}」，不是 ${STEALTH_MARKER}。`,
  };
}

/** LSB 拼出来的东西多半是 NUL / 乱码，转成能读的短预览。 */
function printable(text, limit = 24) {
  const escaped = text.replace(/[^\x20-\x7e]/g, (ch) => {
    const code = ch.charCodeAt(0);
    return code === 0 ? '·' : `<${code.toString(16).padStart(2, '0')}>`;
  });
  return escaped.length > limit ? `${escaped.slice(0, limit)}…` : escaped;
}

/**
 * 一站式：字节进，结论出。不抛“没有 alpha”这类正常情况，只抛真正读不了的。
 * @returns {Promise<{ marker: string, present: boolean, text: string, width: number,
 *   height: number, colorType: number, hasAlpha: boolean, reason: string|null }>}
 */
export async function detectStealthPngComp(input) {
  const decoded = await decodePngPixels(input);
  const result = readStealthMarker(decoded);
  return {
    marker: STEALTH_MARKER,
    present: result.present,
    text: result.text,
    width: decoded.width,
    height: decoded.height,
    colorType: decoded.colorType,
    hasAlpha: decoded.hasAlpha,
    reason: result.reason,
  };
}
