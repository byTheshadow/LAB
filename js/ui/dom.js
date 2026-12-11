/**
 * 极小 DOM helper。
 *
 * 约束（调研报告 §8.5）：所有用户文本一律 textContent，绝不用 innerHTML。
 * 这里没有 innerHTML 的入口，也没有模板字符串拼 HTML。
 */

const PROP_KEYS = new Set([
  'value',
  'checked',
  'disabled',
  'selected',
  'multiple',
  'hidden',
  'readOnly',
  'min',
  'max',
  'step',
  'rows',
  'cols',
  'size',
  'type',
  'name',
  'id',
  'title',
  'placeholder',
  'accept',
  'href',
  'target',
  'rel',
  'download',
]);

function appendChild(parent, child) {
  if (child === null || child === undefined || child === false) return;
  if (Array.isArray(child)) {
    for (const item of child) appendChild(parent, item);
    return;
  }
  if (child instanceof Node) {
    parent.appendChild(child);
    return;
  }
  parent.appendChild(document.createTextNode(String(child)));
}

/**
 * @param {string} tag
 * @param {Record<string, any>} [props]
 * @param {...any} children
 */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);

  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class' || key === 'className') {
      el.className = String(value);
      continue;
    }
    if (key === 'style' && typeof value === 'object') {
      Object.assign(el.style, value);
      continue;
    }
    if (key === 'dataset' && typeof value === 'object') {
      Object.assign(el.dataset, value);
      continue;
    }
    if (key.startsWith('on') && typeof value === 'function') {
      el.addEventListener(key.slice(2).toLowerCase(), value);
      continue;
    }
    if (PROP_KEYS.has(key)) {
      el[key] = value;
      if (key === 'value') el.setAttribute('value', String(value));
      continue;
    }
    el.setAttribute(key, value === true ? '' : String(value));
  }

  appendChild(el, children);
  return el;
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function text(value) {
  return document.createTextNode(value === null || value === undefined ? '' : String(value));
}

export function fragment(...children) {
  const frag = document.createDocumentFragment();
  appendChild(frag, children);
  return frag;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * 一套同一笔画的手绘图标（stroke 1.8，round）。
 * 不用 emoji / Unicode 当图标。
 */
export function icon(pathData, { size = 16, strokeWidth = 1.8 } = {}) {
  const svg = document.createElementNS
    ? document.createElementNS(SVG_NS, 'svg')
    : document.createElement('span');
  if (svg.setAttribute) {
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(size));
    svg.setAttribute('height', String(size));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', String(strokeWidth));
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
  }
  const path = document.createElementNS
    ? document.createElementNS(SVG_NS, 'path')
    : document.createElement('span');
  if (path.setAttribute) path.setAttribute('d', pathData);
  svg.appendChild?.(path);
  return svg;
}

export const ICONS = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  trash: 'M3 6h18M8 6V4h8v2M6 6l1 14h10l1-14',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  left: 'M15 18l-6-6 6-6',
  right: 'M9 18l6-6-6-6',
  download: 'M12 3v12M7 10l5 5 5-5M4 21h16',
  zoom: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  play: 'M8 5l11 7-11 7z',
  pause: 'M8 5v14M16 5v14',
  stop: 'M6 6h12v12H6z',
  retry: 'M21 12a9 9 0 1 1-3-6.7M21 3v6h-6',
  chevronDown: 'M6 9l6 6 6-6',
  close: 'M6 6l12 12M18 6L6 18',
  sparkle: 'M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z',
};

/**
 * 复制文本到剪贴板。
 *
 * 优先 Clipboard API（https / localhost 才有）；失败就退回隐藏 textarea + `execCommand`，
 * 因为用户在 `file://` 或受限环境里也可能打开这个工作台。
 * @returns {Promise<boolean>} 是否真的复制成功
 */
export async function copyText(text) {
  const value = typeof text === 'string' ? text : String(text ?? '');
  if (!value) return false;

  try {
    if (globalThis.navigator?.clipboard?.writeText) {
      await globalThis.navigator.clipboard.writeText(value);
      return true;
    }
  } catch {
    /* 权限被拒 / 非安全上下文：走下面的退路 */
  }

  try {
    const area = h('textarea', {
      readonly: true,
      tabindex: '-1',
      'aria-hidden': 'true',
      style: {
        position: 'fixed',
        top: '0',
        left: '0',
        width: '1px',
        height: '1px',
        opacity: '0',
        padding: '0',
        border: '0',
        pointerEvents: 'none',
      },
    });
    area.value = value;
    document.body.appendChild(area);
    area.select?.();
    const ok = document.execCommand?.('copy') === true;
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

/** 表单字段：label + 控件 + 可选提示。 */
export function field(labelText, control, hint) {
  return h(
    'div',
    { class: 'field' },
    h('label', {}, labelText),
    control,
    hint ? h('div', { class: 'hint' }, hint) : null,
  );
}

export function checkbox(labelText, checked, onChange) {
  const input = h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) });
  return h('label', { class: 'check' }, input, labelText);
}

