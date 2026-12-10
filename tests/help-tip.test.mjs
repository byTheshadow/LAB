/**
 * `helpTip()` 的交互状态机（§3.4 第 14 项）。
 *
 * 这里用最小假 DOM，只验证我们自己的逻辑：悬停开、点按钉住、再点关、
 * Esc 关、点别处关、同一时刻只有一个浮层。**不证明浏览器里的真实渲染与
 * 真实触摸事件**，那部分仍需 §9.3 第 12 条人工点验。
 */

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';

/* ---------------- 最小假 DOM ---------------- */

class FakeNode {
  constructor(tag) {
    this.tagName = tag;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.listeners = new Map();
    this.style = {};
    this.className = '';
    this.textContent = '';
    this.isConnected = false;
  }

  appendChild(child) {
    this.children.push(child);
    child.parentNode = this;
    child.isConnected = this.isConnected;
    return child;
  }

  remove() {
    if (!this.parentNode) return;
    const list = this.parentNode.children;
    const index = list.indexOf(this);
    if (index >= 0) list.splice(index, 1);
    this.parentNode = null;
    this.isConnected = false;
  }

  contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  }

  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }

  removeAttribute(name) {
    delete this.attributes[name];
  }

  getAttribute(name) {
    return name in this.attributes ? this.attributes[name] : null;
  }

  addEventListener(type, handler) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(handler);
  }

  removeEventListener(type, handler) {
    const list = this.listeners.get(type) ?? [];
    const index = list.indexOf(handler);
    if (index >= 0) list.splice(index, 1);
  }

  dispatch(type, extra = {}) {
    const event = {
      type,
      target: this,
      preventDefault() {},
      stopPropagation() {},
      ...extra,
    };
    for (const handler of [...(this.listeners.get(type) ?? [])]) handler(event);
    return event;
  }

  getBoundingClientRect() {
    return { left: 120, top: 100, right: 138, bottom: 118, width: 18, height: 18 };
  }

  focus() {
    this.dispatch('focus');
  }
}

let dom = null;
let realDocument;
let realWindow;
let realNode;

function installFakeDom() {
  realDocument = globalThis.document;
  realWindow = globalThis.window;
  realNode = globalThis.Node;

  const document = new FakeNode('#document');
  const body = new FakeNode('body');
  body.isConnected = true;
  document.body = body;
  document.createElement = (tag) => new FakeNode(tag);
  document.createTextNode = (value) => {
    const node = new FakeNode('#text');
    node.textContent = String(value);
    node.isConnected = document.body.isConnected;
    return node;
  };

  const window = new FakeNode('window');
  window.innerWidth = 1280;
  window.innerHeight = 800;

  globalThis.document = document;
  globalThis.window = window;
  globalThis.Node = FakeNode;
  return { document, body, window };
}

function restoreDom() {
  globalThis.document = realDocument;
  globalThis.window = realWindow;
  globalThis.Node = realNode;
}

let helpTip;
let h;

before(async () => {
  dom = installFakeDom();
  const mod = await import('../js/ui/dom.js');
  helpTip = mod.helpTip;
  h = mod.h;
});

after(() => {
  restoreDom();
});

/** 造一个挂在 body 上的 ⓘ。 */
function makeTip(text = '解释文本') {
  const tip = helpTip(text, { label: '测试参数' });
  dom.body.appendChild(tip);
  const btn = tip.children[0];
  return { tip, btn };
}

function pops() {
  return dom.document.body.children.filter((node) => node.className === 'help-pop');
}

test('ⓘ 按钮：有 aria-label、初始 aria-expanded=false、无浮层', () => {
  const { btn } = makeTip();
  assert.equal(btn.getAttribute('aria-label'), '什么是测试参数');
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
  assert.equal(pops().length, 0);
  assert.equal(btn.textContent, '');
});

test('悬停打开、移开关闭（未钉住）', () => {
  const { tip, btn } = makeTip();
  tip.dispatch('mouseenter');
  assert.equal(pops().length, 1);
  assert.equal(btn.getAttribute('aria-expanded'), 'true');
  assert.match(pops()[0].children[0].textContent, /解释文本/);

  tip.dispatch('mouseleave');
  assert.equal(pops().length, 0);
  assert.equal(btn.getAttribute('aria-expanded'), 'false');
});

test('点按＝钉住：移开鼠标也不关，再点一次才关', () => {
  const { tip, btn } = makeTip();
  tip.dispatch('mouseenter'); // 桌面悬停先打开
  btn.dispatch('click'); // 第一下＝钉住
  tip.dispatch('mouseleave');
  assert.equal(pops().length, 1, '钉住后移开不应关闭');

  btn.dispatch('click'); // 第二下＝关
  assert.equal(pops().length, 0);
});

test('触摸：直接点图标就打开并保持', () => {
  const { btn } = makeTip();
  btn.dispatch('click');
  assert.equal(pops().length, 1);
  btn.dispatch('blur');
  assert.equal(pops().length, 1, '钉住后失焦不关');
  btn.dispatch('click');
  assert.equal(pops().length, 0);
});

test('Esc 关闭', () => {
  const { btn } = makeTip();
  btn.dispatch('click');
  assert.equal(pops().length, 1);
  dom.document.dispatch('keydown', { key: 'Escape' });
  assert.equal(pops().length, 0);
});

test('点外部关闭；点自己内部不关', () => {
  const { tip, btn } = makeTip();
  btn.dispatch('click');
  tip.dispatch('click', { target: tip });
  dom.document.dispatch('click', { target: tip });
  assert.equal(pops().length, 1);

  const outside = new FakeNode('div');
  outside.isConnected = true;
  dom.document.dispatch('click', { target: outside });
  assert.equal(pops().length, 0);
});

test('同一时刻只有一个浮层', () => {
  const a = makeTip('A');
  const b = makeTip('B');
  a.btn.dispatch('click');
  assert.equal(pops().length, 1);
  b.btn.dispatch('click');
  assert.equal(pops().length, 1, '打开第二个时第一个应关掉');
  assert.match(pops()[0].children[0].textContent, /B/);
  b.btn.dispatch('click');
  assert.equal(pops().length, 0);
});

test('空文案返回 null；渲染后旧节点不再挂浮层', () => {
  assert.equal(helpTip(''), null);
  assert.equal(helpTip(null), null);

  const { tip } = makeTip();
  tip.isConnected = false; // 模拟重新渲染后残留的旧节点
  tip.children[0].dispatch('click');
  assert.equal(pops().length, 0);
});
