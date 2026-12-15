/**
 * 「从图片导入参数」（2026-12-15）纯逻辑测试：
 * - `modelIdFromSource`：Source 文案 → 模型 id（尽力匹配 + 未接入/未知兜底 null）
 * - `leadingArtistTags` / `isArtistTag`：从 prompt 开头识别画师 tag
 * - `stripTagsFromPrompt`：挖掉勾选的外貌 tag、换占位符
 * - `resultFromPngMetadata` → `batchFromResult` → `buildRequest`：重放出的 input / 负向与图里原文逐字节一致
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { modelIdFromSource } from '../js/config/models.js';
import {
  APPEARANCE_PLACEHOLDER,
  isArtistTag,
  leadingArtistTags,
  stripTagsFromPrompt,
} from '../js/artists/parse.js';
import { batchFromResult, resultFromPngMetadata } from '../js/queue/clone.js';
import { buildRequest } from '../js/api/payload.js';

function meta({ source = 'NovelAI Diffusion V5 Curated', overrides = {} } = {}) {
  return {
    source,
    fields: {
      prompt: 'artist:foo, 1girl, red sky, very aesthetic, masterpiece, no text',
      negative: 'lowres, artistic error, bad hands',
      seed: 123456789,
      steps: 23,
      scale: 7,
      cfgRescale: 0.4,
      sampler: 'k_euler_ancestral',
      noiseSchedule: null,
      width: 832,
      height: 1216,
      nSamples: 1,
      strength: null,
      characterCaptions: [],
      ...overrides,
    },
  };
}

/* ---------- modelIdFromSource ---------- */

test('modelIdFromSource：常见 Source 文案映射到模型 id', () => {
  assert.equal(modelIdFromSource('NovelAI Diffusion V5 Curated'), 'nai-diffusion-5-curated');
  assert.equal(modelIdFromSource('NovelAI Diffusion V5'), 'nai-diffusion-5-full');
  assert.equal(modelIdFromSource('NovelAI Diffusion V5 Full Medium'), 'nai-diffusion-5-full-medium');
  assert.equal(modelIdFromSource('NovelAI Diffusion V4.5 Full'), 'nai-diffusion-4-5-full');
  assert.equal(modelIdFromSource('NovelAI Diffusion V4.5 Curated'), 'nai-diffusion-4-5-curated');
  assert.equal(modelIdFromSource('NovelAI Diffusion V4 Full'), 'nai-diffusion-4-full');
  assert.equal(modelIdFromSource('NovelAI Diffusion V4 Curated Preview'), 'nai-diffusion-4-curated-preview');
});

test('modelIdFromSource：大小写不敏感；未接入/未知返回 null', () => {
  assert.equal(modelIdFromSource('novelai diffusion v5 curated'), 'nai-diffusion-5-curated');
  assert.equal(modelIdFromSource('NovelAI Diffusion V3'), null, 'V3 未接入，不该猜');
  assert.equal(modelIdFromSource('NovelAI Diffusion Furry V3'), null, 'Furry V3 未接入');
  assert.equal(modelIdFromSource('some other tool v2'), null);
  assert.equal(modelIdFromSource(''), null);
  assert.equal(modelIdFromSource(null), null);
});

/* ---------- 画师 tag 识别 ---------- */

test('isArtistTag：artist: 前缀与 (artist) 后缀', () => {
  assert.equal(isArtistTag('artist:foo'), true);
  assert.equal(isArtistTag('ARTIST:foo'), true);
  assert.equal(isArtistTag('foo (artist)'), true);
  assert.equal(isArtistTag('foo_(artist)'), true);
  assert.equal(isArtistTag('1girl'), false);
  assert.equal(isArtistTag(''), false);
});

test('leadingArtistTags：取开头的画师 tag，遇非画师就停', () => {
  assert.deepEqual(
    leadingArtistTags('artist:foo, artist:bar, 1girl, red sky').map((t) => t.label),
    ['artist:foo', 'artist:bar'],
  );
  assert.deepEqual(
    leadingArtistTags('foo (artist), artist:bar, 1girl').map((t) => t.original),
    ['foo (artist)', 'artist:bar'],
  );
});

test('leadingArtistTags：带权重的画师 tag 也认，原文切片保留权重', () => {
  const tags = leadingArtistTags('artist:foo, {artist:bar}, 1.5::artist:baz::, 1girl');
  assert.deepEqual(tags.map((t) => t.label), ['artist:foo', 'artist:bar', 'artist:baz']);
  assert.equal(tags[1].original, '{artist:bar}');
  assert.equal(tags[2].original, '1.5::artist:baz::');
});

test('leadingArtistTags：不在开头就不取；空串返回空', () => {
  assert.deepEqual(leadingArtistTags('1girl, artist:foo'), []);
  assert.deepEqual(leadingArtistTags('masterpiece, artist:foo, 1girl'), []);
  assert.deepEqual(leadingArtistTags(''), []);
  assert.deepEqual(leadingArtistTags(null), []);
});

/* ---------- 挖空外貌 ---------- */

test('stripTagsFromPrompt：勾选的 tag 换成单个占位符，其余顺序不变', () => {
  assert.equal(
    stripTagsFromPrompt('1girl, brown hair, blue eyes, red dress', { remove: ['brown hair', 'blue eyes'] }),
    `1girl, ${APPEARANCE_PLACEHOLDER}, red dress`,
  );
  assert.equal(APPEARANCE_PLACEHOLDER, '【外貌】');
});

