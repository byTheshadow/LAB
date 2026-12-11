import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { DISCLAIMER, disclaimerMeta } from '../js/config/disclaimer.js';

const here = dirname(fileURLToPath(import.meta.url));
const mdPath = join(here, '..', '免责声明.md');

/**
 * 站内文案（js/config/disclaimer.js）与仓库文档（免责声明.md）是两处存储，
 * 但必须是同一份内容。这里用「关键句双向比对」防止改一边忘另一边。
 */
const KEY_PHRASES = [
  '本工具与 Anlatan 公司（NovelAI）没有任何隶属、赞助或认可关系',
  '每张图片生成结束后额外等待 2–5 秒再发送下一条',
  '属于小批量、错峰、由用户发起的辅助排队',
  '本工具不设计、不鼓励也不支持持续无人值守的自动化生成或批量刷取',
  'you may not use of botnets or automated systems in the Services',
  'Making a tool that lets you send a small batch of staggered requests',
  'one request at a time',
  '是否合规由用户结合官方规则自行判断，并自行承担相应责任',
];

function flatText() {
  const parts = [DISCLAIMER.intro, DISCLAIMER.nonAffiliation];
  for (const section of DISCLAIMER.sections) {
    parts.push(section.title);
    for (const block of section.blocks) {
      if (block.type === 'ul') parts.push(...block.items);
      else parts.push(block.text, block.source ?? '');
    }
  }
  return parts.join('\n');
}

test('站内文案包含全部关键句', () => {
  const text = flatText();
  for (const phrase of KEY_PHRASES) {
    assert.ok(text.includes(phrase), `站内缺少关键句：${phrase}`);
  }
});

test('Markdown 文档包含同样的关键句（两边不走散）', async () => {
  const md = await readFile(mdPath, 'utf8');
  const text = flatText();
  for (const phrase of KEY_PHRASES) {
    // 允许 markdown 里用 ** 加粗把句子断开，所以先去掉标记再比
    const plainMd = md.replace(/\*\*/g, '');
    assert.ok(plainMd.includes(phrase), `免责声明.md 缺少关键句：${phrase}`);
    assert.ok(text.includes(phrase), `站内缺少关键句：${phrase}`);
  }
});

test('更新日期两边一致，且是完整日期', async () => {
  const md = await readFile(mdPath, 'utf8');
  assert.equal(DISCLAIMER.updated, '2026-12-11');
  assert.ok(md.includes(DISCLAIMER.updated), '免责声明.md 的最后更新日期与站内不一致');
  assert.match(disclaimerMeta(), /绘境实验室 · 作者 shadow · 最后更新 2026-12-11/);
});

test('外链都是 https，且指向可核对的出处', () => {
  assert.equal(DISCLAIMER.links.length, 2);
  for (const link of DISCLAIMER.links) {
    assert.match(link.href, /^https:\/\//, `外链必须是 https：${link.href}`);
  }
  const hrefs = DISCLAIMER.links.map((link) => link.href);
  assert.ok(hrefs.some((href) => href.includes('novelai.net/terms')), '缺少 ToS 出处');
  assert.ok(hrefs.some((href) => href.includes('novelaiUKB')), '缺少社区指南出处');
});

test('三节结构与标题稳定', () => {
  assert.deepEqual(
    DISCLAIMER.sections.map((section) => section.title),
    ['一、工具功能说明', '二、规则依据与工具定位', '三、使用方式与合规提醒'],
  );
});

test('文本里不出现 HTML 片段（渲染走 textContent，不拼标签）', () => {
  const text = flatText();
  assert.equal(/<[a-z/][^>]*>/i.test(text), false, '文案里不应该有 HTML 标签');
});
