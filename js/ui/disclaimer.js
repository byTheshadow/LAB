/**
 * 免责声明的站内渲染（设置页面板 + 首屏风险确认弹窗里都能打开同一份内容）。
 *
 * 约束：全部用 textContent 渲染（`h()` 的文本子节点），不拼 HTML、不用 innerHTML；
 * 外链一律 `target="_blank" rel="noopener noreferrer"`。
 */

import { h } from './dom.js';
import { DISCLAIMER, disclaimerMeta } from '../config/disclaimer.js';

function paragraph(text) {
  return h('p', { class: 'about-p' }, text);
}

function bullets(items) {
  return h(
    'ul',
    { class: 'about-ul' },
    ...items.map((item) => h('li', {}, item)),
  );
}

function quote(block) {
  return h(
    'blockquote',
    { class: 'about-quote' },
    h('p', {}, block.text),
    block.source ? h('cite', {}, block.source) : null,
  );
}

function blockNode(block) {
  if (block.type === 'ul') return bullets(block.items);
  if (block.type === 'quote') return quote(block);
  return paragraph(block.text);
}

function linkNode(link) {
  return h(
    'a',
    {
      class: 'about-link',
      href: link.href,
      target: '_blank',
      rel: 'noopener noreferrer',
    },
    link.label,
  );
}

/** 纯内容（供弹窗复用）：标题 + 三节正文 + 外链。 */
export function renderDisclaimerBody({ compact = false } = {}) {
  const sections = DISCLAIMER.sections.map((section) =>
    h(
      'section',
      { class: 'about-section' },
      h('h3', { class: 'about-h3' }, section.title),
      ...section.blocks.map(blockNode),
    ),
  );

  return h(
    'div',
    { class: `about${compact ? ' about-compact' : ''}` },
    h('p', { class: 'about-meta' }, disclaimerMeta()),
    h('p', { class: 'about-p' }, DISCLAIMER.intro),
    h('p', { class: 'about-emph' }, DISCLAIMER.nonAffiliation),
    ...sections,
    h(
      'div',
      { class: 'about-links' },
      h('span', { class: 'hint' }, '可以自行核对的出处：'),
      ...DISCLAIMER.links.map(linkNode),
    ),
  );
}

/**
 * 设置页里的面板：默认只露一句「是什么 + 不合规边界」，完整内容折叠起来，
 * 避免把设置页撑成一篇长文；要看细节再展开。
 */
export function renderDisclaimerPanel() {
  return h(
    'section',
    { class: 'panel' },
    h(
      'div',
      { class: 'panel-head' },
      h('h2', { class: 'panel-title' }, '关于与免责声明'),
      h('span', { class: 'panel-sub' }, '非官方工具 · 用前请读'),
      h('div', { class: 'spacer' }),
    ),
    h(
      'div',
      { class: 'panel-body' },
      h('p', { class: 'about-meta' }, disclaimerMeta()),
      h('p', { class: 'about-emph' }, DISCLAIMER.nonAffiliation),
      h(
        'div',
        { class: 'hint' },
        '生图辅助是小批量、错峰、由你发起的排队；本工具不设计也不支持持续无人值守的自动生成或批量刷取。',
      ),
      h(
        'div',
        { class: 'settings-credit' },
        h('img', { src: 'assets/brand-orbit-camera.png', alt: '' }),
        h(
          'div',
          {},
          h('div', { class: 'settings-credit-name' }, 'by shadow'),
          h(
            'div',
            { class: 'settings-credit-desc' },
            '推荐工具：',
            h(
              'a',
              {
                href: 'https://bytheshadow.github.io/cleanframe/',
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              'CleanFrame',
            ),
            ' · 图片元数据清理、水印、拼图',
          ),
        ),
      ),
      h(
        'details',
        { class: 'about-details' },
        h('summary', {}, '展开完整免责声明（功能说明 / 规则依据 / 合规提醒）'),
        renderDisclaimerBody({ compact: true }),
      ),
    ),
  );
}
