/**
 * 费用资格提示（§3.4 第 6 项）。
 *
 * 只测「按官方口径给出的资格文案」：不出现金额、不出现 Anlas 估算数字。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { billingHint, OPUS_FREE_STEPS } from '../js/config/billing.js';

const OPUS = { tier: 3, tierLabel: 'Opus', active: true, usagePercent: 82, anlas: 9500 };
const FREE = { tier: 0, tierLabel: 'Free', active: true, usagePercent: null };
const SCROLL = { tier: 2, tierLabel: 'Scroll', active: true, usagePercent: null };

function assertNoMoney(text) {
  assert.doesNotMatch(text, /\d+\s*(Anlas|anlas)/, `不应出现金额：${text}`);
  assert.doesNotMatch(text, /约\s*\d+\s*Anlas|花费\s*\d+/, `不应出现估算：${text}`);
}

test('没连账号：只给「可能消耗」，不下结论', () => {
  const hint = billingHint({ connection: null, steps: 23, samples: 1 });
  assert.equal(hint.level, 'unknown');
  assert.match(hint.text, /可能消耗 Anlas/);
  assertNoMoney(hint.text);

  const failed = billingHint({ connection: { error: { message: '401' } }, steps: 23 });
  assert.equal(failed.level, 'unknown');
});

test('Opus + 额度内 + 1 张 + ≤28 步：免费', () => {
  const hint = billingHint({ connection: OPUS, steps: 23, samples: 1 });
  assert.equal(hint.level, 'free');
  assert.match(hint.text, /不消耗 Anlas/);
  assert.equal(OPUS_FREE_STEPS, 28);
});

test('Opus + 步数超过 28：提醒可能不免费（官方原文口径）', () => {
  const hint = billingHint({ connection: OPUS, steps: 30, samples: 1 });
  assert.equal(hint.level, 'maybe');
  assert.match(hint.text, /28 步/);
  assert.match(hint.text, /可能消耗 Anlas/);
});

test('Opus + 一次多张：只覆盖 1 张，其余可能计费', () => {
  for (const samples of [2, 4]) {
    const hint = billingHint({ connection: OPUS, steps: 23, samples });
    assert.equal(hint.level, 'maybe');
    assert.match(hint.text, new RegExp(`${samples} 张`));
    assert.match(hint.text, /只覆盖其中 1 张/);
  }
});

test('Opus 额度用完：明确说会消耗 Anlas', () => {
  const hint = billingHint({ connection: { ...OPUS, usagePercent: 100 }, steps: 23, samples: 1 });
  assert.equal(hint.level, 'paid');
  assert.match(hint.text, /额度已用完/);
  assert.match(hint.text, /会消耗 Anlas/);
});

test('非 Opus 档：直接说会消耗 Anlas', () => {
  for (const connection of [FREE, SCROLL]) {
    const hint = billingHint({ connection, steps: 23, samples: 1 });
    assert.equal(hint.level, 'paid');
    assert.match(hint.text, /会消耗 Anlas/);
  }
});

test('订阅未激活：优先说会消耗', () => {
  const hint = billingHint({ connection: { ...OPUS, active: false }, steps: 23, samples: 1 });
  assert.equal(hint.level, 'paid');
  assert.match(hint.text, /未激活/);
});

test('任何分支都不出现 Anlas 金额或估算', () => {
  const cases = [
    [null, 23, 1],
    [OPUS, 23, 1],
    [OPUS, 40, 1],
    [OPUS, 23, 4],
    [{ ...OPUS, usagePercent: 100 }, 23, 1],
    [FREE, 23, 1],
    [{ ...OPUS, active: false }, 23, 1],
  ];
  for (const [connection, steps, samples] of cases) {
    assertNoMoney(billingHint({ connection, steps, samples }).text);
  }
});
