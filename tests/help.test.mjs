/**
 * §3.4 第 14 项：参数解释文案。
 *
 * 这里只测「覆盖完整 + 不落空」这类硬约束：
 * 每一档 UC / 质量档都必须有解释，否则用户切到那一档看到的是一片空白。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { HELP, UC_HELP, ucHelpFor, qualityHelpFor } from '../js/config/help.js';
import { UC_PRESETS, QUALITY_PRESETS, UC_PREFIX, QUALITY_SUFFIX, EFFORT_TOOLTIP } from '../js/config/models.js';

test('每个参数解释都有非空文案', () => {
  const keys = Object.keys(HELP);
  assert.ok(keys.length >= 10, `至少覆盖 10 个参数，实际 ${keys.length}`);
  for (const key of keys) {
    assert.equal(typeof HELP[key], 'string');
    assert.ok(HELP[key].trim().length >= 8, `${key} 的解释太短`);
  }
});

test('UC：所有 family 的所有档都有逐档解释', () => {
  for (const [family, presets] of Object.entries(UC_PRESETS)) {
    for (const preset of presets) {
      const text = ucHelpFor(preset);
      assert.ok(text.trim().length > 0, `${family} / ${preset} 缺解释`);
    }
  }
  // 反过来：解释里不应出现模型用不到的档（防止文案漂移）
  const allPresets = new Set(Object.values(UC_PRESETS).flat());
  for (const key of Object.keys(UC_HELP)) {
    assert.ok(allPresets.has(key), `UC_HELP 多了用不到的档：${key}`);
  }
});

test('质量档：所有 family 的所有档都有逐档解释', () => {
  for (const [family, presets] of Object.entries(QUALITY_PRESETS)) {
    for (const preset of presets) {
      assert.ok(qualityHelpFor(family, preset).trim().length > 0, `${family} / ${preset} 缺解释`);
    }
  }
  assert.equal(qualityHelpFor('v5', 'none'), '不拼任何质量词。');
  assert.equal(qualityHelpFor('v5', '__nope__'), '');
});

test('质量档解释直接引用真正会拼上去的那串（不手抄，防漂移）', () => {
  for (const [family, presets] of Object.entries(QUALITY_PRESETS)) {
    for (const preset of presets) {
      if (preset === 'none') continue;
      const suffix = QUALITY_SUFFIX[family]?.[preset];
      assert.ok(suffix, `${family} / ${preset} 没有质量词却声称有档`);
      assert.ok(
        qualityHelpFor(family, preset).includes(suffix),
        `${family} / ${preset} 的解释没对上实际文本`,
      );
    }
  }
});

test('UC 解释覆盖到的档名与官方前缀表一致（heavy 最长等定性判断不做断言）', () => {
  const v5 = Object.keys(UC_PREFIX.v5);
  for (const preset of ['heavy', 'light', 'humanFocus', 'furryFocus']) {
    assert.ok(v5.includes(preset), `V5 缺 ${preset} 前缀`);
    assert.ok(ucHelpFor(preset));
  }
  assert.equal(ucHelpFor('none'), UC_HELP.none);
  // 未知档不抛错
  assert.equal(ucHelpFor('__nope__'), '');
  assert.equal(qualityHelpFor('__nope__'), '');
});

test('Effort 的解释与官方 tooltip 同义（省钱 + 部分设置不可用）', () => {
  assert.match(EFFORT_TOOLTIP, /Anlas|Opus/);
  assert.match(EFFORT_TOOLTIP, /部分设置不可用/);
  assert.match(HELP.effort, /14/);
  // 不写具体费用数字
  assert.doesNotMatch(HELP.effort, /\d+\s*(Anlas|Opus|积分|点)/);
});
