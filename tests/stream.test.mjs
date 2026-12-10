import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FrameDecoder,
  consumeImageStream,
  sniffImageMime,
  StreamError,
} from '../js/api/stream.js';

/* ---------- 测试用的最小 MessagePack 编码器（不引第三方） ---------- */

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encode(value) {
  if (value === null || value === undefined) return new Uint8Array([0xc0]);
  if (value === true) return new Uint8Array([0xc3]);
  if (value === false) return new Uint8Array([0xc2]);
  if (typeof value === 'number') {
    if (Number.isInteger(value)) {
      if (value >= 0 && value <= 0x7f) return new Uint8Array([value]);
      if (value >= -32 && value < 0) return new Uint8Array([0x100 + value]);
      if (value >= 0 && value <= 0xff) return new Uint8Array([0xcc, value]);
      const buf = new Uint8Array(5);
      buf[0] = 0xce;
      new DataView(buf.buffer).setUint32(1, value);
      return buf;
    }
    const buf = new Uint8Array(9);
    buf[0] = 0xcb;
    new DataView(buf.buffer).setFloat64(1, value);
    return buf;
  }
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    if (bytes.length <= 31) return concat([new Uint8Array([0xa0 | bytes.length]), bytes]);
    return concat([new Uint8Array([0xd9, bytes.length]), bytes]);
  }
  if (value instanceof Uint8Array) {
    return concat([new Uint8Array([0xc4, value.length]), value]);
  }
  if (Array.isArray(value)) {
    return concat([new Uint8Array([0x90 | value.length]), ...value.map(encode)]);
  }
  const entries = Object.entries(value).filter(([, v]) => v !== undefined);
  return concat([
    new Uint8Array([0x80 | entries.length]),
    ...entries.flatMap(([k, v]) => [encode(k), encode(v)]),
  ]);
}

function frame(value) {
  const body = encode(value);
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, body.length);
  return concat([header, body]);
}

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 1]);

/* ---------- FrameDecoder ---------- */

test('FrameDecoder：一个 chunk 多个帧', () => {
  const decoder = new FrameDecoder();
  const frames = decoder.push(concat([frame({ a: 1 }), frame({ b: 2 })]));
  assert.equal(frames.length, 2);
  assert.equal(decoder.pending, 0);
});

test('FrameDecoder：半个帧要等下一块', () => {
  const decoder = new FrameDecoder();
  const bytes = frame({ hello: 'world' });
  const first = decoder.push(bytes.subarray(0, 5));
  assert.equal(first.length, 0);
  assert.equal(decoder.pending, 5);
  const rest = decoder.push(bytes.subarray(5));
  assert.equal(rest.length, 1);
  assert.equal(decoder.pending, 0);
});

test('FrameDecoder：长度头跨 chunk', () => {
  const decoder = new FrameDecoder();
  const bytes = frame({ a: 1 });
  assert.equal(decoder.push(bytes.subarray(0, 2)).length, 0);
  assert.equal(decoder.push(bytes.subarray(2)).length, 1);
});

test('FrameDecoder：逐字节喂', () => {
  const decoder = new FrameDecoder();
  const bytes = concat([frame({ a: 1 }), frame({ b: 2 })]);
  let count = 0;
  for (let i = 0; i < bytes.length; i += 1) count += decoder.push(bytes.subarray(i, i + 1)).length;
  assert.equal(count, 2);
  assert.equal(decoder.pending, 0);
});

test('FrameDecoder：长度为 0 报错', () => {
  const decoder = new FrameDecoder();
  assert.throws(() => decoder.push(new Uint8Array([0, 0, 0, 0])), StreamError);
});

/* ---------- consumeImageStream ---------- */

test('consumeImageStream：中间帧 + final，跨 chunk 切分', async () => {
  const bytes = concat([
    frame({ event_type: 'intermediate', image: PNG, step_ix: 3, samp_ix: 0, gen_id: 'g1' }),
    frame({ event_type: 'intermediate', image: PNG, step_ix: 9, samp_ix: 0, gen_id: 'g1' }),
    frame({ event_type: 'final', image: PNG, step_ix: 23, samp_ix: 0, gen_id: 'g1' }),
  ]);
  const events = [];
  const result = await consumeImageStream(streamOf([bytes.subarray(0, 7), bytes.subarray(7, 41), bytes.subarray(41)]), {
    onEvent: (event) => events.push(event.event_type),
  });
  assert.deepEqual(events, ['intermediate', 'intermediate', 'final']);
  assert.equal(result.final.mime, 'image/png');
  assert.equal(result.final.genId, 'g1');
  assert.equal(result.final.stepIx, 23);
  assert.equal(result.events.length, 3);
});

