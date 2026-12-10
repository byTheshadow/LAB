import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest } from '../js/api/payload.js';
import { getModel } from '../js/config/models.js';
import { expandTasks } from '../js/queue/plan.js';
import {
  batchFromResult,
  extractNegative,
  sharedFromResult,
  CloneResultError,
} from '../js/queue/clone.js';

function makeIds(prefix = 'new') {
  let n = 0;
  return (kind = 'id') => `${prefix}-${kind}-${++n}`;
}

function makeSource(overrides = {}) {
  const modelId = overrides.modelId ?? 'nai-diffusion-5-full';
  const model = getModel(modelId);
  const prompt = overrides.prompt ?? '1girl, smile';
  const negative = overrides.negative ?? 'low quality, bad hands';
  const artistText = overrides.artistText ?? 'artist:foo';
  const seed = overrides.seed ?? 123456;
  const ucPresetId = overrides.ucPresetId ?? 'heavy';
  const qualityPresetId = overrides.qualityPresetId ?? 'standard';
  const transparent = overrides.transparent ?? false;

  const batch = {
    id: 'batch-origin',
    shared: {
      model: modelId,
      width: 832,
      height: 1216,
      steps: model.defaults.steps,
      scale: model.defaults.scale,
      sampler: model.defaults.sampler,
      qualityPresetId,
      ucPresetId,
      transparent,
      seedMode: 'fixed',
      seed,
      intervalMode: 'fixed',
      intervalSec: 2,
      auto: true,
    },
    groups: [
      {
        id: 'grp-origin',
        prompt,
        negative,
        count: 1,
        artistMode: 'manual',
        artistText,
        characterSlots: [],
      },
    ],
  };

  const task = { id: 'task-origin', seed, artistText };
  const request = buildRequest({ batch, group: batch.groups[0], task });
  const result = {
    id: 'res-origin',
    batchId: batch.id,
    groupId: 'grp-origin',
    taskId: 'task-origin',
    seed: request.parameters.seed,
    model: modelId,
    width: request.parameters.width,
    height: request.parameters.height,
    artistText,
    promptRaw: prompt,
    promptSubmitted: request.input,
    negative: request.parameters.negative_prompt,
    params: request.parameters,
    qualityPresetId,
    ucPresetId,
    createdAt: 1,
  };

  return { batch, task, request, result };
}

function withoutSeed(params) {
  const { seed, ...rest } = params;
  return rest;
}

test('按快照复跑：新 batchId、seed 锁定、参数与提交文本逐项一致', () => {
  const { batch, result } = makeSource({ transparent: true });
  const before = JSON.stringify({ batch, result });

  const cloned = batchFromResult(result, { mode: 'replay', id: makeIds(), now: () => 5000 });

  assert.notEqual(cloned.id, batch.id);
  assert.equal(cloned.status, 'draft');
  assert.equal(cloned.shared.seedMode, 'fixed');
  assert.equal(cloned.shared.seed, result.seed);
  assert.equal(cloned.shared.model, result.model);
  assert.equal(cloned.shared.transparent, true);
  assert.equal(cloned.groups.length, 1);
  assert.equal(cloned.groups[0].count, 1);
  assert.equal(cloned.groups[0].prompt, '1girl, smile');
  assert.equal(cloned.groups[0].negative, 'low quality, bad hands');
  assert.equal(cloned.groups[0].artistText, 'artist:foo');
  assert.equal(cloned.groups[0].artistMode, 'manual');
  assert.equal(cloned.origin.kind, 'replay');
  assert.equal(cloned.origin.resultId, result.id);

  const tasks = expandTasks(cloned, { artists: [], random: () => 0.5 });
  assert.equal(tasks[0].seed, result.seed);

  const replay = buildRequest({ batch: cloned, group: cloned.groups[0], task: tasks[0] });
  assert.deepEqual(replay.parameters, result.params);
  assert.equal(replay.input, result.promptSubmitted);

  // 原批次 / 原结果一个字都没变。
  assert.equal(JSON.stringify({ batch, result }), before);
});

