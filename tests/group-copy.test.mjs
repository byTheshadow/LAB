/**
 * 组的复制（2026-12-11）：整组文本口径 + 「复制为新组」的草稿。
 *
 * 这里只测纯函数；「右键真的弹出菜单、点一下真的进剪贴板」在
 * `tools/interaction-check.mjs` 的浏览器 E2E 里跑真按钮。
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  COPY_MODES,
  cloneGroupDraft,
  groupClipboardText,
  groupNegativeText,
  groupPositiveText,
} from '../js/queue/group-copy.js';

function group(overrides = {}) {
  return {
    id: 'grp-a',
    prompt: '1girl, red sky',
    negative: 'lowres, bad hands',
    count: 2,
    artistMode: 'manual',
    artistText: 'artist:foo',
    artistIds: [],
    characterSlots: [],
    ...overrides,
  };
}

test('groupPositiveText：画师串在前、prompt 在后，用 `, ` 连接', () => {
  assert.equal(groupPositiveText(group()), 'artist:foo, 1girl, red sky');
  assert.equal(groupPositiveText(group({ artistText: '' })), '1girl, red sky');
  assert.equal(groupPositiveText(group({ prompt: '' })), 'artist:foo');
  assert.equal(groupPositiveText(group({ artistText: '   ', prompt: '  1girl  ' })), '1girl');
  assert.equal(groupPositiveText(group({ artistText: '', prompt: '' })), '');
  assert.equal(groupPositiveText(null), '');
});

test('groupNegativeText：只取用户负向，首尾空白去掉', () => {
  assert.equal(groupNegativeText(group()), 'lowres, bad hands');
  assert.equal(groupNegativeText(group({ negative: '  bad hands  ' })), 'bad hands');
  assert.equal(groupNegativeText(group({ negative: '' })), '');
  assert.equal(groupNegativeText(undefined), '');
});

test('groupClipboardText(both)：正向一行、负向一行', () => {
  assert.equal(groupClipboardText(group()), 'artist:foo, 1girl, red sky\nlowres, bad hands');
});

test('groupClipboardText(both)：负向为空就只有一行，不留空行', () => {
  assert.equal(groupClipboardText(group({ negative: '' })), 'artist:foo, 1girl, red sky');
  assert.equal(groupClipboardText(group({ negative: '   ' })), 'artist:foo, 1girl, red sky');
  assert.ok(!groupClipboardText(group({ negative: '' })).endsWith('\n'));
});

test('groupClipboardText(both)：正向为空时只剩负向，不以换行开头', () => {
  const text = groupClipboardText(group({ artistText: '', prompt: '' }));
  assert.equal(text, 'lowres, bad hands');
  assert.ok(!text.startsWith('\n'));
});

test('groupClipboardText(positive / negative)：只给那一段', () => {
  assert.equal(groupClipboardText(group(), 'positive'), 'artist:foo, 1girl, red sky');
  assert.equal(groupClipboardText(group(), 'negative'), 'lowres, bad hands');
});

test('groupClipboardText：未知模式按 both；全空返回空串', () => {
  assert.deepEqual(COPY_MODES, ['positive', 'negative', 'both']);
  assert.equal(groupClipboardText(group(), 'nonsense'), groupClipboardText(group(), 'both'));
  assert.equal(
    groupClipboardText(group({ artistText: '', prompt: '', negative: '' })),
    '',
  );
  assert.equal(groupClipboardText(null), '');
});

test('cloneGroupDraft：字段继承、id 换新、不改原组', () => {
  const source = group({ characterSlots: [{ characterId: 'c1', wardrobeIds: ['w1'], fragmentIds: ['f1'] }] });
  source.artistIds = ['artist-1'];
  const before = JSON.stringify(source);

  let n = 0;
  const copy = cloneGroupDraft(source, { id: (prefix) => `${prefix}_new${(n += 1)}` });

  assert.equal(copy.id, 'grp_new1');
  assert.notEqual(copy.id, source.id);
  assert.equal(copy.prompt, source.prompt);
  assert.equal(copy.negative, source.negative);
  assert.equal(copy.count, source.count);
  assert.equal(copy.artistMode, source.artistMode);
  assert.equal(copy.artistText, source.artistText);
  assert.deepEqual(copy.artistIds, ['artist-1']);
  assert.deepEqual(copy.characterSlots, source.characterSlots);
  assert.equal(JSON.stringify(source), before, '原组必须一个字节都没变');
});

test('cloneGroupDraft：数组是深拷贝，改新组不会牵动原组', () => {
  const source = group({ characterSlots: [{ characterId: 'c1', wardrobeIds: ['w1'], fragmentIds: ['f1'] }] });
  source.artistIds = ['artist-1'];
  const copy = cloneGroupDraft(source);

  copy.artistIds.push('artist-2');
  copy.characterSlots[0].wardrobeIds.push('w2');
  copy.characterSlots[0].fragmentIds.push('f2');
  copy.characterSlots.push({ characterId: 'c2' });

  assert.deepEqual(source.artistIds, ['artist-1']);
  assert.deepEqual(source.characterSlots[0].wardrobeIds, ['w1']);
  assert.deepEqual(source.characterSlots[0].fragmentIds, ['f1']);
  assert.equal(source.characterSlots.length, 1);
});

test('cloneGroupDraft：坏输入返回 null，不抛异常', () => {
  assert.equal(cloneGroupDraft(null), null);
  assert.equal(cloneGroupDraft(undefined), null);
  assert.equal(cloneGroupDraft('grp'), null);
});

test('cloneGroupDraft：随机抽签组的勾选池跟着复制（条目是库引用，不是副本）', () => {
  const source = group({ artistMode: 'random', artistIds: ['a1', 'a2'], artistText: '' });
  const copy = cloneGroupDraft(source);
  assert.equal(copy.artistMode, 'random');
  assert.deepEqual(copy.artistIds, ['a1', 'a2']);
  assert.notEqual(copy.artistIds, source.artistIds, '数组要是新的');
});
