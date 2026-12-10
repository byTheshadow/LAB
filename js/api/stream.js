/**
 * 流式响应解析：4 字节大端长度 + MessagePack 对象，连续帧。
 *
 * 响应不是 SSE，是裸二进制。没有 Content-Length，只能边读边切。
 * 单帧格式：[4 字节长度 N][N 字节 messagepack]
 *
 * 对外只暴露两类东西：
 * - FrameDecoder：纯字节切帧（可单测，不碰流）；
 * - consumeImageStream：把 ReadableStream 读到底，回调中间帧，返回最终图。
 */

import { decode as decodeMsgpack } from './msgpack.js';

const MAX_FRAME_BYTES = 64 * 1024 * 1024;

export class StreamError extends Error {
  constructor(message, { kind = 'stream', code = null, event = null } = {}) {
    super(message);
    this.name = 'StreamError';
    this.kind = kind;
    this.code = code;
    this.event = event;
  }
}

function toBytes(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  throw new TypeError('流 chunk 不是 Uint8Array');
}

/** 纯字节切帧器：能吃任意切分，包括长度头跨 chunk。 */
export class FrameDecoder {
  constructor() {
    /** @type {Uint8Array} */
    this.buffer = new Uint8Array(0);
  }

  /** 还没切出去的字节数。 */
  get pending() {
    return this.buffer.length;
  }

  /**
   * 喂一段字节，返回其中完整的帧（可能 0 个或多个）。
   * @param {Uint8Array|ArrayBuffer} chunk
   * @returns {Uint8Array[]}
   */
  push(chunk) {
    const incoming = toBytes(chunk);
    if (incoming.length === 0) return [];

    if (this.buffer.length === 0) {
      this.buffer = incoming.slice();
    } else {
      const merged = new Uint8Array(this.buffer.length + incoming.length);
      merged.set(this.buffer, 0);
      merged.set(incoming, this.buffer.length);
      this.buffer = merged;
    }

    const frames = [];
    let offset = 0;
    while (this.buffer.length - offset >= 4) {
      const view = new DataView(this.buffer.buffer, this.buffer.byteOffset + offset, 4);
      const length = view.getUint32(0, false);
      if (length === 0) throw new StreamError('收到长度为 0 的帧', { kind: 'stream' });
      if (length > MAX_FRAME_BYTES) {
        throw new StreamError(`单帧过大（${length} 字节）`, { kind: 'stream' });
      }
      if (this.buffer.length - offset - 4 < length) break;
      const start = offset + 4;
      frames.push(this.buffer.subarray(start, start + length));
      offset = start + length;
    }

    this.buffer = offset >= this.buffer.length ? new Uint8Array(0) : this.buffer.subarray(offset).slice();
    return frames;
  }
}

/** 按魔数判断最终图的 MIME。 */
export function sniffImageMime(bytes) {
  if (!bytes || bytes.length < 12) return 'application/octet-stream';
  const b = bytes;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  ) {
    return 'image/webp';
  }
  return 'application/octet-stream';
}

function abortError() {
  const err = new Error('请求已取消');
  err.name = 'AbortError';
  return err;
}

/**
 * 读完整条流。
 *
 * 一次请求可以要 1–4 张（`n_samples`）：官方按 `samp_ix` 逐张给 final，
 * 全部 sample 到齐才算完成（`p.every(Boolean)`）。所以这里收的是**一组** final。
 *
 * @param {ReadableStream<Uint8Array>} stream
 * @param {{
 *   onEvent?: (event: object) => void,
 *   signal?: AbortSignal,
 *   decode?: (bytes: Uint8Array) => any,
 *   expectedSamples?: number,
 * }} [options]
 * @returns {Promise<{
 *   events: object[],
 *   final: { bytes: Uint8Array, mime: string, sampIx: number, genId: string|null, stepIx: number|null },
 *   images: Array<{ bytes: Uint8Array, mime: string, sampIx: number, genId: string|null, stepIx: number|null }>,
 * }>}
 */
export async function consumeImageStream(stream, options = {}) {
  const { onEvent = () => {}, signal, decode = decodeMsgpack, expectedSamples = 0 } = options;
  if (!stream || typeof stream.getReader !== 'function') {
    throw new StreamError('响应没有可读的流', { kind: 'stream' });
  }

  const reader = stream.getReader();
  const frames = new FrameDecoder();
  const events = [];
  /** @type {Map<number, object>} 按 samp_ix 收，避免中间帧/乱序覆盖 */
  const finals = new Map();
  let genId = null;

  const handleEvent = (event) => {
    if (!event || typeof event !== 'object') {
      throw new StreamError('收到无法识别的帧（不是 map）', { kind: 'stream' });
    }
    const type = event.event_type;
    if (type === 'error') {
      const message = typeof event.message === 'string' ? event.message : '上游返回错误事件';
      throw new StreamError(message, { kind: 'upstream', code: event.code ?? null, event });
    }
    if (type === 'final') {
      const bytes = event.image;
      if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
        throw new StreamError('final 帧没有图片数据', { kind: 'stream', event });
      }
      const sampIx = Number(event.samp_ix ?? 0);
      const record = {
        bytes,
        mime: sniffImageMime(bytes),
        sampIx,
        genId: typeof event.gen_id === 'string' ? event.gen_id : genId,
        stepIx: event.step_ix ?? null,
      };
      finals.set(sampIx, record);
      if (record.genId) genId = record.genId;
    } else if (typeof event.gen_id === 'string') {
      genId = event.gen_id;
    }
    events.push(event);
    onEvent(event);
  };

  try {
    while (true) {
      if (signal?.aborted) throw abortError();
      const { done, value } = await reader.read();
      if (done) break;
      for (const frame of frames.push(value)) {
        let event;
        try {
          event = decode(frame);
        } catch (error) {
          throw new StreamError(`帧解码失败：${error.message}`, { kind: 'stream' });
        }
        handleEvent(event);
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      /* 已关闭 */
    }
  }

  if (frames.pending > 0) {
    throw new StreamError(`流被截断，还剩 ${frames.pending} 字节无法成帧`, { kind: 'stream' });
  }
  if (finals.size === 0) {
    throw new StreamError('流结束但没有收到 final 图', { kind: 'stream', code: 'NO_FINAL' });
  }

  const images = [...finals.values()].sort((a, b) => a.sampIx - b.sampIx);
  const expected = Math.max(0, Number(expectedSamples) || 0);
  if (expected > 0 && images.length < expected) {
    throw new StreamError(`只收到 ${images.length}/${expected} 张 final 图`, {
      kind: 'stream',
      code: 'FEWER_SAMPLES',
    });
  }
  return { events, final: images[0], images };
}