/** 选项列表：options 是 [{value,label,disabled}] 或 [string]。 */
export function optionList(options, selectedValue) {
  return options.map((item) => {
    const opt = typeof item === 'string' ? { value: item, label: item } : item;
    return h(
      'option',
      { value: opt.value, selected: String(opt.value) === String(selectedValue), disabled: opt.disabled },
      opt.label ?? opt.value,
    );
  });
}

export function selectEl(options, selectedValue, props = {}) {
  return h('select', { ...props }, optionList(options, selectedValue));
}

/* ---------- 参数解释（ⓘ 提示） ---------- */

let helpSeq = 0;
let activeHelpClose = null;

/**
 * 参数旁的 ⓘ 解释。
 *
 * 三种打开方式都要能用：鼠标悬停、键盘 focus、触摸点按（点按是「钉住」，
 * 再点一次或点别处才关）。内容一律 textContent，不用 innerHTML。
 *
 * @param {string} helpText
 * @param {{ label?: string }} [options]
 */
export function helpTip(helpText, { label = '说明' } = {}) {
  if (!helpText) return null;
  helpSeq += 1;
  const id = `help-pop-${helpSeq}`;
  let pinned = false;
  /** Esc 关闭后要把焦点还给按钮，但不能再触发「focus 就打开」。 */
  let suppressFocusOpen = false;
  /** 浮层挂到 body：面板有 backdrop-filter，会成为 fixed 后代的包含块。 */
  let pop = null;

  const btn = h(
    'button',
    {
      type: 'button',
      class: 'help-btn',
      'aria-label': `什么是${label}`,
      'aria-expanded': 'false',
    },
    'i',
  );
  const wrap = h('span', { class: 'help' }, btn);

  function place() {
    pop = h('div', { class: 'help-pop', role: 'tooltip', id }, helpText);
    document.body.appendChild(pop);

    const rect = btn.getBoundingClientRect();
    const width = Math.min(280, Math.max(180, window.innerWidth - 24));
    pop.style.width = `${width}px`;
    const height = pop.getBoundingClientRect().height;
    const left = Math.min(Math.max(8, rect.left - 8), Math.max(8, window.innerWidth - width - 8));
    let top = rect.bottom + 6;
    if (top + height > window.innerHeight - 8) top = Math.max(8, rect.top - height - 6);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
  }

  function close() {
    if (!pop) return;
    pop.remove();
    pop = null;
    btn.removeAttribute('aria-describedby');
    btn.setAttribute('aria-expanded', 'false');
    pinned = false;
    document.removeEventListener('click', onDocClick, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('scroll', close, true);
    if (activeHelpClose === close) activeHelpClose = null;
  }

  function open() {
    if (!wrap.isConnected) return; // 渲染后旧节点，别再挂浮层
    if (pop) return;
    if (activeHelpClose) activeHelpClose();
    place();
    btn.setAttribute('aria-describedby', id);
    btn.setAttribute('aria-expanded', 'true');
    activeHelpClose = close;
    document.addEventListener('click', onDocClick, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('scroll', close, true);
  }

  function onDocClick(event) {
    if (wrap.contains(event.target)) return;
    close();
  }

  function onKey(event) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      suppressFocusOpen = true;
      btn.focus();
      suppressFocusOpen = false;
    }
  }

  btn.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!pop) {
      open();
      pinned = true;
      return;
    }
    // 悬停已打开时，点一下＝钉住；已钉住再点＝关掉。
    if (!pinned) {
      pinned = true;
      return;
    }
    close();
  });
  wrap.addEventListener('mouseenter', open);
  wrap.addEventListener('mouseleave', () => {
    if (!pinned) close();
  });
  btn.addEventListener('focus', () => {
    if (suppressFocusOpen) return;
    open();
  });
  btn.addEventListener('blur', () => {
    if (!pinned) close();
  });

  return wrap;
}

/* ---------- 格式化 ---------- */

export function formatDate(timestamp) {
  if (!timestamp) return '—';
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return '—';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

export function formatSeconds(ms) {
  const seconds = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return m > 0 ? `${m}:${String(s).padStart(2, '0')}` : `${s}s`;
}

export function statusLabel(status) {
  switch (status) {
    case 'queued':
      return '等待';
    case 'sending':
      return '发送中';
    case 'done':
      return '完成';
    case 'failed':
      return '失败';
    case 'unknown':
      return '状态不明';
    case 'canceled':
      return '已取消';
    case 'draft':
      return '草稿';
    case 'running':
      return '运行中';
    case 'paused':
      return '已暂停';
    case 'stopped':
      return '已停止';
    default:
      return status ?? '—';
  }
}
