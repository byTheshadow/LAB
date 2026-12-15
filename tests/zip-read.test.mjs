/**
 * 最小 ZIP 读取器（放大响应用）：store / deflate / CRC / 截断 / 非 ZIP。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

import { ZipReadError, readZipEntries } from '../js/image/zip-read.js';
import { createZip } from '../js/image/zip.js';
import { crc32 } from '../js/image/crc32.js';

function buildZip(entries, { deflate = false } = {}) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = new TextEncoder().encode(entry.name);
    const raw = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data ?? []);
    const data = deflate ? new Uint8Array(deflateRawSync(raw)) : raw;
    const method = deflate ? 8 : 0;
    const crc = crc32(raw);

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    localParts.push(local, data);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);

    offset += local.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const parts = [...localParts, ...centralParts, end];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let cursor = 0;
  for (const part of parts) {
    out.set(part, cursor);
    cursor += part.length;
  }
  return out;
}

test('readZipEntries：读我们自己的 store ZIP（中文文件名也可）', async () => {
  const zip = createZip([
    { name: 'image.png', data: new Uint8Array([1, 2, 3, 4]) },
    { name: '说明.txt', data: new TextEncoder().encode('你好') },
  ]);
  const entries = await readZipEntries(zip);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    ['image.png', '说明.txt'],
  );
  assert.deepEqual([...entries[0].data], [1, 2, 3, 4]);
  assert.equal(new TextDecoder().decode(entries[1].data), '你好');
  assert.deepEqual(entries.map((entry) => entry.method), [0, 0]);
});

test('readZipEntries：deflate 压缩条目用 DecompressionStream 解开', async () => {
  const raw = new TextEncoder().encode('这行会被压缩，然后由 Deflate 流解开。'.repeat(50));
  const zip = buildZip([{ name: 'image.png', data: raw }], { deflate: true });
  const entries = await readZipEntries(zip);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].name, 'image.png');
  assert.equal(entries[0].method, 8);
  assert.deepEqual([...entries[0].data], [...raw]);
});

test('readZipEntries：多个条目保持中央目录顺序', async () => {
  const zip = buildZip(
    [
      { name: 'image_0.png', data: new Uint8Array([10]) },
      { name: 'metadata.txt', data: new Uint8Array([20, 21]) },
      { name: 'image_1.png', data: new Uint8Array([30, 31, 32]) },
    ],
    { deflate: true },
  );
  const entries = await readZipEntries(zip);
  assert.deepEqual(entries.map((entry) => entry.name), ['image_0.png', 'metadata.txt', 'image_1.png']);
  assert.deepEqual(entries.map((entry) => entry.data.length), [1, 2, 3]);
});

test('readZipEntries：接受 ArrayBuffer 输入', async () => {
  const zip = createZip([{ name: 'image.png', data: new Uint8Array([7]) }]);
  const entries = await readZipEntries(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.byteLength));
  assert.equal(entries[0].name, 'image.png');
});

test('readZipEntries：CRC 对不上就报错（不把坏数据当成功）', async () => {
  const zip = createZip([{ name: 'image.png', data: new Uint8Array([1, 2, 3, 4]) }]);
  const broken = new Uint8Array(zip);
  // 本地数据区在本地头 + 名字之后；改最后一个数据字节。
  const nameLen = new TextEncoder().encode('image.png').length;
  broken[30 + nameLen + 3] ^= 0xff;
  await assert.rejects(() => readZipEntries(broken), (error) => {
    assert.ok(error instanceof ZipReadError);
    assert.match(error.message, /CRC/);
    return true;
  });
});

test('readZipEntries：非 ZIP / 截断 / 空数据都给可读错误', async () => {
  await assert.rejects(() => readZipEntries(new Uint8Array([1, 2, 3])), /不是 ZIP/);
  await assert.rejects(() => readZipEntries(new Uint8Array()), /不是 ZIP/);
  const zip = createZip([{ name: 'image.png', data: new Uint8Array([1, 2, 3]) }]);
  await assert.rejects(() => readZipEntries(zip.subarray(0, 40)), (error) => {
    assert.ok(error instanceof ZipReadError);
    assert.match(error.message, /截断|中央目录|超出/);
    return true;
  });
});

test('readZipEntries：不支持的压缩方法给可读错误', async () => {
  const zip = buildZip([{ name: 'image.png', data: new Uint8Array([1, 2]) }]);
  // 中央目录头的 method 在 +10；找到签名后改掉。
  const signature = [0x50, 0x4b, 0x01, 0x02];
  let centralAt = -1;
  for (let i = 0; i < zip.length - 4; i += 1) {
    if (signature.every((byte, offset) => zip[i + offset] === byte)) {
      centralAt = i;
      break;
    }
  }
  assert.ok(centralAt >= 0);
  new DataView(zip.buffer).setUint16(centralAt + 10, 99, true);
  await assert.rejects(() => readZipEntries(zip), /不支持的 ZIP 压缩方法 99/);
});

test('readZipEntries：空 ZIP 返回空数组', async () => {
  const zip = buildZip([]);
  assert.deepEqual(await readZipEntries(zip), []);
});
