/**
 * 画师串只读分析面板（PRODUCT.md §5.3 / 启动包 §3.1 A）。
 *
 * 只展示解析结果：标签顺序、权重、重复、警告。
 * **不提供编辑、不回写 prompt**；正文永远由原来的输入框/库条目负责。
 */

import { h, clear } from './dom.js';
import { parseArtistString, formatWeight } from '../artists/parse.js';

function depthNote(depth) {
  if (!depth) return '';
  return depth > 0 ? `{ ×${depth}` : `[ ×${-depth}`;
}

export function createArtistAnalysis(getText, { showEmptyHint = true } = {}) {
  const root = h('div', { class: 'artist-analysis', role: 'group', 'aria-label': '画师串只读解析' });

  function text() {
    try {
      const value = getText();
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  }

  function render() {
    clear(root);
    const source = text();
    const { tokens, duplicates, warnings } = parseArtistString(source);

    const head = h(
      'div',
      { class: 'aa-head' },
      h('span', {}, '只读解析'),
      h('span', { class: 'dot-sep' }, '·'),
      h('span', {}, `${tokens.length} 条标签`),
    );
    if (duplicates.length > 0) {
      head.append(h('span', { class: 'dot-sep' }, '·'), h('span', { class: 'aa-dup' }, `${duplicates.length} 组重复`));
    }
    if (warnings.length > 0) {
      head.append(h('span', { class: 'dot-sep' }, '·'), h('span', { class: 'aa-warn' }, `${warnings.length} 条警告`));
    }
    root.appendChild(head);

    if (!source.trim()) {
      root.hidden = !showEmptyHint;
      if (showEmptyHint) {
        root.appendChild(h('div', { class: 'aa-empty' }, '填入画师串后，这里显示标签顺序、权重、重复与警告。'));
      }
      return;
    }
    root.hidden = false;

    if (tokens.length > 0) {
      const list = h('div', { class: 'aa-tokens' });
      for (const token of tokens) {
        const weight = formatWeight(token.weight);
        const depth = depthNote(token.depth);
        const row = h(
          'div',
          { class: 'aa-token' },
          h('span', { class: 'aa-idx' }, String(token.index + 1)),
          h('span', { class: 'aa-text', title: token.text }, token.text),
        );
        if (depth) row.appendChild(h('span', { class: 'aa-depth', title: '括号权重层数' }, depth));
        if (weight) row.appendChild(h('span', { class: 'aa-weight', title: '最终权重' }, weight));
        list.appendChild(row);
      }
      root.appendChild(list);
    } else {
      root.appendChild(h('div', { class: 'aa-empty' }, '没有可展示的标签。'));
    }

    if (duplicates.length > 0) {
      const dup = h('div', { class: 'aa-notes' });
      for (const item of duplicates) {
        dup.appendChild(
          h(
            'div',
            { class: 'aa-note aa-dup' },
            `重复：${item.texts[0]} ×${item.indices.length}（第 ${item.indices.map((i) => i + 1).join('、')} 条）`,
          ),
        );
      }
      root.appendChild(dup);
    }

    if (warnings.length > 0) {
      const notes = h('div', { class: 'aa-notes' });
      for (const item of warnings) {
        const where = item.index >= 0 ? `第 ${item.index + 1} 条：` : '';
        notes.appendChild(h('div', { class: 'aa-note aa-warn' }, `${where}${item.message}`));
      }
      root.appendChild(notes);
    }
  }

  render();
  return { el: root, render };
}