test('consumeImageStream：一个 chunk 里多帧', async () => {
  const bytes = concat([frame({ event_type: 'final', image: WEBP, gen_id: 'w' })]);
  const result = await consumeImageStream(streamOf([bytes]));
  assert.equal(result.final.mime, 'image/webp');
});

test('consumeImageStream：error 事件立即失败', async () => {
  const bytes = concat([frame({ event_type: 'error', code: 500, message: 'boom' })]);
  await assert.rejects(consumeImageStream(streamOf([bytes])), (error) => {
    assert.ok(error instanceof StreamError);
    assert.equal(error.kind, 'upstream');
    assert.equal(error.code, 500);
    return true;
  });
});

test('consumeImageStream：流结束没有 final', async () => {
  const bytes = frame({ event_type: 'intermediate', image: PNG, step_ix: 1 });
  await assert.rejects(consumeImageStream(streamOf([bytes])), /没有收到 final/);
});

test('consumeImageStream：剩余半个帧 = 截断', async () => {
  const bytes = concat([frame({ event_type: 'final', image: PNG }), new Uint8Array([0, 0, 0, 9, 1])]);
  await assert.rejects(consumeImageStream(streamOf([bytes])), /截断/);
});

test('consumeImageStream：已取消的信号直接拒绝', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(consumeImageStream(streamOf([]), { signal: controller.signal }), /取消/);
});

test('consumeImageStream：非法 map 帧报错', async () => {
  const body = encode('not a map');
  const header = new Uint8Array(4);
  new DataView(header.buffer).setUint32(0, body.length);
  await assert.rejects(consumeImageStream(streamOf([concat([header, body])])), /不是 map/);
});

test('sniffImageMime：PNG / WebP / 未知', () => {
  assert.equal(sniffImageMime(PNG), 'image/png');
  assert.equal(sniffImageMime(WEBP), 'image/webp');
  assert.equal(sniffImageMime(new Uint8Array([1, 2, 3])), 'application/octet-stream');
});

/* ---------- 一次请求多张（n_samples） ---------- */

test('多张：按 samp_ix 收全，images 排序，final 仍是第一张', async () => {
  const chunks = [
    concat([
      frame({ event_type: 'intermediate', image: PNG, samp_ix: 0, step_ix: 6, gen_id: 'g1' }),
      frame({ event_type: 'final', image: PNG, samp_ix: 0, gen_id: 'g1' }),
    ]),
    frame({ event_type: 'final', image: WEBP, samp_ix: 1, gen_id: 'g1' }),
  ];
  const result = await consumeImageStream(streamOf(chunks), { expectedSamples: 2 });
  assert.equal(result.images.length, 2);
  assert.deepEqual(result.images.map((item) => item.sampIx), [0, 1]);
  assert.equal(result.images[0].mime, 'image/png');
  assert.equal(result.images[1].mime, 'image/webp');
  assert.equal(result.final, result.images[0]);
});

test('多张乱序到达：按 samp_ix 排序，不按到达顺序', async () => {
  const chunks = [
    frame({ event_type: 'final', image: WEBP, samp_ix: 2, gen_id: 'g2' }),
    frame({ event_type: 'final', image: PNG, samp_ix: 0, gen_id: 'g2' }),
    frame({ event_type: 'final', image: PNG, samp_ix: 1, gen_id: 'g2' }),
  ];
  const result = await consumeImageStream(streamOf(chunks), { expectedSamples: 3 });
  assert.deepEqual(result.images.map((item) => item.sampIx), [0, 1, 2]);
});

test('多张不够：期望 3 张只收到 2 张 → FEWER_SAMPLES', async () => {
  const chunks = [
    frame({ event_type: 'final', image: PNG, samp_ix: 0 }),
    frame({ event_type: 'final', image: PNG, samp_ix: 1 }),
  ];
  await assert.rejects(
    consumeImageStream(streamOf(chunks), { expectedSamples: 3 }),
    (error) => {
      assert.ok(error instanceof StreamError);
      assert.equal(error.code, 'FEWER_SAMPLES');
      assert.match(error.message, /2\/3/);
      return true;
    },
  );
});
