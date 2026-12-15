/**
 * 最小 ZIP 读取器（只用于解析官方 `/ai/upscale` 的 ZIP 响应）。
 *
 * 范围：
 * - 读中央目录 + EOCD（不支持 ZIP64 / 加密 / 多卷）；
 * - 压缩方法只支持 store(0) 与 deflate(8)，后者用平台 `DecompressionStream('deflate-raw')`；
 * - 解压后按中央目录校验大小与 CRC32；
 * - 不引第三方库。
 */

import { crc32 } from './crc32.js';

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_CENTRAL = 0x06054b50;
const ZIP64_MARKER = 0xffffffff;

export class ZipReadError extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = 'ZipReadError';
    this.code = code;
  }
}

function u16(bytes, offset) {
  if (offset + 2 > bytes.length) throw new ZipReadError('ZIP 数据被截断（目录头不完整）', 'truncated');
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function u32(bytes, offset) {
  if (offset + 4 > bytes.length) throw new ZipReadError('ZIP 数据被截断（目录头不完整）', 'truncated');
  return (
    (bytes[offset] |
      (bytes[offset + 1] << 8) |
      (bytes[offset + 2] << 16) |
      (bytes[offset + 3] << 24)) >>>
    0
  );
}

function findEocd(bytes) {
  const min = Math.max(0, bytes.length - 65557);
  for (let i = bytes.length - 22; i >= min; i -= 1) {
    if (bytes[i] === 0x50 && u32(bytes, i) === END_OF_CENTRAL) return i;
  }
  return -1;
}

async function inflateRaw(compressed, name) {
  if (typeof DecompressionStream !== 'function') {
    throw new ZipReadError('这个环境不支持 DecompressionStream，无法解压 ZIP', 'unsupported');
  }
  try {
    const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  } catch (error) {
    throw new ZipReadError(`ZIP 条目解压失败：${name}（${error?.message ?? error}）`, 'inflate');
  }
}

/**
 * @param {Uint8Array|ArrayBuffer} input
 * @returns {Promise<Array<{ name: string, data: Uint8Array, method: number }>>}
 */
export async function readZipEntries(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input ?? []);
  if (bytes.length < 22) throw new ZipReadError('不是 ZIP：数据太短', 'format');

  const eocdAt = findEocd(bytes);
  if (eocdAt < 0) throw new ZipReadError('不是 ZIP：找不到中央目录结尾', 'format');

  const total = u16(bytes, eocdAt + 10);
  const centralSize = u32(bytes, eocdAt + 12);
  const centralOffset = u32(bytes, eocdAt + 16);
  if (total === 0xffff || centralOffset === ZIP64_MARKER || centralSize === ZIP64_MARKER) {
    throw new ZipReadError('这个 ZIP 是 ZIP64 格式，暂时不支持', 'unsupported');
  }
  if (centralOffset + centralSize > bytes.length) {
    throw new ZipReadError('ZIP 中央目录超出文件范围（文件被截断？）', 'truncated');
  }

  const entries = [];
  const decoder = new TextDecoder('utf-8');
  let cursor = centralOffset;

  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > bytes.length) throw new ZipReadError('ZIP 中央目录条目不完整', 'truncated');
    if (u32(bytes, cursor) !== CENTRAL_HEADER) throw new ZipReadError('ZIP 中央目录签名不对', 'format');

    const flags = u16(bytes, cursor + 8);
    const method = u16(bytes, cursor + 10);
    const crcExpected = u32(bytes, cursor + 16);
    const compressedSize = u32(bytes, cursor + 20);
    const uncompressedSize = u32(bytes, cursor + 24);
    const nameLength = u16(bytes, cursor + 28);
    const extraLength = u16(bytes, cursor + 30);
    const commentLength = u16(bytes, cursor + 32);
    const localOffset = u32(bytes, cursor + 42);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLength;
    if (nameEnd > bytes.length) throw new ZipReadError('ZIP 条目名超出范围', 'truncated');
    const name = decoder.decode(bytes.subarray(nameStart, nameEnd));
    cursor = nameEnd + extraLength + commentLength;
    if (cursor > bytes.length) throw new ZipReadError('ZIP 中央目录超出范围', 'truncated');

    if (flags & 0x0001) throw new ZipReadError(`这个 ZIP 条目是加密的：${name}`, 'unsupported');

    if (localOffset + 30 > bytes.length) throw new ZipReadError(`ZIP 本地头越界：${name}`, 'truncated');
    if (u32(bytes, localOffset) !== LOCAL_HEADER) {
      throw new ZipReadError(`ZIP 本地头签名不对：${name}`, 'format');
    }
    const localNameLength = u16(bytes, localOffset + 26);
    const localExtraLength = u16(bytes, localOffset + 28);
    const dataStart = localOffset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > bytes.length) throw new ZipReadError(`ZIP 条目数据被截断：${name}`, 'truncated');

    const compressed = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) data = compressed;
    else if (method === 8) data = await inflateRaw(compressed, name);
    else throw new ZipReadError(`不支持的 ZIP 压缩方法 ${method}：${name}`, 'unsupported');

    if (uncompressedSize !== ZIP64_MARKER && data.length !== uncompressedSize) {
      throw new ZipReadError(`ZIP 条目解压后大小不对：${name}`, 'size');
    }
    if (crc32(data) !== crcExpected) {
      throw new ZipReadError(`ZIP 条目 CRC 校验失败：${name}`, 'crc');
    }

    entries.push({ name, data, method });
  }

  return entries;
}
