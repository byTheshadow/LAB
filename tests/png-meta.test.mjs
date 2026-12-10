/**
 * PNG 元数据解析（§3.4 第 16 项）。
 *
 * 用真的 PNG 字节造样本：IHDR + 各种文本块 + IDAT + IEND，
 * 压缩块用 Node 的 zlib 生成，验证我们解出来的文本与 Comment 字段。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import {
  readPngTextChunks,
  readPngMetadata,
  normalizeComment,
  textChunkMap,
  PngMetaError,
} from '../js/image/png-meta.js';
import { countPngChunks } from '../js/image/png-clean.js';

const SIGNATURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function concat(parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function chunk(type, data) {
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, data.length);
  for (let i = 0; i < 4; i += 1) head[4 + i] = type.charCodeAt(i);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, zlib.crc32(concat([head.subarray(4), data])) >>> 0);
  return concat([head, data, crc]);
}

function ihdr(width = 832, height = 1216) {
  const data = new Uint8Array(13);
  const view = new DataView(data.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  data[8] = 8; // bit depth
  data[9] = 6; // RGBA
  return chunk('IHDR', data);
}

const latin1 = (text) => Uint8Array.from(text, (char) => char.charCodeAt(0) & 0xff);
const utf8 = (text) => new TextEncoder().encode(text);

function textChunk(keyword, text) {
  return chunk('tEXt', concat([latin1(keyword), new Uint8Array([0]), latin1(text)]));
}

function ztxtChunk(keyword, text) {
  return chunk(
    'zTXt',
    concat([latin1(keyword), new Uint8Array([0, 0]), new Uint8Array(zlib.deflateSync(utf8(text)))]),
  );
}

function itxtChunk(keyword, text, { compressed = false } = {}) {
  const payload = compressed
    ? new Uint8Array(zlib.deflateSync(utf8(text)))
    : utf8(text);
  return chunk(
    'iTXt',
    concat([
      latin1(keyword),
      new Uint8Array([0, compressed ? 1 : 0, 0]), // keyword\0 flag method
      latin1(''), // language tag
      new Uint8Array([0]),
      latin1(''), // translated keyword
      new Uint8Array([0]),
      payload,
    ]),
  );
}

const COMMENT = {
  prompt: 'fur dataset, duo, very aesthetic, masterpiece, no text',
  steps: 23,
  height: 1216,
  width: 832,
  scale: 7,
  cfg_rescale: 0,
  seed: 3849102756,
  n_samples: 2,
  sampler: 'k_euler_ancestral',
  noise_schedule: 'native',
  uc: 'lowres, bad anatomy',
  v4_prompt: {
    caption: {
      base_caption: 'fur dataset, duo, very aesthetic, masterpiece, no text',
      char_captions: [{ char_caption: 'male, anthro, species:fox', centers: [{ x: 0.5, y: 0.5 }] }],
    },
  },
  v4_negative_prompt: { caption: { base_caption: 'lowres, bad anatomy', char_captions: [] } },
};

function samplePng({ comment = JSON.stringify(COMMENT) } = {}) {
  return concat([
    SIGNATURE,
    ihdr(),
    textChunk('Software', 'NovelAI'),
    textChunk('Source', 'NovelAI Diffusion V5'),
    textChunk('Description', COMMENT.prompt),
    ztxtChunk('Comment', comment),
    chunk('IDAT', new Uint8Array([1, 2, 3, 4])),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

test('读出 tEXt / zTXt 文本块', async () => {
  const chunks = await readPngTextChunks(samplePng());
  const map = textChunkMap(chunks);
  assert.equal(map.get('Software'), 'NovelAI');
  assert.equal(map.get('Source'), 'NovelAI Diffusion V5');
  assert.equal(map.get('Description'), COMMENT.prompt);
  const comment = JSON.parse(map.get('Comment'));
  assert.equal(comment.seed, 3849102756);
  assert.equal(comment.steps, 23);
  // eXIf / 像素块不应出现在结果里
  assert.equal(chunks.some((item) => item.type === 'IDAT'), false);
  assert.equal(chunks.some((item) => item.type === 'IHDR'), false);
});

test('iTXt：未压缩与压缩两种都能读', async () => {
  const png = concat([
    SIGNATURE,
    ihdr(),
    itxtChunk('Comment', 'plain text 中文', { compressed: false }),
    itxtChunk('Title', 'compressed 中文', { compressed: true }),
    chunk('IEND', new Uint8Array(0)),
  ]);
  const map = textChunkMap(await readPngTextChunks(png));
  assert.equal(map.get('Comment'), 'plain text 中文');
  assert.equal(map.get('Title'), 'compressed 中文');
});

test('readPngMetadata：一次拿到文本块、Source、Comment 与归一化字段', async () => {
  const meta = await readPngMetadata(samplePng());
  assert.equal(meta.software, 'NovelAI');
  assert.equal(meta.source, 'NovelAI Diffusion V5');
  assert.equal(meta.commentError, null);
  assert.equal(meta.fields.seed, 3849102756);
  assert.equal(meta.fields.steps, 23);
  assert.equal(meta.fields.scale, 7);
  assert.equal(meta.fields.cfgRescale, 0);
  assert.equal(meta.fields.sampler, 'k_euler_ancestral');
  assert.equal(meta.fields.noiseSchedule, 'native');
  assert.equal(meta.fields.nSamples, 2);
  assert.deepEqual([meta.fields.width, meta.fields.height], [832, 1216]);
  assert.equal(meta.fields.characterCaptions[0], 'male, anthro, species:fox');
  assert.match(meta.fields.prompt, /^fur dataset, duo/);
  assert.match(meta.fields.negative, /lowres/);
});

test('没有 Comment：字段为 null，但不抛错', async () => {
  const png = concat([SIGNATURE, ihdr(), textChunk('Software', 'NovelAI'), chunk('IEND', new Uint8Array(0))]);
  const meta = await readPngMetadata(png);
  assert.equal(meta.comment, null);
  assert.equal(meta.fields, null);
  assert.equal(meta.commentText, '');
});

test('Comment 不是 JSON：给出可读错误，不炸整张图', async () => {
  const meta = await readPngMetadata(samplePng({ comment: 'not json at all' }));
  assert.match(meta.commentError, /不是合法 JSON/);
  assert.equal(meta.comment, null);
});

test('清理过的 PNG：文本块为 0，解析结果为空', async () => {
  const png = concat([SIGNATURE, ihdr(), chunk('IDAT', new Uint8Array([9])), chunk('IEND', new Uint8Array(0))]);
  const chunks = await readPngTextChunks(png);
  assert.deepEqual(chunks, []);
  assert.equal(countPngChunks(png), 0);
});

test('非 PNG / 截断：抛可读的 PngMetaError', async () => {
  await assert.rejects(readPngTextChunks(new Uint8Array([1, 2, 3])), (error) => {
    assert.ok(error instanceof PngMetaError);
    assert.match(error.message, /不是 PNG/);
    return true;
  });

  const truncated = samplePng().subarray(0, 40);
  await assert.rejects(readPngTextChunks(truncated), (error) => {
    assert.ok(error instanceof PngMetaError);
    assert.match(error.message, /截断|IEND|IHDR/);
    return true;
  });
});

test('normalizeComment：没有 prompt 时回退 v4_prompt，没有 uc 时回退 v4_negative_prompt', () => {
  const fields = normalizeComment({
    seed: '42',
    v4_prompt: { caption: { base_caption: 'cat' } },
    v4_negative_prompt: { caption: { base_caption: 'blurry' } },
  });
  assert.equal(fields.seed, 42);
  assert.equal(fields.prompt, 'cat');
  assert.equal(fields.negative, 'blurry');
  assert.equal(fields.sampler, null);
  assert.equal(normalizeComment(null), null);
});
