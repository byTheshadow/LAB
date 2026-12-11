/**
 * PNG 清洁副本（PRODUCT.md §8.2 / 启动包 §3.1 C）。
 *
 * 只做一件事：去掉 PNG 里的元数据文本块，保留像素与其余 chunk 的原始字节
 * （包括原 CRC，不重算、不改写）。
 *
 * - 去掉：`tEXt` / `zTXt` / `iTXt` / `eXIf`
 * - 保留：其余所有 chunk（IHDR / PLTE / IDAT / IEND，以及 tRNS、pHYs、gAMA 等）
 *   —— 用 denylist 而不是 allowlist，避免误删 tRNS 之类会影响像素/透明度的块。
 * - `stripPngMetadata` 是底层无损操作；面向用户的 `cleanPngBlob` 还会清理 alpha LSB。
 * - 纯函数只接受字节，不碰 DOM / IndexedDB。
 */

const PNG_SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** 要去掉的元数据块（大小写敏感，PNG 的 chunk type 是 4 个 ASCII 字符）。 */
export const PNG_METADATA_CHUNKS = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf']);

export class PngCleanError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PngCleanError';
  }
}

function toBytes(input) {
  if (input instanceof Uint8Array) return input;
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new PngCleanError('需要 PNG 的字节数据。');
}

export function isPng(input) {
  let bytes;
  try {
    bytes = toBytes(input);
  } catch {
    return false;
  }
  if (bytes.length < PNG_SIGNATURE.length) return false;
  return PNG_SIGNATURE.every((value, index) => bytes[index] === value);
}

function typeAt(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

/**
 * 读取 chunk 结构。返回的 start/end 覆盖「长度 + 类型 + 数据 + CRC」整段。
 * 截断 / 缺 IHDR / 缺 IEND 都抛 PngCleanError。
 */
export function readPngChunks(input) {
  const bytes = toBytes(input);
  if (!isPng(bytes)) throw new PngCleanError('不是 PNG 文件，无法解析分块。');

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const chunks = [];
  let offset = PNG_SIGNATURE.length;

  while (offset + 12 <= bytes.length) {
    const length = view.getUint32(offset, false);
    const type = typeAt(bytes, offset + 4);
    const end = offset + 12 + length;
    if (end > bytes.length) throw new PngCleanError(`PNG chunk 截断：${type}`);
    chunks.push({ type, length, start: offset, end, dataStart: offset + 8, dataEnd: offset + 8 + length });
    offset = end;
    if (type === 'IEND') break;
  }

  if (!chunks.some((chunk) => chunk.type === 'IHDR')) {
    throw new PngCleanError('PNG 缺少 IHDR，文件可能已损坏。');
  }
  if (chunks[chunks.length - 1]?.type !== 'IEND') {
    throw new PngCleanError('PNG 缺少 IEND，文件可能被截断。');
  }
  return chunks;
}

/** 列出 chunk 类型（调试 / 验收用）。 */
export function listPngChunkTypes(input) {
  return readPngChunks(input).map((chunk) => chunk.type);
}

/** 某一类 chunk 的数量（验收用：清洁副本的文本块数应为 0）。 */
export function countPngChunks(input, types = PNG_METADATA_CHUNKS) {
  const wanted = types instanceof Set ? types : new Set(types);
  return readPngChunks(input).filter((chunk) => wanted.has(chunk.type)).length;
}

/**
 * 去掉元数据块，返回新的 Uint8Array。
 * 保留的 chunk 直接复制原字节（CRC 不变）；输入 array 不会被修改。
 */
export function stripPngMetadata(input) {
  const bytes = toBytes(input);
  const chunks = readPngChunks(bytes);
  const kept = chunks.filter((chunk) => !PNG_METADATA_CHUNKS.has(chunk.type));

  const size = PNG_SIGNATURE.length + kept.reduce((sum, chunk) => sum + (chunk.end - chunk.start), 0);
  const out = new Uint8Array(size);
  out.set(PNG_SIGNATURE, 0);
  let offset = PNG_SIGNATURE.length;
  for (const chunk of kept) {
    out.set(bytes.subarray(chunk.start, chunk.end), offset);
    offset += chunk.end - chunk.start;
  }
  return out;
}

/** 浏览器侧：Blob → 清洁 Blob（新对象，原 Blob 不动）。 */
export async function cleanPngBlob(blob) {
  if (!blob || typeof blob.arrayBuffer !== 'function') {
    throw new PngCleanError('这条结果没有可读取的图片数据。');
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (!isPng(bytes)) throw new PngCleanError('这条结果不是 PNG，暂时无法导出清洁副本。');
  // 动态导入避免 png-clean.js 与深度清洁模块形成静态循环依赖。
  const { deepCleanPng } = await import('./png-deep-clean.js');
  return new Blob([await deepCleanPng(bytes)], { type: 'image/png' });
}

/** 下载文件名：`<原名>_clean.png`，原名与原图下载保持一致。 */
export function cleanFileName(result) {
  return `nai-${result?.seed ?? 'image'}_clean.png`;
}
