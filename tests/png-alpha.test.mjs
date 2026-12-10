import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  PngAlphaError,
  STEALTH_BITS,
  STEALTH_MARKER,
  decodePngPixels,
  detectStealthPngComp,
  readStealthMarker,
  stealthPixelIndex,
} from '../js/image/png-alpha.js';

/* ---------- 真实可解码的 PNG 编码器（只用 node:zlib，不引第三方） ---------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data = new Uint8Array()) {
  const body = new Uint8Array(4 + data.length);
  for (let i = 0; i < 4; i += 1) body[i] = type.charCodeAt(i);
  body.set(data, 4);

  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  out.set(body, 4);
  view.setUint32(8 + data.length, crc32(body), false);
  return out;
}

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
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

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * 按给定 filter 序列编码一张 8 bit PNG。
 * `filters` 逐行循环使用，用来覆盖 0–4 全部反 filter 分支。
 */
function encodePng({ width, height, channels, colorType, pixels, filters = [0], interlace = 0, bitDepth = 8 }) {
  const stride = width * channels;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const filter = filters[y % filters.length];
    const row = new Uint8Array(stride + 1);
    row[0] = filter;
    for (let x = 0; x < stride; x += 1) {
      const value = pixels[y * stride + x];
      const left = x >= channels ? pixels[y * stride + x - channels] : 0;
      const above = y > 0 ? pixels[(y - 1) * stride + x] : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels] : 0;
      let predicted = 0;
      if (filter === 1) predicted = left;
      else if (filter === 2) predicted = above;
      else if (filter === 3) predicted = (left + above) >> 1;
      else if (filter === 4) predicted = paeth(left, above, upperLeft);
      row[x + 1] = (value - predicted) & 0xff;
    }
    rows.push(row);
  }

  const raw = concat(...rows);
  const ihdr = chunk(
    'IHDR',
    Uint8Array.from([
      (width >>> 24) & 0xff, (width >>> 16) & 0xff, (width >>> 8) & 0xff, width & 0xff,
      (height >>> 24) & 0xff, (height >>> 16) & 0xff, (height >>> 8) & 0xff, height & 0xff,
      bitDepth,
      colorType,
      0, 0, // compression / filter
      interlace,
    ]),
  );
  const idat = chunk('IDAT', new Uint8Array(zlib.deflateSync(Buffer.from(raw))));
  return concat(PNG_SIGNATURE, ihdr, idat, chunk('IEND'));
}

/** 生成一张纯色 RGBA 图，alpha 统一为 `alpha`。 */
function solidRgba(width, height, { alpha = 200, rgb = [10, 20, 30] } = {}) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = rgb[0];
    pixels[i * 4 + 1] = rgb[1];
    pixels[i * 4 + 2] = rgb[2];
    pixels[i * 4 + 3] = alpha;
  }
  return pixels;
}

/** 按官方算法把一段文本写进 alpha LSB（只用于造样本）。 */
function embedStealth(pixels, width, height, { text = STEALTH_MARKER, channels = 4, alphaOffset = 3 } = {}) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    for (let n = 0; n < 8; n += 1) {
      const bit = (code >> (7 - n)) & 1;
      const index = stealthPixelIndex(8 * i + n, width, height);
      const at = index * channels + alphaOffset;
      pixels[at] = (pixels[at] & 0xfe) | bit;
    }
  }
  return pixels;
}

/* ---------- 反 filter ---------- */

test('反 filter：0–4 五种逐行混用，解出来的像素与原始逐字节相同', async () => {
  const width = 13;
  const height = 10;
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * 37 + 11) & 0xff;

  const bytes = encodePng({ width, height, channels: 4, colorType: 6, pixels, filters: [0, 1, 2, 3, 4] });
  const decoded = await decodePngPixels(bytes);

  assert.equal(decoded.width, width);
  assert.equal(decoded.height, height);
  assert.equal(decoded.channels, 4);
  assert.equal(decoded.hasAlpha, true);
  assert.equal(decoded.alphaOffset, 3);
  assert.deepEqual(decoded.data, pixels);
});

test('反 filter：RGB 与灰阶也能解（没有 alpha）', async () => {
  const rgb = new Uint8Array(5 * 4 * 3).map((_, i) => (i * 13) & 0xff);
  const rgbDecoded = await decodePngPixels(
    encodePng({ width: 5, height: 4, channels: 3, colorType: 2, pixels: rgb, filters: [1, 3, 4] }),
  );
  assert.equal(rgbDecoded.hasAlpha, false);
  assert.equal(rgbDecoded.alphaOffset, -1);
  assert.deepEqual(rgbDecoded.data, rgb);

  const gray = new Uint8Array(6 * 3).map((_, i) => (i * 29) & 0xff);
  const grayDecoded = await decodePngPixels(
    encodePng({ width: 6, height: 3, channels: 1, colorType: 0, pixels: gray, filters: [2, 4] }),
  );
  assert.equal(grayDecoded.channels, 1);
  assert.deepEqual(grayDecoded.data, gray);
});

/* ---------- alpha LSB 标记 ---------- */

