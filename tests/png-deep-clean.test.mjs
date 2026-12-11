import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  PngDeepCleanError,
  deepCleanFileName,
  deepCleanPng,
  deepCleanPngBlob,
  deepCleanPngWithStats,
  normalizeAlphaLsb,
} from '../js/image/png-deep-clean.js';
import { decodePngPixels, detectStealthPngComp, stealthPixelIndex, STEALTH_MARKER } from '../js/image/png-alpha.js';
import { cleanPngBlob, countPngChunks, listPngChunkTypes, readPngChunks } from '../js/image/png-clean.js';
import { crc32 } from '../js/image/crc32.js';

/* ---------- 造真 PNG（与 png-alpha.test 同一套自造编码器） ---------- */

function chunk(type, data = new Uint8Array()) {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length, false);
  for (let i = 0; i < 4; i += 1) out[4 + i] = type.charCodeAt(i);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)), false);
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

const SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function encodePng({ width, height, channels, colorType, pixels, extraChunks = [] }) {
  const stride = width * channels;
  const rows = [];
  for (let y = 0; y < height; y += 1) {
    const row = new Uint8Array(stride + 1);
    row[0] = 0; // filter none，测试里不需要花哨
    row.set(pixels.subarray(y * stride, (y + 1) * stride), 1);
    rows.push(row);
  }
  const ihdr = chunk(
    'IHDR',
    Uint8Array.from([
      (width >>> 24) & 0xff, (width >>> 16) & 0xff, (width >>> 8) & 0xff, width & 0xff,
      (height >>> 24) & 0xff, (height >>> 16) & 0xff, (height >>> 8) & 0xff, height & 0xff,
      8, colorType, 0, 0, 0,
    ]),
  );
  return concat(
    SIGNATURE,
    ihdr,
    ...extraChunks,
    chunk('IDAT', new Uint8Array(zlib.deflateSync(Buffer.from(concat(...rows))))),
    chunk('IEND'),
  );
}

function solidRgba(width, height, alpha) {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = (i * 7) & 0xff;
    pixels[i * 4 + 1] = (i * 13) & 0xff;
    pixels[i * 4 + 2] = (i * 29) & 0xff;
    pixels[i * 4 + 3] = alpha;
  }
  return pixels;
}

function embedStealth(pixels, width, height, text = STEALTH_MARKER) {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    for (let n = 0; n < 8; n += 1) {
      const bit = (code >> (7 - n)) & 1;
      const index = stealthPixelIndex(8 * i + n, width, height);
      pixels[index * 4 + 3] = (pixels[index * 4 + 3] & 0xfe) | bit;
    }
  }
  return pixels;
}

const TEXT_CHUNK = chunk('tEXt', Uint8Array.from(Buffer.from('Software\0NovelAI', 'latin1')));

/* ---------- 归一化规则 ---------- */

test('alpha 归一化：≥254 一律 255，其余清 LSB；最大误差 1', () => {
  // 两个像素：alpha 255 与 200，外加 254 与 201
  const pixels = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 200, 0, 0, 0, 254, 0, 0, 0, 201]);
  const { changed, maxDelta } = normalizeAlphaLsb(pixels, 4, 3);

  assert.deepEqual([...pixels.filter((_, i) => i % 4 === 3)], [255, 200, 255, 200]);
  assert.equal(changed, 2); // 254→255、201→200
  assert.equal(maxDelta, 1);
});

/* ---------- 清理效果 ---------- */