test('stripTagsFromPrompt：不勾 = 原样；挖第一个 / 最后一个 tag', () => {
  const text = '1girl, brown hair, red dress';
  assert.equal(stripTagsFromPrompt(text, { remove: [] }), text);
  assert.equal(stripTagsFromPrompt(text, { remove: ['1girl'] }), `${APPEARANCE_PLACEHOLDER}, brown hair, red dress`);
  assert.equal(stripTagsFromPrompt(text, { remove: ['red dress'] }), `1girl, brown hair, ${APPEARANCE_PLACEHOLDER}`);
});

test('stripTagsFromPrompt：带权重的 tag 也能按原文挖掉', () => {
  const text = '1girl, {brown hair}, red dress';
  assert.equal(
    stripTagsFromPrompt(text, { remove: ['{brown hair}'] }),
    `1girl, ${APPEARANCE_PLACEHOLDER}, red dress`,
  );
});

test('stripTagsFromPrompt：全部挖掉 = 只剩占位符', () => {
  assert.equal(stripTagsFromPrompt('a, b', { remove: ['a', 'b'] }), APPEARANCE_PLACEHOLDER);
});

/* ---------- resultFromPngMetadata → batchFromResult → buildRequest ---------- */

test('resultFromPngMetadata：字段落到快照，模型按 Source 映射', () => {
  const snapshot = resultFromPngMetadata(meta(), { fallbackModelId: 'nai-diffusion-4-full' });
  assert.equal(snapshot.model, 'nai-diffusion-5-curated');
  assert.equal(snapshot.seed, 123456789);
  assert.equal(snapshot.promptRaw, meta().fields.prompt);
  assert.equal(snapshot.negative, meta().fields.negative);
  assert.equal(snapshot.params.qualityPresetId, 'none');
  assert.equal(snapshot.params.ucPresetId, 'none');
  assert.equal(snapshot.params.cfg_rescale, 0.4);
  assert.equal(snapshot.params.width, 832);
  assert.equal(snapshot.promptPrefix, '');
});

test('resultFromPngMetadata：Source 未知 → 用 fallback；V3 → 也用 fallback', () => {
  assert.equal(
    resultFromPngMetadata(meta({ source: 'FooBar' }), { fallbackModelId: 'nai-diffusion-4-full' }).model,
    'nai-diffusion-4-full',
  );
  assert.equal(
    resultFromPngMetadata(meta({ source: 'NovelAI Diffusion V3' }), { fallbackModelId: 'nai-diffusion-4-full' }).model,
    'nai-diffusion-4-full',
  );
});

test('resultFromPngMetadata：没有 seed → seed null（调用方走 copy）', () => {
  const snapshot = resultFromPngMetadata(meta({ overrides: { seed: null } }), { fallbackModelId: 'nai-diffusion-4-full' });
  assert.equal(snapshot.seed, null);
});

test('导入→复跑：重放出的 input 与负向和图里原文逐字节一致（不二次拼词）', () => {
  const source = meta();
  const draft = batchFromResult(resultFromPngMetadata(source, { fallbackModelId: 'nai-diffusion-4-full' }), {
    mode: 'replay',
  });

  assert.equal(draft.shared.model, 'nai-diffusion-5-curated');
  assert.equal(draft.shared.seedMode, 'fixed');
  assert.equal(draft.shared.seed, 123456789);
  assert.equal(draft.shared.qualityPresetId, 'none');
  assert.equal(draft.shared.ucPresetId, 'none');
  assert.equal(draft.shared.promptPrefix, '');
  assert.equal(draft.shared.samplesPerRequest, 1);
  assert.equal(draft.shared.cfgRescale, 0.4);
  assert.equal(draft.shared.width, 832);
  assert.equal(draft.shared.height, 1216);
  assert.equal(draft.shared.steps, 23);
  assert.equal(draft.shared.scale, 7);
  assert.equal(draft.shared.sampler, 'k_euler_ancestral');
  assert.equal(draft.groups[0].prompt, source.fields.prompt);
  assert.equal(draft.groups[0].negative, source.fields.negative);

  const request = buildRequest({
    batch: draft,
    group: draft.groups[0],
    task: { id: 't1', groupId: draft.groups[0].id, seed: 123456789, samples: 1 },
    lib: {},
  });
  assert.equal(request.input, source.fields.prompt, '正向必须原样，质量词不能拼两遍');
  assert.equal(request.parameters.negative_prompt, source.fields.negative, '负向必须原样，UC 不能拼两遍');
});

test('导入：Furry 的 prompt（以 fur dataset 开头）→ modelMode furry，且不重复加标签', () => {
  const source = meta({
    overrides: { prompt: 'fur dataset, artist:foo, cat, very aesthetic, masterpiece, no text' },
  });
  const draft = batchFromResult(resultFromPngMetadata(source, { fallbackModelId: 'nai-diffusion-4-full' }), {
    mode: 'replay',
  });
  assert.equal(draft.shared.modelMode, 'furry');

  const request = buildRequest({
    batch: draft,
    group: draft.groups[0],
    task: { id: 't1', groupId: draft.groups[0].id, seed: 123456789, samples: 1 },
    lib: {},
  });
  assert.equal(request.input, source.fields.prompt, 'furry 前缀已在原文里，不能再加一个');
});

test('导入：seed 缺失时用 copy（随机 seed），负向仍原样', () => {
  const source = meta({ overrides: { seed: null } });
  const draft = batchFromResult(resultFromPngMetadata(source, { fallbackModelId: 'nai-diffusion-4-full' }), {
    mode: 'copy',
  });
  assert.equal(draft.shared.seedMode, 'random');
  assert.equal(draft.shared.seed, null);
  assert.equal(draft.groups[0].negative, source.fields.negative);
});
