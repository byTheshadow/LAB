/**
 * 全局正向词（问题 2）：批次级一段共用正向内容，拼在画师串之前、本组 prompt 之前。
 *
 * 顺序（2026-12-11 用户拍板，覆盖任务单默认建议）：
 *   `[fur dataset, ][全局正向词, ][画师串, ]组 prompt[, transparent background], 质量后缀`
 *
 * 最要紧的一条是**回归保护**：全局词为空时请求体必须与没有这个功能时逐字节相同。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRequest,
  composePositiveText,
  normalizePromptPrefix,
  PayloadError,
} from '../js/api/payload.js';
import { defaultSharedFor, getModel, MODEL_MODES } from '../js/config/models.js';
import { batchFromResult } from '../js/queue/clone.js';

function makeBatch(modelId, overrides = {}) {
  return { id: 'b1', name: 'test', shared: { ...defaultSharedFor(modelId), ...overrides } };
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

const QUALITY_V5 = 'very aesthetic, masterpiece, no text';

test('defaultSharedFor：每个模型都带 promptPrefix，且默认空串', () => {
  for (const id of ['nai-diffusion-5-full', 'nai-diffusion-5-curated', 'nai-diffusion-4-5-full', 'nai-diffusion-4-full']) {
    assert.equal(defaultSharedFor(id).promptPrefix, '', id);
  }
});

test('回归：空 / 缺字段 / 全空白的全局词 → 请求体逐字节相同', () => {
  const model = 'nai-diffusion-5-curated';
  const base = buildRequest({ batch: makeBatch(model), group: makeGroup(), task: makeTask(), lib: {} });

  const withoutField = makeBatch(model);
  delete withoutField.shared.promptPrefix; // 旧批次里根本没这个字段
  const old = buildRequest({ batch: withoutField, group: makeGroup(), task: makeTask(), lib: {} });

  const emptyString = buildRequest({
    batch: makeBatch(model, { promptPrefix: '' }),
    group: makeGroup(),
    task: makeTask(),
    lib: {},
  });

  const blanks = buildRequest({
    batch: makeBatch(model, { promptPrefix: '   \n , ,  ' }),
    group: makeGroup(),
    task: makeTask(),
    lib: {},
  });

  assert.equal(JSON.stringify(old), JSON.stringify(base));
  assert.equal(JSON.stringify(emptyString), JSON.stringify(base));
  assert.equal(JSON.stringify(blanks), JSON.stringify(base), '只有空白与逗号 = 空');
  assert.ok(!('promptPrefix' in base));
  assert.ok(!('promptPrefix' in base.parameters), '全局词不进 parameters');
});

test('非空：顺序是 全局词 → 画师串 → 组 prompt → 质量词', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style' }),
    group: makeGroup({ artistText: 'artist:foo' }),
    task: makeTask({ artistText: 'artist:foo' }),
    lib: {},
  });
  assert.equal(payload.input, `global style, artist:foo, rainy street, bookstore, ${QUALITY_V5}`);
  assert.equal(payload.parameters.v4_prompt.caption.base_caption, payload.input);
});

test('非空 + 没有画师串：全局词紧贴组 prompt，不出现空段', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style' }),
    group: makeGroup({ artistMode: 'none' }),
    task: makeTask(),
    lib: {},
  });
  assert.equal(payload.input, `global style, rainy street, bookstore, ${QUALITY_V5}`);
});

test('只有全局词（组 prompt 为空）：不产生尾逗号', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style' }),
    group: makeGroup({ prompt: '' }),
    task: makeTask(),
    lib: {},
  });
  assert.equal(payload.input, `global style, ${QUALITY_V5}`);
  assert.ok(!payload.input.includes(',,'));
});

test('Furry：dataset 标签仍在最前，全局词次之', () => {
  assert.ok(MODEL_MODES.includes('furry'));
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style', modelMode: 'furry' }),
    group: makeGroup({ artistText: 'artist:foo' }),
    task: makeTask({ artistText: 'artist:foo' }),
    lib: {},
  });
  assert.equal(payload.input, `fur dataset, global style, artist:foo, rainy street, bookstore, ${QUALITY_V5}`);
});

test('Furry：组 prompt 自己以 fur dataset 开头时不重复加，全局词仍在它后面', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style', modelMode: 'furry' }),
    group: makeGroup({ prompt: 'fur dataset, cat' }),
    task: makeTask(),
    lib: {},
  });
  assert.equal(payload.input, `global style, fur dataset, cat, ${QUALITY_V5}`);
});

test('Furry：画师串自己以 dataset 标签开头时也不重复加（任一段开头写过就算已声明）', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style', modelMode: 'furry' }),
    group: makeGroup({ artistText: 'fur dataset, artist:foo' }),
    task: makeTask({ artistText: 'fur dataset, artist:foo' }),
    lib: {},
  });
  assert.equal(payload.input, `global style, fur dataset, artist:foo, rainy street, bookstore, ${QUALITY_V5}`);
  assert.equal(payload.input.match(/fur dataset/gi).length, 1);
});

test('透明背景：全局词在前，transparent background 仍在质量词之前', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style', transparent: true }),
    group: makeGroup(),
    task: makeTask(),
    lib: {},
  });
  assert.equal(
    payload.input,
    `global style, rainy street, bookstore, transparent background, ${QUALITY_V5}`,
  );
  assert.equal(payload.parameters.tag_hint_transparent_background, true);
});

test('质量档 none：全局词之后直接结束，没有多余逗号', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style', qualityPresetId: 'none' }),
    group: makeGroup(),
    task: makeTask(),
    lib: {},
  });
  assert.equal(payload.input, 'global style, rainy street, bookstore');
  assert.ok(!payload.input.endsWith(','));
});

test('V4.5 family 的质量词照旧由 family 决定（全局词不影响）', () => {
  const payload = buildRequest({
    batch: makeBatch('nai-diffusion-4-5-full', { promptPrefix: 'global style' }),
    group: makeGroup(),
    task: makeTask(),
    lib: {},
  });
  assert.ok(payload.input.startsWith('global style, rainy street, bookstore, '));
  assert.ok(payload.input.endsWith('very aesthetic, masterpiece, no text'));
});

test('normalizePromptPrefix：只吃首尾空白与逗号，不动中间', () => {
  assert.equal(normalizePromptPrefix('  global  '), 'global');
  assert.equal(normalizePromptPrefix('global, '), 'global');
  assert.equal(normalizePromptPrefix(' , global , '), 'global');
  assert.equal(normalizePromptPrefix('global, style'), 'global, style');
  assert.equal(normalizePromptPrefix(null), '');
  assert.equal(normalizePromptPrefix(undefined), '');
  assert.equal(normalizePromptPrefix(',,'), '');
});

test('composePositiveText 纯函数：带 / 不带全局词', () => {
  const model = getModel('nai-diffusion-5-full');
  assert.equal(
    composePositiveText({
      model,
      promptPrefix: 'global',
      artistText: 'a',
      prompt: 'b',
      qualityPresetId: 'standard',
      transparent: false,
    }),
    'global, a, b, very aesthetic, masterpiece, no text',
  );
  assert.equal(
    composePositiveText({ model, promptPrefix: '', artistText: 'a', prompt: 'b', qualityPresetId: 'none' }),
    'a, b',
  );
});

test('长度上限：全局词计入总额', () => {
  const huge = 'x'.repeat(40000);
  assert.throws(
    () =>
      buildRequest({
        batch: makeBatch('nai-diffusion-5-curated', { promptPrefix: huge }),
        group: makeGroup(),
        task: makeTask(),
        lib: {},
      }),
    (error) => {
      assert.ok(error instanceof PayloadError);
      assert.match(error.message, /超过 40000 字符/);
      return true;
    },
  );
});

test('复跑 / 复制：全局词从结果快照还原，且重放出的 input 与原来一致', () => {
  const batch = makeBatch('nai-diffusion-5-curated', { promptPrefix: 'global style' });
  const group = makeGroup({ artistText: 'artist:foo' });
  const request = buildRequest({ batch, group, task: makeTask({ artistText: 'artist:foo' }), lib: {} });

  // 模拟 main.js persistResult 落库的那条结果
  const result = {
    id: 'res1',
    batchId: batch.id,
    groupId: group.id,
    taskId: 't1',
    model: batch.shared.model,
    seed: 123456789,
    width: batch.shared.width,
    height: batch.shared.height,
    promptRaw: group.prompt,
    promptPrefix: batch.shared.promptPrefix,
    promptSubmitted: request.input,
    negative: request.parameters.negative_prompt,
    artistText: 'artist:foo',
    params: request.parameters,
    qualityPresetId: batch.shared.qualityPresetId,
    ucPresetId: batch.shared.ucPresetId,
    createdAt: 1,
  };

  for (const mode of ['replay', 'copy']) {
    const draft = batchFromResult(result, { mode });
    assert.equal(draft.shared.promptPrefix, 'global style', mode);

    // 用新批次重放：输入文本必须与原来那一张一致（seed 只影响图，不影响文本）
    const replay = buildRequest({
      batch: draft,
      group: draft.groups[0],
      task: { id: 't2', seed: draft.shared.seed ?? 1, artistText: draft.groups[0].artistText, samples: 1 },
      lib: {},
    });
    assert.equal(replay.input, request.input, mode);
  }
});

test('旧结果没有 promptPrefix 字段：复跑不炸，全局词为空', () => {
  const draft = batchFromResult(
    {
      id: 'res-old',
      model: 'nai-diffusion-5-curated',
      seed: 7,
      promptRaw: '1girl',
      promptSubmitted: '1girl, very aesthetic, masterpiece, no text',
      negative: '',
      artistText: '',
      params: { width: 832, height: 1216, steps: 23, scale: 7, sampler: 'k_euler_ancestral', qualityPresetId: 'standard', ucPresetId: 'none', n_samples: 1 },
      createdAt: 1,
    },
    { mode: 'replay' },
  );
  assert.equal(draft.shared.promptPrefix, '');
});