test('带水印的不透明图：清完之后检测不到 stealth，且仍然完全不透明', async () => {
  const width = 16;
  const height = 16;
  const pixels = embedStealth(solidRgba(width, height, 255), width, height);
  const original = encodePng({ width, height, channels: 4, colorType: 6, pixels, extraChunks: [TEXT_CHUNK] });

  assert.equal((await detectStealthPngComp(original)).present, true);

  const { bytes: cleaned, stats } = await deepCleanPngWithStats(original);
  const after = await detectStealthPngComp(cleaned);
  assert.equal(after.present, false, '清完之后不应再读到水印');
  assert.equal(stats.changed > 0, true);

  // 完全不透明的图，清完仍然是 255（不能变成 254 让整张图透出来）
  const decoded = await decodePngPixels(cleaned);
  for (let i = 3; i < decoded.data.length; i += 4) {
    assert.equal(decoded.data[i], 255, `第 ${i} 个 alpha 不是 255`);
  }
});

test('半透明图：只动最低位，误差 ≤1，RGB 一个字节都不变', async () => {
  const width = 16;
  const height = 16;
  const pixels = embedStealth(solidRgba(width, height, 200), width, height);
  const original = encodePng({ width, height, channels: 4, colorType: 6, pixels });

  const before = await decodePngPixels(original);
  const cleaned = await deepCleanPng(original);
  const after = await decodePngPixels(cleaned);

  assert.equal(after.width, before.width);
  assert.equal(after.height, before.height);
  for (let i = 0; i < before.data.length; i += 4) {
    assert.equal(after.data[i], before.data[i], 'R 不该变');
    assert.equal(after.data[i + 1], before.data[i + 1], 'G 不该变');
    assert.equal(after.data[i + 2], before.data[i + 2], 'B 不该变');
    assert.ok(Math.abs(after.data[i + 3] - before.data[i + 3]) <= 1, 'alpha 误差必须 ≤1');
  }
  assert.equal((await detectStealthPngComp(cleaned)).present, false);
});

test('顺带去掉文本块，其余 chunk（pHYs）保留', async () => {
  const width = 16;
  const height = 16;
  const phys = chunk('pHYs', Uint8Array.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));
  const original = encodePng({
    width,
    height,
    channels: 4,
    colorType: 6,
    pixels: solidRgba(width, height, 255),
    extraChunks: [TEXT_CHUNK, phys],
  });
  assert.equal(countPngChunks(original), 1);

  const cleaned = await deepCleanPng(original);
  assert.equal(countPngChunks(cleaned), 0, '文本块应清零');
  assert.ok(listPngChunkTypes(cleaned).includes('pHYs'), 'pHYs 应保留');
});

test('没有 alpha 的 PNG：退化成只去文本块，像素字节不变', async () => {
  const width = 16;
  const height = 16;
  const rgb = new Uint8Array(width * height * 3).map((_, i) => (i * 11) & 0xff);
  const original = encodePng({ width, height, channels: 3, colorType: 2, pixels: rgb, extraChunks: [TEXT_CHUNK] });

  const { bytes: cleaned, stats } = await deepCleanPngWithStats(original);
  assert.equal(stats.skipped, 'no-alpha');
  assert.equal(countPngChunks(cleaned), 0);
  // 只去文本块时 IDAT 原样保留
  const idatBefore = readPngChunks(original).find((c) => c.type === 'IDAT');
  const idatAfter = readPngChunks(cleaned).find((c) => c.type === 'IDAT');
  assert.deepEqual(
    original.subarray(idatBefore.dataStart, idatBefore.dataEnd),
    cleaned.subarray(idatAfter.dataStart, idatAfter.dataEnd),
  );
});

test('幂等：深度清洁两次，结果逐字节相同', async () => {
  const width = 16;
  const height = 16;
  const pixels = embedStealth(solidRgba(width, height, 200), width, height);
  const original = encodePng({ width, height, channels: 4, colorType: 6, pixels });
  const once = await deepCleanPng(original);
  const twice = await deepCleanPng(once);
  assert.deepEqual(twice, once);
});

