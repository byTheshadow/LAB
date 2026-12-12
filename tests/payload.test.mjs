import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRequest,
  composeCharacters,
  composeNegativeText,
  composePositiveText,
  appendQualitySuffix,
  PayloadError,
} from '../js/api/payload.js';
import { getModel, defaultSharedFor } from '../js/config/models.js';

const LIB = {
  characters: [
    { id: 'c1', name: '凛', bodyTags: ['1girl', 'short hair'], defaultNegative: 'bad hands' },
    { id: 'c2', name: '空', bodyTags: [] },
  ],
  wardrobes: [{ id: 'w1', name: '冬装', tags: ['winter coat', 'scarf'] }],
  fragments: [{ id: 'f1', name: '微笑', tags: ['smile'] }],
};

function makeBatch(modelId, overrides = {}) {
  return {
    id: 'b1',
    name: 'test',
    shared: { ...defaultSharedFor(modelId), ...overrides },
  };
}

function makeGroup(overrides = {}) {
  return {
    id: 'g1',
    prompt: 'rainy street, bookstore',
    negative: 'blurry',
    count: 1,
    artistMode: 'manual',
    artistText: '',
    characterSlots: [],
    ...overrides,
  };
}

function makeTask(overrides = {}) {
  return { id: 't1', groupId: 'g1', index: 0, seed: 123456789, artistText: '', ...overrides };
}

test('appendQualitySuffix：普通追加', () => {
  assert.equal(appendQualitySuffix('1girl', 'best quality'), '1girl, best quality');
  assert.equal(appendQualitySuffix('', 'best quality'), 'best quality');
  assert.equal(appendQualitySuffix('1girl,', 'best quality'), '1girl, best quality');
});

test('appendQualitySuffix：插在 Text: 块之前', () => {
  assert.equal(
    appendQualitySuffix('1girl, Text: hello', 'very aesthetic'),
    '1girl, very aesthetic, Text: hello',
  );
  assert.equal(
    appendQualitySuffix('1girl, teXt: ホテル', 'very aesthetic'),
    '1girl, very aesthetic, teXt: ホテル',
  );
  assert.equal(appendQualitySuffix('Text: hello', 'very aesthetic'), 'very aesthetic, Text: hello');
});

test('V5 Curated：质量后缀、无 noise_schedule、straight_alpha', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-curated'), group: makeGroup(), task: makeTask(), lib: LIB });
  const p = payload.parameters;
  assert.equal(payload.input, 'rainy street, bookstore, very aesthetic, masterpiece, no text');
  assert.equal(p.v4_prompt.caption.base_caption, payload.input);
  assert.equal(p.noise_schedule, undefined);
  assert.equal(p.straight_alpha, true);
  assert.equal(p.params_version, 4);
  assert.equal(p.n_samples, 1);
  assert.equal(p.qualityPresetId, 'standard');
  assert.equal(p.ucPresetId, 'heavy');
  assert.equal(p.stream, 'msgpack');
  assert.equal(p.image_format, 'png');
  assert.equal(p.legacy_uc, false);
  assert.equal(p.tag_hint_transparent_background, undefined);
});

test('V5 Full：Full 系负向加 nsfw 前缀', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full'), group: makeGroup(), task: makeTask(), lib: LIB });
  const p = payload.parameters;
  assert.ok(p.negative_prompt.startsWith('nsfw, lowres, artistic error'));
  assert.equal(p.v4_negative_prompt.caption.base_caption, p.negative_prompt);
});

test('正向含 nsfw 时不加 nsfw 前缀（不区分大小写）', () => {
  const group = makeGroup({ prompt: 'NSFW, 1girl' });
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full'), group, task: makeTask(), lib: LIB });
  assert.ok(!payload.parameters.negative_prompt.startsWith('nsfw'));
});

test('Curated 模型永不加 nsfw 前缀', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-4-5-curated'), group: makeGroup(), task: makeTask(), lib: LIB });
  assert.ok(!payload.parameters.negative_prompt.startsWith('nsfw'));
  assert.ok(payload.parameters.negative_prompt.startsWith('blurry, lowres, upscaled'));
});