test('带 stealth_pngcomp 的竖图：能读回标记', async () => {
  const width = 16;
  const height = 16;
  const pixels = embedStealth(solidRgba(width, height), width, height);
  const bytes = encodePng({ width, height, channels: 4, colorType: 6, pixels, filters: [4] });

  const result = await detectStealthPngComp(bytes);
  assert.equal(result.present, true);
  assert.equal(result.text, STEALTH_MARKER);
  assert.equal(result.marker, 'stealth_pngcomp');
  assert.equal(result.reason, null);
  assert.equal(result.width, 16);
  assert.equal(result.hasAlpha, true);
});

test('没有标记的图：明确判否，并给出可读依据', async () => {
  const width = 16;
  const height = 16;
  const bytes = encodePng({
    width,
    height,
    channels: 4,
    colorType: 6,
    pixels: solidRgba(width, height, { alpha: 200 }),
    filters: [0],
  });

  const result = await detectStealthPngComp(bytes);
  assert.equal(result.present, false);
  assert.notEqual(result.text, STEALTH_MARKER);
  assert.match(result.reason, /alpha LSB/);
});

test('只有一个 bit 不对也不算命中（不是模糊匹配）', async () => {
  const width = 16;
  const height = 16;
  const pixels = embedStealth(solidRgba(width, height), width, height);
  // 第 0 个像素的 alpha LSB 翻一位 → 首字符就变了。
  pixels[3] ^= 1;
  const result = await detectStealthPngComp(
    encodePng({ width, height, channels: 4, colorType: 6, pixels, filters: [0] }),
  );
  assert.equal(result.present, false);
  assert.notEqual(result.text, STEALTH_MARKER);
});

test('横图按官方 (l % H) * W + floor(l / H) 定位，不是「前 128 个像素」', async () => {
  // 宽 64、高 8：如果把下标当成 l，会把标记写到第一行；官方是写到第 l%8 列。
  const width = 64;
  const height = 8;
  const pixels = embedStealth(solidRgba(width, height), width, height);
  const bytes = encodePng({ width, height, channels: 4, colorType: 6, pixels, filters: [2] });

  const decoded = await decodePngPixels(bytes);
  assert.equal(readStealthMarker(decoded).present, true);

  // 公式自检：前 8 个 bit 落在 (0,0)…(0,7) 这一列之前，即像素 0、64、128…
  assert.equal(stealthPixelIndex(0, width, height), 0);
  assert.equal(stealthPixelIndex(1, width, height), 64);
  assert.equal(stealthPixelIndex(7, width, height), 448);
  assert.equal(stealthPixelIndex(8, width, height), 1);
});

test('灰阶 + alpha（colorType 4）按每像素 2 字节定位，不套用 RGBA 的步长', async () => {
  const width = 16;
  const height = 16;
  const pixels = new Uint8Array(width * height * 2);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 2] = 128;
    pixels[i * 2 + 1] = 200;
  }
  embedStealth(pixels, width, height, { channels: 2, alphaOffset: 1 });

  const bytes = encodePng({ width, height, channels: 2, colorType: 4, pixels, filters: [0] });
  const decoded = await decodePngPixels(bytes);
  assert.equal(decoded.channels, 2);
  assert.equal(decoded.alphaOffset, 1);
  assert.equal(readStealthMarker(decoded).present, true);
});

test('没有 alpha 通道的 PNG：直接说明不可能带，不去读字节', async () => {  const rgb = new Uint8Array(16 * 16 * 3).fill(90);
  const result = await detectStealthPngComp(
    encodePng({ width: 16, height: 16, channels: 3, colorType: 2, pixels: rgb, filters: [0] }),
  );
  assert.equal(result.present, false);
  assert.equal(result.hasAlpha, false);
  assert.match(result.reason, /没有 alpha/);
});

test('像素数少于 128：说明装不下标记', async () => {
  const width = 8;
  const height = 8;
  const result = await detectStealthPngComp(
    encodePng({ width, height, channels: 4, colorType: 6, pixels: solidRgba(width, height), filters: [0] }),
  );
  assert.equal(result.present, false);
  assert.match(result.reason, new RegExp(String(STEALTH_BITS)));
});

/* ---------- 读不动的输入给可读错误 ---------- */

test('16 bit / 隔行 / 非 PNG / 截断：都给中文可读错误', async () => {
  const width = 16;
  const height = 16;
  const pixels = solidRgba(width, height);

  await assert.rejects(
    () => decodePngPixels(encodePng({ width, height, channels: 4, colorType: 6, pixels, bitDepth: 16 })),
    (error) => error instanceof PngAlphaError && /16 bit/.test(error.message),
  );

  await assert.rejects(
    () =>
      decodePngPixels(
        encodePng({ width, height, channels: 4, colorType: 6, pixels, interlace: 1 }),
      ),
    (error) => error instanceof PngAlphaError && /隔行/.test(error.message),
  );

  await assert.rejects(
    () => decodePngPixels(Uint8Array.from([1, 2, 3, 4])),
    (error) => error instanceof PngAlphaError && /不是 PNG/.test(error.message),
  );

  const good = encodePng({ width, height, channels: 4, colorType: 6, pixels, filters: [0] });
  await assert.rejects(
    () => decodePngPixels(good.subarray(0, good.length - 20)),
    (error) => error instanceof PngAlphaError && /IEND|截断/.test(error.message),
  );
});