test('原图不被修改；输出是合法 PNG（chunk 顺序与 CRC 正确）', async () => {
  const width = 16;
  const height = 16;
  const original = encodePng({
    width,
    height,
    channels: 4,
    colorType: 6,
    pixels: embedStealth(solidRgba(width, height, 255), width, height),
  });
  const snapshot = original.slice();
  const cleaned = await deepCleanPng(original);
  assert.deepEqual(original, snapshot, '输入不应被改动');

  const chunks = readPngChunks(cleaned); // 截断 / 缺 IEND 会抛
  assert.equal(chunks[0].type, 'IHDR');
  assert.equal(chunks[chunks.length - 1].type, 'IEND');
  // 每个 chunk 的 CRC 都要对得上
  for (const c of chunks) {
    const covered = cleaned.subarray(c.start + 4, c.dataEnd);
    const view = new DataView(cleaned.buffer, cleaned.byteOffset);
    assert.equal(view.getUint32(c.dataEnd, false), crc32(covered), `${c.type} 的 CRC 不对`);
  }
});

test('色彩丰富的图：自适应 filter 压得住体积（不超过原图 2 倍）', async () => {
  const width = 64;
  const height = 48;
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < pixels.length; i += 1) pixels[i] = (i * 97 + ((i >> 3) * 31)) & 0xff;
  const original = encodePng({ width, height, channels: 4, colorType: 6, pixels });
  const cleaned = await deepCleanPng(original);
  assert.ok(cleaned.length <= original.length * 2, `体积膨胀过大：${cleaned.length} vs ${original.length}`);
  // 像素仍然一致（除 alpha 最低位）
  const before = await decodePngPixels(original);
  const after = await decodePngPixels(cleaned);
  for (let i = 0; i < before.data.length; i += 1) {
    if (i % 4 === 3) assert.ok(Math.abs(before.data[i] - after.data[i]) <= 1);
    else assert.equal(before.data[i], after.data[i]);
  }
});

test('坏输入给中文可读错误，不抛裸异常', async () => {
  await assert.rejects(
    () => deepCleanPng(Uint8Array.from([1, 2, 3])),
    (error) => error instanceof PngDeepCleanError && /不是 PNG/.test(error.message),
  );

  const good = encodePng({
    width: 16,
    height: 16,
    channels: 4,
    colorType: 6,
    pixels: solidRgba(16, 16, 255),
  });
  await assert.rejects(
    () => deepCleanPng(good.subarray(0, good.length - 30)),
    (error) => error instanceof PngDeepCleanError,
  );
});

test('deepCleanPngBlob 输出新 Blob，原 Blob 不变', async () => {
  const width = 16;
  const height = 16;
  const original = encodePng({
    width,
    height,
    channels: 4,
    colorType: 6,
    pixels: embedStealth(solidRgba(width, height, 255), width, height),
  });
  const source = new Blob([original], { type: 'image/png' });
  const cleaned = await deepCleanPngBlob(source);

  assert.equal(cleaned.type, 'image/png');
  assert.notEqual(cleaned, source);
  const bytes = new Uint8Array(await cleaned.arrayBuffer());
  assert.equal((await detectStealthPngComp(bytes)).present, false);
  // 原 Blob 仍然是带水印的
  const sourceBytes = new Uint8Array(await source.arrayBuffer());
  assert.equal((await detectStealthPngComp(sourceBytes)).present, true);
});

test('用户入口 cleanPngBlob 也会清掉 stealth_pngcomp', async () => {
  const width = 16;
  const height = 16;
  const original = encodePng({
    width,
    height,
    channels: 4,
    colorType: 6,
    pixels: embedStealth(solidRgba(width, height, 255), width, height),
  });
  const cleaned = await cleanPngBlob(new Blob([original], { type: 'image/png' }));
  const bytes = new Uint8Array(await cleaned.arrayBuffer());
  assert.equal((await detectStealthPngComp(bytes)).present, false);
  assert.equal(countPngChunks(bytes), 0);
});

test('文件名带 _deepclean，和「清洁副本」区分开', () => {
  assert.equal(deepCleanFileName({ seed: 123 }), 'nai-123_deepclean.png');
  assert.equal(deepCleanFileName(null), 'nai-image_deepclean.png');
});