test('UC none 时负向只保留用户文本', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-full', { ucPresetId: 'none' }),
    group: makeGroup(),
    task: makeTask(),
    lib: LIB,
  });
  assert.equal(payload.parameters.negative_prompt, 'blurry');
});

test('用户负向为空时负向等于 UC 前缀', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated'),
    group: makeGroup({ negative: '' }),
    task: makeTask(),
    lib: LIB,
  });
  assert.ok(payload.parameters.negative_prompt.startsWith('lowres, artistic error'));
  assert.ok(!payload.parameters.negative_prompt.endsWith(', '));
});

test('V4 Full：legacy_uc=true、发 noise_schedule、V4 质量词', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-4-full'), group: makeGroup(), task: makeTask(), lib: LIB });
  const p = payload.parameters;
  assert.equal(p.legacy_uc, true);
  assert.equal(p.noise_schedule, 'karras');
  assert.equal(p.straight_alpha, undefined);
  assert.ok(payload.input.endsWith('no text, best quality, very aesthetic, absurdres'));
  assert.equal(p.v4_negative_prompt.legacy_uc, true);
  assert.ok(p.negative_prompt.startsWith('nsfw, blurry, lowres, error'));
});

test('V4.5 Full：legacy_uc=false、发 noise_schedule', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-4-5-full'), group: makeGroup(), task: makeTask(), lib: LIB });
  const p = payload.parameters;
  assert.equal(p.legacy_uc, false);
  assert.equal(p.noise_schedule, 'karras');
  assert.ok(p.negative_prompt.startsWith('nsfw, lowres, artistic error'));
});

test('V5 透明背景：透明词在质量词之前，并带 hint', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { transparent: true }),
    group: makeGroup(),
    task: makeTask(),
    lib: LIB,
  });
  const p = payload.parameters;
  assert.equal(
    payload.input,
    'rainy street, bookstore, transparent background, very aesthetic, masterpiece, no text',
  );
  assert.equal(p.tag_hint_transparent_background, true);
});

test('非 V5 透明开关不生效、不发 hint', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-4-5-full', { transparent: true }),
    group: makeGroup(),
    task: makeTask(),
    lib: LIB,
  });
  assert.ok(!payload.input.includes('transparent background'));
  assert.equal(payload.parameters.tag_hint_transparent_background, undefined);
});

test('画师串作为前缀插入，不改正文', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated'),
    group: makeGroup({ artistText: 'artist:foo, artist:bar' }),
    task: makeTask(),
    lib: LIB,
  });
  assert.ok(payload.input.startsWith('artist:foo, artist:bar, rainy street, bookstore'));
});

test('任务级画师串覆盖组级', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated'),
    group: makeGroup({ artistText: 'group-artist' }),
    task: makeTask({ artistText: 'task-artist' }),
    lib: LIB,
  });
  assert.ok(payload.input.startsWith('task-artist, rainy street'));
});

test('角色：本体 → 衣柜 → 固定标签，带坐标', () => {
  const group = makeGroup({
    characterSlots: [
      { characterId: 'c1', wardrobeIds: ['w1'], fragmentIds: ['f1'], x: 0.3, y: 0.7 },
    ],
  });
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full'), group, task: makeTask(), lib: LIB });
  const p = payload.parameters;
  assert.equal(p.characterPrompts.length, 1);
  assert.equal(p.characterPrompts[0].prompt, '1girl, short hair, winter coat, scarf, smile');
  assert.equal(p.characterPrompts[0].uc, 'bad hands');
  assert.deepEqual(p.characterPrompts[0].center, { x: 0.3, y: 0.7 });
  assert.equal(p.use_coords, true);
  assert.deepEqual(p.v4_prompt.caption.char_captions, [
    { char_caption: '1girl, short hair, winter coat, scarf, smile', centers: [{ x: 0.3, y: 0.7 }] },
  ]);
  assert.deepEqual(p.v4_negative_prompt.caption.char_captions, [
    { char_caption: 'bad hands', centers: [{ x: 0.3, y: 0.7 }] },
  ]);
});

