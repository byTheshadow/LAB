/**
 * 顶栏 + 视图切换 + 轻提示 + 弹窗。
 *
 * 视觉：绘境实验室的轻玻璃舞台。玻璃只出现在顶栏之外的面板与弹窗；
 * 顶栏保持透明，靠胶囊 tab 与真实状态 chip 站住。
 */

import { h, clear, statusLabel } from './dom.js';
import { isOfficialBaseUrl, isLocalBaseUrl } from '../api/endpoints.js';
import { renderDisclaimerBody } from './disclaimer.js';

/** 静态品牌标记（X-ray 蓝莓）。只在这里与空态使用，绝不冒充生成结果。 */
const BRAND_SPRITE = `
<svg aria-hidden="true" width="0" height="0" style="position:absolute">
  <defs>
    <filter id="fb06"><feGaussianBlur stdDeviation=".7"/></filter>
    <filter id="fb2" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2"/></filter>
    <filter id="fb4" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="4"/></filter>
    <filter id="fb8" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="8"/></filter>
    <filter id="fb14" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="14"/></filter>
    <filter id="nz" x="0" y="0" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency=".85" numOctaves="2" seed="4"/>
      <feColorMatrix values="0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 .9 -.25"/>
    </filter>
    <radialGradient id="xBody" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#fff"/>
      <stop offset=".3" stop-color="#e3edff"/>
      <stop offset=".7" stop-color="#9dbcff"/>
      <stop offset="1" stop-color="#5b87f2"/>
    </radialGradient>
    <radialGradient id="xVeil" cx=".3" cy=".22" r=".8">
      <stop offset="0" stop-color="#fff" stop-opacity=".6"/>
      <stop offset=".5" stop-color="#fff" stop-opacity=".12"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="xCav" cx=".5" cy=".5" r=".5">
      <stop offset="0" stop-color="#fff"/>
      <stop offset=".6" stop-color="#eaf2ff"/>
      <stop offset="1" stop-color="#b9d0ff"/>
    </radialGradient>
    <path id="star5" d="M0,-13 L3.8,-5.3 L12.4,-4 L6.2,2 L7.6,10.5 L0,6.5 L-7.6,10.5 L-6.2,2 L-12.4,-4 L-3.8,-5.3 Z"/>
    <g id="xberry">
      <circle r="60" fill="#3f78ff" opacity=".38" filter="url(#fb14)"/>
      <circle r="50" fill="url(#xBody)"/>
      <use href="#star5" transform="rotate(14) scale(2.35)" fill="#0b2c9c" opacity=".9" filter="url(#fb8)"/>
      <use href="#star5" transform="rotate(14) scale(1.7)" fill="#10389f" opacity=".85" filter="url(#fb4)"/>
      <use href="#star5" transform="rotate(14) scale(1.05)" fill="url(#xCav)"/>
      <use href="#star5" transform="rotate(14) scale(1.05)" fill="none" stroke="#14349a" stroke-width=".9" opacity=".7"/>
      <circle r="5.5" fill="#fff" filter="url(#fb2)"/><circle r="3.2" fill="#fff"/>
      <circle r="49.2" fill="none" stroke="#0b2a8f" stroke-width="2.4" filter="url(#fb06)"/>
      <circle r="45.5" fill="none" stroke="#2a55d8" stroke-width="1" opacity=".55" filter="url(#fb06)"/>
      <circle r="50" fill="url(#xVeil)"/>
      <ellipse cx="-21" cy="-24" rx="14" ry="6" transform="rotate(-40 -21 -24)" fill="#fff" opacity=".65" filter="url(#fb4)"/>
      <circle r="50" filter="url(#nz)" opacity=".16" style="mix-blend-mode:screen"/>
    </g>
  </defs>
</svg>`;

export function brandMark(size = 38) {
  const wrap = h('span', {
    class: 'mark',
    'aria-hidden': 'true',
    style: { width: `${size}px`, height: `${size}px` },
  });
  wrap.appendChild(h('img', { src: 'assets/brand-orbit-camera.png', alt: '' }));
  return wrap;
}

export function brandEmptyArt() {
  const wrap = h('div', { class: 'empty-art', 'aria-hidden': 'true' });
  wrap.innerHTML = '<svg viewBox="-64 -64 128 128"><use href="#xberry"></use></svg>';
  return wrap;
}

