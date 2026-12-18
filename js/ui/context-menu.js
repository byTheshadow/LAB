/**
 * 右键 / 长按菜单（2026-12-11，组的复制）。
 *
 * 纪律（沿用 `helpTip()` 踩过的坑）：
 * - 浮层挂 `body` + `position: fixed`：面板有 `backdrop-filter`，会成为 fixed 后代的包含块，
 *   挂在面板里会错位；
 * - 实色白底 + 细边 + 浮起阴影，不用玻璃（玻璃只给容器级）；
 * - 键盘可用：打开后焦点落在第一项，↑/↓ 循环、Esc 关闭并把焦点还给触发元素；
 * - 同一时刻只有一个菜单；点外面 / 点浏览器空白 / 滚动 / 窗口尺寸变化都会关；
 * - 位置按视口夹住，不会跑出屏幕右边或下边。
 *
 * 这是纯视图组件：菜单项的内容与动作由调用方给（`items` 里的 `onSelect`）。
 */

import { h } from './dom.js';

let active = null;

/** 关掉当前菜单（没有就什么都不做）。 */
export function closeContextMenu() {
  if (!active) return;
  const { layer, onKey, onScroll, onResize, trigger } = active;
  active = null;
  document.removeEventListener('keydown', onKey, true);
  window.removeEventListener('scroll', onScroll, true);
  window.removeEventListener('resize', onResize);
  layer.remove();
  // 焦点还给触发它的按钮 / 组行，键盘用户不会掉到页面顶部。
  if (trigger && typeof trigger.focus === 'function') {
    try {
      trigger.focus({ preventScroll: true });
    } catch {
      trigger.focus();
    }
  }
}

/** 当前是否开着菜单（测试与调试用）。 */
export function isContextMenuOpen() {
  return Boolean(active);
}

/**
 * 打开菜单。
 *
 * @param {object} options
 * @param {number} options.x 视口坐标（clientX）
 * @param {number} options.y 视口坐标（clientY）
 * @param {string} [options.title] 菜单顶部的小标题，例如「A 组」
 * @param {Array<{ label: string, hint?: string, danger?: boolean, disabled?: boolean, onSelect: Function }>} options.items
 * @param {HTMLElement|null} [options.trigger] 关闭后把焦点还给谁
 * @returns {HTMLElement|null} 菜单面板（测试用）
 */
export function openContextMenu({ x = 0, y = 0, title = '', items = [], trigger = null } = {}) {
  closeContextMenu();
  const usable = (Array.isArray(items) ? items : []).filter((item) => item && (item.divider || item.label));
  if (usable.filter((item) => item.label).length === 0) return null;

  const buttons = [];
  const panel = h(
    'div',
    { class: 'menu', role: 'menu', 'aria-label': title || '操作菜单' },
    title ? h('div', { class: 'menu-title' }, title) : null,
    ...usable.map((item) => {
      if (item.divider) return h('div', { class: 'menu-sep', role: 'separator' });
      const button = h(
        'button',
        {
          class: `menu-item ${item.danger ? 'is-danger' : ''}`.trim(),
          type: 'button',
          role: 'menuitem',
          disabled: Boolean(item.disabled),
          onclick: () => {
            if (item.disabled) return;
            closeContextMenu();
            item.onSelect?.();
          },
        },
        h('span', { class: 'menu-label' }, item.label),
        item.hint ? h('span', { class: 'menu-hint' }, item.hint) : null,
      );
      buttons.push(button);
      return button;
    }),
  );

  const layer = h(
    'div',
    {
      class: 'menu-layer',
      // 点层（也就是点菜单外面）关闭；右键也一样。
      onclick: () => closeContextMenu(),
      oncontextmenu: (event) => {
        event.preventDefault();
        closeContextMenu();
      },
    },
    panel,
  );
  // 菜单内部的点击不要冒泡到层上（否则点一项会先关再触发，看起来像没反应）。
  panel.addEventListener('click', (event) => event.stopPropagation());

  document.body.appendChild(layer);

  // 先放上去再量尺寸，然后按视口夹住。
  const width = panel.offsetWidth || 240;
  const height = panel.offsetHeight || 0;
  const margin = 8;
  const viewportWidth = globalThis.innerWidth || document.documentElement?.clientWidth || 1280;
  const viewportHeight = globalThis.innerHeight || document.documentElement?.clientHeight || 800;
  const left = Math.max(margin, Math.min(x, viewportWidth - width - margin));
  let top = y;
  if (height && y + height > viewportHeight - margin) {
    top = Math.max(margin, y - height); // 下方放不开就往上翻
  }
  top = Math.max(margin, Math.min(top, Math.max(margin, viewportHeight - height - margin)));
  panel.style.left = `${Math.round(left)}px`;
  panel.style.top = `${Math.round(top)}px`;

  const onKey = (event) => {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeContextMenu();
      return;
    }
    const enabled = buttons.filter((button) => !button.disabled);
    if (enabled.length === 0) return;
    const index = enabled.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      enabled[(index + 1) % enabled.length].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      enabled[(index - 1 + enabled.length) % enabled.length].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      enabled[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      enabled[enabled.length - 1].focus();
    } else if (event.key === 'Tab') {
      // 菜单是临时浮层：Tab 不跑到页面其它地方，只在项内循环。
      event.preventDefault();
      const step = event.shiftKey ? -1 : 1;
      enabled[(index + step + enabled.length) % enabled.length].focus();
    }
  };
  const onScroll = (event) => {
    // 捕获阶段会同时收到菜单自身的 overflow 滚动；菜单内部滚动不能把菜单关掉。
    if (event?.target && layer.contains(event.target)) return;
    closeContextMenu();
  };
  const onResize = () => closeContextMenu();

  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);

  active = { layer, onKey, onScroll, onResize, trigger };

  const first = buttons.find((button) => !button.disabled);
  first?.focus?.({ preventScroll: true });

  return panel;
}