test('角色请求优先使用任务里的随机衣柜快照', () => {
  const group = makeGroup({
    characterSlots: [
      { characterId: 'c1', wardrobeIds: ['w1'], fragmentIds: [] },
    ],
  });
  const task = makeTask({
    characterSlots: [
      { characterId: 'c1', wardrobeIds: [], fragmentIds: [], wardrobeSource: 'random:missing' },
    ],
  });
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full'), group, task, lib: LIB });
  assert.equal(payload.parameters.characterPrompts[0].prompt, '1girl, short hair');
});

test('角色：没给坐标时 use_coords=false、中心 0.5', () => {
  const group = makeGroup({ characterSlots: [{ characterId: 'c1', wardrobeIds: [], fragmentIds: [] }] });
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full'), group, task: makeTask(), lib: LIB });
  assert.equal(payload.parameters.use_coords, false);
  assert.deepEqual(payload.parameters.characterPrompts[0].center, { x: 0.5, y: 0.5 });
});

test('没有角色时仍然发送空结构', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-curated'), group: makeGroup(), task: makeTask(), lib: LIB });
  assert.deepEqual(payload.parameters.characterPrompts, []);
  assert.deepEqual(payload.parameters.v4_prompt.caption.char_captions, []);
  assert.deepEqual(payload.parameters.v4_negative_prompt.caption.char_captions, []);
});

test('V5 Full Medium：固定 14 步（由默认值带入）', () => {
  const payload = buildRequest({ batch: makeBatch('nai-diffusion-5-full-medium'), group: makeGroup(), task: makeTask(), lib: LIB });
  assert.equal(payload.parameters.steps, 14);
  assert.equal(payload.parameters.sampler, 'k_euler_ancestral');
});

test('共享参数校验：尺寸 / 步数 / 采样器 / 档位', () => {
  const bad = makeBatch('nai-diffusion-5-curated', {
    width: 100,
    steps: 0,
    sampler: 'nope',
    qualityPresetId: 'light',
    ucPresetId: 'nope',
  });
  assert.throws(
    () => buildRequest({ batch: bad, group: makeGroup(), task: makeTask(), lib: LIB }),
    (error) => {
      assert.ok(error instanceof PayloadError);
      assert.ok(error.details.length >= 4);
      return true;
    },
  );
});

test('V4.5 Full 不支持 light 质量档', () => {
  const batch = makeBatch('nai-diffusion-4-5-full', { qualityPresetId: 'light' });
  assert.throws(() => buildRequest({ batch, group: makeGroup(), task: makeTask(), lib: LIB }), PayloadError);
});

test('V3 未接入时拒绝构造', () => {
  assert.throws(
    () => buildRequest({ batch: makeBatch('nai-diffusion-3'), group: makeGroup(), task: makeTask(), lib: LIB }),
    /未接入/,
  );
});

test('seed 越界拒绝', () => {
  assert.throws(
    () => buildRequest({ batch: makeBatch('nai-diffusion-5-curated'), group: makeGroup(), task: makeTask({ seed: -1 }), lib: LIB }),
    PayloadError,
  );
  assert.throws(
    () => buildRequest({ batch: makeBatch('nai-diffusion-5-curated'), group: makeGroup(), task: makeTask({ seed: 4294967296 }), lib: LIB }),
    PayloadError,
  );
});

test('角色上限：V4 系最多 6 个', () => {
  const slots = Array.from({ length: 7 }, () => ({ characterId: 'c1' }));
  assert.throws(
    () => buildRequest({ batch: makeBatch('nai-diffusion-4-full'), group: makeGroup({ characterSlots: slots }), task: makeTask(), lib: LIB }),
    /最多 6 个角色/,
  );
});

test('composeCharacters 忽略未知角色 / 空标签', () => {
  const chars = composeCharacters(
    [
      { characterId: 'missing' },
      { characterId: 'c2' },
      { characterId: 'c1', enabled: false },
    ],
    LIB,
  );
  assert.deepEqual(chars, []);
});

test('composePositiveText / composeNegativeText 纯函数', () => {
  const model = getModel('nai-diffusion-5-full');
  assert.equal(
    composePositiveText({ model, artistText: 'a', prompt: 'b', qualityPresetId: 'standard', transparent: false }),
    'a, b, very aesthetic, masterpiece, no text',
  );
  assert.equal(
    composeNegativeText({ model, ucPresetId: 'none', negative: '', positiveText: 'x' }),
    '',
  );
});
