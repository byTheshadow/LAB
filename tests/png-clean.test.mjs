import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { readPngSize } from '../js/api/nai.js';
import {
  PNG_METADATA_CHUNKS,
  PngCleanError,
  cleanFileName,
  cleanPngBlob,
  countPngChunks,
  isPng,
  listPngChunkTypes,
  readPngChunks,
  stripPngMetadata,
} from '../js/image/png-clean.js';

/* ---------- 构造一个真实可解码的小 PNG（2×1 RGB），再塞满元数据块 ---------- */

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

function latin1(text) {
  return Uint8Array.from(text, (ch) => ch.charCodeAt(0) & 0xff);
}

function buildPng() {
  const signature = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = chunk(
    'IHDR',
    Uint8Array.from([
      0, 0, 0, 2, // width 2
      0, 0, 0, 1, // height 1
      8, // bit depth
      2, // color type: RGB
      0, 0, 0, // compression / filter / interlace
    ]),
  );
  const rawScanline = Uint8Array.from([0, 255, 0, 0, 0, 255, 0]);
  const idat = chunk('IDAT', new Uint8Array(zlib.deflateSync(Buffer.from(rawScanline))));
  const text = chunk('tEXt', latin1('Software\0NovelAI'));
  const ztxt = chunk(
    'zTXt',
    concat(latin1('Comment\0'), Uint8Array.from([0]), new Uint8Array(zlib.deflateSync(Buffer.from('prompt snapshot')))),
  );
  const itxt = chunk('iTXt', concat(latin1('XML:com.adobe.xmp\0\0\0\0\0'), latin1('<xmp/>')));
  const exif = chunk('eXIf', Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]));
  const phys = chunk('pHYs', Uint8Array.from([0, 0, 0x0b, 0x13, 0, 0, 0x0b, 0x13, 1]));
  const iend = chunk('IEND');

  return concat(signature, ihdr, text, ztxt, itxt, exif, phys, idat, iend);
}

function chunkBytes(bytes, type) {
  const found = readPngChunks(bytes).find((entry) => entry.type === type);
  assert.ok(found, `缺少 chunk ${type}`);
  return bytes.subarray(found.start, found.end);
}

function idatData(bytes) {
  const found = readPngChunks(bytes).find((entry) => entry.type === 'IDAT');
  return bytes.subarray(found.dataStart, found.dataEnd);
}

/* ---------- 测试 ---------- */

test('去掉 4 类元数据块，其余 chunk 原样保留', () => {
  const original = buildPng();
  const snapshot = original.slice();

  assert.deepEqual(listPngChunkTypes(original), [
    'IHDR',
    'tEXt',
    'zTXt',
    'iTXt',
    'eXIf',
    'pHYs',
    'IDAT',
    'IEND',
  ]);
  assert.equal(countPngChunks(original), 4);

  const cleaned = stripPngMetadata(original);

  assert.deepEqual(listPngChunkTypes(cleaned), ['IHDR', 'pHYs', 'IDAT', 'IEND']);
  assert.equal(countPngChunks(cleaned), 0);
  for (const type of PNG_METADATA_CHUNKS) {
    assert.equal(listPngChunkTypes(cleaned).includes(type), false);
  }

  // 保留的 chunk 逐字节相同（长度、类型、数据、CRC 都没重算）。
  for (const type of ['IHDR', 'pHYs', 'IDAT', 'IEND']) {
    assert.deepEqual(chunkBytes(cleaned, type), chunkBytes(original, type));
  }

  // 像素不变、尺寸不变：IHDR / IDAT 完全相同。
  assert.deepEqual(readPngSize(cleaned), readPngSize(original));
  assert.deepEqual(readPngSize(cleaned), { width: 2, height: 1 });
  assert.deepEqual(idatData(cleaned), idatData(original));

  // 原图没有被修改，清洁副本只会更小。
  assert.deepEqual(original, snapshot);
  assert.ok(cleaned.length < original.length);
  assert.equal(isPng(cleaned), true);
});

test('幂等：对清洁副本再清一次结果不变', () => {
  const cleaned = stripPngMetadata(buildPng());
  assert.deepEqual(stripPngMetadata(cleaned), cleaned);
});

test('非法 / 截断 PNG 给可读错误，不抛原始异常', () => {
  assert.throws(() => stripPngMetadata(new Uint8Array([1, 2, 3])), PngCleanError);
  assert.throws(
    () => stripPngMetadata(new Uint8Array([0x89, 0x50])),
    (error) => error instanceof PngCleanError && /PNG/.test(error.message),
  );

  const original = buildPng();
  assert.throws(
    () => stripPngMetadata(original.subarray(0, original.length - 3)),
    (error) => error instanceof PngCleanError && /IEND|截断/.test(error.message),
  );
});

test('cleanPngBlob 输出新 Blob，原 Blob 不变', async () => {
  const original = buildPng();
  const source = new Blob([original], { type: 'image/png' });
  const cleaned = await cleanPngBlob(source);

  assert.equal(cleaned.type, 'image/png');
  assert.notEqual(cleaned, source);
  const bytes = new Uint8Array(await cleaned.arrayBuffer());
  assert.equal(countPngChunks(bytes), 0);
  assert.deepEqual(readPngSize(bytes), { width: 2, height: 1 });
  // 原 Blob 仍带 4 个文本块。
  assert.equal(countPngChunks(new Uint8Array(await source.arrayBuffer())), 4);

  await assert.rejects(
    () => cleanPngBlob(new Blob([Uint8Array.from([1, 2, 3])], { type: 'image/png' })),
    (error) => error instanceof PngCleanError && /不是 PNG/.test(error.message),
  );
});

test('下载文件名带 _clean 后缀', () => {
  assert.equal(cleanFileName({ seed: 123456 }), 'nai-123456_clean.png');
  assert.equal(cleanFileName({}), 'nai-image_clean.png');
  assert.equal(cleanFileName(null), 'nai-image_clean.png');
});