export function createShell(app) {
  const sprite = h('div', { class: 'sprite', 'aria-hidden': 'true' });
  sprite.innerHTML = BRAND_SPRITE;

  const navButtons = new Map();
  const nav = h('nav', { class: 'tabs', 'aria-label': '视图' });
  for (const [id, label] of [
    ['workbench', '工作台'],
    ['library', '库'],
    ['settings', '设置'],
  ]) {
    const button = h('button', {
      class: 'tab',
      type: 'button',
      onclick: () => app.actions.setView(id),
    }, label);
    navButtons.set(id, button);
    nav.appendChild(button);
  }

  const brand = h(
    'div',
    { class: 'brand' },
    brandMark(38),
    h('div', { class: 'brand-text' }, h('strong', {}, '绘境实验室'), h('small', {}, '生图工作台')),
  );

  const chips = h('div', { class: 'chips' });

  const noticeSlot = h('div', { class: 'notice-wrap' });
  const viewRoot = h('main', { class: 'view-root' });

  const el = h(
    'div',
    { class: 'shell' },
    sprite,
    h('header', { class: 'topbar' }, brand, nav, h('div', { class: 'spacer' }), chips),
    noticeSlot,
    viewRoot,
    h(
      'footer',
      { class: 'site-credit' },
      h('span', {}, 'by shadow'),
      h('span', { class: 'site-credit-sep', 'aria-hidden': 'true' }, '·'),
      h('span', {}, '推荐工具'),
      h(
        'a',
        {
          href: 'https://bytheshadow.github.io/cleanframe/',
          target: '_blank',
          rel: 'noreferrer noopener',
        },
        'CleanFrame',
      ),
      h('span', {}, '图片元数据清理 / 水印 / 拼图'),
    ),
  );

  function chip({ text, tone = '', live = false, title = '', onClick = null }) {
    return h(
      onClick ? 'button' : 'span',
      {
        class: `chip ${tone} ${live ? 'is-live' : ''}`.trim(),
        type: onClick ? 'button' : undefined,
        title: title || undefined,
        onclick: onClick || undefined,
        style: onClick ? { cursor: 'pointer' } : undefined,
      },
      h('span', { class: 'dot' }),
      text,
    );
  }

  function renderChips() {
    const { state } = app;
    clear(chips);

    const baseUrl = state.settings?.apiBaseUrl ?? '';
    if (!isOfficialBaseUrl(baseUrl)) {
      const local = isLocalBaseUrl(baseUrl);
      chips.appendChild(
        chip({
          text: local ? 'MOCK 测试图' : '第三方端点',
          tone: 'is-warn',
          title: local
            ? '当前基地址是本机 mock：生成的是测试色块，不是 NovelAI 真图。去设置改回 https://image.novelai.net。'
            : `当前基地址：${baseUrl}。出图来自这个端点，不是 NovelAI 官方。`,
          onClick: () => app.actions.setView('settings'),
        }),
      );
    }

    if (state.token) {
      chips.appendChild(
        chip({ text: 'KEY 已填', tone: 'is-ok', title: 'Key 保存在浏览器本地', onClick: () => app.actions.setView('settings') }),
      );
    } else {
      chips.appendChild(
        chip({ text: '未填 Key', tone: 'is-warn', title: '去设置页粘贴 API Key', onClick: () => app.actions.setView('settings') }),
      );
    }

    if (state.connection?.error) {
      chips.appendChild(
        chip({ text: '连接失败', tone: 'is-bad', title: state.connection.error.message, onClick: () => app.actions.setView('settings') }),
      );
    } else if (state.connection?.tierLabel) {
      chips.appendChild(
        chip({
          text: state.connection.tierLabel,
          tone: 'is-ok',
          title: `到期 ${state.connection.expiresAt ? new Date(state.connection.expiresAt * 1000).toLocaleDateString() : '—'}`,
          onClick: () => app.actions.setView('settings'),
        }),
      );
    } else {
      chips.appendChild(chip({ text: '未连接', title: '设置页可以测试连接', onClick: () => app.actions.setView('settings') }));
    }

    const engine = state.engineState;
    if (engine) {
      const tasks = engine.tasks ?? [];
      const done = tasks.filter((t) => t.status === 'done').length;
      const live = Boolean(engine.running) || tasks.some((t) => t.status === 'sending');
      const status = engine.batch?.status ?? 'draft';
      const label = live ? 'AUTO' : statusLabel(status);
      chips.appendChild(
        chip({
          text: `${label} ${done}/${tasks.length}`,
          live,
          tone: status === 'stopped' && !live ? 'is-warn' : '',
          title: '点击回到工作台',
          onClick: () => app.actions.setView('workbench'),
        }),
      );
    }
  }

  function renderNotice() {
    clear(noticeSlot);
    const notice = app.state.notice;
    if (!notice) return;
    noticeSlot.appendChild(
      h(
        'div',
        { class: `notice ${notice.type === 'error' ? 'error' : ''}` },
        h('div', { class: 'break' }, notice.text),
        h('div', { class: 'spacer' }),
        h(
          'button',
          {
            class: 'btn ghost small',
            type: 'button',
            onclick: () => {
              app.state.notice = null;
              renderNotice();
            },
          },
          '知道了',
        ),
      ),
    );
  }

  function render() {
    for (const [id, button] of navButtons) {
      button.classList.toggle('is-on', app.state.view === id);
      if (app.state.view === id) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    }
    renderChips();
    renderNotice();
  }

  return { el, viewRoot, render, renderNotice };
}

