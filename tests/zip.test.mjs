/**
 * 最小 ZIP 写入器（§3.4 第 15 项）。
 *
 * 用一个**独立写的读取器**验证结构（本地头 / 中央目录 / EOCD / CRC / UTF-8 标志），
 * 而不是拿写入器自己的实现当参照。CRC 再和 `zlib.crc32` 对一遍。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { createZip, crc32, zipFileName } from '../js/image/zip.js';

const utf8 = (text) => new TextEncoder().encode(text);

/** 独立的极简 ZIP 读取器：只认 store（method 0）。 */
function readZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 从尾部找 EOCD（注释为空时就在最后 22 字节）
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('没有 EOCD');
  const count = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  assert.equal(view.getUint16(eocd + 8, true), count, '总条目数与磁盘条目数应一致');

  const entries = [];
  let offset = centralOffset;
  for (let i = 0; i < count; i += 1) {
    if (view.getUint32(offset, true) !== 0x02014b50) throw new Error('中央目录签名不对');
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const crc = view.getUint32(offset + 16, true);
    const compSize = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const localOffset = view.getUint32(offset + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(offset + 46, offset + 46 + nameLength));

    if (view.getUint32(localOffset, true) !== 0x04034b50) throw new Error('本地头签名不对');
    const localNameLength = view.getUint16(localOffset + 26, true);
    const localExtraLength = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const data = bytes.subarray(dataStart, dataStart + compSize);

    entries.push({ name, flags, method, crc, size, compSize, data });
    offset += 46 + nameLength + extraLength + commentLength;
  }
  assert.equal(offset, centralOffset + centralSize, '中央目录长度应自洽');
  return entries;
}

test('crc32 与 zlib.crc32 一致', () => {
  for (const sample of ['', 'hello', '中文名字', 'x'.repeat(1000)]) {
    const bytes = utf8(sample);
    assert.equal(crc32(bytes), zlib.crc32(Buffer.from(bytes)), `样本：${sample.slice(0, 8)}`);
  }
});

test('createZip：两个文件，结构、CRC、内容、UTF-8 标志都对', () => {
  const a = utf8('第一张图的内容');
  const b = utf8('second');
  const zip = createZip(
    [
      { name: 'nai-123.png', data: a },
      { name: '结果/清洁-nai-456_clean.png', data: b },
    ],
    { date: new Date(2026, 11, 10, 13, 5, 0) },
  );

  const entries = readZip(zip);
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((item) => item.name), ['nai-123.png', '结果/清洁-nai-456_clean.png']);
  for (const entry of entries) {
    assert.equal(entry.method, 0, '必须是 store');
    assert.equal(entry.compSize, entry.size);
    assert.equal(entry.flags & 0x0800, 0x0800, '中文名要置 UTF-8 标志位');
  }
  assert.deepEqual(entries[0].data, a);
  assert.deepEqual(entries[1].data, b);
  assert.equal(entries[0].crc, zlib.crc32(Buffer.from(a)));
  assert.equal(entries[1].crc, zlib.crc32(Buffer.from(b)));
});

test('createZip：空数组报错，缺 name 的条目被忽略', () => {
  assert.throws(() => createZip([]), /没有文件/);
  assert.throws(() => createZip([{ data: utf8('x') }]), /没有文件/);
  const zip = createZip([{ name: 'a.txt', data: utf8('x') }, { data: utf8('y') }]);
  assert.equal(readZip(zip).length, 1);
});

test('createZip：单文件也能被独立读取器读回', () => {
  const data = new Uint8Array(0);
  const zip = createZip([{ name: 'empty.png', data }]);
  const entries = readZip(zip);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].size, 0);
  assert.equal(entries[0].crc, 0, '空文件的 CRC 是 0');
});

test('zipFileName：形如 绘境-结果-20261210-1305.zip', () => {
  const name = zipFileName('绘境-结果', new Date(2026, 11, 10, 13, 5, 0));
  assert.equal(name, '绘境-结果-20261210-1305.zip');
  // 个位数补零
  assert.match(zipFileName('x', new Date(2026, 0, 2, 3, 4, 0)), /^x-20260102-0304\.zip$/);
});
