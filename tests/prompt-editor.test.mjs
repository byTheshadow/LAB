/**
 * 提示词编辑器（§3.7 第 2 项）：撤销/重做历史 + 提示词库插入 + 词条配置。
 *
 * 这里只测纯函数；工具条按钮、全屏、菜单的真实点击由
 * `tools/editor-check.mjs` 的浏览器 E2E 覆盖（启动包 §9.3 第 31 条）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { createPromptHistory, HISTORY_LIMIT, COALESCE_MS } from '../js/ui/prompt-history.js';
import {
  PROMPT_LIBRARY,
  insertPromptSnippet,
  promptLibraryFor,
} from '../js/config/prompt-library.js';

function makeHistory(initial = '', options = {}) {
  let clock = 1000;
  const history = createPromptHistory(initial, { now: () => clock, ...options });
  return {
    history,
    tick(ms) {
      clock += ms;
      return clock;
    },
  };
}

test('初始值 / 空栈：不能撤销也不能重做', () => {
  const h = createPromptHistory('initial');
  assert.equal(h.value, 'initial');
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.deepEqual(h.depth(), { past: 0, future: 0 });
  assert.equal(h.undo(), 'initial');
  assert.equal(h.redo(), 'initial');
});

test('change / undo / redo：基本往返', () => {
  const { history: h } = makeHistory('a');
  assert.equal(h.change('b'), 'b');
  assert.equal(h.canUndo(), true);
  assert.equal(h.undo(), 'a');
  assert.equal(h.canRedo(), true);
  assert.equal(h.redo(), 'b');
  assert.equal(h.canRedo(), false);
});

test('coalesce：时间窗内连续输入合并成一步', () => {
  const { history: h, tick } = makeHistory('a');
  h.change('ab');
  tick(100);
  h.change('abc');
  tick(100);
  h.change('abcd');
  assert.equal(h.value, 'abcd');
  assert.deepEqual(h.depth(), { past: 1, future: 0 });
  assert.equal(h.undo(), 'a');
  assert.equal(h.redo(), 'abcd');
});

test('超过时间窗后另起一步', () => {
  const { history: h, tick } = makeHistory('a');
  h.change('ab');
  tick(601);
  h.change('abc');
  assert.deepEqual(h.depth(), { past: 2, future: 0 });
  assert.equal(h.undo(), 'ab');
  assert.equal(h.undo(), 'a');
});

test('coalesce:false 成为独立一步，且不吸收后续输入', () => {
  const { history: h, tick } = makeHistory('a');
  h.change('a, b', { coalesce: false });
  tick(100);
  h.change('a, b, c');
  assert.deepEqual(h.depth(), { past: 2, future: 0 });
  assert.equal(h.undo(), 'a, b');
  assert.equal(h.undo(), 'a');
});

test('显式 change 后的下一次输入另起一步', () => {
  const { history: h } = makeHistory('a');
  h.change('x', { coalesce: false });
  h.change('xy');
  assert.deepEqual(h.depth(), { past: 2, future: 0 });
  assert.equal(h.undo(), 'x');
  assert.equal(h.undo(), 'a');
});

test('值没变不记步；非字符串按字符串处理', () => {
  const { history: h } = makeHistory('a');
  assert.equal(h.change('a'), 'a');
  assert.equal(h.canUndo(), false);
  assert.equal(h.change(123), '123');
  assert.equal(h.canUndo(), true);
});

test('undo 后再改会清空 redo 栈', () => {
  const { history: h } = makeHistory('a');
  h.change('b', { coalesce: false });
  assert.equal(h.undo(), 'a');
  assert.equal(h.canRedo(), true);
  h.change('c', { coalesce: false });
  assert.equal(h.canRedo(), false);
  assert.equal(h.undo(), 'a');
});

test('栈上限：只保留最近 limit 步', () => {
  const { history: h } = makeHistory('0', { limit: 2 });
  h.change('1', { coalesce: false });
  h.change('2', { coalesce: false });
  h.change('3', { coalesce: false });
  assert.deepEqual(h.depth(), { past: 2, future: 0 });
  assert.equal(h.undo(), '2');
  assert.equal(h.undo(), '1');
  assert.equal(h.undo(), '1');
  assert.equal(h.canUndo(), false);
});

test('reset 清空历史并设值；replace 只改值不记历史', () => {
  const { history: h } = makeHistory('a');
  h.change('b');
  h.replace('c');
  assert.equal(h.value, 'c');
  assert.equal(h.undo(), 'a');

  h.change('d');
  h.reset('e');
  assert.equal(h.value, 'e');
  assert.equal(h.canUndo(), false);
  assert.equal(h.canRedo(), false);
  assert.equal(h.undo(), 'e');
});

test('默认常量：上限 50 步、合并窗口 600ms', () => {
  assert.equal(HISTORY_LIMIT, 50);
  assert.equal(COALESCE_MS, 600);
});

test('insertPromptSnippet：空当前 → 直接返回词条', () => {
  assert.equal(insertPromptSnippet('', 'artist:a'), 'artist:a');
  assert.equal(insertPromptSnippet('   ', 'artist:a'), 'artist:a');
  assert.equal(insertPromptSnippet(null, 'artist:a'), 'artist:a');
});

test('insertPromptSnippet：已有内容补 `, `；末尾已有逗号只补空格', () => {
  assert.equal(insertPromptSnippet('1girl', 'solo'), '1girl, solo');
  assert.equal(insertPromptSnippet('1girl,', 'solo'), '1girl, solo');
  assert.equal(insertPromptSnippet('1girl, ', 'solo'), '1girl, solo');
  assert.equal(insertPromptSnippet('1girl，', 'solo'), '1girl， solo');
});

test('insertPromptSnippet：尾部空白会被收掉；空词条不改原文', () => {
  assert.equal(insertPromptSnippet('1girl   ', 'solo'), '1girl, solo');
  assert.equal(insertPromptSnippet('1girl', ''), '1girl');
  assert.equal(insertPromptSnippet('1girl', '   '), '1girl');
  assert.equal(insertPromptSnippet('', ''), '');
});

test('insertPromptSnippet：连续插入不会出现 `, ,` 或丢字', () => {
  let text = '';
  text = insertPromptSnippet(text, '1girl');
  text = insertPromptSnippet(text, 'solo');
  text = insertPromptSnippet(text, 'smile');
  assert.equal(text, '1girl, solo, smile');
});

test('提示词库：正负向都有词条，id 唯一，name / text 非空', () => {
  assert.ok(PROMPT_LIBRARY.positive.length >= 5);
  assert.ok(PROMPT_LIBRARY.negative.length >= 5);
  const ids = new Set();
  for (const polarity of ['positive', 'negative']) {
    for (const snippet of PROMPT_LIBRARY[polarity]) {
      assert.ok(snippet.id, `${polarity} 词条缺 id`);
      assert.ok(!ids.has(snippet.id), `id 重复：${snippet.id}`);
      ids.add(snippet.id);
      assert.ok(snippet.name.trim(), `${snippet.id} 缺 name`);
      assert.ok(snippet.text.trim(), `${snippet.id} 缺 text`);
    }
  }
});

test('promptLibraryFor：未知极性回退到正向，不会返回 undefined', () => {
  assert.equal(promptLibraryFor('positive'), PROMPT_LIBRARY.positive);
  assert.equal(promptLibraryFor('negative'), PROMPT_LIBRARY.negative);
  assert.equal(promptLibraryFor('nonsense'), PROMPT_LIBRARY.positive);
  assert.equal(promptLibraryFor(undefined), PROMPT_LIBRARY.positive);
});