let toastTimer = null;

export function toast(message, { ms = 2400 } = {}) {
  document.querySelector('.toast')?.remove();
  const node = h('div', { class: 'toast', role: 'status' }, message);
  document.body.appendChild(node);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.remove(), ms);
}

/**
 * 通用弹窗。返回 Promise<boolean>。
 * 只用于需要保护注意力的确认/回查，不用来装普通表单。
 */
export function openModal({ title, body, confirmLabel = '确认', cancelLabel = '取消', danger = false }) {
  return new Promise((resolve) => {
    const done = (value) => {
      backdrop.remove();
      document.removeEventListener('keydown', onKey);
      resolve(value);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') done(false);
    };

    const confirmButton = h(
      'button',
      { class: `btn ${danger ? 'danger' : 'pri'}`, type: 'button', onclick: () => done(true) },
      confirmLabel,
    );

    const panel = h(
      'div',
      { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', {}, title),
      typeof body === 'string' ? h('div', { class: 'break' }, body) : body,
      h(
        'div',
        { class: 'actions' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => done(false) }, cancelLabel),
        confirmButton,
      ),
    );

    const backdrop = h('div', {
      class: 'modal-backdrop',
      onclick: (event) => {
        if (event.target === backdrop) done(false);
      },
    });
    backdrop.appendChild(panel);
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onKey);
    confirmButton.focus();
  });
}

/**
 * 自定义弹窗：body 由调用方给，底部按钮也由调用方给。
 * 返回 { close }。Esc / 点背景关闭；不加确认语义（要确认用 openModal）。
 */
export function openDialog({ title, body, actions = [], width }) {
  const onKey = (event) => {
    if (event.key === 'Escape') close();
  };
  const close = () => {
    backdrop.remove();
    document.removeEventListener('keydown', onKey);
  };

  const panel = h(
    'div',
    {
      class: 'modal',
      role: 'dialog',
      'aria-modal': 'true',
      'aria-label': title,
      style: width ? { maxWidth: width } : undefined,
    },
    h('h2', {}, title),
    body,
    h(
      'div',
      { class: 'actions' },
      ...actions.map((action) =>
        h(
          'button',
          {
            class: `btn ${action.className ?? 'ghost'}`,
            type: 'button',
            disabled: Boolean(action.disabled),
            onclick: () => action.onClick?.(close),
          },
          action.label,
        ),
      ),
      h('button', { class: 'btn ghost', type: 'button', onclick: close }, '关闭'),
    ),
  );

  const backdrop = h('div', {
    class: 'modal-backdrop',
    onclick: (event) => {
      if (event.target === backdrop) close();
    },
  });
  backdrop.appendChild(panel);
  document.body.appendChild(backdrop);
  document.addEventListener('keydown', onKey);
  panel.querySelector('button')?.focus();

  return { close, el: panel, body };
}

/** 首次自动队列风险确认。勾选后记住。 */
export async function confirmAutoQueue() {
  const checkbox = h('input', { type: 'checkbox' });
  const body = h(
    'div',
    { class: 'stack', style: { gap: '10px' } },
    h(
      'p',
      { class: 'small hint' },
      '官方图像 API 说明把 scripts / loops / batch jobs / scheduled runs 列为不允许，并要求每次生成由人触发。自动队列在字面上属于它想限制的模式；1–5 秒间隔不改变这个性质。',
    ),
    h(
      'ul',
      {},
      h('li', {}, '同一时间只发 1 张；随时可暂停、停止。'),
      h('li', {}, '429 会暂停且不自动重试；401 / 402 / 403 / 400 / 500 会停整批。'),
      h('li', {}, '账号风险由使用者承担，本工具不把它包装成“官方允许”。'),
    ),
    h('label', { class: 'check' }, checkbox, '我了解风险，并同意为这批启用自动队列'),
    // 第一次真正需要读条款就是这一刻：就地展开，不再跳一层弹窗（避免两个 Esc 互相干扰）
    h(
      'details',
      { class: 'about-details' },
      h('summary', {}, '完整免责声明（功能说明 / 规则依据 / 合规提醒）'),
      renderDisclaimerBody({ compact: true }),
    ),
  );

  const ok = await openModal({
    title: '自动队列风险确认',
    body,
    confirmLabel: '开始',
    cancelLabel: '改用手动',
  });
  return { ok, remember: Boolean(checkbox.checked) };
}