test('复制为新任务：新 batchId、seed 换新，其余参数与负向仍一致', () => {
  const { batch, result } = makeSource({ transparent: true });
  const cloned = batchFromResult(result, { mode: 'copy', id: makeIds(), now: () => 6000 });

  assert.notEqual(cloned.id, batch.id);
  assert.equal(cloned.shared.seedMode, 'random');
  assert.equal(cloned.shared.seed, null);
  assert.equal(cloned.origin.kind, 'copy');

  const tasks = expandTasks(cloned, { artists: [], random: () => 0.5 });
  assert.notEqual(tasks[0].seed, result.seed);
  assert.ok(tasks[0].seed >= 0 && tasks[0].seed <= 4294967295);

  const copy = buildRequest({ batch: cloned, group: cloned.groups[0], task: tasks[0] });
  assert.deepEqual(withoutSeed(copy.parameters), withoutSeed(result.params));
  assert.equal(copy.parameters.negative_prompt, result.params.negative_prompt);
});

test('两次复制都会产生不同的 batchId', () => {
  const { result } = makeSource();
  const ids = makeIds();
  const a = batchFromResult(result, { mode: 'copy', id: ids });
  const b = batchFromResult(result, { mode: 'replay', id: ids });
  assert.notEqual(a.id, b.id);
  assert.notEqual(a.groups[0].id, b.groups[0].id);
});

test('V4（legacy_uc / 不支持透明）也能还原参数', () => {
  const { result } = makeSource({ modelId: 'nai-diffusion-4-full', transparent: true });
  const cloned = batchFromResult(result, { mode: 'replay', id: makeIds() });
  assert.equal(cloned.shared.transparent, false);

  const tasks = expandTasks(cloned, { artists: [] });
  const replay = buildRequest({ batch: cloned, group: cloned.groups[0], task: tasks[0] });
  assert.deepEqual(replay.parameters, result.params);
});

test('UC = none：负向原样保留，不重复拼前缀', () => {
  const { result } = makeSource({ ucPresetId: 'none', negative: 'bad hands' });
  assert.equal(result.params.negative_prompt, 'bad hands');

  const cloned = batchFromResult(result, { mode: 'replay', id: makeIds() });
  assert.equal(cloned.shared.ucPresetId, 'none');
  assert.equal(cloned.groups[0].negative, 'bad hands');

  const tasks = expandTasks(cloned, { artists: [] });
  const replay = buildRequest({ batch: cloned, group: cloned.groups[0], task: tasks[0] });
  assert.equal(replay.parameters.negative_prompt, 'bad hands');
});

test('前缀对不上时回退 ucPresetId=none，避免二次拼接', () => {
  const { result } = makeSource();
  const mutated = {
    ...result,
    params: { ...result.params, negative_prompt: 'something custom' },
    negative: 'something custom',
  };
  const model = getModel(result.model);
  assert.deepEqual(extractNegative(mutated, model), {
    negative: 'something custom',
    ucPresetId: 'none',
  });

  const cloned = batchFromResult(mutated, { mode: 'replay', id: makeIds() });
  assert.equal(cloned.shared.ucPresetId, 'none');
  assert.equal(cloned.groups[0].negative, 'something custom');
});

test('画师串为空时用 none 模式，复跑文本仍一致', () => {
  const { result } = makeSource({ artistText: '' });
  const cloned = batchFromResult(result, { mode: 'replay', id: makeIds() });
  assert.equal(cloned.groups[0].artistMode, 'none');
  assert.equal(cloned.groups[0].artistText, '');

  const tasks = expandTasks(cloned, { artists: [] });
  const replay = buildRequest({ batch: cloned, group: cloned.groups[0], task: tasks[0] });
  assert.equal(replay.input, result.promptSubmitted);
});

test('快照缺模型时报可读错误，不产生半成品批次', () => {
  assert.throws(
    () => batchFromResult({ id: 'r', model: 'nope', params: {} }, { mode: 'copy' }),
    (error) => error instanceof CloneResultError && /模型快照/.test(error.message),
  );
  assert.throws(() => sharedFromResult(null), CloneResultError);
  assert.throws(() => batchFromResult(null), CloneResultError);
});
